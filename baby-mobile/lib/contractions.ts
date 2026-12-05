import type { BabyRecord, SessionAction } from "./models";
import { instant, newestFirst } from "./feed-reducer";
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
export function callSheet(session: readonly BabyRecord[], progress: { week: number; day: number } | null | undefined, now = new Date(), timeZone?: string | null) {
  const gaps = withGaps(session);
  return {
    progress: progress ?? null,
    began: session.length ? friendlyTime(session[session.length - 1].occurred_at, now, timeZone) : "",
    stats: sessionStats(session),
    recent: gaps.slice(0, 5).map(({ record, seconds, apart }) => ({ id: record.id, at: friendlyTime(record.occurred_at, now, timeZone), seconds, apart })),
  };
}
export type CallSheet = ReturnType<typeof callSheet>;
/** One line about one contraction, for the call. */
export const callSheetLine = ({ at, seconds, apart }: CallSheet["recent"][number]) =>
  [at, seconds === undefined ? "no end time" : `${secondsWords(seconds)} long`, apart === undefined ? "" : `${secondsWords(apart)} apart`].filter(Boolean).join(", ");
/** The same plain text for Copy and for Share. */
export function callSheetText(sheet: CallSheet, symptoms = "") {
  const { count, averageSeconds, averageApart } = sheet.stats;
  return [
    "Contraction timing",
    sheet.progress && `Pregnancy: ${sheet.progress.week} weeks${sheet.progress.day ? ` ${sheet.progress.day} day${sheet.progress.day === 1 ? "" : "s"}` : ""}`,
    sheet.began && `Timing began: ${sheet.began}`,
    count ? `Since then: ${count} contraction${count === 1 ? "" : "s"}` : "No contractions timed yet",
    averageSeconds !== undefined && `Average length: ${secondsWords(averageSeconds)}`,
    averageApart !== undefined && `Average apart, start to start: ${secondsWords(averageApart)}`,
    sheet.recent.length > 0 && `Last ${sheet.recent.length}, newest first:\n${sheet.recent.map(callSheetLine).join("\n")}`,
    symptoms.trim() && `Other symptoms: ${symptoms.trim()}`,
  ].filter(Boolean).join("\n");
}

/**
 * The stops that move a contraction's end. Once it was stopped with the timer, its end follows only its stops (the API
 * keeps the end they give over a saved one), so each stop still standing is taken back and one is added at the new time.
 * One never stopped that way keeps its end in what's saved, and needs none.
 */
export function endChange(record: BabyRecord | undefined, end: string | null | undefined, now = new Date()): Omit<SessionAction, "id">[] {
  const actions = record?.data.session_actions;
  if (!actions?.length) return [];
  const was = record!.data.end_at;
  if (was && end ? instant(was) === instant(end) : !was && !end) return [];
  const undone = new Set(actions.flatMap((action) => action.action === "undo" && action.target ? [action.target] : [])),
    standing = actions.filter((action) => action.action === "finish" && !undone.has(action.id));
  return [...standing.map((action) => ({ action: "undo" as const, target: action.id, at: now.toISOString() })), ...(end ? [{ action: "finish" as const, at: end }] : [])];
}
/** The API keeps up to 20 stops and take-backs on one contraction. */
const actionLimit = 20;
/** Why a contraction's edited times can't be saved, or nothing. */
export function contractionEndProblem(record: BabyRecord | undefined, start: string, end: string | null | undefined, now = new Date()) {
  if (!end) return "";
  if (time(end) <= time(start)) return "A contraction has to end after it starts.";
  if (time(end) > now.getTime() + 60_000) return "That time hasn’t happened yet. Choose an earlier one.";
  if ((record?.data.session_actions?.length ?? 0) + endChange(record, end, now).length > actionLimit) return "This one’s end can’t be changed again. You can delete it instead.";
  return "";
}

export const doctorNoteTitle = "What my doctor told me";
/** The newest copy of her note for this baby. Two phones offline could each make one; the newest is the one she last wrote. */
export function doctorNote(rows: readonly BabyRecord[], childId: string | null) {
  return rows.filter((row) => row.kind === "journal" && row.child_id === childId && row.title === doctorNoteTitle && row.data.provenance === "clinician_instruction").sort(newestFirst)[0];
}
