import { friendlyDate } from "./care-format";
import { kindName, type Bootstrap, type Kind, type TrashItem } from "./models";
import { recordDay } from "./tracker";

/** The entries an API with Recently Deleted keeps when they're deleted. Care logs, events and posts go at once. */
export const keptKinds: readonly Kind[] = ["journal", "milestone", "question"];

/** Whether deleting all of these puts them in Recently Deleted, so the toast can say so. */
export const goesToRecentlyDeleted = (bootstrap: Pick<Bootstrap, "recently_deleted"> | undefined, kinds: readonly Kind[]) =>
  !!bootstrap?.recently_deleted && kinds.length > 0 && kinds.every((kind) => keptKinds.includes(kind));

/** "12 days left", counted in whole days up, so the last day still says "1 day left". */
export function daysLeft(purgeAfter: string, now: number) {
  const days = Math.max(1, Math.ceil((Date.parse(purgeAfter) - now) / 86_400_000));
  return days === 1 ? "1 day left" : `${days} days left`;
}

/** What it was and when: "Moment, Dec 9", "Photo from a milestone, Dec 9". */
export function trashCaption(item: TrashItem, timeZone?: string | null) {
  const { entry } = item, what = entry.moment ? "Moment" : entry.concern ? "Health concern" : kindName[entry.kind] ?? "Entry",
    day = entry.occurred_at ? `, ${friendlyDate(recordDay(entry.occurred_at, timeZone))}` : "";
  if (item.kind === "file") return `${item.files[0]?.mime_type.startsWith("image/") === false ? "File" : "Photo"} from ${what.toLowerCase()}${day}`;
  return `${entry.title?.trim() || what}${day}`;
}
