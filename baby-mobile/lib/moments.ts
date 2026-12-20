import type { BabyRecord, Bootstrap, EditorDraft, RecordData, RecordWrite } from "./models";
import { isLaborRecord } from "./labor-media";
import { choiceFor, familySpaces } from "./spaces";

/**
 * A good moment is a journal entry marked `moment` (#988): a photo and a line, shared with both parents. It's never a
 * health concern, so worries and good moments don't mix. A milestone is only ever CDC's line or a first she names.
 */
export const momentLabel = "Moment";
export const isMoment = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "journal" && row.data.moment === true && !isLaborRecord(row);
/** A moment, or a milestone's photos, a parent has also shown to caregivers (#988). Never a labor entry (#1111). */
export const shownToCaregivers = (row: Pick<BabyRecord, "kind" | "data">) =>
  !isLaborRecord(row) && row.data.caregivers === true && (row.kind === "milestone" || isMoment(row));
/**
 * Rows whose photos stay the parents' for a caregiver: a diaper, a feed (only a bottle holds any, #1242), a visit's papers,
 * and a milestone no parent has shown. As the API's HIDDEN_PHOTO_KINDS.
 */
export const caregiverHiddenPhotos = (row: Pick<BabyRecord, "kind" | "data">) =>
  row.kind === "diaper" || row.kind === "spit_up" || row.kind === "feeding" || row.kind === "event" || (row.kind === "milestone" && !shownToCaregivers(row));
/** A first she names herself, such as "First bath": a milestone with no CDC line. */
export const isCustomFirst = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "milestone" && !row.data.milestone_id;
/** What a moment or a milestone's photos say about caregivers, which a parent sets one entry at a time. Off unless set. */
export const caregiverChoice = { label: "Also show to caregivers", detail: "Leave it off and only the parents see it." };
/**
 * Whether the write screen offers that choice: to a family's parent, for an entry going to the family. A caregiver
 * isn't asked about other caregivers, and a Just me entry has nobody to show.
 */
export function offersCaregivers(bootstrap: Bootstrap | undefined, draft: Pick<EditorDraft, "kind" | "existing" | "shared" | "space_id" | "child_id" | "generation" | "data">, saved?: Pick<BabyRecord, "space_id">) {
  const family = familySpaces(bootstrap)[0];
  if (family?.role !== "parent" || (draft.kind !== "milestone" && !isMoment(draft))) return false;
  const space = draft.existing ? saved?.space_id ?? draft.space_id : choiceFor(bootstrap, draft)?.space_id ?? draft.space_id ?? bootstrap?.children.find((child) => child.id === draft.child_id)?.space_id;
  return space === family.id;
}

/**
 * A queued save's data once its new photos are uploaded: they join the list the save kept. A save that kept no list (an
 * edit made from a copy that didn't hold the whole list) adds them to the entry's list as the API has it now, never in
 * place of it, since a list is the whole set of photos the API keeps (#988).
 */
export async function withUploads(record: Pick<RecordWrite, "id" | "data" | "revision">, uploaded: readonly string[], read: (id: string) => Promise<Pick<BabyRecord, "data">>): Promise<RecordData> {
  if (!uploaded.length) return record.data;
  const base = record.revision && record.data.attachment_ids === undefined ? (await read(record.id)).data.attachment_ids ?? [] : record.data.attachment_ids ?? [];
  return { ...record.data, attachment_ids: [...new Set([...base, ...uploaded])] };
}
