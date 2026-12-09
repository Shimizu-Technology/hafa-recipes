import type { Bootstrap, DeviceState, LocalFile, TodayPhoto } from "./models";
import { isPaper, type GalleryItem } from "./gallery";
import { knownNotPhoto } from "./concerns";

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

/**
 * The whole list to save after she picks for one baby: the other babies' choices stay, this one's become `ids`. Nothing
 * past the limit is kept.
 */
export const withChosen = (bootstrap: Pick<Bootstrap, "profile"> | null | undefined, childId: string, ids: readonly string[]) =>
  replaced(chosenPhotos(bootstrap), childId, ids);
const replaced = (list: readonly TodayPhoto[], childId: string, ids: readonly string[]): TodayPhoto[] =>
  [...list.filter((one) => one.child !== childId), ...[...new Set(ids)].map((id) => ({ id, child: childId }))].slice(0, maxTodayPhotos);

/**
 * An entry she asked to show on Today before its photos had uploaded (DeviceState.todayPending). Its save is still in
 * the outbox, so its photos are only on this phone: they show from there, and join her choices once the save has gone.
 */
export type PendingToday = NonNullable<DeviceState["todayPending"]>[number];
type Queue = Pick<DeviceState, "outbox" | "records" | "todayPending">;

/** Its photos still waiting on this phone, or undefined once its save has gone. */
export function waitingPhotos(state: Pick<DeviceState, "outbox">, pending: PendingToday): LocalFile[] | undefined {
  const saves = state.outbox.filter((m) => m.type === "save" && m.record.id === pending.record);
  return saves.length ? saves.flatMap((m) => ("files" in m ? m.files : [])).filter((file) => file.mime_type.startsWith("image/")) : undefined;
}
/** Once its save has gone, the ids it holds that can be on Today; none if the entry's gone. Undefined while it waits. */
export function landedIds(state: Queue, pending: PendingToday) {
  if (waitingPhotos(state, pending)) return undefined;
  const row = state.records.find((one) => one.id === pending.record);
  return (row?.data.attachment_ids ?? []).filter((id) => !knownNotPhoto(id));
}
/** Photos still on their way to Today, for one baby or for all of them. */
export const waitingFor = (state: Queue, childId?: string) => (state.todayPending ?? [])
  .filter((one) => !childId || one.child === childId).flatMap((one) => waitingPhotos(state, one) ?? []);
/** How many more fit on Today, across every baby, counting those on their way. */
export const roomOnToday = (state: Queue & Pick<DeviceState, "bootstrap">) =>
  Math.max(0, maxTodayPhotos - chosenPhotos(state.bootstrap).length - waitingFor(state).length);

/**
 * Her list once some that were on their way have landed: newest first, ahead of what she'd chosen for that baby. Only as
 * many as there's room for, so nothing she already chose is pushed off.
 */
export function withLanded(bootstrap: Pick<Bootstrap, "profile"> | null | undefined, landed: readonly { child: string; ids: readonly string[] }[]) {
  let list = chosenPhotos(bootstrap);
  for (const { child, ids } of landed) {
    const had = list.filter((one) => one.child === child).map((one) => one.id), room = maxTodayPhotos - list.length,
      fresh = ids.filter((id) => !had.includes(id)).slice(0, Math.max(0, room));
    list = replaced(list, child, [...fresh, ...had]);
  }
  return list;
}
