import type { BabyRecord, DeviceState, Kind, RecordData } from "./models";
import { bottleTotal, bottleUnit, diaperColorSwatches, duration, type PoopColor } from "./care-format";
import { mutationRecordId, pendingRecords } from "./outbox";
import { clockIn, dayRange, keyDate, recordDay, type CareDay } from "./tracker";
import { trackerFor } from "./trackers";

import { spitUpCountsLine, type SpitUpCounts } from "./spit-up";

/** One range as the API works it out. Every number here comes from `GET /care/stats`. */

export interface StatsDay extends Omit<CareDay, "dots" | "feeding" | "sleep" | "diapers"> {
  partial: boolean;
  diapers: CareDay["diapers"] & {
    color_counts?: Partial<Record<PoopColor, number>>;
    texture_counts?: Partial<Record<NonNullable<RecordData["texture"]>, number>>;
  };
  spit_ups?: SpitUpCounts;
  feeding: { count: number; left: number; right: number; both: number; bottle_ml: number; bottle_oz: number; breast_minutes: number };
  sleep: { total_minutes: number; longest_minutes: number; spans?: NonNullable<CareDay["sleep"]["spans"]> };
  contractions: { count: number; timed: number; average_seconds: number | null };
  kicks: { sessions: number; movements: number };
  /** Her own logs that day. From this release of the API on. */
  own?: { count: number };
}
export interface OwnLog { label: string; count: number; latest_title: string; latest_at: string; latest_value?: number | null; latest_unit?: string | null }
/** The newest one as she entered it: a weight's number and unit, or the words in the title. */
export const ownLatest = ({ latest_title, latest_value, latest_unit }: OwnLog) => (typeof latest_value === "number" ? [latest_value, latest_unit].filter(Boolean).join(" ") : latest_title);
export interface CareStats {
  spit_ups?: SpitUpCounts;
  range: { kind: string; start: string; end: string };
  complete: boolean;
  days: StatsDay[];
  feeding: { count: number; average_per_day: number | null; average_gap_minutes: number | null; longest_gap_minutes?: number | null; left: number; right: number; both: number;
    /** Feeds from a bottle, and the bottles themselves, each once however many feeds it took. An older API leaves `bottles` out. */
    bottle_count: number; bottles?: number; bottle_ml: number; bottle_oz: number;
    /** What was in the bottles that say. An older API leaves it out. */
    bottle_contents?: Partial<Record<BottleContents, { count: number; bottles?: number; ml: number; oz: number }>>;
    /** Feeds by kind, adding up to the count. An older API leaves them out. */
    breast_count?: number; formula_count?: number; breast_milk_count?: number; other_count?: number; breast_minutes: number; timed_breast_feeds: number; unknown_end_feeds: number; days_logged: number; days_total: number };
  diapers: { count: number; pee: number; poo: number; dry: number; average_per_day: number | null; days_logged: number; days_total: number };
  sleep: { total_minutes: number; average_minutes_per_day: number | null; longest_minutes: number; sleeps: number; open: { record_id: string; started_at: string }[]; unusable: number; days_logged: number; days_total: number };
  contractions: { count: number; timed: number; average_seconds: number | null };
  kicks: { sessions: number; movements: number };
  own?: { count: number; logs: OwnLog[] };
}
type BottleContents = "formula" | "breast_milk";
export const bottlesUsed = ({ bottles, bottle_count }: CareStats["feeding"]) => bottles ?? bottle_count;
/** Formula next to breast milk, then the bottles logged before it could be said. Nothing until one bottle says. */
export function bottleSplit(feeding: CareStats["feeding"]) {
  const held = (contents: BottleContents) => { const { count = 0, bottles = count, ml = 0, oz = 0 } = feeding.bottle_contents?.[contents] ?? {}; return { count: bottles, ml, oz }; },
    formula = held("formula"), milk = held("breast_milk");
  if (formula.count + milk.count === 0) return null;
  // Every part in the unit of the whole range, so they can be added up by eye.
  const unit = bottleUnit({ ml: feeding.bottle_ml, oz: feeding.bottle_oz }),
    unmarked = Math.max(0, bottlesUsed(feeding) - formula.count - milk.count),
    parts = [{ name: "Formula", ...formula }, { name: "Breast milk", ...milk }].map((part) => ({ ...part, total: bottleTotal(part, unit) })),
    items = parts.map((part) => [`${part.name} ${part.count}`, part.total?.text].filter(Boolean).join(" · "));
  return {
    values: [formula.count, milk.count, unmarked],
    items: unmarked ? [...items, `Not marked ${unmarked}`] : items,
    spoken: [...parts.map((part) => [`${part.name} ${part.count === 1 ? "1 bottle" : `${part.count} bottles`}`, part.total?.spoken].filter(Boolean).join(", ")), unmarked ? `${unmarked} not marked` : ""].filter(Boolean).join("; "),
  };
}

