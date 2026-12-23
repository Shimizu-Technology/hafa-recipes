/**
 * The native side of dictation: modules/hafa-baby-dictation for the microphone, its parts and their upload.
 * lib/dictation.ts holds every decision; this only does what it says.
 */
import { Platform } from "react-native";
import * as Haptics from "expo-haptics";
import * as Crypto from "expo-crypto";
import { dictationErrorCode, dictationModule, type DictationModule } from "../modules/hafa-baby-dictation/src";
import { ApiError, type DictationSender } from "./api";
import type { DictationPorts, RecorderPort } from "./dictation";
import { forgetSession, holdFile, releaseFile, saveSession } from "./dictation-files";
import { indexFs } from "./dictation-fs";
import { announce } from "./speech";

/** The recorder port over the module: one for the app, so every screen shares it. */
export function nativeRecorder(native: DictationModule): RecorderPort {
  return {
    permission: () => native.permission(),
    requestPermission: () => native.requestPermission(),
    start: (session) => native.start(session),
    resume: () => native.resume(),
    pause: () => native.pause(),
    stop: () => native.stop(),
    discard: () => native.discard(),
    state: () => native.state(),
    remove: (names) => native.remove(names),
    listen(events) {
      const subscriptions = [
        native.addListener("rolled", ({ part }) => events.rolled(part)),
        native.addListener("level", ({ db, seconds }) => events.level(db, seconds)),
        native.addListener("stopped", ({ reason, parts }) => events.stopped(reason, parts)),
        native.addListener("lost", ({ seconds }) => events.lost(seconds)),
      ];
      return () => subscriptions.forEach((subscription) => subscription.remove());
    },
  };
}

class TimeoutError extends Error { name = "TimeoutError"; }
/**
 * One part through the module's own URLSession, streamed from its file: the token is in this request only, nothing is
 * copied or cached, and Cancel works even before the request has started.
 */
export function nativeSender(native: DictationModule): DictationSender {
  return async (url, name, form, progress, signal, timeoutMs) => {
    if (signal.aborted) throw new Error("cancelled");
    // One id per attempt, never a count: a Fast Refresh or a reload starts JavaScript again but not the module, and an
    // id from before must never match a Cancel the module may still hold.
    const id = `upload-${Crypto.randomUUID()}`, cancel = () => native.cancelUpload(id),
      listener = native.addListener("progress", (event) => { if (event.id === id) progress(event.sent, event.total); });
    signal.addEventListener("abort", cancel);
    try {
      return await native.upload(id, url, name, form.parameters, form.headers, timeoutMs);
    } catch (failure) {
      const code = dictationErrorCode(failure);
      if (code === "timeout") throw new TimeoutError("timed out");
      // The part's file is gone from the phone (iOS can clear its cache): that part is missing, and the rest still count.
      if (code === "unreadable") throw new ApiError("This part of the recording is missing from the phone.", 422, true, undefined, "dictation_unreadable");
      // An address this build won't send to: sending again won't help, so nothing more goes early, and the audio stays.
      if (code === "refused") throw new ApiError("This version of Håfa Baby can’t send voice typing.", 0, true, undefined, "dictation_refused");
      throw failure;
    } finally {
      signal.removeEventListener("abort", cancel);
      listener.remove();
    }
  };
}

/** Every port the controller needs, for one screen. `transcribe` is the account's `api.dictate`. */
export function nativePorts({ transcribe, online, current, consented }: Pick<DictationPorts, "transcribe" | "online" | "current" | "consented">): DictationPorts | null {
  const native = dictationModule, fs = indexFs();
  if (!native) return null;
  return {
    recorder: nativeRecorder(native), transcribe, online, current, consented,
    save: async (session) => { if (!fs) return false; await saveSession(fs, session); return true; },
    forget: async (id) => { if (fs) await forgetSession(fs, id); },
    hold: holdFile,
    release: releaseFile,
    haptic(kind) {
      if (Platform.OS === "web") return;
      void (kind === "start" ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
        : kind === "added" ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
        : Haptics.selectionAsync()).catch(() => undefined);
    },
    announce,
    now: () => Date.now(),
    uuid: () => Crypto.randomUUID(),
  };
}
