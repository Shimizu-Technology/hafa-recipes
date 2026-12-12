import type { BabyRecord, RecordData } from "./models";
import { instant, newestFirst } from "./feed-reducer";
import { reduceSession } from "./session-actions";
import { friendlyTime } from "./care-format";
import { recordDay } from "./tracker";

/** A contraction nobody stopped isn't still going after this long. It stays saved, with no end. */
export const contractionLimit = 30 * 60_000;
/** Past 12 hours, the last contraction is from another session, not a live gap to display on Start. */
export const recentGapLimit = 12 * 60 * 60_000;
const hour = 60 * 60_000;
const time = (iso: string) => new Date(iso).getTime();

/** Over 2 hours from one start to the next, she stopped timing and came back to it: a new session. */
export const sessionGap = 2 * hour;
const sameSession = (later: BabyRecord, earlier: BabyRecord) => {
  const gap = time(later.occurred_at) - time(earlier.occurred_at);
  return Number.isFinite(gap) && gap >= 0 && gap <= sessionGap;
};
export function ownContractions(rows: readonly BabyRecord[], childId: string | null) {
  return rows.filter((row) => row.kind === "contraction" && row.child_id === childId).sort(newestFirst);
}
/** Whether this contraction is still within the live timing window (unended and under 30 minutes old). */
export function isContractionTiming(row: BabyRecord, now = new Date()) {
  if (row.kind !== "contraction" || row.data.end_at) return false;
  const elapsed = now.getTime() - time(row.occurred_at);
  return Number.isFinite(elapsed) && elapsed < contractionLimit;
}
/** Every contraction still being timed, newest first. Two phones can each start one, and none is hidden. */
export function runningContractions(rows: readonly BabyRecord[], childId: string | null, now = new Date()) {
  return ownContractions(rows, childId).filter((row) => isContractionTiming(row, now));
}
/** How long one lasted, in seconds. Nothing without an end. */
export function lasted(row: BabyRecord) {
  return row.data.end_at ? Math.max(0, (time(row.data.end_at) - time(row.occurred_at)) / 1000) : undefined;
}
/** Time since the latest contraction started (and its duration, if stopped), for the Start button between contractions. */
export function sinceLastContraction(newestFirst: readonly BabyRecord[], now = new Date()) {
  const latest = newestFirst[0];
  if (!latest) return null;
  const elapsedMs = now.getTime() - time(latest.occurred_at);
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs >= recentGapLimit) return null;
  return { sinceStart: elapsedMs / 1000, lastDuration: lasted(latest) };
}
/** Gap in seconds from the previous contraction's start to this running contraction's start, in the same session. */
export function runningGap(newestFirst: readonly BabyRecord[], running: BabyRecord) {
  const index = newestFirst.findIndex((row) => row.id === running.id);
  const before = index >= 0 ? newestFirst[index + 1] : undefined;
  return before && sameSession(running, before) ? (time(running.occurred_at) - time(before.occurred_at)) / 1000 : undefined;
}
/** Two saves that start within this of each other are one contraction: both phones timed it, or a tap landed twice. */
export const sameContractionMs = 60_000;
/**
 * What the timer counts and lists: each contraction once. Two saves starting within `sameContractionMs` of the one kept
 * (never chained) are the same contraction, so the count and spacing aren't doubled when both parents time it. The one
 * kept is a stopped one over one with no end, then the longer. Display only: the alert judges each person's own timing
 * (`labor-rule.ts`) and never reads this.
 */
export function onceEach(newestFirst: readonly BabyRecord[]) {
  const kept: BabyRecord[] = [];
  for (const row of newestFirst) {
    const last = kept[kept.length - 1];
    if (last && Math.abs(time(last.occurred_at) - time(row.occurred_at)) <= sameContractionMs) {
      const a = lasted(last), b = lasted(row);
      if (a === undefined ? b !== undefined : b !== undefined && b > a) kept[kept.length - 1] = row;
      continue;
    }
    kept.push(row);
  }
  return kept;
}
/** The contractions timed together, each session newest first, and the newest session first. */
export function sessions(newestFirst: readonly BabyRecord[]) {
  const all: BabyRecord[][] = [];
  newestFirst.forEach((record, index) => {
    if (index && sameSession(newestFirst[index - 1], record)) all[all.length - 1].push(record);
    else all.push([record]);
  });
  return all;
}
/** The session still going: its newest one started under 2 hours ago. Empty between sessions. */
export function currentSession(newestFirst: readonly BabyRecord[], now = new Date()) {
  const latest = newestFirst[0];
  if (!latest) return [];
  const ago = now.getTime() - time(latest.occurred_at);
  return Number.isFinite(ago) && ago <= sessionGap ? sessions(newestFirst)[0] : [];
}
/**
 * The gap beside each one: from the start of the one before to its own start, never across sessions. Over
 * `stretchBreakMs` it's a break (`breakBefore`, in seconds), not spacing, and has no `apart`.
 */
