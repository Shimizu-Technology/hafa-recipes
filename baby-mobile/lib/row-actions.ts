import type { BabyRecord, Bootstrap, Child } from "./models";
import { feedProgress } from "./feed-reducer";
import { isContractionTiming } from "./contractions";
import { sessionLimit } from "./kicks";
import { validSpitUpTime } from "./spit-up";
import { addsDiaperPhotos, caregiverCanWrite, familySpaces, spaceForNew, spacesLive } from "./spaces";
import { bottlePhotos } from "./concerns";
import { undoableDelete } from "./quick-care";
import { parentsVisit } from "./visits";

/** A saved post's own link, when it's one that can be shared. */
export function shareableLink(record: BabyRecord) {
  if (record.kind !== "source" || !record.data.url) return null;
  try {
    const url = new URL(record.data.url);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : null;
  } catch { return null; }
}

/**
 * What an entry offers at the top right, in order. Edit opens the editor, where Delete is (#1054); the rest are behind
 * More actions. Organizing comes first on a saved post, since that's what Saved is for.
 */
export function recordMenuKeys(record: BabyRecord, readOnly = false): ("category" | "edit" | "share")[] {
  // A moment a parent shows a caregiver is theirs to see, not to change (#988).
  if (readOnly) return [];
  return [
    ...(record.kind === "source" && !record.cache_partial ? ["category" as const] : []),
    "edit" as const,
    ...(shareableLink(record) ? ["share" as const] : []),
  ];
}

/**
 * Whether she can delete it. A caregiver can't delete the birth record, a parent's own visit, or a moment a parent showed
 * them (#986, Dec 10, #988): those have no Edit either.
 */
export function deletable(bootstrap: Pick<Bootstrap, "spaces"> | null | undefined, row: BabyRecord, owner: string) {
  const caregiver = familySpaces(bootstrap).some((space) => space.id === row.space_id && space.role === "caregiver");
  return !caregiver || (row.kind === "event" ? row.data.birth_record !== true && !row.data.completed_test && !parentsVisit(bootstrap, row, owner) : caregiverCanWrite(row.kind));
}

/** What a Tracker row's long press can offer. `spit_up_*` sit together in the "Spit up after this" submenu. */
export type RowActionId = "finish_sleep" | "edit" | "spit_up_small" | "spit_up_details" | "add_photo" | "delete";

export interface RowActionContext {
  bootstrap: Bootstrap | null | undefined;
  owner: string;
  /** The rows around it, so a feed knows whether it's the one running. */
  rows: readonly BabyRecord[];
  /** Whether `b.records` holds it, which Delete, Finish sleep and a spit-up after it read (`useDeleteEntry`, `removeCares`). */
  held: boolean;
  now?: Date;
}

/** Still going: a feed timer (running or paused), a contraction being timed, or a kick count still counting. */
function inProgress(record: BabyRecord, rows: readonly BabyRecord[], now: Date) {
  if (record.kind === "feeding") return feedProgress(record, rows, now) === "running";
  if (record.kind === "contraction") return isContractionTiming(record, now);
  if (record.kind === "kick_session") return !record.data.end_at && now.getTime() - Date.parse(record.occurred_at) < sessionLimit;
  return false;
}

/**
 * The long-press actions a Tracker Day row gets, in order. Each is offered only where the entry's own page, its editor
 * and the API would take it, by the same gates: Edit as the page's Edit (`recordMenuKeys`), Delete as the editor's
 * (`deletable`), a spit-up after a feed as the feed page's (`FeedSpitUps`), Add a photo as the page's button (a diaper,
 * spit-up or bottle, the parents' own). Nothing for an event, a note or question, a recovered private photo, or anything
 * still being timed. A copy this phone holds only in part (`cache_partial`) gets nothing that writes or counts from the
 * row itself (Finish sleep, Add photo, Delete): its editor reads it whole first. One this phone doesn't hold (a search
 * result) gets no Finish sleep, spit-up after it or Delete either: those read the phone's own copy.
 */
export function rowActions(record: BabyRecord, { bootstrap, owner, rows, held, now = new Date() }: RowActionContext): RowActionId[] {
  if (!undoableDelete(record) || record.data.private_recovery || inProgress(record, rows, now)) return [];
  const caregiver = familySpaces(bootstrap).some((space) => space.id === record.space_id && space.role === "caregiver"),
    canEdit = recordMenuKeys(record, caregiver && !caregiverCanWrite(record.kind)).includes("edit"),
    whole = held && !record.cache_partial,
    canDelete = whole && deletable(bootstrap, record, owner),
    photo = canEdit && !record.cache_partial && (record.kind === "diaper" || record.kind === "spit_up" || bottlePhotos(record))
      && addsDiaperPhotos(bootstrap, record.space_id);
  if (record.kind === "sleep" && !record.data.end_at) return [...(canEdit && whole ? ["finish_sleep" as const] : []), ...(canEdit ? ["edit" as const] : [])];
  // A new spit-up linked to a feed this phone holds whole: the editor checks the link against the phone's own copy.
  const spitUp = record.kind === "feeding" && whole && canEdit ? spitUpAfter(record, bootstrap, now) : [];
  return [...(canEdit ? ["edit" as const] : []), ...spitUp, ...(photo ? ["add_photo" as const] : []), ...(canDelete ? ["delete" as const] : [])];
}

/**
 * "Spit up after this", as the feed's page offers it: a baby who's been born, and a feed that isn't ahead of now. Only
 * where a new spit-up would land in the feed's own space, since the editor and the API refuse a link across spaces.
 */
function spitUpAfter(feed: BabyRecord, bootstrap: Bootstrap | null | undefined, now: Date): RowActionId[] {
  const child: Child | undefined = bootstrap?.children.find((one) => one.id === feed.child_id);
  // At or before now, as the editor's link needs: a spit-up starts at now.
  if (!child?.birth_date || !validSpitUpTime(feed.occurred_at, now.getTime()) || Date.parse(feed.occurred_at) > now.getTime()) return [];
  const personal = bootstrap?.personal_space_id,
    sameSpace = !spacesLive(bootstrap) || spaceForNew({ bootstrap: bootstrap ?? undefined }, { kind: "spit_up", child_id: child.id, data: {} }) === (feed.space_id ?? personal);
  // Another space: a new spit-up lands where it can't link to this feed, so neither is offered.
  return sameSpace ? ["spit_up_small", "spit_up_details"] : [];
}
