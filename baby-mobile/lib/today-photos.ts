import type { Bootstrap, TodayPhoto } from "./models";
import { isPaper, type GalleryItem } from "./gallery";
import { knownNotPhoto } from "./concerns";

/** As many as the API keeps, across every baby. */
export const maxTodayPhotos = 12;

/** Every photo she chose for Today, from her own profile, so it's known the moment Today draws. */
export const chosenPhotos = (bootstrap?: Pick<Bootstrap, "profile"> | null): TodayPhoto[] => bootstrap?.profile?.today_photos ?? [];
/** The ids she chose for one baby, in her order. */
export const chosenFor = (bootstrap: Pick<Bootstrap, "profile"> | null | undefined, childId: string) =>
  chosenPhotos(bootstrap).filter((one) => one.child === childId).map((one) => one.id);

/** What a gallery item may be on the strip: a photo, never a paper (a visit's, the birth record's, or any file). */
export const canShow = (item: GalleryItem) => !isPaper(item) && !knownNotPhoto(item.id);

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
export function withChosen(bootstrap: Pick<Bootstrap, "profile"> | null | undefined, childId: string, ids: readonly string[]): TodayPhoto[] {
  return [...chosenPhotos(bootstrap).filter((one) => one.child !== childId), ...ids.map((id) => ({ id, child: childId }))].slice(0, maxTodayPhotos);
}
