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

/**
 * The `data` fields that hold her own words, by kind (#1039). Everything else in `data` is the app's: ids, times, zones,
 * flags and enums like a category or a feed's state. Listing hers keeps "120/80", "OB/GYN" or "mg/dL" findable.
 * A list or an inner object is read through the same names (a visit's checklist items, an occurrence's overrides).
 */
const herFields: Partial<Record<Kind, ReadonlySet<string>>> = {
  event: new Set(["doctor", "results", "follow_up", "clinician_age", "location", "attendees", "category_label", "items", "label", "exceptions", "overrides", "title"]),
  custom: new Set(["label"]),
  medicine: new Set(["name", "dose"]),
  diaper: new Set(["texture_note"]),
};

/** The words in a record's `data`: string values of the fields she writes for its kind, and nothing else. */
export function dataText(kind: Kind, value: unknown): string[] {
  const fields = herFields[kind];
  if (!fields) return [];
  const read = (item: unknown): string[] => typeof item === "string" ? [item]
    : Array.isArray(item) ? item.flatMap(read)
    : item && typeof item === "object" ? Object.entries(item).flatMap(([key, inner]) => fields.has(key) ? read(inner) : [])
    : [];
  return value && typeof value === "object" && !Array.isArray(value) ? read(value) : [];
}

/**
 * Whether what she typed is in the entry's own words: its title, body or a text field. The API matches the raw `data`
 * JSON (`queries.py`), so "moment", "true" or "timezone" find rows by a flag or a key's name; those are dropped here.
 * It's the same phrase match as the API's, so a row it finds by its words is kept.
 */
export function textMatches(row: Pick<BabyRecord, "kind" | "title" | "body" | "data">, query: string) {
  const phrase = query.trim().toLocaleLowerCase();
  if (!phrase) return false;
  return [row.title, row.body, ...dataText(row.kind, row.data)].some((text) => typeof text === "string" && text.toLocaleLowerCase().includes(phrase));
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

/**
 * The day each row is listed under: a calendar entry on its own clock, everything else on the family's. A visit in
 * another zone can sort between two rows of one day, so rows gather by day rather than by run, newest day first.
 */
export function byDay(rows: readonly BabyRecord[], timeZone?: string | null) {
  const days = new Map<string, BabyRecord[]>();
  for (const row of rows) {
    const day = recordDay(row.occurred_at, row.kind === "event" ? row.data.timezone ?? timeZone : timeZone);
    days.set(day, [...days.get(day) ?? [], row]);
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([day, on]) => ({ day, rows: on }));
}

/**
 * Reads pages from `offset` until `want` of them match on their words or the API has no more. A page can come back with
 * fewer rows that count than it holds, so a short page is never the end: only `has_more` says that. Once `isActive`
 * says the screen has moved on (a new word, or she left), it stops before the next page.
 */
export async function readMatches(load: (offset: number) => Promise<RecordPage>, query: string, offset: number, want = screenful, isActive: () => boolean = () => true) {
  const rows: BabyRecord[] = [];
  let kept = 0, more = true;
  for (let pages = 0; more && kept < want && pages < stepPages; pages++) {
    if (pages && !isActive()) break;
    const page = await load(offset);
    offset += page.items.length;
    rows.push(...page.items);
    kept += page.items.filter((row) => textMatches(row, query)).length;
    more = page.has_more && page.items.length > 0;
  }
  return { rows, offset, more };
}
