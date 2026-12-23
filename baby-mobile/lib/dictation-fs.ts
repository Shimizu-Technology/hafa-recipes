import * as FileSystem from "expo-file-system/legacy";
import { sweep, wipe, type DictationFs } from "./dictation-files";

/** The app's own cache directory, through expo-file-system. Never the App Group, and nothing is logged. */
export function cacheFs(): DictationFs | null {
  const root = FileSystem.cacheDirectory;
  if (!root) return null;
  return {
    root,
    read: (uri) => FileSystem.readAsStringAsync(uri).catch(() => null),
    write: async (uri, text) => {
      await FileSystem.makeDirectoryAsync(uri.slice(0, uri.lastIndexOf("/") + 1), { intermediates: true }).catch(() => undefined);
      await FileSystem.writeAsStringAsync(uri, text);
    },
    list: (uri) => FileSystem.readDirectoryAsync(uri),
    remove: (uri) => FileSystem.deleteAsync(uri, { idempotent: true }),
    exists: async (uri) => (await FileSystem.getInfoAsync(uri)).exists,
  };
}
/** On launch: unfinished and stray recordings go; finished ones wait for their own account. */
export async function sweepDictation() {
  const fs = cacheFs();
  if (fs) await sweep(fs).catch(() => undefined);
}
/** Sign-out and erase. */
export async function wipeDictation() {
  const fs = cacheFs();
  if (fs) await wipe(fs).catch(() => undefined);
}