/**
 * Whole percents that add up to exactly 100: each part rounded down, then the points left over go to the parts that lost
 * the most in rounding (the earlier part on a tie). Rounding each on its own gives 33 + 33 + 33 = 99.
 */
export function wholePercents(parts: readonly number[]) {
  const whole = parts.reduce((sum, n) => sum + n, 0);
  if (whole <= 0) return parts.map(() => 0);
  // What each part loses in rounding, kept as a whole-number remainder: fractions like 2/3 compare equal only that way.
  const lost = parts.map((n) => (100 * n) % whole), shares = parts.map((n, i) => Math.round((100 * n - lost[i]) / whole));
  let left = 100 - shares.reduce((sum, n) => sum + n, 0);
  for (const index of parts.map((n, i) => i).sort((x, y) => lost[y] - lost[x] || x - y)) {
    if (left <= 0) break;
    shares[index]++;
    left--;
  }
  return shares;
}
/**
 * Every feed by kind, counted: nursing, breast-milk bottles, formula, then the rest (other feeds, and bottles that
 * didn't say what was in them). Nothing from an API that doesn't count nursing yet.
 */
export function feedingMix(feeding: CareStats["feeding"]) {
  const { count, breast_count, breast_milk_count = 0, formula_count = 0, other_count = 0 } = feeding;
  if (breast_count === undefined || !count) return null;
  const unmarked = Math.max(0, feeding.bottle_count - formula_count - breast_milk_count),
    rest = other_count + unmarked,
    restName = other_count && unmarked ? "Other or not marked" : other_count ? "Other" : "Bottle not marked",
    parts = [["Nursing", breast_count], ["Breast milk", breast_milk_count], ["Formula", formula_count], [restName, rest]] as const,
    values = parts.map(([, n]) => n),
    // Shared out over the parts themselves, so the percents shown always add up to 100.
    percents = wholePercents(values),
    shown = parts.map(([name, n], index) => ({ name, n, share: `${percents[index]}%` })).filter(({ n }, index) => n > 0 || index < 3),
    items = shown.map(({ name, n, share }) => `${name} ${n} (${share})`),
    spoken = `Feeding mix, by number of feeds: ${shown.map(({ name, n, share }) => `${name}, ${n === 1 ? "1 feed" : `${n} feeds`}, ${share}`).join("; ")}`;
  return { values, items, spoken, rest: rest > 0 };
}

/**
 * A whole `total` over `days`, to one decimal exactly as the API's Python `round(total / days, 1)` gives it, so a number
 * worked out here never reads a tenth off one from the API beside it. Python rounds the float `total / days`: on an exact
 * tie, half to even (25 over 4 days is 6.25, so 6.2); on a tie the float can't hold, by the side it was stored on (63
 * over 20 is 3.15, stored just under, so 3.1). Everything else goes to the nearest tenth.
 */
