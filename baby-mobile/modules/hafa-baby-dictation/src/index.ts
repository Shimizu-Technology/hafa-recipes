import { Platform } from "react-native";
import { requireOptionalNativeModule, type EventSubscription } from "expo-modules-core";

/** A finished part on disk, complete. `sequence` only grows in this run of the app, so parts sort in the order spoken. */
export interface DictationPartInfo {
  /** The file's name in the module's own folder (Library/Caches/HafaBabyDictation). Calls take names, never paths. */
  name: string;
  uri: string;
  sequence: number;
  seconds: number;
  /** Rolled on, or resumed after Pause, without a stop: one recording to her. */
  continues: boolean;
}
/** Why the phone stopped a recording by itself. Every part so far is complete; nothing restarts on its own. */
export type DictationStopReason = "interrupted" | "background" | "route" | "reset" | "stalled" | "error" | "disk";
/** The `code` on a rejected call. */
export type DictationErrorCode = "busy" | "disk_full" | "start_failed" | "cancelled" | "timeout" | "unreadable" | "network" | "refused";
export interface DictationReply { status: number; body: string; headers: Record<string, string> }

interface Events {
  rolled(event: { part: DictationPartInfo }): void;
  level(event: { db: number; seconds: number }): void;
  stopped(event: { reason: DictationStopReason; parts: DictationPartInfo[] }): void;
  /** A part with sound in it couldn't be written out: this much of what she said is gone. A stop follows. */
  lost(event: { seconds: number }): void;
  progress(event: { id: string; sent: number; total: number }): void;
}
export interface DictationModule {
  permission(): "granted" | "denied" | "undetermined";
  requestPermission(): Promise<boolean>;
  state(): "idle" | "recording" | "paused";
  start(): Promise<void>;
  resume(): Promise<void>;
  /** Resolve once every part is written out in full, with all of this recording's parts. */
  pause(): Promise<DictationPartInfo[]>;
  stop(): Promise<DictationPartInfo[]>;
  discard(): Promise<void>;
  remove(names: string[]): Promise<void>;
  sweep(keep: string[]): Promise<void>;
  wipe(): Promise<void>;
  /** One part, multipart `file` as audio/mp4 plus `fields`, streamed from disk on its own session. */
  upload(id: string, url: string, name: string, fields: Record<string, string>, headers: Record<string, string>, timeoutMs: number): Promise<DictationReply>;
  cancelUpload(id: string): void;
  addListener<K extends keyof Events>(event: K, listener: Events[K]): EventSubscription;
}

/** iOS builds with the module only. Anywhere else there's no mic. */
export const dictationModule: DictationModule | null =
  Platform.OS === "ios" ? requireOptionalNativeModule<DictationModule>("HafaBabyDictation") : null;

/** A rejected call's code, or null for anything else. */
export function dictationErrorCode(error: unknown): DictationErrorCode | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && ["busy", "disk_full", "start_failed", "cancelled", "timeout", "unreadable", "network", "refused"].includes(code)
    ? code as DictationErrorCode : null;
}
