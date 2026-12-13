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

/** Only an entry in the requested child's gallery can be withheld by that read. */
export function galleryReadRevisions(rows: readonly BabyRecord[], childId: string, unassigned: boolean) {
  return new Map(rows.filter((row) => galleryKinds.includes(row.kind)
    && (row.child_id === childId || (unassigned && !row.child_id))).map((row) => [row.id, { revision: row.revision, ids: row.cache_partial ? undefined : [...(row.data.attachment_ids ?? [])] }]));
}

export interface MergeOptions {
  /** Settled revisions when a completed gallery request began. Later arrivals are outside its coverage. */
  readRevisions?: ReturnType<typeof galleryReadRevisions>;
  /** Record IDs with a live queued save/edit in this phone's outbox. */
  pending?: ReadonlySet<string>;
  uploads?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Pre-outbox cached copies (`state.records`), used to preserve server-stripped attachments on pending edits. */
  cached?: readonly BabyRecord[];
}

function stripRemovedAttachments(row: BabyRecord, serverIds: ReadonlySet<string>, baseIds: readonly string[]): BabyRecord {
  const stripped = new Set(baseIds.filter((id) => !serverIds.has(id)));
  if (!stripped.size || !row.data.attachment_ids?.length) return row;
  const kept = row.data.attachment_ids.filter((id) => !stripped.has(id));
  return { ...row, data: { ...row.data, attachment_ids: kept } };
}

/**
 * Rows read for the gallery, with this phone's own copies over them: a change waiting to sync shows as it will be, and
 * an entry deleted here stays gone. A newer read wins over an older copy. At the same revision, the server's read wins
 * over a synced cached copy so stripped `files=true` results aren't overwritten by unstripped cache entries; pending
 * local edits at the same revision still show while preserving server-stripped attachment exclusions.
 */
export function mergeRows(
  read: readonly BabyRecord[],
  local: readonly BabyRecord[],
  deleted: ReadonlySet<string>,
  options?: MergeOptions,
) {
  const rows = new Map(read.map((row) => [row.id, row]));
  const cachedById = new Map((options?.cached ?? []).map((row) => [row.id, row]));
  for (const row of local) {
    const existing = rows.get(row.id);
    const start = options?.readRevisions?.get(row.id);
    // Only a full copy of the very same revision tells us which files the gallery withheld.
    // For older entries outside bootstrap, allow only returned files and this edit's own uploads
    // until a fresh gallery read verifies the saved revision.
    if (existing && options && !isLaborRecord(row) &&
        (row.revision > existing.revision || (row.revision === existing.revision && options.pending?.has(row.id)))) {
      const base = cachedById.get(row.id);
      const baseline = start?.revision === existing.revision ? start.ids
        : base?.revision === existing.revision && !base.cache_partial ? base.data.attachment_ids ?? [] : undefined;
      const allowed = new Set(existing.data.attachment_ids ?? []);
      if (!baseline) for (const id of options.uploads?.get(row.id) ?? []) allowed.add(id);
      rows.set(row.id, stripRemovedAttachments(row, allowed, baseline ?? row.data.attachment_ids ?? []));
    } else if (!existing && start && row.revision > start.revision && !isLaborRecord(row)) {
      rows.set(row.id, stripRemovedAttachments(row, new Set(), start.ids ?? row.data.attachment_ids ?? []));
    } else if (!existing) {
      // A files-only read omits the whole row when its last photo is withheld.
      // Keep labor rows as exclusion evidence and only new files on pending edits.
      if (start?.revision === row.revision && !isLaborRecord(row)) {
        if (!options?.pending?.has(row.id)) continue;
        const base = cachedById.get(row.id);
        if (!base && row.revision > 0) continue;
        rows.set(row.id, stripRemovedAttachments(row, new Set(), base?.data.attachment_ids ?? []));
      } else {
        rows.set(row.id, row);
      }
    } else if (row.revision > existing.revision) {
      rows.set(row.id, row);
    } else if (row.revision === existing.revision) {
      if (!options?.pending) {
        const localIds = row.data.attachment_ids ?? [], readIds = existing.data.attachment_ids ?? [];
        const localSet = new Set(localIds);
        const readIsSubset = readIds.length < localIds.length && readIds.every((id) => localSet.has(id));
        rows.set(row.id, readIsSubset ? { ...row, data: { ...row.data, attachment_ids: readIds } } : row);
      }
    }
  }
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
