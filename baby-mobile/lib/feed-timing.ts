import { friendlyTime } from "./care-format";
import { reduceFeed, retimedActions, roundMinutes } from "./feed-reducer";
import type { EditorDraft, RecordData } from "./models";

/** No start means "just ended". An empty end means the picker hasn't been confirmed yet. */
export type FeedTimingInput = { start: string | null; minutes?: number; typed?: string; end?: string; showDuration?: boolean; endedNow?: string };
const minute = 60_000;
export const longestFeed = 1440;
/** Whole minutes typed, or why they can't be saved. Blank is fine: the length is optional, and never guessed. */
export function typedMinutes(text: string): { minutes?: number; problem?: string } {
  const typed = text.trim();
  if (!typed) return {};
  if (!/^\d+$/.test(typed)) return { problem: "Enter whole minutes, like 25." };
  const minutes = Number(typed);
  if (minutes < 1) return { problem: "Enter at least 1 minute, or leave it blank." };
  if (minutes > longestFeed) return { problem: "That's longer than a day. Enter the minutes of one feed." };
  return { minutes };
}

/**
 * When it started: the time she chose, or, with only a length, that long before now (it just ended). Neither: unknown,
 * since a start is never made up.
 */
export function finishedStart(start: string | null, minutes: number | undefined, now: Date) {
  if (start) return start;
  return minutes ? new Date(now.getTime() - minutes * minute).toISOString() : undefined;
}

/**
 * Why a finished feed can't be saved as chosen, or "" when it can. Nothing is moved to fit: she sees why and changes it.
 * A feed `running` for this baby stays as it is: one starting at or after it would end it, so that isn't saved.
 */
export function finishedProblem(start: string | undefined, minutes: number | undefined, now: Date, running?: { started_at: string }, timeZone?: string | null) {
  if (!start) return "Choose how long it lasted, or when it started.";
  const from = Date.parse(start), end = from + (minutes ?? 0) * minute;
  if (!Number.isFinite(from)) return "Choose when it started.";
  if (running && from >= Date.parse(running.started_at))
    return `A feed is running since ${friendlyTime(running.started_at, now, timeZone)}. This one has to start before it, or end that one first.`;
  if (from > now.getTime()) return "That start is later than now. Choose an earlier time, or yesterday's date.";
  if (end > now.getTime()) return "That would end after now. Choose a shorter length or an earlier start.";
  return "";
}

export function feedInterval(input: FeedTimingInput, now: Date, running?: { started_at: string }, zone?: string | null, data?: RecordData) {
  const typed = typedMinutes(input.typed ?? "");
  let length = input.typed?.trim() ? typed.minutes : input.minutes;
  const start = input.start === "" ? undefined : finishedStart(input.start, length, input.endedNow ? new Date(input.endedNow) : now);
  let problem = typed.problem;
  // An immediate stop can round to zero. Only a saved timer can retain that interval.
  let end = input.end;
  const immediate = data?.duration_minutes === 0 && data.actions?.length && end === data.end_at;
  if (length === 0) length = undefined;
  if (end !== undefined) {
    length = undefined;
    if (!end || !start) problem = "Choose when the feed ended.";
    else {
      length = roundMinutes((Date.parse(end) - Date.parse(start)) / minute);
      if (!(length > 0) && !(immediate && Date.parse(end) >= Date.parse(start))) problem = "Choose an end after the start. For an overnight feed, check the date.";
      else if (length > longestFeed) problem = "A feed can last up to 24 hours. Check both dates.";
      else if (Date.parse(end) > now.getTime()) problem = "Choose an end no later than now.";
      else if (data?.actions?.length && end === data.end_at) {
        const actions = retimedActions(data.actions, start);
        if (actions.some(a => Date.parse(a.at) < Date.parse(start))) problem = "Choose a start before the next timer tap.";
        length = reduceFeed(actions)?.duration_minutes;
      }
    }
  } else if (start && length && Number.isFinite(Date.parse(start))) {
    end = new Date(Date.parse(start) + length * minute).toISOString();
  }
  return { start, length, end, problem: problem ?? finishedProblem(start, length, now, running, zone) };
}

export function timingForEdit(d: EditorDraft): FeedTimingInput {
  if (d.feed_timing) return d.feed_timing;
  const { end_at, actions, duration_minutes } = d.data;
  // Older manual corrections kept the timer end even when active minutes differed.
  const useEnd = end_at && (actions?.length || duration_minutes == null || duration_minutes !== 0 &&
    Date.parse(end_at) - Date.parse(d.occurred_at) === duration_minutes * minute);
  return { start: d.occurred_at, ...(useEnd ? { end: end_at } : { minutes: duration_minutes ?? undefined }) };
}

/** Leave the timer history intact for a start correction. A manual length replaces the timer. */
export function prepareFeed(d: EditorDraft, now: Date): EditorDraft & { feed_end_at?: string | null } {
  const { feed_timing: input, ...draft } = d;
  if (!input || draft.kind !== "feeding" || draft.data.method !== "breast") return draft;
  const { start, length, end, problem } = feedInterval(input, now, undefined, undefined, draft.data);
  if (problem || !start) throw Error(problem || "Choose a start time.");
  const data = draft.data, timer = reduceFeed(data.actions);
  if (timer && input.end !== undefined && end === timer.end_at && data.actions) {
    // A side correction keeps the timer's end and active minutes, including any pauses.
    // The API already keeps that end. An explicit replacement would count every pause.
    if (timer.side !== data.side) {
      const { actions, ...manual } = data;
      return { ...draft, occurred_at: start, data: { ...manual, duration_minutes: length } };
    }
    const actions = retimedActions(data.actions, start);
    return { ...draft, occurred_at: start, data: { ...data, actions, duration_minutes: length } };
  }
  const { actions, ...manual } = data;
  return { ...draft, occurred_at: start, ...(actions?.length || data.end_at ? { feed_end_at: end || null } : {}),
    data: { ...manual, duration_minutes: length ?? null,
    ...(actions?.length || data.end_at ? { end_at: end || null, state: "finished" as const } : {}) } };
}
