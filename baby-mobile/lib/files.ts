import * as FileSystem from "expo-file-system/legacy";
import { File } from "expo-file-system";
import { forgetDictationFor, wipeDictation } from "./dictation-fs";
import { forgetWords as forgetDictationWords } from "./dictation";
/**
 * Every voice recording on this phone (lib/dictation-files.ts), for the sign-out and erase paths that start with it; one
 * account's, when the server says its AI permission is off; and the words in memory, when the app's account goes away.
 */
export { forgetDictationFor, forgetDictationWords, wipeDictation };
import * as Crypto from "expo-crypto";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as Print from "expo-print";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";
import type { BabyApi, Fence } from "./api";
import { accessFence, backupState, birthDraftHidden } from "./family-access";
import type { DeviceState, LocalFile } from "./models";
import { storageKey } from "./vault";
import { fileExtension, supportedFileMime } from "./file-type";
import { cleansVideo, nativeVideo, uncleanVideo } from "./video-native";
export function directory(owner: string) {
  return `${FileSystem.documentDirectory}baby/${storageKey(owner)}/`;
}
/** Making a file and clearing them take turns, so a clear decides what's staying knowing about every file made before it. */
let fileTurn: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>) {
  const run = fileTurn.then(work, work);
  fileTurn = run.catch(() => undefined);
  return run;
}
/** Made since the last clear, and maybe still on the way into a draft, where a clear can't see them yet. */
const justMade = new Set<string>();
/** The largest file Baby keeps, as the API takes it. */
const maxFileBytes = 25 * 1024 * 1024;
/** `temporary`: a copy made for this, such as a smaller photo, moved in rather than copied. */
export async function preserveFile(
  owner: string,
  file: { uri: string; name?: string; mimeType?: string; size?: number; temporary?: boolean; multipartVideo?: boolean }
): Promise<LocalFile> {
  try {
    const mime = supportedFileMime(file.mimeType, file.name ?? file.uri);
    if (!mime)
      throw Object.assign(Error("Choose an image, PDF, audio, or video file."), { code: "unsupported_file" });
    // Where a WebM video was made can't be taken out on the phone, and nothing here needs one.
    if (mime === "video/webm" && nativeVideo()?.cleanVideo)
      throw Object.assign(Error("Choose an MP4 or QuickTime video."), { code: "unsupported_file" });
    let size = Platform.OS === "web" ? file.size : new File(file.uri).size;
    const tooBig = () => Object.assign(Error("Choose a file smaller than 25 MB."), { code: "file_too_large" });
    if (size != null && size > maxFileBytes && !file.multipartVideo) throw tooBig();
    const id = Crypto.randomUUID(),
      name = (file.name ?? "attachment").replace(/[^a-zA-Z0-9._-]/g, "_");
    if (Platform.OS === "web") return { id, uri: file.uri, name, mime_type: mime, size };
    if (cleansVideo(mime)) {
      file = await withoutLocation(file, mime, id + "-" + name);
      // A video copied to take them out can change size.
      size = new File(file.uri).size;
      if (size > maxFileBytes && !file.multipartVideo) throw tooBig();
    }
    const uri = await inTurn(async () => {
      if (file.multipartVideo) {
        const native = nativeVideo();
        if (!native?.keepVideo) throw Error("Update Håfa Baby to save this video.");
        const saved = await native.keepVideo(storageKey(owner), file.uri, id + "-" + name);
        justMade.add(saved);
        return saved;
      }
      const uri = directory(owner) + id + "-" + name;
      await FileSystem.makeDirectoryAsync(directory(owner), { intermediates: true });
      try {
        await (file.temporary ? FileSystem.moveAsync : FileSystem.copyAsync)({ from: file.uri, to: uri });
        justMade.add(uri);
        return uri;
      } catch (error) {
        await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
        throw error;
      }
    });
    return { id, uri, name, mime_type: mime, size, ...(file.multipartVideo ? { video_upload_id: id } : {}) };
  } catch (error) {
    // A copy made for this that isn't kept is let go too.
    await dropTemporary(file);
    throw error;
  }
}
/** Where a video's details are taken out, until it's kept or let go. ios/HafaBabyVideoModule.swift makes its copies here too,
 * and empties it as the app opens, before anything can be cleaned. */
const beingCleaned = () => `${FileSystem.cacheDirectory}BabyVideoClean/`;
/**
 * A video loses where and when it was made, and the camera, before it's kept: only once it's done is it moved to where
 * it counts, so one cut off halfway is never kept. It's this app's own copy, made now if it isn't one already (a share's,
 * or a picked file's), never her library's original. Not held in turn with clearing: a long one can take a while.
 */
