import type { BabyRecord, Bootstrap, Child, DeviceState, LocalFile, TodayPhoto } from "./models";
import { canChangeBaby } from "./spaces";
import { sharedToday, todayIds } from "./child-today";

export { sharedToday };
import { isPaper, sourceWords, type GalleryItem } from "./gallery";
import { isLaborRecord, isLaborRecordId, laborAttachmentIds } from "./labor-media";
import { friendlyDate } from "./care-format";
import { recordDay } from "./tracker";
import { noTitle } from "./journal-title";
import { knownNotPhoto } from "./concerns";
import { mutationRecordIds } from "./mutation-chain";
import { inheritedFiles, pendingRecords } from "./outbox";
import { laborPhotoDetail, notSharedDetail } from "./api";

/** As many as an API before that keeps: for each baby when Today is shared (`shared_today`), across every baby before that. */
export const legacyTodayPhotos = 12;
/** How many this API keeps: more only on a shared Today, from an API that sends a baby's list past its first 12. */
export const todayLimit = (bootstrap?: Partial<Pick<Bootstrap, "children" | "shared_today">> | null) =>
  sharedToday(bootstrap) && (bootstrap!.children ?? []).some((child) => child.today_more !== undefined) ? Infinity : legacyTodayPhotos;
/** What she's told when Today is full, wherever she tries to add one. */
export const todayFull = "Today is full. Take one off in Photos for Today first.";
/** What she's told when she picks a photo the other parent can't see (the API's `NOT_SHARED`), before anything is sent. */
export const notShared = `${notSharedDetail}.`;
export const laborPhoto = `${laborPhotoDetail}.`;
export function todayRefusal(message: string) {
  if (message === laborPhoto || message === laborPhotoDetail) return laborPhoto;
  return message === notShared || message === notSharedDetail ? notShared : todayFull;
}
/** What a caregiver is told if she reaches a way onto Today: with Today shared, it's the parents' (the API's 403). */
export const onlyParent = "Only a parent can change Today’s photos.";

type Chosen = Pick<Bootstrap, "profile"> & Partial<Pick<Bootstrap, "children" | "shared_today">>;
/**
 * Every photo on Today, so it's known the moment Today draws: each baby's shared list from the babies this phone has,
 * or, from an API before shared Today, her own list in her profile.
 */
export const chosenPhotos = (bootstrap?: Chosen | null): TodayPhoto[] => sharedToday(bootstrap)
  ? (bootstrap!.children ?? []).flatMap((child) => todayIds(child).map((id) => ({ id, child: child.id })))
  : bootstrap?.profile?.today_photos ?? [];
/** The ids she chose for one baby, in her order. */
export const chosenFor = (bootstrap: Chosen | null | undefined, childId: string) =>
  chosenPhotos(bootstrap).filter((one) => one.child === childId).map((one) => one.id);

/**
 * What a gallery item may be on the strip: a photo, never a paper (a visit's, the birth record's, or any file), and never
 * a diaper's, a bottle's (#1242) or a health concern's, which stay in Photos & papers. A bottle's photo stays off even
 * where another entry also holds it (`onFeed`); the API refuses it too.
 */
export const canShow = (item: Pick<GalleryItem, "id" | "source"> & Partial<Pick<GalleryItem, "record" | "onFeed">>) =>
  !item.onFeed && item.source !== "diaper" && item.source !== "feed" && item.source !== "concern" && !isPaper(item) && !knownNotPhoto(item.id) && !item.record?.data.private_recovery && !isLaborRecord(item.record);

type Shared = Partial<Pick<Bootstrap, "children" | "shared_today" | "spaces">>;
/**
 * Whether she can change this baby's Today: with Today shared, only a parent of the baby (a caregiver never gets its
 * list, and the API turns her away). Before shared Today each person had her own, so anyone could.
 */
export const canChangeToday = (bootstrap: Shared | null | undefined, child: Pick<Child, "space_id"> | null | undefined) =>
  !sharedToday(bootstrap) || (!!child && canChangeBaby(bootstrap, child));
/**
 * Whether photos on an entry kept in `space` can go on this baby's Today: with Today shared, only for a parent of the
 * baby, and only those its other parent can see too, from an entry in the baby's own space, so one kept Just me can't go
 * on a family baby's. Before shared Today, any she can see. The API decides it again.
 */
export function sharesToday(bootstrap: Shared | null | undefined, childId: string, space?: string | null) {
  const child = bootstrap?.children?.find((one) => one.id === childId);
  return !sharedToday(bootstrap) || (canChangeToday(bootstrap, child) && (!child?.space_id || !space || space === child.space_id));
}
export const canGoOnToday = (bootstrap: Shared | null | undefined, childId: string,
  item: Pick<GalleryItem, "record">) => sharesToday(bootstrap, childId, item.record.space_id);
