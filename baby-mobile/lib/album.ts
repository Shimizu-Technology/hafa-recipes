import * as Crypto from "expo-crypto";
import type { useBaby } from "@/lib/context";
import type { BabyRecord, BabySpace, Bootstrap, DeviceState, Mutation } from "./models";
import { isPaper, sourceOf, type GalleryItem } from "./gallery";
import { isConcern, knownPhoto } from "./concerns";
import { noTitle } from "./journal-title";
import { familySpaces } from "./spaces";
import { ownUploads } from "./family-access";
import { mutationRecordIds } from "./mutation-chain";
import { addMutation, heldAsBefore, heldUntil, inheritedFiles, pendingRecords } from "./outbox";

type Account = ReturnType<typeof useBaby>;

/**
 * Whether she may take a photo off its entry from the album. Only a file this phone has read as an image: a paper, or a
 * file whose type isn't known yet (offline, or before its thumbnail loads), is never taken off, since a PDF on a journal
 * entry or a concern would look like a photo until then. Papers stay with their visit or the birth record, and an entry
 * this phone only holds part of is left alone. A caregiver takes off only their own photos on a milestone, which is all
 * the API lets them change (#988, #994); every other photo a caregiver sees is a parent's.
 */
export function canRemove(item: Pick<GalleryItem, "id" | "source"> & { record: Pick<BabyRecord, "kind" | "space_id" | "cache_partial"> },
  bootstrap: Pick<Bootstrap, "spaces"> | undefined, own: ReadonlySet<string>) {
  if (isPaper(item) || !knownPhoto(item.id) || item.record.cache_partial) return false;
  const space = familySpaces(bootstrap).find((one) => one.id === item.record.space_id);
  return space?.role !== "caregiver" || (item.record.kind === "milestone" && own.has(item.id));
}

/**
 * Whether "Delete moment too" may be offered for an entry: a parent's choice, never a caregiver's (they keep only what
 * #1038 gave them). The entry must be whole on this phone, and everything on it a file this phone has read as an image,
 * so a paper, or a file whose type isn't known yet, never goes with it.
 */
export function canDeleteEntry(record: Pick<BabyRecord, "kind" | "space_id" | "cache_partial" | "data">, bootstrap: Pick<Bootstrap, "spaces"> | undefined) {
  const ids = record.data.attachment_ids ?? [];
  if (record.cache_partial || record.kind === "event" || !ids.length || !ids.every((id) => knownPhoto(id))) return false;
  return familySpaces(bootstrap).find((one) => one.id === record.space_id)?.role !== "caregiver";
}

/** A title she gave it, or anything she wrote. An untitled journal entry stores `noTitle`, which isn't hers. */
const hasWords = (record: Pick<BabyRecord, "kind" | "title" | "body">) => {
  const title = record.title?.trim();
  return !!record.body?.trim() || (!!title && !(record.kind === "journal" && title === noTitle));
};

/**
 * What "Delete moment too" would delete for these photos: their entries, as she sees them now, whether any holds photos
 * she didn't pick (they'd go too), and whether every entry would be left with nothing once they're off: no words, no
 * other photos, and nothing else it logs, as a milestone, a diaper or a health concern does. Null when any entry can't
 * be deleted here (`canDeleteEntry`), and then only the photos can go.
 */
export function momentDeletion(items: readonly GalleryItem[], bootstrap: Pick<Bootstrap, "spaces"> | undefined) {
  const picked = new Set(items.map((item) => item.id)), records = [...new Map(items.map((item) => [item.record.id, item.record])).values()];
  if (!records.length || !records.every((record) => canDeleteEntry(record, bootstrap))) return null;
  const others = (record: BabyRecord) => (record.data.attachment_ids ?? []).filter((id) => !picked.has(id)).length;
  return { records, others: records.some((record) => others(record) > 0),
    empty: records.every((record) => !others(record) && !hasWords(record) && record.kind === "journal" && !isConcern(record)) };
}

/**
 * The entries to delete as this phone holds them now, if each is still one she may delete and still holds exactly the
 * files she was told about; otherwise null, and nothing is deleted.
 */
export function entriesToDelete(state: DeviceState, shown: readonly BabyRecord[]) {
  const rows = pendingRecords(state), same = (a: readonly string[] = [], b: readonly string[] = []) => a.length === b.length && a.every((id) => b.includes(id)),
    now = shown.map((one) => rows.find((row) => row.id === one.id));
  return now.every((row, at) => !!row && canDeleteEntry(row, state.bootstrap) && same(row.data.attachment_ids, shown[at].data.attachment_ids)) ? now as BabyRecord[] : null;
}

/** A held removal of photos, waiting on this phone while its Undo shows. */
const heldRemoval = (m: Mutation, recordId?: string): m is Extract<Mutation, { type: "save" }> =>
  m.type === "save" && !!m.photo_removal && (!recordId || m.record.id === recordId) && !m.sent && !m.attempts && !m.conflict && !m.error && !!heldUntil(m);