async function withoutLocation<T extends { uri: string; temporary?: boolean }>(file: T, mime: string, name: string): Promise<T> {
  const working = file.temporary ? file : { ...file, uri: beingCleaned() + name, temporary: true };
  try {
    if (working !== file) {
      await FileSystem.makeDirectoryAsync(beingCleaned(), { intermediates: true });
      await FileSystem.copyAsync({ from: file.uri, to: working.uri });
    }
    await nativeVideo()!.cleanVideo!(working.uri, mime);
  } catch (error) {
    if (working !== file) await dropTemporary(working);
    throw (error as { code?: string }).code === "ERR_UNCLEAN_VIDEO" ? uncleanVideo() : error;
  }
  return working;
}
/** Deletes a copy made only to be kept, such as a smaller photo, if it's still where it was made. */
export async function dropTemporary(file: { uri: string; temporary?: boolean }) {
  if (file.temporary && Platform.OS !== "web") await FileSystem.deleteAsync(file.uri, { idempotent: true }).catch(() => undefined);
}
/** Where a smaller photo is made, until it's kept or let go. */
const madeSmaller = () => `${FileSystem.cacheDirectory}ImageManipulator`;
/** A photo's longest side as it's sent: the API's own, so it keeps a photo at the size it comes and only re-encodes it. */
export const photoLongSide = 2000;
type Picked = { uri: string; width?: number; height?: number; fileName?: string | null; mimeType?: string | null; fileSize?: number };
/**
 * A camera or library photo the size it's sent: its longest side at most 2000 px, a JPEG at 0.9 so a paper stays easy to
 * read, and upright. A full-size photo is several times the bytes, and the API makes it this size anyway, so sending it
 * whole only made her wait. One that's small enough already, isn't a JPEG or HEIC (a screenshot, say), or can't be read
 * comes back as it was. Only one made smaller loses its location and other camera details on the phone; one sent as it
 * was keeps them until the API, which strips them from every photo before it's stored. A new one is `temporary`: the
 * caller keeps it with `preserveFile`, or lets it go with `dropTemporary`.
 */
export async function sendablePhoto<T extends Picked>(photo: T): Promise<T & { temporary?: true }> {
  const { width = 0, height = 0 } = photo, mime = supportedFileMime(photo.mimeType ?? undefined, photo.fileName ?? photo.uri);
  if (Platform.OS === "web" || !["image/jpeg", "image/heic", "image/heif"].includes(mime ?? "") || Math.max(width, height) <= photoLongSide) return photo;
  // The picker's size is as the photo shows, and so is the one this draws at: the camera's turn is applied first. Its
  // pixels are let go once it's written. Callers shrink one photo at a time, so a 48 MP one never waits beside another.
  const context = ImageManipulator.manipulate(photo.uri);
  try {
    const drawn = await context.resize(width >= height ? { width: photoLongSide } : { height: photoLongSide }).renderAsync();
    try {
      const saved = await drawn.saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
      return { ...photo, uri: saved.uri, width: saved.width, height: saved.height, fileName: (photo.fileName ?? "photo").replace(/\.[^.]*$/, "") + ".jpg",
        mimeType: "image/jpeg", fileSize: undefined, temporary: true };
    } finally {
      drawn.release();
    }
  } catch {
    return photo;
  } finally {
    context.release();
  }
}
/**
 * A file's SHA-256, so the same photo picked twice from the library is told apart from two photos (#1030). Null on the
 * web, or when it can't be read: then it's kept, as before.
 */
export async function fileDigest(uri: string): Promise<string | null> {
  if (Platform.OS === "web") return null;
  try {
    // One too big to keep is refused by `preserveFile` from its size alone: it's never read in whole just to be hashed.
    const file = new File(uri);
    if (file.size > maxFileBytes) return null;
    const hash = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, await file.bytes());
    return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}
