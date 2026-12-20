import type { BabyRecord } from "./models";
import { hasPoo } from "./care-format";
import { trackerFor } from "./trackers";
import { dayRange, dayTitle, recordDay } from "./tracker";

export const statTitles = {
  feeding: "Feeds", spit_up: "Spit-ups", diaper: "Diapers", sleep: "Sleep", contraction: "Contractions", kick_session: "Kicks", custom: "Your logs",
};
export type StatKind = keyof typeof statTitles;
export const statFilters = {
  diaper: ["All", "Poo", "Pee", "Dry"],
  // "Breast" is nursing, as older links say it. Breast milk and Formula are bottles.
  feeding: ["All", "Breast", "Breast milk", "Formula"],
};
/** Filters a link can still open with (Compare days' bottles), shown as one more chip only then. */
export const feedExtras = ["Bottle", "Other"];
const filterWords: Record<string, string> = { Breast: "Nursing", Bottle: "All bottles", Other: "Other feeds" };
export const filterLabel = (value: string) => filterWords[value] ?? value;

// Clip partial days to the server's original interval, including a rolling 24 hours.
export function statWindow(range: { start: string; end: string }, day?: string, zone?: string | null) {
  const bounds = day && dayRange(day, zone);
  const from = Math.max(Date.parse(range.start), bounds ? Date.parse(bounds.from) : -Infinity);
  const to = Math.min(Date.parse(range.end), bounds ? Date.parse(bounds.to) : Infinity);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 94 * 86400000) return null;
  return { from, to };
}

// Same overlap rule as care_rows in the API.
export const sleepLookback = 48 * 3600000;

export type StatRange = { from: number; to: number; statsFrom?: number };
export const sleepStart = (range: StatRange) => (range.statsFrom ?? range.from) - sleepLookback;

export function matchesStat(row: BabyRecord, kind: StatKind, child: string | null, owner: string,
  range: StatRange, filter: string) {
  const at = Date.parse(row.occurred_at), d = row.data;
  if (row.kind !== kind || !Number.isFinite(at) || at >= range.to) return false;
  if (kind === "custom") {
    return at >= range.from && !row.child_id && (row.created_by === owner || row.created_by === undefined)
      && trackerFor(row)?.about === "her" && (filter === "All" || d.label === filter);
  }
  if ((row.child_id ?? null) !== child) return false;
  if (at < range.from) return kind === "sleep" && at >= sleepStart(range) && (!d.end_at || Date.parse(d.end_at) > range.from);
  if (filter === "All") return true;
  if (kind === "diaper") return filter === "Poo" ? hasPoo(d.type) : filter === "Pee" ? d.type === "wet" || d.type === "both" : d.type === "dry";
  if (kind !== "feeding") return false;
  if (filter === "Breast milk" || filter === "Formula") return d.method === "bottle" && d.contents === (filter === "Formula" ? "formula" : "breast_milk");
  // Like the API's other_count: any feed that isn't nursing or a bottle, a missing method included.
  if (filter === "Other") return d.method !== "breast" && d.method !== "bottle";
  return d.method === filter.toLowerCase();
}

export function statRows(rows: readonly BabyRecord[], kind: StatKind, child: string | null, owner: string,
  range: StatRange, filter: string) {
  return rows.filter(row => matchesStat(row, kind, child, owner, range, filter));
}

const nouns: Record<StatKind, [string, string]> = {
  feeding: ["feed", "feeds"], spit_up: ["entry", "entries"], diaper: ["diaper", "diapers"], sleep: ["sleep", "sleeps"], contraction: ["contraction", "contractions"],
  kick_session: ["session", "sessions"], custom: ["entry", "entries"],
};
export const statCount = (n: number, kind: StatKind) => `${n} ${nouns[kind][n === 1 ? 0 : 1]}`;

/**
 * Rows under the day each happened on, in the family's zone and the order given: "Today · 6 feeds". Only the first `limit`
 * rows are listed, but a day's count is all of its rows, so a day cut short by "Show older entries" still says its total.
 */
export function statDays(rows: readonly BabyRecord[], kind: StatKind, today: string, zone?: string | null, limit = Infinity) {
  const days = new Map<string, BabyRecord[]>();
  for (const row of rows) {
    const key = recordDay(row.occurred_at, zone), list = days.get(key);
    if (list) list.push(row); else days.set(key, [row]);
  }
  let left = limit;
  return [...days].flatMap(([key, list]) => {
    const shown = list.slice(0, Math.max(0, left));
    left -= shown.length;
    return shown.length ? [{ key, title: dayTitle(key, today), count: statCount(list.length, kind), rows: shown }] : [];
  });
}
