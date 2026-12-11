import type { BabyRecord, Bootstrap, DeviceState, LocalFile, TodayPhoto } from "./models";
import { isPaper, sourceWords, type GalleryItem } from "./gallery";
import { friendlyDate } from "./care-format";
import { recordDay } from "./tracker";
import { noTitle } from "./journal-title";
import { knownNotPhoto } from "./concerns";
import { mutationRecordIds } from "./mutation-chain";
import { inheritedFiles, pendingRecords } from "./outbox";

/** As many as the API keeps, across every baby. */
export const maxTodayPhotos = 12;
/** What she's told when Today is full, wherever she tries to add one. */
export const todayFull = `Today shows up to ${maxTodayPhotos} photos. Take one off in Photos for Today first.`;

/** Every photo she chose for Today, from her own profile, so it's known the moment Today draws. */
export const chosenPhotos = (bootstrap?: Pick<Bootstrap, "profile"> | null): TodayPhoto[] => bootstrap?.profile?.today_photos ?? [];
/** The ids she chose for one baby, in her order. */
export const chosenFor = (bootstrap: Pick<Bootstrap, "profile"> | null | undefined, childId: string) =>
  chosenPhotos(bootstrap).filter((one) => one.child === childId).map((one) => one.id);

/**
 * What a gallery item may be on the strip: a photo, never a paper (a visit's, the birth record's, or any file), and never
 * a diaper's or a health concern's, which stay in Photos & papers.
 */
export const canShow = (item: Pick<GalleryItem, "id" | "source">) =>
  item.source !== "diaper" && item.source !== "concern" && !isPaper(item) && !knownNotPhoto(item.id);

/**
 * Her chosen ids that are still hers to see, in her order. One deleted, taken back from caregivers or not a photo is
 * skipped quietly: only `items` (from `galleryItems`, which applies each entry's access) can put an id on the strip.
 */
export function stripItems(items: readonly GalleryItem[], chosen: readonly string[]) {
  const byId = new Map(items.filter(canShow).map((item) => [item.id, item]));
  return chosen.flatMap((id) => byId.get(id) ?? []);
}

/** An entry's own title, if it has one: a journal entry with none stores `noTitle`, which says nothing on a photo. */
const titleOf = (record: Pick<BabyRecord, "kind" | "title">) => { const title = record.title?.trim(); return title && !(record.kind === "journal" && title === noTitle) ? title : ""; };
/** A photo's caption on its card: its entry's title, or the day it's from. */
export const captionFor = (record: Pick<BabyRecord, "kind" | "title" | "occurred_at">, timeZone?: string | null) =>
  titleOf(record) || friendlyDate(recordDay(record.occurred_at, timeZone));
/** The line under a photo on Today: its entry's title, or the first line of its words, or nothing. */
export const momentLine = (record: Pick<BabyRecord, "kind" | "title" | "body">) =>
  titleOf(record) || ((record.body ?? "").split("\n").map((line) => line.trim()).find(Boolean) ?? "");
/** The viewer's quieter line: where it's from, and the day when the caption is a title. */
export const detailFor = (item: GalleryItem, timeZone?: string | null) =>
  [sourceWords[item.source], titleOf(item.record) && friendlyDate(recordDay(item.record.occurred_at, timeZone))].filter(Boolean).join(" · ");

/**
 * The whole list to save after she picks for one baby: the other babies' choices stay, this one's become `ids`. Nothing
 * past the limit is kept.
 */
export const withChosen = (bootstrap: Pick<Bootstrap, "profile"> | null | undefined, childId: string, ids: readonly string[]) =>
  listWith(chosenPhotos(bootstrap), childId, ids);
/** `list` with one baby's choices replaced by `ids`. */
export const listWith = (list: readonly TodayPhoto[], childId: string, ids: readonly string[]): TodayPhoto[] =>
  [...list.filter((one) => one.child !== childId), ...[...new Set(ids)].map((id) => ({ id, child: childId }))].slice(0, maxTodayPhotos);