/**
 * `bootstrap` holding `list` as Today's photos, where it keeps them: on each baby when shared, in her profile before. On
 * this phone the whole list stays in `today_photos`, so `today_more` (still there, to say what the API keeps) is empty.
 */
export const holding = (bootstrap: Bootstrap, list: readonly TodayPhoto[]): Bootstrap => sharedToday(bootstrap)
  ? { ...bootstrap, children: bootstrap.children.map((child) => child.today_photos === undefined ? child
    : { ...child, today_photos: list.filter((one) => one.child === child.id).map((one) => one.id), ...child.today_more === undefined ? {} : { today_more: [] } }) }
  : { ...bootstrap, profile: { ...bootstrap.profile, today_photos: [...list] } };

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
 * The whole list to save after she picks for one baby: the other babies' choices stay, this one's become `ids`. None is
 * cut to fit: one past the limit is refused whole by the API, and she's told Today is full.
 */
export const withChosen = (bootstrap: Chosen | null | undefined, childId: string, ids: readonly string[]) =>
  listWith(chosenPhotos(bootstrap), childId, ids);
/**
 * `list` with one baby's choices replaced by `ids`, in her order. Nothing is cut, this baby's or another's: a cut list is
 * saved as photos taken off, so a choice past what fits is checked before (`roomOnToday`) and refused by the API.
 */
export const listWith = (list: readonly TodayPhoto[], childId: string, ids: readonly string[]): TodayPhoto[] =>
  [...list.filter((one) => one.child !== childId), ...[...new Set(ids)].map((id) => ({ id, child: childId }))];

/**
 * An entry she asked to show on Today before its photos had uploaded (DeviceState.todayPending). Its save is still in
 * the outbox, so its photos are only on this phone: they show from there, and join her choices once the save has gone.
 */
export type PendingToday = NonNullable<DeviceState["todayPending"]>[number];
type Queue = Partial<Pick<DeviceState, "bootstrap">> & Pick<DeviceState, "outbox" | "records" | "todayPending" | "fileUploads">;
/**
 * Where one stands. `waiting`: its changes are still queued, with the photos this phone holds (none if its save failed
 * or a delete is queued, which counts as deleted). `landed`: nothing is queued for it any more, with the ids it holds as
 * this phone has it, none if it's gone. `drop`: it left her family or the API said it's gone, so it never will land.
 */
export function pendingStatus(state: Queue, pending: PendingToday):
  { waiting: LocalFile[] } | { landed: string[] } | "drop" {
  if (isLaborRecordId(state, pending.record)) return "drop";
  const queued = state.outbox.filter((m) => mutationRecordIds(m).includes(pending.record));
  if (queued.some((m) => !!m.left_space || (m.type === "save" && m.gone))) return "drop";
  if (queued.length) {
    // A later save waits behind a refused one, so any refused save means it isn't on its way.
    const saves = queued.filter((m) => m.type === "save"), stuck = !saves.length || saves.some((m) => ("error" in m && !!m.error) || ("conflict" in m && !!m.conflict));
    const hidden = laborAttachmentIds(pendingRecords(state as DeviceState), state.outbox);
    return {
      waiting: stuck || queued.some((m) => m.type === "delete")
        ? []
        : inheritedFiles(state, pending.record).filter(
          (file) => file.mime_type.startsWith("image/") && !hidden.has(file.id) && !(file.uploaded_id && hidden.has(file.uploaded_id)),
        ),
    };
  }
  const row = pendingRecords(state as DeviceState).find((one) => one.id === pending.record);
  if (row?.data.private_recovery || isLaborRecord(row)) return "drop";
  const hidden = laborAttachmentIds(pendingRecords(state as DeviceState), state.outbox);
  // A confirmed photo missing from a later shared list was taken off.
  // Keep surviving confirmations in place as anchors for unfinished parts.
  const current = pending.confirmed?.length ? chosenFor(state.bootstrap, pending.child) : undefined;
  return { landed: (row?.data.attachment_ids ?? []).filter((id) => !knownNotPhoto(id) && !hidden.has(id)
    && (!pending.confirmed?.includes(id) || current?.includes(id))) };
}
/** The server prepends each addition. Decide a whole pick at once, including
 * when Save in the chooser races the last upload. */
