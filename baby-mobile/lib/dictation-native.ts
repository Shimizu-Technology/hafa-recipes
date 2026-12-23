/**
 * The native side of dictation: expo-audio for the microphone, an expo-file-system upload task for the request, and
 * expo-keep-awake so auto-lock doesn't end a long talk. lib/dictation.ts holds every decision; this only does what it says.
 */
import { AccessibilityInfo, Platform } from "react-native";
import {
  AudioModule, AudioQuality, IOSOutputFormat, getRecordingPermissionsAsync, requestRecordingPermissionsAsync,
  setAudioModeAsync, setIsAudioActiveAsync, type AudioRecorder, type RecordingOptions,
} from "expo-audio";
import * as FileSystem from "expo-file-system/legacy";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import * as Haptics from "expo-haptics";
import * as Crypto from "expo-crypto";
import type { DictationSender } from "./api";
import { DICTATION_BIT_RATE, DICTATION_SAMPLE_RATE, type DictationPorts, type RecorderPort } from "./dictation";
import { forgetSession, holdFile, releaseFile, saveSession, wipeCount } from "./dictation-files";
import { cacheFs } from "./dictation-fs";
import { beginLeaveBackgroundTask, endLeaveBackgroundTask } from "../modules/hafa-baby-care/src";

/** Mono AAC in an .m4a, the API's format. Metering drives the level bars and the quiet check. */
export const recordingOptions: RecordingOptions = {
  extension: ".m4a", sampleRate: DICTATION_SAMPLE_RATE, numberOfChannels: 1, bitRate: DICTATION_BIT_RATE, isMeteringEnabled: true,
  android: { outputFormat: "mpeg4", audioEncoder: "aac" },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.HIGH, linearPCMBitDepth: 16, linearPCMIsBigEndian: false, linearPCMIsFloat: false },
  web: { mimeType: "audio/webm", bitsPerSecond: DICTATION_BIT_RATE },
};
const platformOptions = () => ({
  extension: recordingOptions.extension, sampleRate: recordingOptions.sampleRate, numberOfChannels: recordingOptions.numberOfChannels,
  bitRate: recordingOptions.bitRate, isMeteringEnabled: true, ...(Platform.OS === "ios" ? recordingOptions.ios : recordingOptions.android),
});

/** How much sound the next file must have taken before the open one stops, and how long it gets to start. */
export const ROLL_OVERLAP_SECONDS = 0.25, ROLL_START_MS = 1500;
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * `files.hold` is told of every file before it has sound in it (so a sweep leaves it alone); `files.drop` of one that
 * will never be a take (a roll that stopped short), to delete it.
 */
export function nativeRecorder(files: { hold(uri: string): void; drop(uri: string): void } = { hold: () => undefined, drop: () => undefined }): RecorderPort {
  let recorder: AudioRecorder | null = null, subscription: { remove(): void } | undefined, spare: Promise<AudioRecorder | null> | null = null;
  const errors = new Set<() => void>();
  const listen = (next: AudioRecorder) => {
    subscription?.remove();
    subscription = next.addListener("recordingStatusUpdate", (status) => { if (status.hasError) errors.forEach((listener) => listener()); });
  };
  const release = (item: AudioRecorder | null) => { try { item?.release(); } catch { /* already released */ } };
  const let_go = () => { subscription?.remove(); subscription = undefined; release(recorder); recorder = null; };
  const make = async () => {
    const next = new AudioModule.AudioRecorder(platformOptions() as Partial<RecordingOptions>);
    const hold = () => { if (next.uri) files.hold(next.uri); };
    hold();
    try { await next.prepareToRecordAsync(); } catch (error) { release(next); if (next.uri) files.drop(next.uri); throw error; }
    hold();
    return next;
  };
  /** A file that won't be a take: stopped, let go and deleted. */
  const scrap = async (item: AudioRecorder) => {
    const uri = item.uri;
    try { await item.stop(); } catch { /* never started */ }
    release(item);
    if (uri) files.drop(uri);
  };
  const dropSpare = async () => { const waiting = spare; spare = null; const item = await waiting?.catch(() => null); if (item) await scrap(item); };
  const ios = Platform.OS === "ios";
  return {
    permission: async () => { const answer = await getRecordingPermissionsAsync(); return { granted: answer.granted, canAskAgain: answer.canAskAgain }; },
    requestPermission: async () => { const answer = await requestRecordingPermissionsAsync(); return { granted: answer.granted, canAskAgain: answer.canAskAgain }; },
    async begin() {
      // doNotMix: music or a podcast pauses while she talks, and `end` hands the audio back so it carries on.
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, interruptionMode: "doNotMix",
        shouldPlayInBackground: false, allowsBackgroundRecording: false, shouldRouteThroughEarpiece: false });
      await dropSpare();
      let_go();
      // A new recorder each take, so each has its own file.
      const next = await make();
      recorder = next;
      listen(next);
      next.record();
      if (!next.uri) throw new Error("No recording file");
      return next.uri;
    },
    // A file got ready for a roll goes too: expo-audio would start it by itself after a call that "should resume".
    pause: () => { void dropSpare(); recorder?.pause(); },
    resume: () => recorder?.record(),
    async finish() {
      await dropSpare();
      const open = recorder;
      if (!open) return;
      try { await open.stop(); } finally { let_go(); }
    },
    status() {
      const status = recorder?.getStatus();
      return { recording: !!status?.isRecording, seconds: (status?.durationMillis ?? 0) / 1000, db: typeof status?.metering === "number" ? status.metering : null };
    },
    async end() {
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: false, interruptionMode: "doNotMix" }).catch(() => undefined);
      await setIsAudioActiveAsync(false).catch(() => undefined);
    },
    onError(listener) { errors.add(listener); return () => { errors.delete(listener); }; },
    // iOS only: two AVAudioRecorders can take the same input at once, so the next file starts before the open one
    // stops. Android's MediaRecorder can't share the microphone like that, so there a talk stays one take.
    ...(ios ? {
      prepareNext() {
        // prepareToRecordAsync sets the same category the session already has: no change a listener could hear.
        if (!spare) spare = make().catch(() => null);
      },
      async roll(abort: () => boolean) {
        const previous = recorder;
        if (!previous) return null;
        const waiting = spare; spare = null;
        let next = await waiting?.catch(() => null) ?? null;
        if (!next) { try { next = await make(); } catch { return null; } }
        if (!next.uri) { await scrap(next); return null; }
        if (abort() || recorder !== previous) { await scrap(next); return null; }
        next.record();
        // Both are taking sound now. Only once the new one has some in its file does the old one stop.
        const started = Date.now();
        while (!(next.currentTime >= ROLL_OVERLAP_SECONDS)) {
          if (abort() || recorder !== previous || Date.now() - started > ROLL_START_MS) { await scrap(next); return null; }
          await sleep(40);
        }
        const seconds = Math.max(0, (previous.getStatus().durationMillis ?? 0) / 1000 - next.currentTime);
        recorder = next;
        listen(next);
        try { await previous.stop(); } catch { /* it had stopped by itself; its file is written */ } finally { release(previous); }
        return { uri: next.uri as string, seconds };
      },
    } : {}),
  };
}