export function apiAverage(total: number, days: number) {
  const twenty = 20 * total, twoDays = 2 * days;
  // Not halfway between tenths: the nearest tenth, in whole numbers, floor((20·total + days) / (2·days)).
  if (twenty % days !== 0 || (twenty / days) % 2 === 0) return (twenty + days - ((twenty + days) % twoDays)) / twoDays / 10;
  // total / days is exactly (2·below + 1) / 20. Which side the float landed: 20·x − tie, exactly, as 16x and 4x are exact
  // and their sum's rounding error is recovered (the larger first). Its sign survives the last addition.
  const tie = twenty / days, below = (tie - 1) / 2, x = total / days, a = 16 * x, b = 4 * x, sum = a + b,
    side = (sum - tie) + (b - (sum - a));
  return (below + (side > 0 || (side === 0 && below % 2 === 1) ? 1 : 0)) / 10;
}

/** Per finished day with any of it logged, as the API works out its averages: to one decimal. Nothing before a full day is logged. */
export function perLoggedDay(days: readonly StatsDay[], logged: (day: StatsDay) => boolean, value: (day: StatsDay) => number) {
  const counted = days.filter((day) => !day.partial && logged(day));
  return counted.length ? apiAverage(counted.reduce((sum, day) => sum + value(day), 0), counted.length) : null;
}

/**
 * A day's diapers stacked so the bar is as tall as its count: pee only, then any with poo (a diaper with both is drawn
 * there), then dry. The pee and poo totals still count a diaper with both in each.
 */
export function diaperStack({ count, pee, poo, dry }: { count: number; pee: number; poo: number; dry: number }) {
  const both = Math.min(pee, poo, Math.max(0, pee + poo + dry - count)), peeOnly = pee - both;
  return {
    values: [peeOnly, poo, dry],
    both,
    spoken: both ? `${peeOnly} pee only, ${poo - both} poo only, ${both} with both, ${dry} dry` : `${pee} pee, ${poo} poo, ${dry} dry`,
  };
}
/** What the API can be asked for. Stats asks for calendar days, and the last 24 hours beside today. */
export type StatsChoice = { range: "24h" | "7d" | "30d" } | { range: "custom"; from: string; to: string };

export function diaperColorsForDay({ diapers }: StatsDay) {
  return diaperColorSwatches.flatMap(({ value, fill }) => {
    const count = diapers.color_counts?.[value] ?? 0;
    return count > 0 ? [{ color: value, fill, count }] : [];
  });
}

const maxCustomDays = 92;

/** "based on 6 logged days of 7". A day with nothing logged isn't a zero, so it's never in an average. */
export const basedOn = (logged: number, total: number) => `based on ${logged} logged day${logged === 1 ? "" : "s"} of ${total}`;
/** What an average rests on. Before any finished day has a log, there's nothing yet to rest it on. */
export function averageNote(logged: number, total: number, partial = false) {
  if (!logged) return "starts after a full day is logged";
  if (!partial) return basedOn(logged, total);
  const days = logged === total ? `${logged} ${logged === 1 ? "day" : "days"}` : `${logged} of ${total} days`;
  return `avg without today (${days})`;
}
/** Expands "avg" for VoiceOver while keeping the visible line short on a 390pt phone. */
export const spokenAverageNote = (text: string) => text.replace(/^avg\b/, "average");

const andList = (names: readonly string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] ?? "");
/** What Stats adds up, in words, for the ones with a button. */
function statWords(on: readonly string[], left: { feeds: boolean; diapers: boolean; sleep: boolean; kicks: boolean; contractions: boolean; own: boolean }) {
  const has = (...ids: string[]) => on.some((id) => ids.includes(id));
  return [left.feeds && has("breast", "bottle") && "feeds", left.diapers && has("diaper") && "diapers", left.sleep && has("sleep") && "sleep",
    left.kicks && has("kicks") && "kicks", left.contractions && has("contractions") && "contractions",
    left.own && has("feeling", "my_weight", "blood_pressure", "vitamins") && "your own logs"].filter(Boolean) as string[];
}
/** A blank range: what will fill it, by what she has a button for. */
export function blankStats(on: readonly string[]) {
  const words = statWords(on, { feeds: true, diapers: true, sleep: true, kicks: true, contractions: true, own: true });
  if (!words.length) return "What you log will add up here.";
  const said = andList(words);
  return `${said[0].toUpperCase()}${said.slice(1)} will add up here as you log them.`;
}
/** "Nothing logged today yet", for one day or several. */
export const nothingLogged = (day: string | null, today: string) => `Nothing logged ${!day ? "in these days" : day === today ? "today yet" : "this day"}`;
/** What has a button and nothing in these days, in place of an empty chart. A tracker she's switched off just isn't mentioned. */
export function nothingYet(stats: CareStats, on: readonly string[], nothing: string) {
  const words = statWords(on, { feeds: !stats.feeding.count, diapers: !stats.diapers.count, sleep: !stats.sleep.total_minutes && !stats.sleep.open.length && !stats.sleep.unusable,
    kicks: !stats.kicks.sessions, contractions: !stats.contractions.count, own: !stats.own?.count });
  return words.length ? `${nothing}: ${andList(words)}.` : "";
}

