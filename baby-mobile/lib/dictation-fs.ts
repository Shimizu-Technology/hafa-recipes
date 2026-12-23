import * as FileSystem from "expo-file-system/legacy";
import { dictationModule } from "../modules/hafa-baby-dictation/src";
import { closedM4a, forgetOwner, sweep, wipe, type DictationAudioFiles, type DictationFs, type PartFile } from "./dictation-files";

/**
 * The saved sessions' index, kept by the module in its own folder (modules/hafa-baby-dictation `index*`), so it's readable
 * and writable after the phone's first unlock like the audio. The app's own files are NSFileProtectionComplete, which a
 * locked phone can't read: iOS launches the app in the background while locked, and a sweep that read "nothing" there
 * would have deleted every recording. Paths are `root` + "dictation/" + a session's file name, as lib/dictation-files.ts
 * makes them; anything else is refused. A missing index lists as empty and a missing file reads as null; anything that
 * can't be read or written rejects. Nothing is logged.
 */
export function indexFs(): DictationFs | null {
  const native = dictationModule;
  // A module from before the index moved into it has nowhere safe for the index: nothing is kept between launches.
  if (!native || typeof native.indexList !== "function") return null;
  const root = "hafa-dictation:", folder = `${root}dictation/`;
  const name = (uri: string) => {
    if (!uri.startsWith(folder) || uri.length === folder.length) throw new Error("Not a dictation index file.");
    return uri.slice(folder.length);
  };
  return {
    root,
    // Every call is async, so a refused path rejects like any other failure and never throws past a `.catch`.
    read: async (uri) => native.indexRead(name(uri)),
    write: async (uri, text) => native.indexWrite(name(uri), text),
    list: async (uri) => {
      if (uri !== folder) throw new Error("Not the dictation index.");
      return native.indexList();
    },
    remove: async (uri) => uri === folder ? native.indexClear() : native.indexRemove(name(uri)),
  };
}
/** The module's audio folder, on a phone that has it. */
export function nativeAudio(): DictationAudioFiles | null {
  const native = dictationModule;
  if (!native) return null;
  return { sweep: async (keep) => native.sweep(keep), remove: async (names) => native.remove(names), wipe: async () => native.wipe(), list: listParts,
    recording: () => native.state() !== "idle" };
}
/** Bytes of a file, through base64. */
async function bytes(uri: string, position: number, length: number) {
  const text = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64, position, length }), raw = atob(text), out = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) out[index] = raw.charCodeAt(index);
  return out;
}
/**
 * The module's part files: their sizes, when each was last written, and whether each was closed properly. A part whose
 * details or bytes can't be read now rejects the whole listing, so the sweep that asked leaves everything alone this time
 * rather than take an unknown part for an unfinished one.
 */
async function listParts(): Promise<PartFile[]> {
  const dir = `${FileSystem.cacheDirectory ?? ""}HafaBabyDictation/`;
  if (!(await FileSystem.getInfoAsync(dir)).exists) return [];
  const names = await FileSystem.readDirectoryAsync(dir), found: PartFile[] = [];
  for (const name of names.filter((item) => item.startsWith("part-") && item.endsWith(".m4a"))) {
    const uri = dir + name, info = await FileSystem.getInfoAsync(uri);
    // Gone since the folder was listed: there's nothing to keep or delete.
    if (!info.exists || info.isDirectory) continue;
    const size = info.size ?? 0;
    found.push({ name, size, modified: Math.round((info.modificationTime ?? 0) * 1000), complete: size > 0 && await closedM4a((at, length) => bytes(uri, at, length), size) });
  }
  return found;
}
/** Where a part's file is, for its upload and its row. */
export function partUri(name: string) {
  return `${FileSystem.cacheDirectory ?? ""}HafaBabyDictation/${name}`;
}
/**
 * At launch and every time the app comes to the front: unfinished and stray recordings go; finished ones wait for their
 * own account. A pass that can't read the index deletes nothing, and the next one tries again.
 */
export async function sweepDictation() {
  const fs = indexFs(), audio = nativeAudio();
  if (fs && audio) await sweep(fs, audio).catch(() => undefined);
}
/** The server says AI permission is off for this account: what it kept on this phone goes. */
export async function forgetDictationFor(owner: string) {
  await forgetOwner(indexFs(), nativeAudio(), owner).catch(() => undefined);
}
/**
 * Sign-out and erase: nothing is read, so it works on a locked phone. The module's wipe takes its whole folder, the
 * index with the audio. Without the module (an older binary given this JavaScript over the air) its folder goes from
 * here, and so does the cache's `dictation/`, where the index was before it moved into the module.
 */
export async function wipeDictation() {
  const cache = FileSystem.cacheDirectory;
  await wipe(indexFs(), nativeAudio()).catch(() => undefined);
  if (!cache) return;
  const folders = dictationModule ? ["dictation/"] : ["dictation/", "HafaBabyDictation/"];
  await Promise.all(folders.map((folder) => FileSystem.deleteAsync(cache + folder, { idempotent: true }).catch(() => undefined)));
}
