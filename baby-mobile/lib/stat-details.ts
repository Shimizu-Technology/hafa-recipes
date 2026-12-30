import { bottleFinder } from "./bottle-leftover";
import type { BabyRecord } from "./models";
import { bottleTotal, duration, hasPoo } from "./care-format";
import { countSpitUps, spitUpCountsLine } from "./spit-up";
import { trackerFor } from "./trackers";
import { dayRange, dayTitle, mergedMs, recordDay } from "./tracker";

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

/** A list's window, from its link. Nothing for one that can't be read or is longer than Stats goes. */
export function statWindow(range: { start: string; end: string }) {
  const from = Date.parse(range.start), to = Date.parse(range.end);
  return Number.isFinite(from) && Number.isFinite(to) && to > from && to - from <= 94 * 86400000 ? { from, to } : null;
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
 * What these rows add up to, as Stats counts them: "8 feeds · 620 mL in 5 bottles · 45 min nursing". It follows the
 * filter, since it's these rows. Sleep's hours are the part inside `range`, overlaps once; without a range they're left out.
 */
export function statTotals(rows: readonly BabyRecord[], kind: StatKind, range?: StatRange) {
  if (kind === "spit_up" && rows.length) {
    const text = spitUpCountsLine(countSpitUps(rows));
    return { text, spoken: text.replaceAll(" · ", ", ") };
  }
  const usable = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0,
    add = (values: unknown[]) => values.filter(usable).reduce((sum, value) => sum + value, 0), data = rows.map((row) => row.data),
    of = (types: string[]) => data.filter((one) => types.includes(one.type as string)).length, parts: [string, string][] = [], say = (text: string, spoken = text) => parts.push([text, spoken]);
  say(statCount(rows.length, kind));
  if (kind === "feeding") {
    const bottles = data.filter((one) => one.method === "bottle"), oz = (one: BabyRecord["data"]) => one.unit === "oz",
      milk = bottleTotal({ ml: Math.round(add(bottles.filter((one) => !oz(one)).map((one) => one.amount)) * 10) / 10, oz: Math.round(add(bottles.filter(oz).map((one) => one.amount)) * 10) / 10 }),
      held = new Set(rows.filter((row) => row.data.method === "bottle").map(bottleFinder(rows))).size,
      count = `${held} bottle${held === 1 ? "" : "s"}`,
      nursed = add(data.filter((one) => one.method === "breast" && one.state !== "unknown_end").map((one) => one.duration_minutes));
    if (milk) say(`${milk.text} in ${count}`, `${milk.spoken} in ${count}`);
    if (nursed) say(`${duration(nursed)} nursing`);
  }
  if (kind === "diaper" && rows.length) {
    say(`${of(["wet", "both"])} pee`);
    say(`${of(["dirty", "both"])} poo`);
    if (of(["dry"])) say(`${of(["dry"])} dry`);
  }
  if (kind === "sleep" && range) {
    const minutes = mergedMs(rows.flatMap((row) => (row.data.end_at ? [[row.occurred_at, row.data.end_at] as const] : [])),
      new Date(range.from).toISOString(), new Date(range.to).toISOString(), new Date(range.to)) / 60_000;
    if (minutes) say(duration(minutes));
  }
  if (kind === "kick_session" && rows.length) say(`${add(data.map((one) => one.count))} movements`);
  return { text: parts.map(([text]) => text).join(" · "), spoken: parts.map(([, spoken]) => spoken).join(", ") };
}

/**
 * Rows under the day each happened on, in the family's zone and the order given: "Today · 6 feeds · 480 mL in 4 bottles". Only the first `limit`
 * rows are listed, but a day's totals are all of its rows, so a day cut short by "Show older entries" still says them.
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
    return shown.length ? [{ key, title: dayTitle(key, today), total: statTotals(list, kind), rows: shown }] : [];
  });
}
