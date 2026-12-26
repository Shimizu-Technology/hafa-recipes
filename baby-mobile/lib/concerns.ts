import type { BabyRecord, DeviceState, LocalFile } from "./models";
import { inheritedFiles } from "./outbox";
import { isMoment, momentLabel } from "./moments";

/**
 * A health concern is a journal entry marked `concern` (#977): what she noticed about the baby, with photos for the doctor.
 * It reuses the journal's photos and privacy, starts shared with the family, and is listed on its own in the doctor summary.
 */
export const concernLabel = "Something I’m worried about";
export const isConcern = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "journal" && row.data.concern === true;
/** What a concern or a moment goes by where it has no words of its own. Any other journal entry has none. */
export const entryLabel = (row: Pick<BabyRecord, "kind" | "data">) => (isConcern(row) ? concernLabel : isMoment(row) ? momentLabel : "");
/** The entries a parent adds photos to: for the doctor, or to keep (lib/moments.ts), and any journal entry (#989). Other rows say nothing about their files. */
export const holdsPhotos = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "spit_up" || row.kind === "diaper" || row.kind === "milestone" || row.kind === "journal"
  || bottlePhotos(row);
/** A saved bottle keeps an album of its own (#1242). Only a bottle: the API refuses photos on any other feed. */
export const bottlePhotos = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "feeding" && row.data.method === "bottle";

/**
 * This phone's copies of files queued for a record and not yet on the row it has, so one waiting to upload still counts.
 * Only the latest queued save says what it keeps: each edit carries forward the files it didn't take off, so a photo an
 * earlier save added and a later one removed isn't waiting any more.
 */
export function waitingFiles(state: Pick<DeviceState, "outbox" | "fileUploads"> | undefined, row: Pick<BabyRecord, "id" | "data">): LocalFile[] {
  if (!state?.outbox) return [];
  const saved = new Set(row.data.attachment_ids ?? []);
  return inheritedFiles(state, row.id).filter((file) => !file.uploaded_id || !saved.has(file.uploaded_id));
}

/**
 * Saved items' types, once this phone has read their metadata (opening the entry, or a thumbnail in Edit). Only the type
 * is kept, in memory, keyed by an attachment's own id, so nothing about its content stays behind.
 */
const knownTypes = new Map<string, string>();
export const rememberAttachmentType = (id: string, mimeType: string) => void knownTypes.set(id, mimeType);
/** Signing out or switching account: types read as one person aren't kept for the next. */
export const forgetAttachmentTypes = () => knownTypes.clear();
/** Read as a file, not a photo, so a list's thumbnail passes it by. Unknown is a maybe. */
export const knownNotPhoto = (id: string) => knownTypes.get(id)?.startsWith("image/") === false;
/** Read as a photo. Unknown isn't one: what can't be undone (taking it off its entry) waits until this phone knows. */
export const knownPhoto = (id: string) => knownTypes.get(id)?.startsWith("image/") === true;
/** Read as a video: kept out of summary and report exports (#1112). */
export const knownVideo = (id: string) => knownTypes.get(id)?.startsWith("video/") === true;
export const playableVideo = (mime?: string) => mime === "video/mp4" || mime === "video/quicktime";
export const knownPlayableVideo = (id: string) => playableVideo(knownTypes.get(id));
/**
 * What an entry holds, by type where that's known. A diaper, milestone or bottle takes photos only (Edit offers no files for one). A concern's
 * saved items can be either: once their metadata is read they're photos or files, and until then attachments (which `photoWords`
 * counts as photos, as the album does). Waiting copies are known. `videos` are the ones among `files` known to be videos.
 */
export function attachmentTally(row: Pick<BabyRecord, "kind" | "data">, waiting: readonly Pick<LocalFile, "mime_type">[] = []) {
  const ids = row.data.attachment_ids ?? [], localPhotos = waiting.filter((file) => file.mime_type.startsWith("image/")).length,
    localFiles = waiting.length - localPhotos,
    videos = ids.filter(knownVideo).length + waiting.filter((file) => file.mime_type.startsWith("video/")).length;
  if (row.kind === "spit_up" || row.kind === "diaper" || row.kind === "milestone" || bottlePhotos(row)) {
    // The app adds only photos to these, but the API takes any file, so a PDF read as one is counted as a file.
    const files = ids.filter(knownNotPhoto).length;
    return { photos: ids.length - files + localPhotos, files: files + localFiles, videos, attachments: 0 };
  }
  const types = ids.map((id) => knownTypes.get(id)), photos = types.filter((type) => type?.startsWith("image/")).length,
    unknown = types.filter((type) => !type).length;
  return { photos: localPhotos + photos, files: localFiles + ids.length - photos - unknown, videos, attachments: unknown };
}
/** How many photos or files an entry holds, saved and waiting. */
export const photoCount = (row: Pick<BabyRecord, "kind" | "data">, waiting: readonly Pick<LocalFile, "mime_type">[] = []) => {
  const { photos, files, attachments } = attachmentTally(row, waiting);
  return photos + files + attachments;
};
const counted = (count: number, one: string) => (count ? `${count} ${one}${count === 1 ? "" : "s"}` : "");
/**
 * A diaper, concern, moment or milestone row's quiet mark: "1 photo", "1 paper", "2 photos · 1 paper", or nothing. Other rows
 * stay as they were. It counts the way the album sorts (`isPaper`): a file this phone has read isn't an image is a paper, and
 * every other one is a photo, so Journal, Tracker and the birth record say the same of one entry whichever opened it first.
 * A video is a video. A list reads only the first item's type, so beside a known video the unread ones are "more": they may be
 * videos too.
 */
export function photoWords(row: Pick<BabyRecord, "kind" | "data">, waiting: readonly Pick<LocalFile, "mime_type">[] = []) {
  if (!holdsPhotos(row)) return "";
  const { photos, files, videos, attachments } = attachmentTally(row, waiting),
    unread = (row.data.attachment_ids ?? []).filter((id) => !knownTypes.has(id)).length, more = videos ? unread : 0;
  return [counted(photos + attachments - more, "photo"), counted(videos, "video"), counted(files - videos, "paper"), more ? `${more} more` : ""].filter(Boolean).join(" · ");
}
/**
 * What the doctor summary says in place of what's attached. No image ever goes on the page. "Photos" only when every one
 * is known to be an image, by the same rule as the counts; a concern's saved items could be a PDF, so they're attachments.
 */
export function inAppWords(row: Pick<BabyRecord, "kind" | "data">, waiting: readonly Pick<LocalFile, "mime_type">[] = []) {
  const { photos, files, attachments } = attachmentTally(row, waiting);
  if (!photos && !files && !attachments) return "";
  return files || attachments ? "Attachments in the app." : "Photos in the app.";
}
