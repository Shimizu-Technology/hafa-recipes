import type { BabyRecord } from "./models";
import type { LaborRule } from "./labor-rule";
import type { Voice } from "./labor";
import { fewestForAverage, fullWords, inWindow, isBreak, isContractionTiming, lasted, lengthWords, minutesWords, plural, sessions, trendShare, windowStats, withGaps, type Spread } from "./contractions";
import { keyDate, recordDay, zoneParts } from "./tracker";

/**
 * What the timer shows about right now, and how its list is grouped. Display only: the alert (`labor-rule.ts`) judges her
 * rule on its own and never reads any of this. Rows come in as the screen lists them, newest first: each contraction
 * once, even when both phones timed it (`onceEach`). Every number is said in whole words ("3.5 minutes apart", "39
 * seconds long"), for anyone reading it tired, at any age.
 */

const minute = 60_000, hour = 60 * minute;
const time = (row: BabyRecord) => new Date(row.occurred_at).getTime();
const mean = (values: readonly number[]) => values.reduce((total, value) => total + value, 0) / values.length;
/**
 * "about 7 min 24 sec apart", "about 39 sec long": exact minutes and seconds in short form, never "7.4 minutes" (Leon,
 * Dec 13). VoiceOver hears the long form (`aboutApartSpoken`, `aboutLongSpoken`).
 */
export const aboutApart = (seconds: number) => `about ${rowDuration(seconds)} apart`;
export const aboutLong = (seconds: number) => `about ${rowDuration(seconds)} long`;
export const aboutApartSpoken = (seconds: number) => `about ${fullWords(seconds)} apart`;
export const aboutLongSpoken = (seconds: number) => `about ${fullWords(seconds)} long`;
/**
 * A header's numbers: only the stopped ones count and average (one still timing has no length yet, and its start alone
 * would pull the spacing), each with its own gap back. Averages need `fewestForAverage` behind them.
 */
function stoppedStats(stopped: number, lengths: readonly number[], gaps: readonly number[]): Spread {
  const enough = stopped >= fewestForAverage;
  return { count: stopped, averageSeconds: enough && lengths.length ? mean(lengths) : undefined, averageApart: enough && gaps.length >= fewestForAverage - 1 ? mean(gaps) : undefined };
}
/**
 * "~5 min": a summary's spacing, rounded to read at a glance. From 3 minutes, the nearest minute; under 3, the nearest half
 * minute ("~2½ min", "~1 min", "~½ min"). Summaries only: a row keeps its exact spacing, VoiceOver and the call sheet hear
 * the exact one, and nothing the alert reads is ever rounded.
 */
export function roughMinutes(seconds: number) {
  const minutes = seconds / 60;
  if (minutes >= 3) return `~${Math.round(minutes)} min`;
  const halves = Math.max(1, Math.round(minutes * 2)), whole = Math.floor(halves / 2);
  return `~${whole || ""}${halves % 2 ? "½" : ""} min`;
}
/** "~39 sec", a summary's length, to the nearest second; "~1 min 5 sec" past a minute. */
export function roughSeconds(seconds: number) { return `~${rowDuration(seconds)}`; }
/**
 * A row's exact spacing or length, short enough for its column: "44 sec", "3 min 56 sec", "4 min". Minutes and seconds in
 * words, so "3:56" can't be read as a time of day, and each number keeps its unit when a narrow column wraps it.
 */
export function rowDuration(seconds: number) {
  const whole = Math.max(0, Math.round(seconds)), m = Math.floor(whole / 60), r = whole % 60;
  return m ? (r ? `${m} min ${r} sec` : `${m} min`) : `${r} sec`;
}
/** A piece of a header's summary. Its numbers are `bold`, so they read first. */
export interface Part { text: string; bold?: boolean }
export const partsText = (parts: readonly Part[]) => parts.map((part) => part.text).join("");
/**
 * A header's summary, its count first: "6 · every ~7 min · ~39 sec each · 2 strong". Too few to average: "2 contractions".
 * One alone gives its own length: "1 contraction · 52 sec".
 */
