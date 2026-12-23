import * as FileSystem from "expo-file-system/legacy";
import { dictationModule } from "../modules/hafa-baby-dictation/src";
import { closedM4a, forgetOwner, sweep, wipe, type DictationAudioFiles, type DictationFs, type PartFile } from "./dictation-files";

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
  return { sweep: (keep) => native.sweep(keep), remove: (names) => native.remove(names), wipe: () => native.wipe(), list: listParts };
}
/** Bytes of a file, through base64. */
async function bytes(uri: string, position: number, length: number) {
  const text = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64, position, length }), raw = atob(text), out = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) out[index] = raw.charCodeAt(index);
  return out;
}
/** The module's part files: their sizes, when each was last written, and whether each was closed properly. */
async function listParts(): Promise<PartFile[]> {
  const dir = `${FileSystem.cacheDirectory ?? ""}HafaBabyDictation/`, names = await FileSystem.readDirectoryAsync(dir).catch(() => [] as string[]), found: PartFile[] = [];
  for (const name of names.filter((item) => item.startsWith("part-") && item.endsWith(".m4a"))) {
    const uri = dir + name, info = await FileSystem.getInfoAsync(uri).catch(() => null);
    if (!info?.exists || info.isDirectory) continue;
    const size = info.size ?? 0;
    found.push({ name, size, modified: Math.round((info.modificationTime ?? 0) * 1000), complete: size > 0 && await closedM4a((at, length) => bytes(uri, at, length), size) });
  }
  return found;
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
/** The server says AI permission is off for this account: what it kept on this phone goes. */
export async function forgetDictationFor(owner: string) {
  await forgetOwner(cacheFs(), nativeAudio(), owner).catch(() => undefined);
}
/** Sign-out and erase. */
export async function wipeDictation() {
  await wipe(cacheFs(), nativeAudio()).catch(() => undefined);
}