export function withGaps(newestFirst: readonly BabyRecord[]) {
  return newestFirst.map((record, index) => {
    const before = newestFirst[index + 1], gap = before && sameSession(record, before) ? (time(record.occurred_at) - time(before.occurred_at)) / 1000 : undefined,
      broke = gap !== undefined && gap * 1000 > stretchBreakMs;
    return { record, seconds: lasted(record), apart: broke ? undefined : gap, breakBefore: broke ? gap : undefined };
  });
}
/** How long she rested before this one: from the end of the one before, in the same session, to its start. */
export function restBefore(newestFirst: readonly BabyRecord[], record: BabyRecord) {
  const index = newestFirst.findIndex((row) => row.id === record.id), before = index >= 0 ? newestFirst[index + 1] : undefined;
  if (!before?.data.end_at || !sameSession(record, before)) return undefined;
  const rest = time(record.occurred_at) - time(before.data.end_at);
  return Number.isFinite(rest) && rest >= 0 ? rest / 1000 : undefined;
}
/**
 * A gap of more than this from one start to the next is a break, not spacing: she rested, slept or stopped timing, and a
 * new stretch begins. 20 minutes is past any spacing a care team times (early labor runs 5 to 20 minutes apart), so a
 * break never drags an average out, and real spacing is never cut. The list shows it as "50 min break", and no average
 * counts it. Display only: the alert's own gaps are in labor-rule.ts.
 */
export const stretchBreakMs = 20 * 60_000;
/** The gaps between neighbours (newest first), start to start in seconds, that aren't breaks. */
export function spacings(newestFirst: readonly BabyRecord[]) {
  return newestFirst.slice(1).flatMap((older, index) => {
    const gap = time(newestFirst[index].occurred_at) - time(older.occurred_at);
    return gap > stretchBreakMs ? [] : [gap / 1000];
  });
}
/** A session's count and averages, its spacing leaving out breaks. It reports them and never says what they mean. */
export function sessionStats(session: readonly BabyRecord[]) {
  const timed = session.flatMap((row) => { const seconds = lasted(row); return seconds === undefined ? [] : [seconds]; }), gaps = spacings(session);
  return {
    count: session.length,
    averageSeconds: timed.length ? timed.reduce((total, seconds) => total + seconds, 0) / timed.length : undefined,
    averageApart: gaps.length ? gaps.reduce((total, gap) => total + gap, 0) / gaps.length : undefined,
    /** How many breaks the spacing leaves out. */
    breaks: Math.max(0, session.length - 1 - gaps.length),
  };
}
const minute = 60_000;
const mean = (values: readonly number[]) => values.reduce((total, value) => total + value, 0) / values.length;
/** Fewer than this many in a window, and it shows no averages: two contractions are one gap, not a pattern. */
export const fewestForAverage = 3;
/** The windows the timer leads with. */
export const lastHourMs = hour, lastHalfHourMs = 30 * minute;

/** Whether the gap from `older`'s start to `newer`'s start is a break. */
export const isBreak = (newer: BabyRecord, older: BabyRecord) => time(newer.occurred_at) - time(older.occurred_at) > stretchBreakMs;

export interface Spread {
  count: number;
  /** In seconds. Nothing with fewer than `fewestForAverage`. */
  averageSeconds?: number;
  /** Start to start, in seconds, leaving out breaks. Nothing with fewer than `fewestForAverage`. */
  averageApart?: number;
}
/**
 * The count and averages of these contractions (newest first): lengths of the stopped ones, and spacing start to start
 * between neighbours, leaving out breaks. An average needs `fewestForAverage` contractions behind it.
 */
export function spread(rows: readonly BabyRecord[]): Spread {
  const lengths = rows.flatMap((row) => { const seconds = lasted(row); return seconds === undefined ? [] : [seconds]; }), gaps = spacings(rows);
  return {
    count: rows.length,
    averageSeconds: lengths.length >= fewestForAverage ? mean(lengths) : undefined,
    averageApart: gaps.length >= fewestForAverage - 1 ? mean(gaps) : undefined,
  };
}