/** Why these dates can't be asked for, in the API's own words, or nothing. */
export function customProblem(from: string, to: string, today: string, limit = maxCustomDays) {
  if (from > to) return "Choose a start before the end";
  if (from > today) return "Choose dates that have already started";
  const days = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
  return days >= limit ? `Choose ${limit} days or fewer` : null;
}

const statKinds: readonly Kind[] = ["feeding", "sleep", "diaper", "spit_up", "contraction", "kick_session", "custom"];
const time = (iso: string) => new Date(iso).getTime();

/**
 * How many queued entries could move these numbers: this baby's, in these days, as they were or as they'll be. Stats
 * never adds them in, since this phone can't tell what the API already has. One kept on this phone on purpose isn't waiting.
 */
export function waitingEntries(state: DeviceState, childId: string | null, stats: CareStats, timeZone?: string | null) {
  const from = time(stats.range.start), last = stats.days.at(-1),
    // A rolling range keeps moving, so what's been logged since it was read belongs to it too.
    to = stats.range.kind === "24h" ? Infinity : time(last ? dayRange(last.date, timeZone).to : stats.range.end),
    // Her own logs have no baby, and count whichever baby is on screen. Nothing else of that kind is added up.
    mine = (row: BabyRecord) => row.kind === "custom" ? !row.child_id && trackerFor(row)?.about === "her" : row.child_id === childId,
    inside = (row?: BabyRecord) => !!row && statKinds.includes(row.kind) && mine(row) && time(row.occurred_at) < to
      // A sleep can run into the range from before it.
      && (row.kind === "sleep" && (!row.data.end_at || time(row.data.end_at) > from) || time(row.occurred_at) >= from),
    shown = pendingRecords(state), ids = new Set<string>();
  for (const change of state.outbox) {
    if (change.localOnly || change.type === "import" || change.type === "child_birth") continue;
    const id = mutationRecordId(change), find = (rows: BabyRecord[]) => rows.find((row) => row.id === id);
    if (id && (inside(find(state.records) ?? (change.type === "delete" ? change.record : undefined)) || inside(find(shown)))) ids.add(id);
  }
  return ids.size;
}

/** The one line that says these numbers may be behind, or nothing when they aren't. */
export function statsNote(fetchedAt: Date, behind: boolean, waiting: number, timeZone?: string | null, now = new Date()) {
  if (!behind && !waiting) return null;
  const day = recordDay(fetchedAt.toISOString(), timeZone),
    on = day === recordDay(now.toISOString(), timeZone) ? "" : `${keyDate(day).toLocaleDateString(undefined, { month: "short", day: "numeric" })}, `;
  return `Showing numbers from ${on}${clockIn(fetchedAt, timeZone)}.${waiting ? ` ${waiting} ${waiting === 1 ? "entry is" : "entries are"} still waiting to sync.` : ""}`;
}

/** A sleep cut at this day's midnight, so its hours are shared with the day before or after. */
export function splitAtMidnight(day: StatsDay, timeZone?: string | null, records: readonly { id: string; occurred_at: string; data?: { end_at?: unknown } }[] = []) {
  const { from, to } = dayRange(day.date, timeZone), start = time(from), end = time(to), byId = new Map(records.map((row) => [row.id, row]));
  return (day.sleep.spans ?? []).some((span) => {
    // The API clips each span to the day, so a sleep that only touches midnight looks the same as one across it:
    // the record, when it's here, says which. Without it, a span at the edge still counts as crossing.
    const row = byId.get(span.record_id), stop = typeof row?.data?.end_at === "string" ? time(row.data.end_at) : NaN;
    if (row && Number.isFinite(stop)) return time(row.occurred_at) < start || stop > end;
    return time(span.from) <= start || time(span.to) >= end;
  });
}

