import * as FileSystem from "expo-file-system/legacy";
import { dictationModule } from "../modules/hafa-baby-dictation/src";
import { sweep, wipe, type DictationAudioFiles, type DictationFs } from "./dictation-files";

/** The app's own cache directory, through expo-file-system, for the small session files. Nothing is logged. */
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
  };
}
/** The module's audio folder, on a phone that has it. */
export function nativeAudio(): DictationAudioFiles | null {
  const native = dictationModule;
  if (!native) return null;
  return { sweep: (keep) => native.sweep(keep), remove: (names) => native.remove(names), wipe: () => native.wipe() };
}
/** Where a part's file is, for its upload and its row. */
export function partUri(name: string) {
  return `${FileSystem.cacheDirectory ?? ""}HafaBabyDictation/${name}`;
}
/** On launch: unfinished and stray recordings go; finished ones wait for their own account. */
export async function sweepDictation() {
  const fs = cacheFs(), audio = nativeAudio();
  if (fs && audio) await sweep(fs, audio).catch(() => undefined);
}
/** Sign-out and erase. */
export async function wipeDictation() {
  await wipe(cacheFs(), nativeAudio()).catch(() => undefined);
}
