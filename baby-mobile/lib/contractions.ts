import type { BabyRecord, RecordData } from "./models";
import { instant, newestFirst } from "./feed-reducer";
import { reduceSession } from "./session-actions";
import { friendlyTime } from "./care-format";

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
/** The gap beside each one: from the start of the one before to its own start, never across sessions. */
export function withGaps(newestFirst: readonly BabyRecord[]) {
  return newestFirst.map((record, index) => {
    const before = newestFirst[index + 1];
    return { record, seconds: lasted(record), apart: before && sameSession(record, before) ? (time(record.occurred_at) - time(before.occurred_at)) / 1000 : undefined };
  });
}
/** How long she rested before this one: from the end of the one before, in the same session, to its start. */
export function restBefore(newestFirst: readonly BabyRecord[], record: BabyRecord) {
  const index = newestFirst.findIndex((row) => row.id === record.id), before = index >= 0 ? newestFirst[index + 1] : undefined;
  if (!before?.data.end_at || !sameSession(record, before)) return undefined;
  const rest = time(record.occurred_at) - time(before.data.end_at);
  return Number.isFinite(rest) && rest >= 0 ? rest / 1000 : undefined;
}
/** A session's count and averages. It reports them and never says what they mean. */
export function sessionStats(session: readonly BabyRecord[]) {
  const timed = session.flatMap((row) => { const seconds = lasted(row); return seconds === undefined ? [] : [seconds]; });
  return {
    count: session.length,
    averageSeconds: timed.length ? timed.reduce((total, seconds) => total + seconds, 0) / timed.length : undefined,
    averageApart: session.length > 1 ? (time(session[0].occurred_at) - time(session[session.length - 1].occurred_at)) / 1000 / (session.length - 1) : undefined,
  };
}
/** "45 sec", "5 min 10 sec", "1 h 4 min". */
export function secondsWords(seconds: number) {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${whole} sec`;
  if (whole < 3600) return `${Math.floor(whole / 60)} min${whole % 60 ? ` ${whole % 60} sec` : ""}`;
  return `${Math.floor(whole / 3600)} h${Math.floor((whole % 3600) / 60) ? ` ${Math.floor((whole % 3600) / 60)} min` : ""}`;
}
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

/** What to read out on the phone to labor and delivery: the measurements, newest first, and nothing about what they mean. */
export function callSheet(session: readonly BabyRecord[], progress: { week: number; day: number } | null | undefined, now = new Date(), timeZone?: string | null, partial = false) {
  const gaps = withGaps(session);
  return {
    progress: progress ?? null,
    // When the session runs past what's loaded, its start isn't known, so it isn't given.
    began: session.length && !partial ? friendlyTime(session[session.length - 1].occurred_at, now, timeZone) : "",
    partial: partial && session.length > 0,
    stats: sessionStats(session),
    recent: gaps.slice(0, 5).map(({ record, seconds, apart }) => ({ id: record.id, at: friendlyTime(record.occurred_at, now, timeZone), seconds, apart })),
  };
}
export type CallSheet = ReturnType<typeof callSheet>;
/** One line about one contraction, for the call. */
export const callSheetLine = ({ at, seconds, apart }: CallSheet["recent"][number]) =>
  [at, seconds === undefined ? "no end time" : `${secondsWords(seconds)} long`, apart === undefined ? "" : `${secondsWords(apart)} apart`].filter(Boolean).join(", ");
/** What a summary of a session longer than what's loaded says instead of when timing began. */
export const coverage = (count: number) => `Summary covers the last ${count} contractions`;
/**
 * Whether this session may have begun before the oldest one loaded: the API said there was more than was read (or its
 * pages overlapped), and the session reaches the oldest. Its count, averages and start then cover only what's loaded.
 */
export const sessionCutOff = (newestFirst: readonly BabyRecord[], session: readonly BabyRecord[], incomplete: boolean) =>
  incomplete && session.length > 0 && session[session.length - 1].id === newestFirst[newestFirst.length - 1]?.id;
/**
 * The same plain text for Copy and for Share. `water` is her water breaking from the last two days (`recentWater`), as
 * the care team asks it: when, then what she chose of amount, color and odor.
 */
export function callSheetText(sheet: CallSheet, symptoms = "", water?: { at: string; words: string; falseAlarm?: boolean }) {
  const { count, averageSeconds, averageApart } = sheet.stats;
  return [
    "Contraction timing",
    sheet.progress && `Pregnancy: ${sheet.progress.week} weeks${sheet.progress.day ? ` ${sheet.progress.day} day${sheet.progress.day === 1 ? "" : "s"}` : ""}`,
    // A false alarm is said as one, and only when there's no real one to give (`recentWater`).
    water && `${water.falseAlarm ? "Possible water break (false alarm)" : "Water broke"}: ${[water.at, water.words].filter(Boolean).join(", ")}`,
    sheet.began && `Timing began: ${sheet.began}`,
    sheet.partial ? coverage(count) : count ? `Since then: ${count} contraction${count === 1 ? "" : "s"}` : "No contractions timed yet",
    averageSeconds !== undefined && `Average length: ${secondsWords(averageSeconds)}`,
    averageApart !== undefined && `Average apart, start to start: ${secondsWords(averageApart)}`,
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
