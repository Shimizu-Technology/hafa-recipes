import type { BabyRecord, Kind, RecordPage } from "./models";
import { mergeRows } from "./gallery";
import { trackedKinds } from "./trackers";
import { recordDay } from "./tracker";

/**
 * What the one search covers (D6): notes and What they said (journal), questions, visits and other calendar entries,
 * every log, milestones and shots. Saved tips keep their own search, and routines and collections aren't entries.
 */
export const searchKinds: Kind[] = [...new Set<Kind>(["journal", "question", "event", "milestone", ...trackedKinds])];

/** A page the API sends, and how many rows past the first the screen asks for at a time. */
export const searchPage = 30;
/** Enough rows to fill a phone screen. Short of it, the next page loads by itself. */
export const screenful = 20;
/** Pages a single step may read when its rows keep being dropped, so a run of flag-only hits can't load forever. */
const stepPages = 6;

/** Keys whose values are the app's own, never words she wrote. */
const machineKeys = new Set(["id", "timezone", "provenance", "url", "thumbnail_url", "rrule", "seed", "birth_step"]);
const machineKey = (key: string) => machineKeys.has(key) || /_ids?$/.test(key);
/** A value the app wrote for itself: an id, an ISO time, a zone ("Pacific/Guam") or an enum ("caregiver_observation"). */
const machineValue = (value: string) => !/\s/.test(value) && /[_/]|^\d{4}-\d{2}-\d{2}T|^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(value);

/** The words in a record's `data`: string values only. Keys, flags, numbers and the app's own values aren't hers. */
export function dataText(value: unknown, key = ""): string[] {
  if (machineKey(key)) return [];
  if (typeof value === "string") return machineValue(value) ? [] : [value];
  if (Array.isArray(value)) return value.flatMap((item) => dataText(item));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([inner, item]) => dataText(item, inner));
  return [];
}

/**
 * Whether what she typed is in the entry's own words: its title, body or a text field. The API matches the raw `data`
 * JSON (`queries.py`), so "moment", "true" or "timezone" find rows by a flag or a key's name; those are dropped here.
 * It's the same phrase match as the API's, so a row it finds by its words is kept.
 */
export function textMatches(row: Pick<BabyRecord, "title" | "body" | "data">, query: string) {
  const phrase = query.trim().toLocaleLowerCase();
  if (!phrase) return false;
  return [row.title, row.body, ...dataText(row.data)].some((text) => typeof text === "string" && text.toLocaleLowerCase().includes(phrase));
}

/**
 * What the screen lists: the rows the API sent, with this phone's own copies over them by the gallery's rule (a change
 * waiting to sync shows as it will be, and one deleted here stays gone), each matched on its words, newest first.
 * Rows pass through as the API gives them, so a caregiver's copy never gains what the API left out.
 */
export function searchRows(read: readonly BabyRecord[], local: readonly BabyRecord[], deleted: ReadonlySet<string>, query: string) {
  return mergeRows(read, local.filter((row) => searchKinds.includes(row.kind)), deleted)
    .filter((row) => searchKinds.includes(row.kind) && textMatches(row, query))
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || a.id.localeCompare(b.id));
}

/** The day each row is listed under: a calendar entry on its own clock, everything else on the family's. */
export function byDay(rows: readonly BabyRecord[], timeZone?: string | null) {
  const days: { day: string; rows: BabyRecord[] }[] = [];
  for (const row of rows) {
    const day = recordDay(row.occurred_at, row.kind === "event" ? row.data.timezone ?? timeZone : timeZone);
    const last = days[days.length - 1];
    if (last?.day === day) last.rows.push(row);
    else days.push({ day, rows: [row] });
  }
  return days;
}

/**
 * Reads pages from `offset` until `want` of them match on their words or the API has no more. A page can come back with
 * fewer rows that count than it holds, so a short page is never the end: only `has_more` says that.
 */
export async function readMatches(load: (offset: number) => Promise<RecordPage>, query: string, offset: number, want = screenful) {
  const rows: BabyRecord[] = [];
  let kept = 0, more = true;
  for (let pages = 0; more && kept < want && pages < stepPages; pages++) {
    const page = await load(offset);
    offset += page.items.length;
    rows.push(...page.items);
    kept += page.items.filter((row) => textMatches(row, query)).length;
    more = page.has_more && page.items.length > 0;
  }
  return { rows, offset, more };
}