export interface Window extends Spread {
  /** From the first start to the last end in the window, in minutes, at most the window's length. */
  timedMinutes: number;
  /** Her notes in the window: how many she marked at all and how many strong, and where she was for those she said. */
  marked: number;
  strong: number;
  up: number;
  lying: number;
}
export type Strength = NonNullable<RecordData["strength"]>;
export type Position = NonNullable<RecordData["position"]>;
export const strengthWords: Record<Strength, string> = { mild: "Mild", medium: "Medium", strong: "Strong" };
export const positionWords: Record<Position, string> = { up: "Up and moving", lying: "Lying down" };
/** Where she was for the next one: what she last picked, on the newest contraction, so she isn't asked each time. */
export const stickyPosition = (newestFirst: readonly BabyRecord[]): Position | undefined => newestFirst[0]?.data.position ?? undefined;
/**
 * The stopped contractions that started in the `ms` before `now` (a start exactly `ms` ago counts), newest first. One still
 * being timed, or never stopped, isn't in it: it has no length, and its start alone would skew the spacing.
 */
export function inWindow(newestFirst: readonly BabyRecord[], now: Date, ms: number, until = now.getTime()) {
  const from = until - ms;
  return newestFirst.filter((row) => { const at = time(row.occurred_at); return at >= from && at <= until && lasted(row) !== undefined && !isContractionTiming(row, now); });
}
export function windowStats(newestFirst: readonly BabyRecord[], now: Date, ms: number, until = now.getTime()): Window {
  const rows = inWindow(newestFirst, now, ms, until), ends = rows.map((row) => new Date(row.data.end_at!).getTime()),
    count = (keep: (row: BabyRecord) => boolean) => rows.filter(keep).length;
  return {
    ...spread(rows), timedMinutes: rows.length ? Math.min(ms, Math.max(...ends) - time(rows[rows.length - 1].occurred_at)) / minute : 0,
    marked: count((row) => !!row.data.strength), strong: count((row) => row.data.strength === "strong"),
    up: count((row) => row.data.position === "up"), lying: count((row) => row.data.position === "lying"),
  };
}

export type Trend = "closer" | "farther" | "same";
/** Spacing that changed by less than this share of the hour before is about the same. */
export const trendShare = 0.1;
/** The last hour's spacing against the hour before's, when both have averages. Words only for what was measured. */
export function trendOf(last: Spread, before: Spread): Trend | undefined {
  if (last.averageApart === undefined || before.averageApart === undefined) return undefined;
  const change = (last.averageApart - before.averageApart) / before.averageApart;
  return change <= -trendShare ? "closer" : change >= trendShare ? "farther" : "same";
}
export const trendWords: Record<Trend, string> = {
  closer: "Closer together than the hour before",
  farther: "Farther apart than the hour before",
  same: "About the same spacing as the hour before",
};

/** The last hour, the last 30 minutes, the hour before, and how the spacing moved: what the top of the timer and the call sheet lead with. */
export function nowStats(newestFirst: readonly BabyRecord[], now: Date) {
  const last = windowStats(newestFirst, now, lastHourMs), before = windowStats(newestFirst, now, lastHourMs, now.getTime() - lastHourMs - 1);
  return { hour: last, half: windowStats(newestFirst, now, lastHalfHourMs), before, trend: trendOf(last, before) };
}
export type NowStats = ReturnType<typeof nowStats>;

