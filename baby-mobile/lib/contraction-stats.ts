import type { BabyRecord } from "./models";
import type { LaborRule } from "./labor-rule";
import { clockWords, fewestForAverage, inWindow, isBreak, lasted, plural, secondsWords, sessions, spread, trendShare, windowStats, withGaps, type Spread } from "./contractions";
import { keyDate, recordDay, zoneParts } from "./tracker";

/**
 * What the timer shows about right now, and how its list is grouped. Display only: the alert (`labor-rule.ts`) judges her
 * rule on its own and never reads any of this. Rows come in as the screen lists them, newest first: both parents' rows,
 * each one as it was saved. The screen doesn't merge two phones' timings of one contraction, so neither does this.
 */

const minute = 60_000, hour = 60 * minute;
const time = (row: BabyRecord) => new Date(row.occurred_at).getTime();
const mean = (values: readonly number[]) => values.reduce((total, value) => total + value, 0) / values.length;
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
export function ruleBeside(rule: LaborRule, newestFirst: readonly BabyRecord[], now: Date) {
  const window = windowStats(newestFirst, now, rule.hours * hour);
  const numbers = window.averageApart === undefined || window.averageSeconds === undefined
    ? `${plural(window.count, "contraction")} timed, too few to average`
    : `${clockWords(window.averageApart)} apart · ${clockWords(window.averageSeconds)} long · ${Math.round(window.timedMinutes)} min timed`;
  return {
    rule: `Your rule: ${rule.apart_min} min apart · ${rule.long_min} min long · for ${hoursWords(rule.hours)}.`,
    timing: `${lastWords(rule.hours)}: ${numbers}.`,
  };
}

/** One line of the timer's list: a contraction, with the gap back to the one before unless that was a break. */
export interface Listed { record: BabyRecord; seconds?: number; apart?: number }
/** What sits between two contractions after a break. */
export interface Break { key: string; minutes: number }
/** "50 min break", "1 h 10 min break". */
export const breakWords = (minutes: number) => `${secondsWords(Math.round(minutes) * 60)} break`;
/** "50 min break" is said as "50 minute break". */
export const breakSpoken = (minutes: number) => breakWords(minutes).replace(" min ", " minute ").replace(/^(\d+) h /, "$1 hour ");

