import type { BabyRecord } from "./models";

/**
 * A health concern is a journal entry marked `concern` (#977): what she noticed about the baby, with photos for the doctor.
 * It reuses the journal's photos and privacy, starts shared with the family, and is listed on its own in the doctor summary.
 */
export const concernLabel = "Health concern";
export const isConcern = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "journal" && row.data.concern === true;

/** How many saved photos or files an entry holds. */
export const photoCount = (row: Pick<BabyRecord, "data">) => row.data.attachment_ids?.length ?? 0;
/** A diaper or concern row's quiet mark that it has photos: "1 photo", "3 photos", or nothing. Other rows stay as they were. */
export const photoWords = (row: Pick<BabyRecord, "kind" | "data">) => {
  const count = row.kind === "diaper" || isConcern(row) ? photoCount(row) : 0;
  return count ? (count === 1 ? "1 photo" : `${count} photos`) : "";
};
/** What the doctor summary says in place of a photo. No image ever goes on the page. */
export const photosInApp = "Photos in the app.";