export const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
/** "16 contractions, about 3 min 32 sec apart, about 39 sec long", or that there are too few to average. */
export function spreadWords({ count, averageApart, averageSeconds }: Spread, noun = "contraction") {
  if (!count) return `no ${noun}s timed`;
  const parts = [averageApart === undefined ? "" : `about ${fullWords(averageApart)} apart`, averageSeconds === undefined ? "" : `about ${fullWords(averageSeconds)} long`].filter(Boolean);
  return parts.length ? [plural(count, noun), ...parts].join(", ") : `${plural(count, noun)}, too few to average`;
}
/** "45 sec", "5 min 10 sec", "1 h 4 min". */
export function secondsWords(seconds: number) {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${whole} sec`;
  if (whole < 3600) return `${Math.floor(whole / 60)} min${whole % 60 ? ` ${whole % 60} sec` : ""}`;
  return `${Math.floor(whole / 3600)} h${Math.floor((whole % 3600) / 60) ? ` ${Math.floor((whole % 3600) / 60)} min` : ""}`;
}
/**
 * "45 seconds", "5 minutes 10 seconds", "1 hour 4 minutes": `secondsWords` with every unit spelled out, for the timer and
 * its call sheet, read by anyone, tired, at any age. Other screens keep their short forms.
 */
export function fullWords(seconds: number) {
  const whole = Math.max(0, Math.round(seconds)), unit = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (whole < 60) return unit(whole, "second");
  if (whole < 3600) return [unit(Math.floor(whole / 60), "minute"), whole % 60 ? unit(whole % 60, "second") : ""].filter(Boolean).join(" ");
  return [unit(Math.floor(whole / 3600), "hour"), Math.floor((whole % 3600) / 60) ? unit(Math.floor((whole % 3600) / 60), "minute") : ""].filter(Boolean).join(" ");
}
/** Spacing as minutes to the tenth, "3.5": the big number on the timer, read without knowing "3:32" means minutes. */
export const minutesNumber = (seconds: number) => { const tenths = Math.round(seconds / 6); return tenths % 10 ? (tenths / 10).toFixed(1) : String(tenths / 10); };
/** "3.5 minutes", "1 minute". */
export const minutesWords = (seconds: number) => { const n = minutesNumber(seconds); return `${n} minute${n === "1" ? "" : "s"}`; };
/** A length in whole seconds, "39 seconds": the big number on the timer. */
export const lengthWords = (seconds: number) => { const n = Math.max(0, Math.round(seconds)); return `${n} second${n === 1 ? "" : "s"}`; };
/** "1:02" and "4:48", for the timer's narrow columns. Words are for reading aloud. */
export function clockWords(seconds: number) {
  const whole = Math.max(0, Math.round(seconds)), h = Math.floor(whole / 3600), m = Math.floor((whole % 3600) / 60), s = String(whole % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
/** "39w 3d", as a nurse asks for it. */
export const weeksDays = ({ week, day }: { week: number; day: number }) => `${week}w ${day}d`;
/** The second line of a contraction anywhere it's listed. */
export function contractionDetail(row: BabyRecord, now = new Date()) {
  const seconds = lasted(row);
  if (seconds !== undefined) return secondsWords(seconds);
  return isContractionTiming(row, now) ? "Timing now" : "No end time";
}

/**
 * What to read out on the phone to labor and delivery: the last hour and the last 30 minutes first (`nowStats`), how the
 * spacing moved, then the whole session, then the newest few. Measurements only, and nothing about what they mean.
 */
export function callSheet(session: readonly BabyRecord[], progress: { week: number; day: number } | null | undefined, now = new Date(), timeZone?: string | null, partial = false,
  everything: readonly BabyRecord[] = session, mayBeMore = false) {
  const gaps = withGaps(session);
  return {
    // The nurse asks when they started: the first contraction today, on the family's clock, whichever session it's in.
    firstToday: firstTodayWords(everything, now, timeZone, mayBeMore),
    progress: progress ?? null,
    // When the session runs past what's loaded, its start isn't known, so it isn't given.
    began: session.length && !partial ? friendlyTime(session[session.length - 1].occurred_at, now, timeZone) : "",
    partial: partial && session.length > 0,
    stats: sessionStats(session),
    // Every row in the last 2 hours is in the session still going, so its rows are all the windows need.
    now: nowStats(session, now),
    recent: gaps.slice(0, 5).map(({ record, seconds, apart, breakBefore }) => ({ id: record.id, at: friendlyTime(record.occurred_at, now, timeZone), seconds, apart, breakBefore })),
  };
}
export type CallSheet = ReturnType<typeof callSheet>;
/** The earliest contraction that started today on the family's clock (rows newest first), or nothing. */
export function firstToday(newestFirst: readonly BabyRecord[], now = new Date(), timeZone?: string | null) {
  const today = recordDay(now.toISOString(), timeZone);
  return [...newestFirst].reverse().find((row) => row.kind === "contraction" && recordDay(row.occurred_at, timeZone) === today);
}
/**
 * "4:21 AM", the first one today, said as definite only when today's history is all here. `mayBeMore`: the API had more
 * than was read. Then, if the oldest one read is itself from today, today may have begun earlier: "4:21 AM or earlier".
 */
export function firstTodayWords(newestFirst: readonly BabyRecord[], now = new Date(), timeZone?: string | null, mayBeMore = false) {
  const first = firstToday(newestFirst, now, timeZone);
  if (!first) return "";
  const oldest = newestFirst[newestFirst.length - 1], cut = mayBeMore && recordDay(oldest.occurred_at, timeZone) === recordDay(now.toISOString(), timeZone);
  return `${friendlyTime(first.occurred_at, now, timeZone)}${cut ? " or earlier" : ""}`;
}
/** One line about one contraction, for the call. */
export const callSheetLine = ({ at, seconds, apart, breakBefore }: CallSheet["recent"][number]) =>
  [at, seconds === undefined ? "no end time" : `${fullWords(seconds)} long`, apart === undefined ? "" : `${fullWords(apart)} apart`,
    breakBefore === undefined ? "" : `after a break of ${fullWords(Math.round(breakBefore / 60) * 60)}`].filter(Boolean).join(", ");
/** What a summary of a session longer than what's loaded says instead of when timing began. */
export const coverage = (count: number) => `Summary covers the last ${count} contractions`;
/**
 * Whether this session may have begun before the oldest one loaded: the API said there was more than was read (or its
 * pages overlapped), and the session reaches the oldest. Its count, averages and start then cover only what's loaded.
 */
export const sessionCutOff = (newestFirst: readonly BabyRecord[], session: readonly BabyRecord[], incomplete: boolean) =>
  incomplete && session.length > 0 && session[session.length - 1].id === newestFirst[newestFirst.length - 1]?.id;
/** "Strong: 4 of 16", once she's marked any in the window. */
export const strongWords = ({ marked, strong, count }: Window) => marked ? `Strong: ${strong} of ${count}` : "";
/** Where she was, from the ones she said: "lying down", "mostly up and moving", or both. Nothing if she said for none. */
export function whereWords({ up, lying }: Pick<Window, "up" | "lying">) {
  if (!up && !lying) return "";
  if (!up || !lying) return lying ? "lying down" : "up and moving";
  return lying > up ? "mostly lying down" : up > lying ? "mostly up and moving" : "some up and moving, some lying down";
}
/** "4 of 16 marked strong; mostly lying down", for the call: her notes, said back as counts. */
export function notesWords(window: Window) {
  return [window.marked ? `${window.strong} of ${window.count} marked strong` : "", whereWords(window)].filter(Boolean).join("; ");
}
/** "1 break over 20 min left out", for the session's spacing. */
export const breaksLeftOut = (breaks: number) => breaks ? `${breaks} break${breaks === 1 ? "" : "s"} over ${stretchBreakMs / 60_000} minutes left out` : "";
/** The whole session in one line, after the last hour: its count, then its averages, breaks left out of the spacing. */
export function sessionWords({ count, averageSeconds, averageApart, breaks }: CallSheet["stats"]) {
  return [`${count} contraction${count === 1 ? "" : "s"}`, averageApart === undefined ? "" : `average apart ${fullWords(averageApart)}${breaks ? ` (${breaksLeftOut(breaks)})` : ""}`,
    averageSeconds === undefined ? "" : `average length ${fullWords(averageSeconds)}`].filter(Boolean).join(", ");
}
/**
 * The same plain text for Copy and for Share. `water` is her water breaking from the last two days (`recentWater`), as
 * the care team asks it: when, then what she chose of amount, color and odor.
 */
export function callSheetText(sheet: CallSheet, symptoms = "", water?: { at: string; words: string; falseAlarm?: boolean }, hospital: readonly string[] = []) {
  const { count } = sheet.stats, { hour, half, trend } = sheet.now;
  return [
    "Contraction timing",
    sheet.progress && `Pregnancy: ${sheet.progress.week} weeks${sheet.progress.day ? ` ${sheet.progress.day} day${sheet.progress.day === 1 ? "" : "s"}` : ""}`,
    // A false alarm is said as one, and only when there's no real one to give (`recentWater`).
    water && `${water.falseAlarm ? "Possible water break (false alarm)" : "Water broke"}: ${[water.at, water.words].filter(Boolean).join(", ")}`,
    ...hospital,
    count > 0 && `Last hour: ${spreadWords(hour)}`,
    count > 0 && !!notesWords(hour) && `Last hour notes: ${notesWords(hour)}`,
    count > 0 && `Last 30 minutes: ${spreadWords(half)}`,
    trend && trendWords[trend],
    count > 0 && "Spacing is measured start to start.",
    sheet.firstToday && `First contraction today: ${sheet.firstToday}`,
    sheet.began && `Timed since ${sheet.began}`,
    sheet.partial ? `${coverage(count)}: ${sessionWords(sheet.stats)}` : count ? `Since then: ${sessionWords(sheet.stats)}` : sheet.firstToday ? "Nothing timed in this session yet" : "No contractions timed yet",
    sheet.recent.length > 0 && `Last ${sheet.recent.length}, newest first:\n${sheet.recent.map(callSheetLine).join("\n")}`,
    symptoms.trim() && `Other symptoms: ${symptoms.trim()}`,
  ].filter(Boolean).join("\n");
}

/**
 * Once stopped with the timer, a contraction's end follows only its stops, or an end set by hand after (`end_set`): the
 * API keeps that over a saved one. So its end changes only through its own action (`setEndChange`, #887). One logged
 * without the timer keeps its end in what's saved.
 */
export const endFollowsStops = (record: Pick<BabyRecord, "data"> | undefined) => !!record?.data.session_actions?.length;
/** A timed contraction that has stopped, so its end can be set by hand. One reopened by an undone stop has none to change. */
export const endSettable = (record: Pick<BabyRecord, "data"> | undefined) => endFollowsStops(record) && !!record!.data.end_at;
/**
 * The end she chose in Edit for a timed contraction, or nothing if it's still the one its stops (or end set before) give,
 * held to its start as the API holds it. Worked out from the copy the draft opened with, so a change from the other phone
 * since isn't mistaken for hers.
 */
export function chosenEnd(draft: Pick<BabyRecord, "data" | "occurred_at">) {
  const given = reduceSession(draft.data.session_actions, draft.data.end_set).end_at, end = draft.data.end_at;
  if (!endFollowsStops(draft) || !end || !given) return undefined;
  return instant(end) === Math.max(instant(given), instant(draft.occurred_at)) ? undefined : end;
}
/**
 * What an edit of a timed contraction saves: the end, stops and set end as they are on this phone, whatever the draft
 * shows. Its new end goes by its own action instead, so an Undo of that shows the end it had at once.
 */
export function withTimerEnd(data: RecordData, stored: Pick<BabyRecord, "data"> | undefined): RecordData {
  if (!endFollowsStops(stored)) return data;
  const { end_set: _, ...rest } = data, { session_actions, end_at, end_set } = stored!.data;
  return { ...rest, session_actions, end_at, ...(end_set ? { end_set } : {}) };
}
/**
 * The end a timed contraction's stops give before it's held to its start, as the API works it out: `reduce_session` in
 * api/app/domains/baby/sessions.py, mirrored by `reduceSession` (the earliest stop still standing).
 */
export const stopTime = (record: Pick<BabyRecord, "data">) => reduceSession(record.data.session_actions).end_at;
/**
 * A contraction the timer touched keeps the start the timer set. `with_session` (sessions.py) works the end out again
 * on every save and holds an end before the start to the start, so any new start can move the end on both phones,
 * including through a conflict replay (see sync.tsx). Its end changes by its own action (`endSettable`).
 */
export const startLocked = (record: Pick<BabyRecord, "data"> | undefined) => endFollowsStops(record);
export const timerSetTimes = "This contraction’s start is set by the timer.";
/** Why a timed contraction's new start can't be saved, or nothing. */
export function timedStartProblem(record: Pick<BabyRecord, "data" | "occurred_at"> | undefined, start: string) {
  if (!startLocked(record)) return "";
  return instant(start) === instant(record!.occurred_at) ? "" : timerSetTimes;
}
/** Why a contraction's edited times can't be saved, or nothing. */
export function contractionEndProblem(start: string, end: string | null | undefined, now = new Date()) {
  if (!end) return "";
  if (time(end) <= time(start)) return "A contraction has to end after it starts.";
  if (time(end) > now.getTime() + 60_000) return "That time hasn’t happened yet. Choose an earlier one.";
  return "";
}

export const doctorNoteTitle = "What my doctor told me";
/** The newest copy of her note for this baby. Two phones offline could each make one; the newest is the one she last wrote. */
export function doctorNote(rows: readonly BabyRecord[], childId: string | null) {
  return rows.filter((row) => row.kind === "journal" && row.child_id === childId && row.title === doctorNoteTitle && row.data.provenance === "clinician_instruction").sort(newestFirst)[0];
}