function summaryParts(stats: Spread, strong: number, timing: boolean, alone?: number): Part[] {
  const parts: Part[] = [], add = (text: string, bold = false) => parts.push(bold ? { text, bold } : { text });
  if (!stats.count) add(timing ? "timing now" : "no end time");
  else if (stats.averageApart !== undefined || stats.averageSeconds !== undefined) {
    add(String(stats.count), true);
    if (stats.averageApart !== undefined) { add(" · every "); add(roughMinutes(stats.averageApart), true); }
    if (stats.averageSeconds !== undefined) { add(" · "); add(roughSeconds(stats.averageSeconds), true); add(" each"); }
  } else {
    add(String(stats.count), true); add(stats.count === 1 ? " contraction" : " contractions");
    if (alone !== undefined) { add(" · "); add(rowDuration(alone), true); }
  }
  if (strong) add(` · ${strong} strong`);
  return parts;
}
/** The same, exact and in whole words, for VoiceOver: "6 contractions, about 6 minutes 54 seconds apart, about 39 seconds long, 2 marked strong". */
function spokenSummary(stats: Spread, strong: number, timing: boolean, alone?: number) {
  return [stats.count ? plural(stats.count, "contraction") : timing ? "timing now" : "no end time",
    stats.averageApart === undefined ? "" : `about ${fullWords(stats.averageApart)} apart`,
    stats.averageSeconds !== undefined ? `about ${fullWords(stats.averageSeconds)} long` : alone !== undefined ? `${fullWords(alone)} long` : "",
    strong ? `${strong} marked strong` : ""].filter(Boolean).join(", ");
}
/** A length under this gets a quiet "short?" so it can be checked. It still counts. */
export const shortSeconds = 20;
/** The chart's reach: the last 2 hours. */
export const chartMs = 2 * hour;

/** "1 hour", "2 hours". */
const hoursWords = (hours: number) => plural(hours, "hour");
/** "Last hour", "Last 2 hours". */
export const lastWords = (hours: number) => hours === 1 ? "Last hour" : `Last ${hoursWords(hours)}`;
/**
 * Her rule and the same window of her timing, side by side, in the same units: two lines, and nothing that says whether one
 * meets the other. Always shown with the line to call if she isn't sure.
 */
export function ruleBeside(rule: LaborRule, newestFirst: readonly BabyRecord[], now: Date, voice: Voice = "mine") {
  const window = windowStats(newestFirst, now, rule.hours * hour), averaged = window.averageApart !== undefined && window.averageSeconds !== undefined,
    // Whose rule it is, as the rest of the timer says it: hers, Kami's on her partner's phone, or the family's.
    whose = typeof voice === "object" ? `${voice.name}’s rule` : voice === "neutral" ? "The rule" : "Your rule",
    minutes = Math.round(window.timedMinutes),
    numbers = !averaged ? `${plural(window.count, "contraction")} timed, too few to average`
      : `${aboutApart(window.averageApart!)} · ${aboutLong(window.averageSeconds!)} · timed for ${minutes} min`,
    numbersSpoken = !averaged ? numbers
      : `${aboutApartSpoken(window.averageApart!)}, ${aboutLongSpoken(window.averageSeconds!)}, timed for ${plural(minutes, "minute")}`;
  return {
    rule: `${whose}: ${rule.apart_min} min apart · ${rule.long_min} min long · for ${hoursWords(rule.hours)}.`,
    timing: `${lastWords(rule.hours)}: ${numbers}.`,
    spoken: `${whose}: ${plural(rule.apart_min, "minute")} apart, ${plural(rule.long_min, "minute")} long, for ${hoursWords(rule.hours)}. ${lastWords(rule.hours)}: ${numbersSpoken}.`,
  };
}

/** One line of the timer's list: a contraction, with the gap back to the one before unless that was a break. */
export interface Listed { record: BabyRecord; seconds?: number; apart?: number }
/** What sits between two contractions after a break. */
export interface Break { key: string; minutes: number }
/** "Break of 50 minutes", "Break of 1 hour 10 minutes". */
export const breakWords = (minutes: number) => `Break of ${fullWords(Math.round(minutes) * 60)}`;
/** Already in words, so VoiceOver says it as written. */
export const breakSpoken = breakWords;

/** An item in an hour's list: a contraction, or a break inside the hour. */
export type HourItem = { kind: "row"; key: string; row: Listed } | { kind: "break"; key: string; gap: Break };
export interface HourGroup {
  key: string;
  /** "11 PM", big on the left of its header. */
  label: string;
  /** "6 · every ~7 min · ~39 sec each · 2 strong", on the right, its numbers bold. */
  parts: Part[];
  /** Label and summary as plain text: "11 PM · 6 · every ~7 min · ~39 sec each". */
  header: string;
  /** Exact, in words: "11 PM to 12 AM, 6 contractions, about 6 minutes 54 seconds apart, about 39 seconds long". */
  spoken: string;
  stats: Spread;
  /** How many she marked strong in this hour. */
  strong: number;
  items: HourItem[];
  /** A break between this hour's oldest and the next older hour's newest. */
  breakAfter?: Break;
  /** Open on arrival and can't be closed: the newest hour, and any hour holding one of the newest `keepShown`. */
  pinned: boolean;
}
/** Never hidden: this many of the newest contractions, whatever hour they're in. */
export const keepShown = 5;

