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

export function nativeRecorder(): RecorderPort {
  let recorder: AudioRecorder | null = null, subscription: { remove(): void } | undefined;
  const errors = new Set<() => void>();
  const let_go = () => { subscription?.remove(); subscription = undefined; try { recorder?.release(); } catch { /* already released */ } recorder = null; };
  return {
    permission: async () => { const answer = await getRecordingPermissionsAsync(); return { granted: answer.granted, canAskAgain: answer.canAskAgain }; },
    requestPermission: async () => { const answer = await requestRecordingPermissionsAsync(); return { granted: answer.granted, canAskAgain: answer.canAskAgain }; },
    async begin() {
      // doNotMix: music or a podcast pauses while she talks, and `end` hands the audio back so it carries on.
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true, interruptionMode: "doNotMix",
        shouldPlayInBackground: false, allowsBackgroundRecording: false, shouldRouteThroughEarpiece: false });
      let_go();
      // A new recorder each take, so each has its own file.
      const next = new AudioModule.AudioRecorder(platformOptions() as Partial<RecordingOptions>);
      recorder = next;
      subscription = next.addListener("recordingStatusUpdate", (status) => { if (status.hasError) errors.forEach((listener) => listener()); });
      await next.prepareToRecordAsync();
      next.record();
      if (!next.uri) throw new Error("No recording file");
      return next.uri;
    },
    pause: () => recorder?.pause(),
    resume: () => recorder?.record(),
    async finish() {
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
  const fs = cacheFs(), wipesAtStart = wipeCount(), recorder = nativeRecorder();
  let awake = false;
  const begin = recorder.begin;
  recorder.begin = async () => { const uri = await begin(); if (fs) holdFile(fs, uri); return uri; };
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