/**
 * Takes photos off their entries: one save per entry, all or none, held on this phone for `hold` ms so Undo can take them
 * back before anything reaches the API. The entry itself always stays, even with no photos or words left.
 *
 * Built in the write from the newest copy, with files still uploading kept on it, and checked again there: each entry
 * whole (not `cache_partial`), each photo still one she may remove (`canRemove`), and her place in its family as it was
 * when she tapped (`before`, `heldAsBefore`). An entry this phone doesn't hold whole is read first, and used only if
 * nothing is queued for it here. Any check failing removes none. The ids of the saves, or null.
 */
export async function removePhotos(b: Pick<Account, "commit" | "sync" | "api"> & { latest: () => DeviceState }, items: readonly GalleryItem[], hold: number,
  before: readonly BabySpace[] | undefined) {
  const gone = new Map<string, string[]>();
  for (const item of items) gone.set(item.record.id, [...gone.get(item.record.id) ?? [], item.id]);
  const now = b.latest(), queued = (state: DeviceState, id: string) => state.outbox.some((m) => mutationRecordIds(m).includes(id)),
    read = new Map<string, BabyRecord | null>();
  for (const id of gone.keys()) {
    const here = pendingRecords(now).find((row) => row.id === id);
    if ((!here || here.cache_partial) && !queued(now, id)) read.set(id, await b.api.record(id).catch(() => null as never));
  }
  const ids = [...gone.keys()].map(() => Crypto.randomUUID());
  let queuedAll = false;
  await b.commit((state) => {
    const hold_until = new Date(Date.now() + hold).toISOString(), rows = pendingRecords(state), own = ownUploads(state);
    let next = state;
    for (const [at, [record, off]] of [...gone].entries()) {
      const here = rows.find((one) => one.id === record), fetched = read.get(record),
        row = here && !here.cache_partial ? here : fetched && !queued(state, record) ? fetched : undefined, source = row && sourceOf(row);
      if (!row || row.cache_partial || !source || !heldAsBefore(state, row, before)
        || off.some((id) => !(row.data.attachment_ids ?? []).includes(id) || !canRemove({ id, source, record: row }, state.bootstrap, own))) return state;
      next = addMutation(next, { id: ids[at], generation: state.bootstrap!.generation, type: "save", hold_until, photo_removal: off, files: inheritedFiles(state, record),
        record: { ...row, data: { ...row.data, attachment_ids: (row.data.attachment_ids ?? []).filter((id) => !off.includes(id)) } } });
    }
    // A write this phone may not make is refused one by one; then none of them goes.
    queuedAll = ids.every((id) => next.outbox.some((m) => m.id === id));
    return queuedAll ? next : state;
  });
  if (!queuedAll) return null;
  void b.sync();
  return ids;
}

/**
 * Undo: the removals come out of the queue, all or none, while none has begun to send. A save queued on the same entry
 * since (another removal, say) was built on the copy without them, so their photos go back into it too.
 * False when it's too late, and then nothing changes.
 */
export async function undoRemoval(b: Pick<Account, "commit">, ids: readonly string[]) {
  let taken = false;
  await b.commit((state) => {
    const removals = ids.map((id) => state.outbox.find((m) => m.id === id));
    taken = removals.every((m) => !!m && heldRemoval(m));
    if (!taken) return state;
    let outbox = state.outbox;
    for (const removal of removals as Extract<Mutation, { type: "save" }>[]) {
      const at = outbox.findIndex((m) => m.id === removal.id), back = removal.photo_removal!;
      outbox = outbox.filter((m) => m.id !== removal.id).map((m, index) => {
        if (index < at || m.type !== "save" || m.record.id !== removal.record.id) return m;
        const kept = m.record.data.attachment_ids ?? [];
        return { ...m, record: { ...m.record, data: { ...m.record.data, attachment_ids: [...kept, ...back.filter((id) => !kept.includes(id))] } } };
      });
    }
    return { ...state, outbox };
  });
  return taken;
}

/**
 * Edit opened on an entry with photos taken off it here: the removal goes now, and its Undo with it, so what she edits is
 * built on what the API will have, never on a copy an Undo could still change. True if one was held.
 */
export async function releaseRemoval(b: Pick<Account, "commit" | "sync"> & { latest?: () => DeviceState; state: DeviceState }, recordId: string) {
  if (!(b.latest?.() ?? b.state).outbox.some((m) => heldRemoval(m, recordId))) return false;
  await b.commit((state) => ({ ...state, outbox: state.outbox.map((m) => (heldRemoval(m, recordId) ? { ...m, hold_until: new Date().toISOString() } : m)) }));
  void b.sync();
  return true;
}