/** The family's clock: the hour, and a key unique to that hour (its date, and its offset, for an hour a clock change repeats). */
function hourIn(at: number, timeZone?: string | null) {
  const date = new Date(at);
  try {
    if (!timeZone) throw Error("No zone");
    const p = zoneParts(date, timeZone), offset = Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(at / minute) * minute) / minute);
    return { hour: p.hour, key: `${p.year}-${p.month}-${p.day}T${p.hour}@${offset}` };
  } catch {
    return { hour: date.getHours(), key: `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}T${date.getHours()}@${date.getTimezoneOffset()}` };
  }
}
/** "7 PM", "12 AM". */
const twelve = (h: number) => ({ h: h % 12 || 12, half: h < 12 ? "AM" : "PM" });
/** "11 PM", "12 AM": an hour by its start, as its header shows it. */
export function hourStart(h: number) { const { h: shown, half } = twelve(h); return `${shown} ${half}`; }
/** "7–8 PM", "11 AM–12 PM": the hour in full, as VoiceOver says it. */
export function hourLabel(h: number) {
  const from = twelve(h), to = twelve((h + 1) % 24);
  return from.half === to.half ? `${from.h}–${to.h} ${to.half}` : `${from.h} ${from.half}–${to.h} ${to.half}`;
}

/**
 * A session's contractions (newest first) by hour on the family's clock, newest hour first, with each break as a divider
 * where it fell: inside an hour, or between two. Each header gives the hour's count and averages (`spread`, with an
 * average only past `fewestForAverage`), spacing taken from each one's own gap back, so it matches the rows.
 */
export function hourGroups(newestFirst: readonly BabyRecord[], timeZone?: string | null, now = new Date()): HourGroup[] {
  const groups: (HourGroup & { gaps: number[]; rows: BabyRecord[]; lengths: number[]; timing: boolean; range: string })[] = [];
  newestFirst.forEach((record, index) => {
    const older = newestFirst[index + 1], broke = !!older && isBreak(record, older),
      apart = older && !broke ? (time(record) - time(older)) / 1000 : undefined,
      { hour: h, key } = hourIn(time(record), timeZone);
    let group = groups[groups.length - 1];
    if (group?.key !== key) {
      group = { key, label: hourStart(h), range: hourLabel(h), parts: [], header: "", spoken: "", stats: { count: 0 }, strong: 0, items: [], pinned: !groups.length, gaps: [], rows: [], lengths: [], timing: false };
      groups.push(group);
    }
    group.rows.push(record);
    if (record.data.strength === "strong") group.strong++;
    // Its numbers are the stopped ones'. One still going (or never stopped) is listed, and counts for nothing yet.
    const seconds = lasted(record);
    // "timing now" only for one still within the timing window; one left unended past it is "no end time".
    if (seconds === undefined) { if (isContractionTiming(record, now)) group.timing = true; }
    else { group.lengths.push(seconds); if (apart !== undefined) group.gaps.push(apart); }
    if (index < keepShown) group.pinned = true;
    group.items.push({ kind: "row", key: record.id, row: { record, seconds: lasted(record), apart } });
    if (broke) {
      const gap = { key: `break:${record.id}`, minutes: (time(record) - time(older)) / minute };
      // A break that runs into the hour before sits between the two hours, so it shows whether either is open.
      if (hourIn(time(older), timeZone).key === key) group.items.push({ kind: "break", key: gap.key, gap });
      else group.breakAfter = gap;
    }
  });
  return groups.map(({ gaps, rows: _, lengths, timing, range, ...group }) => {
    const stats = stoppedStats(lengths.length, lengths, gaps), parts = summaryParts(stats, group.strong, timing);
    return { ...group, stats, parts, header: `${group.label} · ${partsText(parts)}`, spoken: `${range.replace("–", " to ")}, ${spokenSummary(stats, group.strong, timing)}` };
  });
}
/** An item in the one-list view: a contraction, a break, or a thin divider where a new hour starts ("10 PM"), with no numbers. */
export type ListItem = HourItem | { kind: "hour"; key: string; label: string; spoken: string };
/**
 * The same contractions as the hours (`hourGroups`), as one list, newest first: each hour opens with a thin divider
 * carrying its time, so she doesn't lose her place, and every break stays where it fell.
 */
