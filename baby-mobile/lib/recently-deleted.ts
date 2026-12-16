import { friendlyDate } from "./care-format";
import { kindName, kindWord, type Bootstrap, type Child, type Kind, type TrashItem } from "./models";
import { recordDay } from "./tracker";

/**
 * The entries an API with Recently Deleted keeps when they're deleted. Care logs, events and posts go at once, but their
 * photos stay there apart (#1241), for the parents or the personal owner to recover.
 */
export const keptKinds: readonly Kind[] = ["journal", "milestone", "question"];

/** Whether deleting all of these puts them in Recently Deleted, so the toast can say so. */
export const goesToRecentlyDeleted = (bootstrap: Pick<Bootstrap, "recently_deleted"> | undefined, kinds: readonly Kind[]) =>
  !!bootstrap?.recently_deleted && kinds.length > 0 && kinds.every((kind) => keptKinds.includes(kind));

/** Whether deleting this kind goes for good but keeps its photos in Recently Deleted (#1241). */
export const keepsPhotosApart = (bootstrap: Pick<Bootstrap, "recently_deleted"> | null | undefined, kind: Kind) =>
  bootstrap?.recently_deleted?.deleted_entry_photos === true && !keptKinds.includes(kind);

/** "feed", "diaper", "event": what a deleted entry was, mid-sentence. Never a label she typed. */
export const entryNoun = (kind: Kind) => kind === "feeding" ? "feed" : kindWord(kind).toLowerCase();

/**
 * What the delete question adds for a log or visit with saved files (#1241): the entry goes for good, its photos wait
 * in Recently Deleted. `photos` counts the files known to be photos; the rest are papers, which go with it as before.
 * `family` says parents, not her alone, can recover them. Nothing when it has no saved files.
 */
export function keptPhotosNote(kind: Kind, days: number, saved: number, photos: number, family: boolean) {
  if (!saved) return "";
  const who = family ? "a parent" : "you", them = photos === 1 && saved === 1 ? "it" : "them",
    what = photos === saved ? (saved === 1 ? "Its photo stays" : `Its ${saved} photos stay`) : "Any saved photos stay";
  return `The ${entryNoun(kind)} is deleted for good. ${what} in Recently Deleted for ${days} days, so ${who} can recover ${them}.` +
    (photos === saved ? "" : " Other files are deleted with it.");
}

/** "Deleted Dec 11 · 29 days left", for its row and its sheet. */
export function trashWhen(item: TrashItem, now: number, timeZone?: string | null) {
  return `Deleted ${friendlyDate(recordDay(item.deleted_at, timeZone))} · ${daysLeft(item.purge_after, now)}`;
}

/** The sheet's line for photos whose entry was deleted. It never says who deleted it, which may not be disclosed. */
export function trashNote(item: TrashItem, now: number, timeZone?: string | null) {
  const when = trashWhen(item, now, timeZone);
  if (item.kind !== "file" || !item.entry.deleted) return when;
  if (item.entry.original_only) return `The ${entryNoun(item.entry.kind)} was deleted. Protected photos can only return to their original entry.\n${when}`;
  const these = item.files.length === 1 ? "this photo" : "these photos";
  return `The ${entryNoun(item.entry.kind)} was deleted. You can still recover ${these} as a private entry.\n${when}`;
}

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

/** Where a photo was when it came off, or where it would go now: its baby and who sees the entry's photos. */
export interface RestorePlace { child_revision?: number; child_unavailable?: boolean; child_id: string | null; audience: "owner" | "parents" | "caregivers" | null }
/**
 * Why a photo can't simply go back (#1239): its entry now has another baby or more people would see it, so a parent
 * confirms that exact place; or its entry was deleted, moved, is full or can't be checked, so it can only come back
 * apart, as a private entry of its own in the same space.
 */
export type RestoreQuestion =
  | { code: "confirm_destination"; original_only?: boolean; reason: "subject" | "audience" | "changed"; confirm: string; removed: RestorePlace; restore_to: RestorePlace }
  | { code: "restricted_only"; reason: "deleted" | "moved" | "full" | "uncertain" | "unavailable" };

const audiences = ["owner", "parents", "caregivers"] as const;
const place = (value: unknown): RestorePlace | null => {
  const one = value as Partial<RestorePlace> | null;
  if (!one || typeof one !== "object") return null;
  return { ...(typeof one.child_revision === "number" ? { child_revision: one.child_revision } : {}),
    ...(one.child_unavailable === true ? { child_unavailable: true } : {}), child_id: typeof one.child_id === "string" ? one.child_id : null,
    audience: audiences.includes(one.audience as RestorePlace["audience"] & string) ? one.audience as RestorePlace["audience"] : null };
};

