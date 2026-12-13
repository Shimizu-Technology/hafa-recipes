import type { BabyRecord, Bootstrap, Kind } from "./models";
import { isConcern, knownNotPhoto } from "./concerns";
import { isLaborRecord, laborAttachmentIds } from "./labor-media";
import { isMoment, shownToCaregivers } from "./moments";
import { familySpaces } from "./spaces";

/**
 * One baby's Photos & papers (#990): every saved photo and paper on their entries, read from the entries themselves, so
 * each keeps its own entry's access rules. Nothing here reaches a file; it only says which ids may show.
 */
export type GallerySource = "birth" | "visit" | "moment" | "milestone" | "diaper" | "concern" | "journal";
export interface GalleryItem { id: string; record: BabyRecord; source: GallerySource }
/** Where an item came from, in the words the app uses for each place, in the order the filter lists them. */
export const sourceWords: Record<GallerySource, string> = {
  birth: "Birth record", visit: "Visits", moment: "Moments", milestone: "Milestones", diaper: "Diapers", concern: "Health concerns", journal: "Journal",
};
/** The kinds that hold photos or papers, which is all the gallery asks the API for. */
export const galleryKinds: readonly Kind[] = ["event", "milestone", "diaper", "journal"];

export function sourceOf(row: Pick<BabyRecord, "kind" | "data">): GallerySource | undefined {
  if (isLaborRecord(row)) return undefined;
  if (row.kind === "event") return row.data.birth_record === true ? "birth" : "visit";
  if (row.kind === "milestone" || row.kind === "diaper") return row.kind;
  if (row.kind === "journal") return isConcern(row) ? "concern" : isMoment(row) ? "moment" : "journal";
  return undefined;
}

/**
 * The ids a reader may see on an entry. A caregiver sees a moment's or a milestone's photos once a parent shows them, and
 * their own uploads on a milestone, which is the only place they add any; never a diaper's, a concern's, a visit's, the
 * birth record's or a journal entry's, even if a copy on this phone still lists them. Any other role sees them all.
 */
export function visibleIds(row: BabyRecord, caregiverSpaces: ReadonlySet<string>, own: ReadonlySet<string>) {
  const ids = row.data.attachment_ids ?? [];
  if (!row.space_id || !caregiverSpaces.has(row.space_id) || shownToCaregivers(row)) return ids;
  return row.kind === "milestone" ? ids.filter((id) => own.has(id)) : [];
}

/**
 * The one rule for every photo screen: with a single baby, entries on no baby are theirs too (a journal photo saved before
 * the baby had a profile, or one left on "For me"). With two or more nobody can tell whose they are, so they stay out.
 */
export const takesUnassigned = (bootstrap: Pick<Bootstrap, "children"> | undefined) => bootstrap?.children.length === 1;

/**
 * Every item for one baby, newest entry first. An id on two entries shows once, with the newer. With `unassigned`, entries
 * on no baby count too (`takesUnassigned`).
 */
export function galleryItems(rows: readonly BabyRecord[], bootstrap: Pick<Bootstrap, "spaces"> | undefined, childId: string, own: ReadonlySet<string>,
  unassigned = false) {
  const caregiverSpaces = new Set(familySpaces(bootstrap).filter((space) => space.role === "caregiver").map((space) => space.id)),
    laborIds = laborAttachmentIds(rows),
    seen = new Set<string>(), items: GalleryItem[] = [];
  const sorted = rows.filter((row) => !isLaborRecord(row) && (row.child_id === childId || (unassigned && !row.child_id)))
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
  for (const record of sorted) {
    const source = sourceOf(record);
    if (!source) continue;
    for (const id of visibleIds(record, caregiverSpaces, own)) {
      if (laborIds.has(id) || seen.has(id)) continue;
      seen.add(id);
      items.push({ id, record, source });
    }
  }
  return items;
}

/**
 * Rows read for the gallery, with this phone's own copies over them: a change waiting to sync shows as it will be, and
 * an entry deleted here stays gone. A newer read wins over an older copy.
 */
export function mergeRows(read: readonly BabyRecord[], local: readonly BabyRecord[], deleted: ReadonlySet<string>) {
  const rows = new Map(read.map((row) => [row.id, row]));
  for (const row of local) if ((rows.get(row.id)?.revision ?? -1) <= row.revision) rows.set(row.id, row);
  return [...rows.values()].filter((row) => !deleted.has(row.id));
}

/** A paper is what a visit or the birth record holds, or any file known not to be a photo. Unknown types are photos. */
export const isPaper = (item: Pick<GalleryItem, "id" | "source">) => item.source === "visit" || item.source === "birth" || knownNotPhoto(item.id);
export type GalleryType = "all" | "photos" | "papers";
export function filterItems(items: readonly GalleryItem[], type: GalleryType, source: GallerySource | "all") {
  return items.filter((item) => (source === "all" || item.source === source) && (type === "all" || (type === "papers") === isPaper(item)));
}
/** Where an item's entry opens. */
export const entryRoute = (record: Pick<BabyRecord, "id" | "kind">) =>
  ({ pathname: record.kind === "event" ? "/event/[id]" as const : "/record/[id]" as const, params: { id: record.id } });