/** An item in an hour's list: a contraction, or a break inside the hour. */
export type HourItem = { kind: "row"; key: string; row: Listed } | { kind: "break"; key: string; gap: Break };
export interface HourGroup {
  key: string;
  /** "7–8 PM". */
  label: string;
  /** "7–8 PM · 14 contractions · about 3:50 apart · about 0:44 long · 3 strong". */
  header: string;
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
/** "7–8 PM", "11 AM–12 PM". */
export function hourLabel(h: number) {
  const from = twelve(h), to = twelve((h + 1) % 24);
  return from.half === to.half ? `${from.h}–${to.h} ${to.half}` : `${from.h} ${from.half}–${to.h} ${to.half}`;
}

/**
 * A session's contractions (newest first) by hour on the family's clock, newest hour first, with each break as a divider
 * where it fell: inside an hour, or between two. Each header gives the hour's count and averages (`spread`, with an
 * average only past `fewestForAverage`), spacing taken from each one's own gap back, so it matches the rows.
 */
export function hourGroups(newestFirst: readonly BabyRecord[], timeZone?: string | null): HourGroup[] {
  const groups: (HourGroup & { gaps: number[]; rows: BabyRecord[] })[] = [];
  newestFirst.forEach((record, index) => {
    const older = newestFirst[index + 1], broke = !!older && isBreak(record, older),
      apart = older && !broke ? (time(record) - time(older)) / 1000 : undefined,
      { hour: h, key } = hourIn(time(record), timeZone);
    let group = groups[groups.length - 1];
    if (group?.key !== key) {
      group = { key, label: hourLabel(h), header: "", spoken: "", stats: { count: 0 }, strong: 0, items: [], pinned: !groups.length, gaps: [], rows: [] };
      groups.push(group);
    }
    group.rows.push(record);
    if (record.data.strength === "strong") group.strong++;
    if (apart !== undefined) group.gaps.push(apart);
    if (index < keepShown) group.pinned = true;
    group.items.push({ kind: "row", key: record.id, row: { record, seconds: lasted(record), apart } });
    if (broke) {
      const gap = { key: `break:${record.id}`, minutes: (time(record) - time(older)) / minute };
      // A break that runs into the hour before sits between the two hours, so it shows whether either is open.
      if (hourIn(time(older), timeZone).key === key) group.items.push({ kind: "break", key: gap.key, gap });
      else group.breakAfter = gap;
    }
  });
  return groups.map(({ gaps, rows, ...group }) => {
    const lengths = spread(rows), count = rows.length,
      stats = { count, averageSeconds: lengths.averageSeconds, averageApart: count >= fewestForAverage && gaps.length >= fewestForAverage - 1 ? mean(gaps) : undefined };
    return {
      ...group, stats,
      header: [group.label, plural(count, "contraction"), stats.averageApart === undefined ? "" : `about ${clockWords(stats.averageApart)} apart`, stats.averageSeconds === undefined ? "" : `about ${clockWords(stats.averageSeconds)} long`, group.strong ? `${group.strong} strong` : ""].filter(Boolean).join(" · "),
      spoken: [group.label.replace("–", " to "), plural(count, "contraction"), stats.averageApart === undefined ? "" : `about ${secondsWords(stats.averageApart)} apart`, stats.averageSeconds === undefined ? "" : `about ${secondsWords(stats.averageSeconds)} long`, group.strong ? `${group.strong} marked strong` : ""].filter(Boolean).join(", "),
    };
  });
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
  const strong = points.filter((point) => point.strong).length;
  return `Spacing over the last 2 hours, ${way}: from about ${secondsWords(first)} to about ${secondsWords(last)} apart${strong ? `, ${strong} marked strong` : ""}`;
}

/** Under Start and Stop's notice: what makes a length right. */
export const timingHint = "Tap Start when it begins and Stop when it fully eases.";
/** Over the list: a row opens its times in one tap. */
export const fixHint = "Tap one to fix its times.";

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
export interface Stretch { key: string; day: string; rows: BabyRecord[]; items: HourItem[]; summary: string; spoken: string; pinned: boolean }
/** An earlier day: its stretches, newest first, and one line that sums it up. */
export interface Day { key: string; label: string; stretches: Stretch[]; count: number; summary: string; spoken: string; pinned: boolean }

/** A session's rows, newest first, with each break as a divider, as the current one's are. */
export function stretchItems(newestFirst: readonly BabyRecord[]): HourItem[] {
  return withGaps(newestFirst).flatMap((gap) => [{ kind: "row" as const, key: gap.record.id, row: gap },
    ...gap.breakBefore === undefined ? [] : [{ kind: "break" as const, key: `break:${gap.record.id}`, gap: { key: `break:${gap.record.id}`, minutes: gap.breakBefore / 60 } }]]);
}
/** "4:21 AM · 1 contraction · 0:52 long", "1:10–2:05 PM · 8 contractions · about 6:02 apart · about 0:45 long · 2 strong". */
export function stretchWords(newestFirst: readonly BabyRecord[], timeZone?: string | null) {
  const first = new Date(newestFirst[newestFirst.length - 1].occurred_at).getTime(), last = new Date(newestFirst[0].occurred_at).getTime(),
    stats = spread(newestFirst), one = newestFirst.length === 1 ? lasted(newestFirst[0]) : undefined,
    strong = newestFirst.filter((row) => row.data.strength === "strong").length, span = spanLabel(first, last, timeZone);
  return {
    summary: [span, plural(newestFirst.length, "contraction"), stats.averageApart === undefined ? "" : `about ${clockWords(stats.averageApart)} apart`,
      one !== undefined ? `${clockWords(one)} long` : stats.averageSeconds === undefined ? "" : `about ${clockWords(stats.averageSeconds)} long`, strong ? `${strong} strong` : ""].filter(Boolean).join(" · "),
    spoken: [span.replace("–", " to "), plural(newestFirst.length, "contraction"), stats.averageApart === undefined ? "" : `about ${secondsWords(stats.averageApart)} apart`,
      one !== undefined ? `${secondsWords(one)} long` : stats.averageSeconds === undefined ? "" : `about ${secondsWords(stats.averageSeconds)} long`, strong ? `${strong} marked strong` : ""].filter(Boolean).join(", "),
  };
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
    else days.push({ key: `d:${stretch.day}`, label: dayLabel(stretch.day), stretches: [stretch], count: 0, summary: "", spoken: "", pinned: false });
  }
  for (const day of days) {
    day.count = day.stretches.reduce((total, one) => total + one.rows.length, 0);
    day.pinned = day.stretches.some((one) => one.pinned);
    const strong = day.stretches.reduce((total, one) => total + one.rows.filter((row) => row.data.strength === "strong").length, 0);
    day.summary = [day.label, day.stretches.length === 1 ? "1 stretch" : `${day.stretches.length} stretches`, plural(day.count, "contraction"), strong ? `${strong} strong` : ""].filter(Boolean).join(" · ");
    day.spoken = day.summary.replaceAll(" · ", ", ");
  }
  return { today: stretches.filter((one) => one.day === today), days };
}
/** How many earlier days show at first, and how many more each "Show earlier days" adds. */
export const daysPerPage = 7;