export function oneListItems(hours: readonly HourGroup[]): ListItem[] {
  return hours.flatMap((group): ListItem[] => [
    { kind: "hour", key: `hour:${group.key}`, label: group.label, spoken: group.spoken.slice(0, group.spoken.indexOf(",")) },
    ...group.items,
    ...(group.breakAfter ? [{ kind: "break" as const, key: group.breakAfter.key, gap: group.breakAfter }] : []),
  ]);
}
/** Whether an hour shows its contractions: a pinned one always; another as she left it on this visit, closed to start. */
export const hourOpen = (group: Pick<HourGroup, "key" | "pinned">, opened: Readonly<Record<string, boolean>>) => group.pinned || !!opened[group.key];

/** One point on the spacing chart: when a contraction started, and how far apart from the one before it (start to start). */
export interface SpacingPoint { at: number; apart: number; seconds?: number; afterBreak: boolean; strong: boolean }
/**
 * The stopped contractions of the last `ms`, oldest first, each with its spacing from the one before. The first after a
 * break starts a new line, with no spacing drawn across the break.
 */
export function spacingPoints(newestFirst: readonly BabyRecord[], now: Date, ms = chartMs): SpacingPoint[] {
  const rows = inWindow(newestFirst, now, ms);
  return rows.slice(0, -1).map((record, index) => {
    const older = rows[index + 1];
    return { at: time(record), apart: (time(record) - time(older)) / 1000, seconds: lasted(record), afterBreak: isBreak(record, older), strong: record.data.strength === "strong" };
  }).reverse();
}
/** How the chart's spacing moved, from its first third to its last: words for VoiceOver, as the line reads. */
export function spacingSummary(points: readonly SpacingPoint[]) {
  const drawn = points.filter((point) => !point.afterBreak);
  if (drawn.length < fewestForAverage) return "Spacing over the last 2 hours: too few to show a pattern";
  const third = Math.max(1, Math.floor(drawn.length / 3)), first = mean(drawn.slice(0, third).map((p) => p.apart)), last = mean(drawn.slice(-third).map((p) => p.apart)),
    change = (last - first) / first,
    way = change <= -trendShare ? "getting closer" : change >= trendShare ? "getting farther apart" : "about steady";
  // Only the points drawn: the first after a break isn't on the line, so it isn't counted either.
  const strong = drawn.filter((point) => point.strong).length;
  return `Spacing over the last 2 hours, ${way}: from about ${fullWords(first)} to about ${fullWords(last)} apart${strong ? `, ${strong} marked strong` : ""}`;
}

/** Under Start and Stop's notice: what makes a length right. */
export const timingHint = "Tap Start when it begins and Stop when it fully eases.";

/** The family's clock at an instant: "4:21" and "AM". The phone's clock if the zone can't be read. */
function clockAt(at: number, timeZone?: string | null) {
  const date = new Date(at);
  let hour = date.getHours(), minutes = date.getMinutes();
  try { if (timeZone) ({ hour, minute: minutes } = zoneParts(date, timeZone)); } catch { /* the phone's clock */ }
  return { time: `${hour % 12 || 12}:${String(minutes).padStart(2, "0")}`, half: hour < 12 ? "AM" : "PM" };
}
/** "4:21 AM", or "1:10–2:05 PM" and "11:40 AM–12:10 PM" from the first start to the last. */
export function spanLabel(from: number, to: number, timeZone?: string | null) {
  const a = clockAt(from, timeZone), b = clockAt(to, timeZone);
  if (a.time === b.time && a.half === b.half) return `${a.time} ${a.half}`;
  return a.half === b.half ? `${a.time}–${b.time} ${b.half}` : `${a.time} ${a.half}–${b.time} ${b.half}`;
}

/** An earlier stretch of timing: a session, newest first, its rows and breaks, and one line that sums it up. */
export interface Stretch { key: string; day: string; rows: BabyRecord[]; items: HourItem[]; label: string; parts: Part[]; summary: string; spoken: string; pinned: boolean; count: number }
/** An earlier day: its stretches, newest first, and one line that sums it up. */
export interface Day { key: string; label: string; stretches: Stretch[]; count: number; parts: Part[]; summary: string; spoken: string; pinned: boolean }