export async function uploadFile(api: BabyApi, file: LocalFile, generation: Fence) {
  const body = new FormData();
  if (Platform.OS === "web") {
    const blob = await (await fetch(file.uri)).blob();
    body.append("file", blob, file.name);
  } else {
    const original = new File(file.uri);
    Object.defineProperties(original, {
      name: { value: file.name },
      type: { value: file.mime_type },
    });
    if (original.size > maxFileBytes) throw Error("Choose a file smaller than 25 MB.");
    // Expo 57's fetch requires a Blob or File; the old React Native URI part is unsupported.
    body.append("file", original);
  }
  return api.upload(body, generation, file.id);
}
/** Bytes left on the phone, or null where it can't say. */
export async function freeBytes(): Promise<number | null> {
  if (Platform.OS === "web") return null;
  try {
    return await FileSystem.getFreeDiskStorageAsync();
  } catch {
    return null;
  }
}
export async function removeLocal(owner: string, uri: string) {
  const videos = uri.includes("/BabyQueuedVideos/") ? nativeVideo()?.videoDirectory?.(storageKey(owner)) : undefined;
  if (Platform.OS !== "web" && (uri.startsWith(directory(owner)) || (videos && uri.startsWith(videos))))
    await FileSystem.deleteAsync(uri, { idempotent: true });
}
/** Everything under this account, or everything but what pending work needs, read when its turn comes. */
export function clearFiles(owner: string, staying?: () => ReadonlySet<string>, retiring?: () => ReadonlySet<string>) {
  if (Platform.OS === "web") return Promise.resolve();
  return inTurn(async () => {
    const retired = retiring?.(), keep = new Set([...(staying?.() ?? []), ...(staying ? [...justMade].filter((uri) => !retired?.has(uri)) : [])]);
    justMade.clear();
    // Signed out or erased: any smaller photo, or video being cleaned, made but never kept goes too.
    if (!staying) await FileSystem.deleteAsync(madeSmaller(), { idempotent: true }).catch(() => undefined);
    if (!staying) await FileSystem.deleteAsync(beingCleaned(), { idempotent: true }).catch(() => undefined);
    // Signed out or erased: every voice recording on this phone went first, at sign-out's or erase's own start, while
    // this was surely her account (lib/context.tsx). This can come later, once someone else may be signed in and
    // recording: only this account's go here, any she made since included.
    if (!staying) await forgetDictationFor(owner);
    for (const root of [directory(owner), nativeVideo()?.videoDirectory?.(storageKey(owner))]) {
      if (!root) continue;
      if (!keep.size) await FileSystem.deleteAsync(root, { idempotent: true });
      else {
        const names = await FileSystem.readDirectoryAsync(root).catch(() => [] as string[]);
        await Promise.all(names.filter(name => !keep.has(root + name)).map(name => FileSystem.deleteAsync(root + name, { idempotent: true })));
      }
    }
  });
}
export async function openAttachment(
  api: BabyApi,
  id: string,
  getToken: () => Promise<string | null>,
  owner: string,
  current: () => boolean
) {
  if (Platform.OS === "web") throw Error("Open private attachments in the iPhone or Android app.");
  const lease = api.lease();
  const metadata = await api.attachment(id);
  if (metadata.private_recovery && metadata.mime_type !== "application/pdf") throw Error("This recovered photo can only be viewed in Journal.");
  const token = await getToken();
  api.assertLease(lease);
  if (!token || !current()) throw Error("Sign in again to open this attachment.");
  const suffix = "." + fileExtension(metadata.mime_type);
  const target = directory(owner) + "view-" + id + "-" + Crypto.randomUUID() + suffix;
  await FileSystem.makeDirectoryAsync(directory(owner), { intermediates: true });
  try {
    const result = await FileSystem.downloadAsync(api.attachmentUrl(id), target, {
      headers: { Authorization: `Bearer ${token}`, ...api.fileHeaders() },
      // Expo's default is a background session, which iOS can relaunch a closed app for.
      sessionType: FileSystem.FileSystemSessionType.FOREGROUND,
    });
    api.assertLease(lease);
    if (!current()) throw Error("Your account changed.");
    if (result.status !== 200) throw Error("Could not open this attachment. Try again.");
    if (!(await Sharing.isAvailableAsync())) throw Error("This device cannot open the share sheet.");
    await Sharing.shareAsync(target, { mimeType: metadata.mime_type });
  } finally {
    await removeLocal(owner, target);
  }
}
/** Server data, fenced from the tap: access that changes while it loads or writes shares nothing. */
export async function exportFile(load: () => Promise<unknown>, readState: () => DeviceState, owner: string) {
  const check = accessFence(readState);
  const value = await load();
  return writeExport(() => {
    check();
    return value;
  }, owner, check);
}
export function exportDeviceBackup(readState: () => DeviceState, owner: string) {
  const check = accessFence(readState);
  let included: NonNullable<DeviceState["heldDrafts"]> = [];
  return writeExport(() => {
    const state = readState();
    check(state);
    const data = backupState(state);
    const ids = new Set(data.heldDrafts?.map(held => held.id));
    included = state.heldDrafts?.filter(held => held.birthRecovery && ids.has(held.id)) ?? [];
    return {
      created_at: new Date().toISOString(),
      note: "Device text backup. Local file references are not embedded attachments.",
      data,
    };
  }, owner, () => {
    const current = readState();
    check(current);
    // Changes can revoke a recovered draft while the file is writing, before bootstrap catches up.
    if (included.some(held => birthDraftHidden(current, held) ||
        !current.heldDrafts?.some(now => now.id === held.id && now.birthRecovery))) {
      throw Error("Access changed, so nothing was shared. Try again.");
    }
  });
}
async function writeExport(value: () => unknown, owner: string, check: () => void) {
  if (Platform.OS === "web") throw Error("Export your private data from the iPhone or Android app.");
  await FileSystem.makeDirectoryAsync(directory(owner), { intermediates: true });
  const json = JSON.stringify(value(), null, 2);
  const target = directory(owner) + `hafa-baby-export-${Crypto.randomUUID()}.json`;
  try {
    await FileSystem.writeAsStringAsync(target, json);
    check();
    await Sharing.shareAsync(target, { mimeType: "application/json", UTI: "public.json" });
  } finally {
    await removeLocal(owner, target);
  }
}
const pdfPage = { width: 612, height: 792, margins: { top: 36, bottom: 36, left: 36, right: 36 } };

