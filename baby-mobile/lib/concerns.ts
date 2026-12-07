import type { BabyRecord, DeviceState, LocalFile } from "./models";

/**
 * A health concern is a journal entry marked `concern` (#977): what she noticed about the baby, with photos for the doctor.
 * It reuses the journal's photos and privacy, starts shared with the family, and is listed on its own in the doctor summary.
 */
export const concernLabel = "Health concern";
export const isConcern = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "journal" && row.data.concern === true;
/** The entries a parent adds photos to for the doctor. Other rows say nothing about their files. */
export const holdsPhotos = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "diaper" || isConcern(row);

type Held = Pick<LocalFile, "id" | "mime_type" | "uploaded_id">;
/** This phone's copies of files queued for a record and not yet on the row it has, so one waiting to upload still counts. */
export function waitingFiles(state: Pick<DeviceState, "outbox" | "fileUploads"> | undefined, row: Pick<BabyRecord, "id" | "data">): Held[] {
  if (!state?.outbox) return [];
  const saved = new Set(row.data.attachment_ids ?? []),
    files = state.outbox.flatMap((m) => (m.type === "save" && m.record.id === row.id ? m.files : []));
  return [...new Map(files.map((file) => [file.id, file])).values()]
    .filter((file) => { const id = file.uploaded_id ?? state.fileUploads?.[file.id]; return !id || !saved.has(id); });
}

/**
 * What an entry holds, by type where that's known. A diaper takes photos only (Edit offers no files for one). A concern's
 * saved items can be either, and only their metadata says which, so they're counted as attachments; its waiting copies are known.
 */
export function attachmentTally(row: Pick<BabyRecord, "kind" | "data">, waiting: readonly Pick<LocalFile, "mime_type">[] = []) {
  const saved = row.data.attachment_ids?.length ?? 0, localPhotos = waiting.filter((file) => file.mime_type.startsWith("image/")).length,
    localFiles = waiting.length - localPhotos;
  return row.kind === "diaper" ? { photos: saved + localPhotos, files: localFiles, attachments: 0 } : { photos: localPhotos, files: localFiles, attachments: saved };
}
/** How many photos or files an entry holds, saved and waiting. */
export const photoCount = (row: Pick<BabyRecord, "kind" | "data">, waiting: readonly Pick<LocalFile, "mime_type">[] = []) => {
  const { photos, files, attachments } = attachmentTally(row, waiting);
  return photos + files + attachments;
};
const counted = (count: number, one: string) => (count ? `${count} ${one}${count === 1 ? "" : "s"}` : "");
/** A diaper or concern row's quiet mark: "1 photo", "1 file", "2 photos · 1 file", or nothing. Other rows stay as they were. */
export function photoWords(row: Pick<BabyRecord, "kind" | "data">, waiting: readonly Pick<LocalFile, "mime_type">[] = []) {
  if (!holdsPhotos(row)) return "";
  const { photos, files, attachments } = attachmentTally(row, waiting);
  return [counted(photos, "photo"), counted(files, "file"), counted(attachments, "attachment")].filter(Boolean).join(" · ");
}
/** What the doctor summary says in place of a photo. No image ever goes on the page. */
export const photosInApp = "Photos in the app.";
