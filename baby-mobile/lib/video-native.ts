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
