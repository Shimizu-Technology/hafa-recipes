import type { BabyRecord } from "./models";
import { hasPoo } from "./care-format";
import { trackerFor } from "./trackers";
import { dayRange } from "./tracker";

export const statTitles = {
  feeding: "Feeds", diaper: "Diapers", sleep: "Sleep", contraction: "Contractions", kick_session: "Kicks", custom: "Your logs",
};
export type StatKind = keyof typeof statTitles;
export const statFilters = {
  diaper: ["All", "Poo", "Pee", "Dry"],
  feeding: ["All", "Breast", "Bottle", "Other"],
};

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
  return kind === "feeding" && d.method === filter.toLowerCase();
}

export function statRows(rows: readonly BabyRecord[], kind: StatKind, child: string | null, owner: string,
  range: StatRange, filter: string) {
  return rows.filter(row => matchesStat(row, kind, child, owner, range, filter));
}