/** Only the fields this screen reads, from the API's own codes; anything else is no question at all. */
export function restoreQuestion(code: string | undefined, detail: unknown): RestoreQuestion | null {
  const value = (detail ?? {}) as Record<string, unknown>;
  if (code === "restricted_only" && ["deleted", "moved", "full", "uncertain"].includes(value.reason as string))
    return { code, reason: value.reason === "uncertain" && value.child_unavailable === true ? "unavailable" : value.reason as "deleted" };
  if (code === "confirm_destination" && ["subject", "audience", "changed"].includes(value.reason as string) && typeof value.confirm === "string") {
    const removed = place(value.removed), restoreTo = place(value.restore_to);
    if (removed && restoreTo) return { code, ...(value.original_only === true ? { original_only: true } : {}), reason: value.reason as "subject", confirm: value.confirm, removed, restore_to: restoreTo };
  }
  return null;
}

const audienceWords = { owner: "Only you", parents: "Parents", caregivers: "Parents and caregivers" } as const;

const profileName = (name: string) => name.trim().toLowerCase();

/** "Mia · Parents and caregivers"; a name two babies share gets its birth date; no baby is "No child assigned". */
export function placeLine(where: RestorePlace, children: readonly Pick<Child, "id" | "name" | "birth_date">[]) {
  const child = where.child_id ? children.find((one) => one.id === where.child_id) : undefined,
    twin = child && children.some((one) => one.id !== child.id && profileName(one.name) === profileName(child.name)),
    name = where.child_unavailable ? "Previous profile unavailable" : !where.child_id ? "No child assigned" : !child ? "Another child"
      : twin && child.birth_date ? `${child.name}, born ${friendlyDate(child.birth_date)}` : child.name;
  return `${name} · ${where.audience ? audienceWords[where.audience] : "Not recorded"}`;
}

export const canRecoverApart = (item: TrashItem, question: RestoreQuestion) =>
  item.kind === "file" && !item.entry.original_only && item.files.length > 0 &&
  item.files.every(file => file.mime_type.startsWith("image/") || file.mime_type === "application/pdf") &&
  !(question.code === "confirm_destination" && question.original_only);

type RestoreProfile = Pick<Child, "id" | "name" | "birth_date"> & Partial<Pick<Child, "revision">>;

export function needsProfileRefresh(question: RestoreQuestion, children: readonly RestoreProfile[]) {
  return question.code === "confirm_destination" && [question.removed, question.restore_to].some(place =>
    place.child_revision !== undefined && children.find(child => child.id === place.child_id)?.revision !== place.child_revision);
}

/** The sheet's words and its one action, the old place read first. `family` decides who a private photo is for. */
export function restoreSheet(question: RestoreQuestion, children: readonly RestoreProfile[],
  family: boolean, again = false, entry = false) {
  const apart = family ? "Seen only by parents, with no child assigned." : "Seen only by you, with no child assigned.";
  if (question.code === "confirm_destination") {
    if (needsProfileRefresh(question, children)) return {
      title: "A child profile changed",
      message: "Check the updated profiles before restoring. If they don’t appear, keep this item here and try again when connected.",
      confirm: null, apart,
    };
    const to = placeLine(question.restore_to, children);
    const target = question.restore_to.child_id;
    if (target) {
      const child = children.find(one => one.id === target);
      const ambiguous = !child || children.some(one => one.id !== target &&
        profileName(one.name) === profileName(child.name) && (one.birth_date || null) === (child.birth_date || null));
      if (ambiguous) return {
        title: "Check the child profile",
        message: "We can’t tell which profile this entry belongs to. Check the profiles and give them distinct names before restoring to this entry.",
        confirm: null, apart,
      };
    }
    return {
      title: again ? "Its entry changed again" : entry ? "Check where this entry will go" : question.original_only ? "Check where this file will go" : "Check where this photo will go",
      message: [`When removed: ${placeLine(question.removed, children)}`, `Restore to: ${to}`,
        question.reason === "changed" ? "The entry changed while you were deciding. Check the destination again."
          : question.reason === "subject" && !question.restore_to.child_id ? "It will no longer be assigned to a child."
          : question.reason === "subject" ? "Its entry is now about a different child." : "More people would see it there."].join("\n"),
      confirm: `Restore to ${to}`, apart,
    };
  }
  const why = { deleted: "Its entry was deleted.", moved: "Its entry is no longer here.", full: "Its entry is full.",
    unavailable: "The child profile for this entry is no longer available.",
    uncertain: "Who would see it there can’t be checked." }[question.reason];
  return { title: "This photo can’t go back on its entry", message: `${why} You can still recover it as a private photo.`, confirm: null, apart };
}