/**
 * Finds the first detail level that fits one page without sharing or keeping any temp file.
 * `check` throws when access or summary state changed; runs before the first print and after each print.
 */
export async function fitOnePagePdf(html: (level: number) => string, lastLevel: number, check: () => void) {
  if (Platform.OS === "web") throw Error("Share your summary from the installed app.");
  const printed: string[] = [];
  let level = 0;
  check();
  try {
    for (;;) {
      const markup = html(level);
      const page = await Print.printToFileAsync({ html: markup, ...pdfPage });
      printed.push(page.uri);
      check();
      if (page.numberOfPages <= 1) return { level, fits: true, html: markup };
      if (level === lastLevel) return { level, fits: false, html: markup };
      level++;
    }
  } finally {
    await Promise.allSettled(printed.map((uri) => FileSystem.deleteAsync(uri, { idempotent: true })));
  }
}

/**
 * Prints and shares one exact already-previewed HTML string, aborting if it no longer fits one page.
 * Keeps no copy of any temp or target file. `check` runs before print, after print, and right before sharing.
 */
export async function shareOnePagePdf(html: string, owner: string, name: string, check: () => void) {
  if (Platform.OS === "web") throw Error("Share your summary from the installed app.");
  await FileSystem.makeDirectoryAsync(directory(owner), { intermediates: true });
  const target = directory(owner) + name;
  let printedUri: string | undefined;
  check();
  try {
    const page = await Print.printToFileAsync({ html, ...pdfPage });
    printedUri = page.uri;
    check();
    if (page.numberOfPages > 1) return { fits: false };
    await FileSystem.deleteAsync(target, { idempotent: true });
    await FileSystem.moveAsync({ from: page.uri, to: target });
    check();
    await Sharing.shareAsync(target, { mimeType: "application/pdf", UTI: "com.adobe.pdf" });
    return { fits: true };
  } finally {
    await Promise.allSettled([...(printedUri ? [printedUri] : []), target].map((uri) => FileSystem.deleteAsync(uri, { idempotent: true })));
  }
}

/**
 * Prints each level in turn until it fits one page and shares that. One that never fits isn't shared. Keeps no copy of any try.
 * `check` throws when access changed since the tap; it runs before the first print, after each file write and right before sharing.
 */
export async function exportOnePagePdf(html: (level: number) => string, lastLevel: number, owner: string, name: string, check: () => void) {
  if (Platform.OS === "web") throw Error("Share your summary from the installed app.");
  await FileSystem.makeDirectoryAsync(directory(owner), { intermediates: true });
  const target = directory(owner) + name, printed: string[] = [];
  let level = 0;
  check();
  try {
    for (;;) {
      const page = await Print.printToFileAsync({ html: html(level), ...pdfPage });
      printed.push(page.uri);
      check();
      if (page.numberOfPages > 1) {
        if (level === lastLevel) return { level, fits: false };
        level++;
        continue;
      }
      await FileSystem.deleteAsync(target, { idempotent: true });
      await FileSystem.moveAsync({ from: page.uri, to: target });
      check();
      await Sharing.shareAsync(target, { mimeType: "application/pdf", UTI: "com.adobe.pdf" });
      return { level, fits: true };
    }
  } finally {
    // Each on its own, so one that fails can't keep another or hide why the export stopped.
    await Promise.allSettled([...printed, target].map((uri) => FileSystem.deleteAsync(uri, { idempotent: true })));
  }
}