export function pendingGroups(state: Queue) {
  const pending = (state.todayPending ?? []).map(one => ({ one, now: pendingStatus(state, one) }));
  // A quota pause can last a day. Let the finished photos appear while the rest wait for retry.
  const paused = new Set(state.outbox.flatMap(m => m.type === "save" && m.attempts && m.hold_until ? [m.record.id] : []));
  const waiting = new Set(pending.flatMap(({ one, now }) =>
    one.batch && now !== "drop" && "waiting" in now && now.waiting.length && !paused.has(one.record) ? [one.batch] : []));
  const deferred = new Set<string>();
  const ready = pending.filter(({ one, now }) => {
    if (!one.batch || !waiting.has(one.batch)) return true;
    if (now !== "drop" && "landed" in now) for (const id of now.landed) deferred.add(id);
    return false;
  });
  // A leading pick sends its tail first. After an interruption the first
  // surviving photo from that tail is the insertion point for this pick only.
  const tails = new Map<string, string>(), visible = new Map<string, Set<string>>();
  for (const { one, now } of ready) {
    if (!one.batch || one.after || one.before || now === "drop" || !("landed" in now)) continue;
    const key = JSON.stringify([one.child, one.batch]);
    if (tails.has(key)) continue;
    // A bootstrap can confirm the tail even if its reply was lost.
    const chosen = visible.get(one.child) ?? new Set(chosenFor(state.bootstrap, one.child));
    visible.set(one.child, chosen);
    const first = now.landed.find(id => chosen.has(id));
    if (first) tails.set(key, first);
  }
  for (const part of ready) {
    const { one } = part;
    if (!one.batch || one.after || one.before) continue;
    const before = tails.get(JSON.stringify([one.child, one.batch]));
    if (before) part.one = { ...one, before };
  }
  return { ready, deferred };
}
/** Whether an entry waiting to go on Today can: its entry is in the baby's own space, as this phone has it now, and not a labor entry. */
export const pendingShares = (state: DeviceState, pending: PendingToday) => {
  const row = pendingRecords(state).find((one) => one.id === pending.record);
  return !row?.data.private_recovery && !isLaborRecord(row) && sharesToday(state.bootstrap, pending.child, row?.space_id);
};
/** The caption on a photo on its way: with several, how far the uploads have got, so a long wait shows it's moving. */
export function uploadingCaption(waiting: readonly Pick<LocalFile, "uploaded_id">[]) {
  if (waiting.length < 2) return "New photo, uploading";
  return `Uploading ${Math.min(waiting.filter((file) => file.uploaded_id).length + 1, waiting.length)} of ${waiting.length}`;
}
/** Photos still on their way to Today, for one baby or for all of them. */
export const waitingFor = (state: Queue, childId?: string) => (state.todayPending ?? [])
  .filter((one) => !childId || one.child === childId).flatMap((one) => { const now = pendingStatus(state, one); return now !== "drop" && "waiting" in now ? now.waiting : []; });
/** Landed photos not yet in her list, for one baby or all of them: the next settle adds them, so they already take their room. */
const landedFor = (state: Queue & Pick<DeviceState, "bootstrap">, childId?: string) => [...new Set((state.todayPending ?? [])
  .filter((one) => !childId || one.child === childId).flatMap((one) => {
    const now = pendingStatus(state, one);
    // Not one the next settle lets go, nor one already in that baby's list.
    if (now === "drop" || !("landed" in now) || !pendingShares(state as DeviceState, one)) return [];
    const chosen = chosenFor(state.bootstrap, one.child);
    return now.landed.filter((id) => !chosen.includes(id));
  }))];
/**
 * How many more fit on this baby's Today, counting those on their way and those landed but not yet in the list. Before
 * shared Today the limit was across every baby, so it still is there.
 */
export function roomOnToday(state: Queue & Pick<DeviceState, "bootstrap">, childId: string) {
  const baby = sharedToday(state.bootstrap) ? childId : undefined,
    hidden = laborAttachmentIds(pendingRecords(state as DeviceState), state.outbox);
  return Math.max(0, todayLimit(state.bootstrap) - chosenPhotos(state.bootstrap).filter((one) => (!baby || one.child === baby) && !hidden.has(one.id)).length
    - waitingFor(state, baby).length - landedFor(state, baby).length);
}

/**
 * Her list once some that were on their way have landed: newest first, ahead of what she'd chosen for that baby. Only as
 * many as there's room for, so nothing she already chose is pushed off.
 */
export function withLanded(from: readonly TodayPhoto[], landed: readonly { child: string; ids: readonly string[] }[], perBaby = false, limit = legacyTodayPhotos) {
  let list = [...from];
  for (const { child, ids } of landed) {
    const had = list.filter((one) => one.child === child).map((one) => one.id), room = limit - (perBaby ? had : list).length,
      fresh = ids.filter((id) => !had.includes(id)).slice(0, Math.max(0, room));
    list = listWith(list, child, [...fresh, ...had]);
  }
  return list;
}
