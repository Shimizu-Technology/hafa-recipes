import * as Crypto from "expo-crypto";
import type { useBaby } from "@/lib/context";
import type { Bootstrap } from "./models";
import { isPaper, type GalleryItem } from "./gallery";
import { familySpaces } from "./spaces";
import { addMutation, inheritedFiles, pendingRecords } from "./outbox";

type Account = ReturnType<typeof useBaby>;

/**
 * Whether she may take a photo off its entry from the album. Papers stay with their visit or the birth record, and an
 * entry this phone only holds part of is left alone. A caregiver takes off only their own photos on a milestone, which is
 * all the API lets them change (#988, #994); every other photo a caregiver sees is a parent's.
 */
export function canRemove(item: GalleryItem, bootstrap: Pick<Bootstrap, "spaces"> | undefined, own: ReadonlySet<string>) {
  if (isPaper(item) || item.record.cache_partial) return false;
  const space = familySpaces(bootstrap).find((one) => one.id === item.record.space_id);
  return space?.role !== "caregiver" || (item.record.kind === "milestone" && own.has(item.id));
}

/**
 * Takes photos off their entries: one save per entry, all or none, held on this phone for `hold` ms so Undo can take them
 * back before anything reaches the API. The entry itself always stays, even with no photos or words left. Built in the
 * write from the newest copy, with files still uploading kept on it. The ids of the saves, or null if none could be made.
 */
export async function removePhotos(b: Pick<Account, "commit" | "sync">, items: readonly GalleryItem[], hold: number) {
  const gone = new Map<string, string[]>();
  for (const item of items) gone.set(item.record.id, [...gone.get(item.record.id) ?? [], item.id]);
  const ids = [...gone.keys()].map(() => Crypto.randomUUID());
  let queued = false;
  await b.commit((state) => {
    const hold_until = new Date(Date.now() + hold).toISOString(), rows = pendingRecords(state);
    let next = state;
    for (const [at, [record, off]] of [...gone].entries()) {
      const row = rows.find((one) => one.id === record);
      if (!row) return state;
      next = addMutation(next, { id: ids[at], generation: state.bootstrap!.generation, type: "save", hold_until, files: inheritedFiles(state, record),
        record: { ...row, data: { ...row.data, attachment_ids: (row.data.attachment_ids ?? []).filter((id) => !off.includes(id)) } } });
    }
    // A write this phone may not make is refused one by one; then none of them goes.
    queued = ids.every((id) => next.outbox.some((m) => m.id === id));
    return queued ? next : state;
  });
  if (!queued) return null;
  void b.sync();
  return ids;
}