/**
 * An entry she asked to show on Today before its photos had uploaded (DeviceState.todayPending). Its save is still in
 * the outbox, so its photos are only on this phone: they show from there, and join her choices once the save has gone.
 */
export type PendingToday = NonNullable<DeviceState["todayPending"]>[number];
type Queue = Pick<DeviceState, "outbox" | "records" | "todayPending" | "fileUploads">;
/**
 * Where one stands. `waiting`: its changes are still queued, with the photos this phone holds (none if its save failed
 * or a delete is queued, which counts as deleted). `landed`: nothing is queued for it any more, with the ids it holds as
 * this phone has it, none if it's gone. `drop`: it left her family or the API said it's gone, so it never will land.
 */
export function pendingStatus(state: Queue, pending: PendingToday):
  { waiting: LocalFile[] } | { landed: string[] } | "drop" {
  const queued = state.outbox.filter((m) => mutationRecordIds(m).includes(pending.record));
  if (queued.some((m) => !!m.left_space || (m.type === "save" && m.gone))) return "drop";
  if (queued.length) {
    // A later save waits behind a refused one, so any refused save means it isn't on its way.
    const saves = queued.filter((m) => m.type === "save"), stuck = !saves.length || saves.some((m) => ("error" in m && !!m.error) || ("conflict" in m && !!m.conflict));
    return { waiting: stuck || queued.some((m) => m.type === "delete") ? [] : inheritedFiles(state, pending.record).filter((file) => file.mime_type.startsWith("image/")) };
  }
  const row = pendingRecords(state as DeviceState).find((one) => one.id === pending.record);
  return { landed: (row?.data.attachment_ids ?? []).filter((id) => !knownNotPhoto(id)) };
}
/** The caption on a photo on its way: with several, how far the uploads have got, so a long wait shows it's moving. */
export function uploadingCaption(waiting: readonly Pick<LocalFile, "uploaded_id">[]) {
  if (waiting.length < 2) return "New photo, uploading";
  return `Uploading ${Math.min(waiting.filter((file) => file.uploaded_id).length + 1, waiting.length)} of ${waiting.length}`;
}
/** Photos still on their way to Today, for one baby or for all of them. */
export const waitingFor = (state: Queue, childId?: string) => (state.todayPending ?? [])
  .filter((one) => !childId || one.child === childId).flatMap((one) => { const now = pendingStatus(state, one); return now !== "drop" && "waiting" in now ? now.waiting : []; });
/** Landed photos not yet in her list: the next settle adds them, so they already take their room. */
const landedFor = (state: Queue & Pick<DeviceState, "bootstrap">) => {
  const chosen = new Set(chosenPhotos(state.bootstrap).map((one) => one.id));
  return [...new Set((state.todayPending ?? []).flatMap((one) => { const now = pendingStatus(state, one); return now !== "drop" && "landed" in now ? now.landed : []; }))]
    .filter((id) => !chosen.has(id));
};
/** How many more fit on Today, across every baby, counting those on their way and those landed but not yet in her list. */
export const roomOnToday = (state: Queue & Pick<DeviceState, "bootstrap">) =>
  Math.max(0, maxTodayPhotos - chosenPhotos(state.bootstrap).length - waitingFor(state).length - landedFor(state).length);

/**
 * Her list once some that were on their way have landed: newest first, ahead of what she'd chosen for that baby. Only as
 * many as there's room for, so nothing she already chose is pushed off.
 */
export function withLanded(from: readonly TodayPhoto[], landed: readonly { child: string; ids: readonly string[] }[]) {
  let list = [...from];
  for (const { child, ids } of landed) {
    const had = list.filter((one) => one.child === child).map((one) => one.id), room = maxTodayPhotos - list.length,
      fresh = ids.filter((id) => !had.includes(id)).slice(0, Math.max(0, room));
    list = listWith(list, child, [...fresh, ...had]);
  }
  return list;
}
