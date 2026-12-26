import { Platform } from "react-native";

export interface VideoPart {
  number: number;
  offset: number;
  size: number;
  url: string;
  /** The development folder's authenticated PUT. Signed S3 URLs send no app credentials. */
  headers?: Record<string, string>;
}

interface BabyVideoNative {
  parts(id: string): Promise<{ number: number; sent: number }[]>;
  enqueue(id: string, source: string, parts: VideoPart[]): Promise<void>;
  cancel(id: string): Promise<void>;
  clearParts(): Promise<void>;
  videoDirectory(owner: string): string;
  keepVideo(owner: string, source: string, name: string): Promise<string>;
  exportVideo(source: string): Promise<string | null>;
  /**
   * Takes where and when a video was made, and the camera, out of a copy this app keeps, in place
   * (ios/BabyVideoMetadata.swift): how many things it took out. `rewrite`: one it can't edit in place is copied without
   * them instead, so its size can change. `check`: only counts them. Builds before it have none.
   */
  cleanVideo?(source: string, rewrite: boolean, check: boolean): Promise<number>;
}

let bridge: BabyVideoNative | null | undefined;
export function nativeVideo() {
  if (Platform.OS !== "ios") return null;
  if (bridge !== undefined) return bridge;
  try {
    const { requireOptionalNativeModule } = require("expo-modules-core") as typeof import("expo-modules-core");
    return bridge = requireOptionalNativeModule<BabyVideoNative>("HafaBabyVideo");
  } catch { return bridge = null; }
}

/** This phone takes the location out of this kind of video before it's kept or sent. */
export const cleansVideo = (mime: string) => (mime === "video/mp4" || mime === "video/quicktime") && !!nativeVideo()?.cleanVideo;
export const uncleanVideo = (sent: boolean) => Error(sent
  ? "This video’s location couldn’t be removed, so it wasn’t sent. Remove it, then add it again."
  : "This video’s location couldn’t be removed, so it wasn’t added. Try again, or choose another video.");