/** A session's rows, newest first, with each break as a divider, as the current one's are. */
export function stretchItems(newestFirst: readonly BabyRecord[]): HourItem[] {
  return withGaps(newestFirst).flatMap((gap) => [{ kind: "row" as const, key: gap.record.id, row: gap },
    ...gap.breakBefore === undefined ? [] : [{ kind: "break" as const, key: `break:${gap.record.id}`, gap: { key: `break:${gap.record.id}`, minutes: gap.breakBefore / 60 } }]]);
}
/** "4:21 AM · 1 contraction · 0:52 long", "1:10–2:05 PM · 8 contractions · about 6:02 apart · about 0:45 long · 2 strong". */
export function stretchWords(newestFirst: readonly BabyRecord[], timeZone?: string | null) {
  const first = new Date(newestFirst[newestFirst.length - 1].occurred_at).getTime(), last = new Date(newestFirst[0].occurred_at).getTime(),
    lengths: number[] = [], gaps: number[] = [];
  newestFirst.forEach((row, index) => {
    const seconds = lasted(row), older = newestFirst[index + 1];
    if (seconds === undefined) return;
    lengths.push(seconds);
    if (older && !isBreak(row, older)) gaps.push((time(row) - time(older)) / 1000);
  });
  const stats = stoppedStats(lengths.length, lengths, gaps), strong = newestFirst.filter((row) => row.data.strength === "strong").length, span = spanLabel(first, last, timeZone),
    // One alone has its own length, not an average of one.
    alone = lengths.length === 1 && newestFirst.length === 1 ? lengths[0] : undefined,
    label = spanLabel(first, first, timeZone), parts = summaryParts(stats, strong, false, alone);
  return { label, parts, summary: `${label} · ${partsText(parts)}`, spoken: `${span.replace("–", " to ")}, ${spokenSummary(stats, strong, false, alone)}`, count: stats.count };
}
/** "Thu, Dec 10". */
export const dayLabel = (key: string) => keyDate(key).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

/**
 * Every contraction before the current session, for the timer's "Earlier today" and "Earlier days": each session (a
 * gap of over 2 hours starts one) is a stretch, and each stretch belongs to the day it started on the family's clock, so
 * one that runs past midnight stays whole, under the day it began. With no session going, the newest stretch is open and
 * can't be closed, so the newest contractions are never folded away.
 */
export function earlierGroups(newestFirst: readonly BabyRecord[], current: readonly BabyRecord[], now: Date, timeZone?: string | null) {
  const today = recordDay(now.toISOString(), timeZone), currentId = current[0]?.id;
  const stretches: Stretch[] = sessions(newestFirst).filter((one) => one[0].id !== currentId).map((rows, index) => ({
    key: `s:${rows[0].id}`, day: recordDay(rows[rows.length - 1].occurred_at, timeZone), rows, items: stretchItems(rows), ...stretchWords(rows, timeZone),
    pinned: !current.length && index === 0,
  }));
  const days: Day[] = [];
  for (const stretch of stretches.filter((one) => one.day !== today)) {
    const day = days[days.length - 1];
    if (day?.key === `d:${stretch.day}`) day.stretches.push(stretch);
    else days.push({ key: `d:${stretch.day}`, label: dayLabel(stretch.day), stretches: [stretch], count: 0, parts: [], summary: "", spoken: "", pinned: false });
  }
  for (const day of days) {
    day.count = day.stretches.reduce((total, one) => total + one.count, 0);
    day.pinned = day.stretches.some((one) => one.pinned);
    const strong = day.stretches.reduce((total, one) => total + one.rows.filter((row) => row.data.strength === "strong").length, 0);
    const stretchCount = day.stretches.length === 1 ? "1 stretch" : `${day.stretches.length} stretches`;
    day.parts = [{ text: String(day.count), bold: true }, { text: `${day.count === 1 ? " contraction" : " contractions"} · ${stretchCount}${strong ? ` · ${strong} strong` : ""}` }];
    day.summary = `${day.label} · ${partsText(day.parts)}`;
    day.spoken = [day.label, plural(day.count, "contraction"), stretchCount, strong ? `${strong} marked strong` : ""].filter(Boolean).join(", ");
  }
  return { today: stretches.filter((one) => one.day === today), days };
}
/** How many earlier days show at first, and how many more each "Show earlier days" adds. */
export const daysPerPage = 7;
