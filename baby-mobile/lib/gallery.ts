import type { BabyRecord, Bootstrap, Kind } from "./models";
import { bottlePhotos, isConcern, knownNotPhoto, knownVideo } from "./concerns";
import { isLaborRecord, laborAttachmentIds } from "./labor-media";
import { isMoment, shownToCaregivers } from "./moments";
import { familySpaces } from "./spaces";

/**
 * One baby's Photos & papers (#990): every saved photo and paper on their entries, read from the entries themselves, so
 * each keeps its own entry's access rules. Nothing here reaches a file; it only says which ids may show.
 */
export type GallerySource = "birth" | "visit" | "moment" | "milestone" | "diaper" | "feed" | "concern" | "journal";
/** `onFeed`: a bottle also holds it (#1242), whichever entry it's shown from, so it never goes on Today. */
export interface GalleryItem { id: string; record: BabyRecord; source: GallerySource; onFeed?: boolean }
/** Every photo id a bottle feed holds, on any baby: those stay the parents' own wherever else they're also kept. */
export const bottleHeld = (rows: readonly Pick<BabyRecord, "kind" | "data">[]) =>
  new Set(rows.filter(bottlePhotos).flatMap((row) => row.data.attachment_ids ?? []));
/** Where an item came from, in the words the app uses for each place, in the order the filter lists them. */
export const sourceWords: Record<GallerySource, string> = {
  birth: "Birth record", visit: "Visits", moment: "Moments", milestone: "Milestones", diaper: "Diapers", feed: "Feeds", concern: "Health concerns", journal: "Journal",
};
/** The kinds that hold photos or papers, which is all the gallery asks the API for. */
export const galleryKinds: readonly Kind[] = ["event", "milestone", "diaper", "feeding", "journal"];

export function sourceOf(row: Pick<BabyRecord, "kind" | "data">): GallerySource | undefined {
  if (isLaborRecord(row)) return undefined;
  if (row.kind === "event") return row.data.birth_record === true ? "birth" : "visit";
  if (row.kind === "milestone" || row.kind === "diaper") return row.kind;
  if (bottlePhotos(row)) return "feed";
  if (row.kind === "journal") return isConcern(row) ? "concern" : isMoment(row) ? "moment" : "journal";
  return undefined;
}

/**
 * The ids a reader may see on an entry. A caregiver sees a moment's or a milestone's photos once a parent shows them, and
 * their own uploads on a milestone, which is the only place they add any; never a diaper's, a bottle's, a concern's, a visit's, the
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
    laborIds = laborAttachmentIds(rows), feedIds = bottleHeld(rows),
    seen = new Set<string>(), items: GalleryItem[] = [];
  const sorted = rows.filter((row) => !row.data.private_recovery && !isLaborRecord(row) && (row.child_id === childId || (unassigned && !row.child_id)))
    .sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at)
      || subMillisecond(b.occurred_at) - subMillisecond(a.occurred_at));
  for (const record of sorted) {
    const source = sourceOf(record);
    if (!source) continue;
    for (const id of visibleIds(record, caregiverSpaces, own)) {
      if (laborIds.has(id) || seen.has(id)) continue;
      seen.add(id);
      items.push({ id, record, source, ...(feedIds.has(id) ? { onFeed: true } : {}) });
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
  /** Settled revisions when a completed gallery request began. */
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
    const base = cachedById.get(row.id);
    const editing = options?.pending?.has(row.id);
    const movingHere = editing && base && base.child_id !== row.child_id && !start;
    // Without a matching, complete baseline we cannot tell a retained hidden file from
    // an addition. Only the gallery response and known local uploads can authorize it.
    if (!isLaborRecord(row) && options && (existing
      ? row.revision > existing.revision || (row.revision === existing.revision && editing)
      : options.readRevisions && !movingHere && (start || base || editing))) {
      const revision = existing?.revision ?? start?.revision;
      const baseline = start && start.revision === revision ? start.ids
        : base && base.revision === revision && !base.cache_partial ? base.data.attachment_ids ?? [] : undefined;
      const allowed = new Set(existing?.data.attachment_ids ?? []);
      if (!baseline) for (const id of options.uploads?.get(row.id) ?? []) allowed.add(id);
      const filtered = stripRemovedAttachments(row, allowed, baseline ?? row.data.attachment_ids ?? []);
      if (existing || filtered.data.attachment_ids?.length) rows.set(row.id, filtered);
    } else if (!existing) {
      rows.set(row.id, row);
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
export const isPaper = (item: Pick<GalleryItem, "id" | "source">) => !knownVideo(item.id) && (item.source === "visit" || item.source === "birth" || knownNotPhoto(item.id));
export type GalleryType = "all" | "photos" | "papers";
export function filterItems(items: readonly GalleryItem[], type: GalleryType, source: GallerySource | "all") {
  return items.filter((item) => (source === "all" || item.source === source) && (type === "all" || (type === "papers") === isPaper(item)));
}
/** Where an item's entry opens. */
export const entryRoute = (record: Pick<BabyRecord, "id" | "kind">) =>
  ({ pathname: record.kind === "event" ? "/event/[id]" as const : "/record/[id]" as const, params: { id: record.id } });


// PostgreSQL preserves microseconds beyond the precision of Date.parse.
function subMillisecond(stamp: string) {
  return Number((/\.\d{3}(\d{1,3})/.exec(stamp)?.[1] ?? "").padEnd(3, "0"));
}
