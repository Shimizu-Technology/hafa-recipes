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
   * Takes where and when a video was made, and the camera, out of a copy this app is about to keep
   * (ios/BabyVideoMetadata.swift): in place, or as a copy that takes its place, so its size can change. Throws
   * `ERR_UNCLEAN_VIDEO` when it can't; a locked phone or a full one keeps its own error. Builds before it have none.
   */
  cleanVideo?(source: string, mime: string): Promise<number>;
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

/** This phone takes the location out of this kind of video before it's kept. */
export const cleansVideo = (mime: string) => (mime === "video/mp4" || mime === "video/quicktime") && !!nativeVideo()?.cleanVideo;
/** Coded so a share that holds one is set aside, like one too big, rather than holding up the shares behind it. */
export const uncleanVideo = () => Object.assign(Error("This video’s location couldn’t be removed, so it wasn’t added. Try again, or choose another video."),
  { code: "unclean_video" });