/**
 * Longest sleep for a single day: the whole sleep's length when this phone holds every midnight-crossing record,
 * and otherwise the API's clipped length flagged so the label can honestly say "longest today". `crosses` says that stretch
 * ran past either midnight, so it can be longer than the day's own total.
 */
export function longestSleep(stats: CareStats, single: boolean, timeZone?: string | null, records: readonly { id: string; occurred_at: string; data?: { end_at?: unknown } }[] = []) {
  const reported = stats.sleep.longest_minutes;
  if (!single || reported <= 0 || !stats.days[0]) return { minutes: reported, clipped: false, crosses: false };
  const day = stats.days[0], spans = day.sleep.spans ?? [];
  if (!spans.length) return { minutes: reported, clipped: false, crosses: false };
  const { from, to } = dayRange(day.date, timeZone), start = time(from), end = time(to),
    byId = new Map(records.map((row) => [row.id, row])), intervals: [number, number][] = [];
  for (const span of spans) {
    const a = time(span.from), b = time(span.to), edge = a <= start || b >= end,
      row = byId.get(span.record_id), began = row ? time(row.occurred_at) : NaN,
      stop = typeof row?.data?.end_at === "string" ? time(row.data.end_at) : NaN;
    if (row && Number.isFinite(began) && Number.isFinite(stop) && stop > began) intervals.push([began, stop]);
    else if (edge) return { minutes: reported, clipped: true, crosses: false };
    else if (Number.isFinite(a) && Number.isFinite(b) && b > a) intervals.push([a, b]);
  }
  // Merge overlapping sleeps as the API does so a night logged twice still gives one stretch.
  intervals.sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of intervals) {
    const last = merged.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  const [a, b] = merged.reduce((best, each) => each[1] - each[0] > best[1] - best[0] ? each : best, [0, 0]), whole = (b - a) / 60_000;
  return { minutes: Math.max(reported, whole), clipped: false, crosses: whole >= reported && (a < start || b > end) };
}

/**
 * The last 24 hours in a line, which is how a pediatrician asks and what's useful just after midnight, when today has
 * hardly begun. A night's sleep is whole here. Only what was logged, and nothing when nothing was.
 */
export function last24(stats: CareStats) {
  const { feeding, diapers, sleep, contractions, kicks, spit_ups } = stats, n = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`,
    milk = bottleTotal({ ml: feeding.bottle_ml, oz: feeding.bottle_oz }),
    spitUps = spitUpCountsLine(spit_ups),
    longest = sleep.sleeps > 1 ? `, longest ${duration(sleep.longest_minutes)}` : "",
    parts = ([
      milk && [`${milk.text} in bottles`, `${milk.spoken} in bottles`],
      feeding.count > 0 && n(feeding.count, "feed"),
      feeding.breast_minutes > 0 && `${duration(feeding.breast_minutes)} nursing`,
      spitUps && [spitUps, spitUps.replaceAll(" · ", ", ")],
      diapers.count > 0 && `${diapers.pee} pee`,
      diapers.count > 0 && `${diapers.poo} poo`,
      diapers.dry > 0 && `${diapers.dry} dry`,
      sleep.total_minutes > 0 && `${duration(sleep.total_minutes)} of sleep${longest}`,
      contractions.count > 0 && n(contractions.count, "contraction"),
      kicks.sessions > 0 && `${n(kicks.movements, "movement")} in ${n(kicks.sessions, "kick count")}`,
    ].filter(Boolean) as (string | [string, string])[]).map((part) => (typeof part === "string" ? [part, part] : part));
  return parts.length ? { text: parts.map(([text]) => text).join(" · "), spoken: parts.map(([, spoken]) => spoken).join(", ") } : null;
}
