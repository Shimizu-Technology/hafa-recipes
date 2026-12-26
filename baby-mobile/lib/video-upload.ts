import { useSyncExternalStore } from "react";
import { ApiError, MovedError, type BabyApi, type Fence } from "./api";
import { cleansVideo, nativeVideo, uncleanVideo } from "./video-native";
import { supportedFileMime } from "./file-type";
import type { Attachment, DeviceState, LocalFile } from "./models";
import { localFiles } from "./outbox";

type VideoFile = LocalFile & { video_upload_id: string };
export const multipartVideo = (file: LocalFile): file is VideoFile => !!file.video_upload_id;
export const offersVideo = (api: BabyApi | undefined, online: boolean) =>
  online && api?.canUploadVideo?.() === true && !!nativeVideo()?.keepVideo;

export async function chooseVideo(owner: string, original: boolean, valid: () => boolean, preparing: (busy: boolean) => void) {
  const babyVideo = nativeVideo();
  if (!babyVideo) return;
  const [ImagePicker, { dropTemporary, preserveFile, removeLocal }] = await Promise.all([import("expo-image-picker"), import("./files")]);
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["videos"], videoMaxDuration: 0,
    videoExportPreset: ImagePicker.VideoExportPreset.Passthrough,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
  });
  if (result.canceled) return;
  const picked = result.assets[0], name = picked.fileName ?? "Video";
  const mime = supportedFileMime(picked.mimeType ?? undefined, picked.fileName ?? picked.uri);
  const input = { uri: picked.uri, temporary: true };
  let exported: string | null = null;
  try {
    if (!valid()) return;
    if (mime !== "video/mp4" && mime !== "video/quicktime") throw Error("Choose an MP4 or QuickTime video.");
    preparing(true);
    if (!original) exported = await babyVideo.exportVideo(picked.uri);
    if (!valid()) return;
    const saved = await preserveFile(owner, { uri: exported ?? picked.uri,
      name: exported ? name.replace(/\.[^.]*$/, "") + ".mp4" : name,
      mimeType: exported ? "video/mp4" : mime, temporary: true, multipartVideo: true });
    if (valid()) return saved;
    await removeLocal(owner, saved.uri);
  } finally {
    await dropTemporary(input);
    if (exported) await dropTemporary({ uri: exported, temporary: true });
    if (valid()) preparing(false);
  }
}

const progress = new Map<string, number>(), listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};
function report(id: string, percent?: number) {
  if (progress.get(id) === percent) return;
  if (percent === undefined) progress.delete(id);
  else progress.set(id, percent);
  for (const listener of listeners) listener();
}
export function useVideoProgress(id?: string) {
  return useSyncExternalStore(subscribe, () => id ? progress.get(id) : undefined);
}
export async function cancelVideoParts(id: string, ownedVideo = false) {
  if (!ownedVideo && !progress.has(id) && !attempted.has(id)) return;
  report(id);
  attempted.delete(id);
  await nativeVideo()?.cancel(id);
}

export function removedVideoIds(state: DeviceState, keeping: DeviceState) {
  const ids = (s: DeviceState) => new Set(localFiles(s).filter(multipartVideo).map(f => f.video_upload_id));
  const kept = ids(keeping);
  return [...ids(state)].filter(id => !kept.has(id));
}
export async function clearVideoParts() {
  for (const id of progress.keys()) report(id);
  attempted.clear();
  await nativeVideo()?.clearParts?.();
}

const hasStatus = (error: unknown, status: number) => error instanceof ApiError && !error.local && error.status === status;
const cannotRestart = (error: unknown): never => {
  if (hasStatus(error, 409) && !(error instanceof MovedError)) throw Error("The video upload couldn’t restart. Try again.");
  throw error;
};

/** One outbox pass. Queue file-backed PUTs, and leave unrelated records free to sync while iOS sends them. */
export async function advanceVideo(api: BabyApi, file: VideoFile, fence: Fence, current: () => boolean): Promise<Attachment | undefined> {
  const id = file.video_upload_id, native = nativeVideo();
  if (!native) throw Error("Update Håfa Baby to send this video.");
  if (!file.size) throw Error("This video couldn’t be read. Choose it again from Photos.");
  const size = file.size, start = () => {
    if (!api.canUploadVideo()) throw Error("Video uploads are paused. Keep this video here and retry when they’re available.");
    return api.startVideo({ id, name: file.name.slice(0, 180), mime_type: file.mime_type, size }, fence).catch(cannotRestart);
  };
  const lease = api.lease();
  const allowed = () => { api.assertLease(lease); return current(); };
  const active = await native.parts(id);
  if (!allowed()) return;
  const video = await api.videoStatus(id).catch(async (error: unknown) => {
    if (!hasStatus(error, 404) || !allowed()) throw error;
    // None of it has gone: one kept by a build that left its location in goes without it, in place, at the same size.
    if (!active.length && cleansVideo(file.mime_type))
      await native.cleanVideo!(file.uri, false, false).catch(() => { throw uncleanVideo(true); });
    return start();
  });
  if (!allowed()) return;
  if (video.state === "ready") { report(id); attempted.delete(id); return video; }
  const received = new Set(video.received);
  const bytes = (number: number) => Math.min(video.part_size, size - (number - 1) * video.part_size);
  const sent = video.received.reduce((total, number) => total + bytes(number), 0) +
    active.reduce((total, part) => total + (received.has(part.number) ? 0 : Math.min(bytes(part.number), part.sent)), 0);
  report(id, Math.min(99, Math.floor(100 * sent / size)));
  if (received.size === video.part_count) {
    const done = await api.finishVideo(id, fence).catch((error: unknown) => {
      if (!(error instanceof ApiError) || error.code !== "baby_video_incomplete") throw error;
      return undefined;
    });
    if (done) { report(id); attempted.delete(id); }
    return done;
  }
  const scheduled = new Set(active.map(part => part.number));
  const missing = Array.from({ length: video.part_count }, (_, index) => index + 1)
    .filter(number => !received.has(number) && !scheduled.has(number));
  // Storage is authoritative after a relaunch. Retry individual parts and keep the staging window bounded.
  const tried = attempted.get(id) ?? new Map<number, number>();
  for (const number of received) tried.delete(number);
  const numbers = missing.filter(number => (tried.get(number) ?? 0) < 3).slice(0, Math.max(0, 8 - active.length));
  if (!numbers.length && !active.length) {
    attempted.delete(id);
    throw Error("The video upload paused. Retry to send the remaining parts.");
  }
  if (numbers.length && allowed()) {
    const signed = await api.videoParts(id, numbers, fence).catch(async (error: unknown) => {
      if (!hasStatus(error, 409) || error instanceof MovedError || !allowed()) throw error;
      // The start can commit its reservation before storage responds.
      const recovered = await start();
      return recovered.state === "ready" ? recovered : api.videoParts(id, numbers, fence).catch(cannotRestart);
    });
    if (!allowed()) return;
    if (!Array.isArray(signed)) { report(id); attempted.delete(id); return signed; }
    await native.enqueue(id, file.uri, signed.map(part => ({ ...part, offset: (part.number - 1) * video.part_size })));
    if (!allowed()) { await native.cancel(id); return; }
    for (const number of numbers) tried.set(number, (tried.get(number) ?? 0) + 1);
    attempted.set(id, tried);
  }
}
const attempted = new Map<string, Map<number, number>>();
