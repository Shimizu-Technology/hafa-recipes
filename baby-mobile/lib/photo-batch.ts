import type { EditorDraft } from "./models";
import { photoLimit } from "./entry-shape";
import { recordDay } from "./tracker";

/**
 * As many photos as Add's Photo takes in one go. The picker's own limit is lower on Android (the system's, often 100), and
 * iOS has none, so this keeps the phone's storage and her wait bounded. Saved, they're entries of `photoLimit` each.
 */
export const photoBatchLimit = 100;
/** Made ready this many at a time, then kept on the draft, so leaving or a closed app loses at most these. */
export const preparedTogether = 5;
/** Space left on the phone below which no more photos are made ready: the rest of the app needs room too. */
export const spareBytes = 200 * 1024 * 1024;

/**
 * Her photos in the order she picked them, in entries of `size` or fewer. Photos already saved on the draft count
 * toward the first entry, which keeps them.
 */
export function photoBatches<T>(files: readonly T[], saved = 0, size = photoLimit): T[][] {
  const batches: T[][] = [];
  let at = 0, room = Math.max(0, size - saved);
  while (at < files.length) {
    batches.push(files.slice(at, at + room));
    at += room;
    room = size;
  }
  return batches.filter((batch, index) => batch.length || index === 0);
}

/**
 * A Photo with more than one entry's worth, as the entries Save sends, in order. The first is the draft itself, with its
 * id and anything already saved on it; each after it is a new moment with its own id, the same words and settings, and
 * the next of her photos. They're a millisecond apart, newest first, so the album and Journal show them in the order she
 * picked, on the day she chose.
 */
export function splitPhotoDraft(draft: EditorDraft, ids: readonly string[], timeZone?: string | null): EditorDraft[] {
  const saved = (draft.data.attachment_ids ?? []).length, batches = photoBatches(draft.files, saved);
  if (batches.length < 2) return [draft];
  if (ids.length < batches.length - 1) throw Error("photoBatches: not enough ids");
  const base = new Date(draft.occurred_at).getTime(), day = recordDay(draft.occurred_at, timeZone),
    earlier = batches.every((_, index) => recordDay(new Date(base - index).toISOString(), timeZone) === day),
    at = (index: number) => new Date(earlier ? base - index : base + batches.length - 1 - index).toISOString();
  return batches.map((files, index) => {
    if (!index) return { ...draft, files, occurred_at: at(0) };
    const { attachment_ids: _, ...data } = draft.data;
    return { ...draft, id: ids[index - 1], files, data, occurred_at: at(index), base: undefined, revision: undefined };
  });
}

/** How many more photos a pick of `picked` can make ready, with `free` bytes left on the phone (null: unknown). */
export const roomOnPhone = (free: number | null, perPhoto = 3 * 1024 * 1024) =>
  free == null ? Infinity : Math.max(0, Math.floor((free - spareBytes) / perPhoto));