class TimeoutError extends Error { name = "TimeoutError"; }
/**
 * The file goes straight from disk as multipart, with upload progress, under a short iOS background task so a quick
 * app switch doesn't end it. The time limit only counts while the app is running.
 */
export const uploadSender: DictationSender = async (url, uri, form, progress, signal, timeoutMs) => {
  const task = FileSystem.createUploadTask(url, uri, {
    httpMethod: "POST", uploadType: FileSystem.FileSystemUploadType.MULTIPART, fieldName: "file", mimeType: "audio/mp4",
    // Foreground, like every transfer here: a background session can wake a closed app (lib/files.test.ts).
    headers: form.headers, parameters: form.parameters, sessionType: FileSystem.FileSystemSessionType.FOREGROUND,
  }, (data) => progress(data.totalBytesSent, data.totalBytesExpectedToSend));
  // A little time from iOS to finish if she switches apps mid-request. Past it, the request fails and the audio is kept.
  const background = await beginLeaveBackgroundTask();
  let timedOut = false;
  const cancel = () => void task.cancelAsync().catch(() => undefined),
    timer = setTimeout(() => { timedOut = true; cancel(); }, timeoutMs);
  signal.addEventListener("abort", cancel);
  try {
    const result = await task.uploadAsync();
    if (timedOut) throw new TimeoutError("timed out");
    if (!result || signal.aborted) throw new Error("cancelled");
    return { status: result.status, body: result.body, headers: result.headers };
  } catch (failure) {
    if (timedOut) throw new TimeoutError("timed out");
    throw failure;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    void endLeaveBackgroundTask(background);
  }
};

const awakeTag = "hafa-baby-dictation";
/** Every port the controller needs, for one screen. `transcribe` is the account's `api.dictate`. */
export function nativePorts({ transcribe, online, current }: Pick<DictationPorts, "transcribe" | "online" | "current">): DictationPorts {
  const fs = cacheFs(), wipesAtStart = wipeCount(), recorder = nativeRecorder({
    hold: (uri) => { if (fs) holdFile(fs, uri); },
    drop: (uri) => { if (fs) releaseFile(fs, uri); void FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined); },
  });
  let awake = false;
  return {
    recorder, transcribe, online, current,
    size: async (uri) => { const info = await FileSystem.getInfoAsync(uri); return info.exists ? info.size : null; },
    remove: async (uri) => { if (fs) releaseFile(fs, uri); await FileSystem.deleteAsync(uri, { idempotent: true }); },
    freeBytes: () => FileSystem.getFreeDiskStorageAsync(),
    save: async (session) => { if (fs) await saveSession(fs, session, wipesAtStart); },
    forget: async (id) => { if (fs) await forgetSession(fs, id); },
    keepAwake(on) {
      if (on === awake) return;
      awake = on;
      if (on) void activateKeepAwakeAsync(awakeTag).catch(() => undefined); else void deactivateKeepAwake(awakeTag).catch(() => undefined);
    },
    haptic(kind) {
      if (Platform.OS === "web") return;
      void (kind === "start" ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
        : kind === "added" ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
        : Haptics.selectionAsync()).catch(() => undefined);
    },
    announce: (text) => AccessibilityInfo.announceForAccessibility(text),
    now: () => Date.now(),
    uuid: () => Crypto.randomUUID(),
  };
}
