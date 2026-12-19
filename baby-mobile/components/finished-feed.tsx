import { useRef, useState } from "react";
import { View } from "react-native";
import { useTodayCare } from "@/lib/today-care";
import { addDays, dayRange, recordDay } from "@/lib/tracker";
import type { BabyRecord } from "@/lib/models";
import type { RunningFeed } from "@/lib/feed-reducer";
import { careSummary, friendlyTime } from "../lib/care-format";
import type { FeedSide } from "@/lib/feed-timer";
import { Sheet, SheetProblem } from "./sheet";
import { feedInterval } from "../lib/feed-timing";
import type { FeedTimingInput } from "../lib/feed-timing";
import { FeedTiming, useFeedChip } from "./feed-timing";
export { typedMinutes, finishedStart, finishedProblem, longestFeed } from "../lib/feed-timing";
import { Button, Copy, KeyboardDone, Notice } from "./ui";

const word = { left: "Left", right: "Right", both: "Both" } as const;
export { feedLengths } from "./feed-timing";
/** Two feeds starting this close are probably one feed logged twice. */
export const sameFeedWithin = 5;
const minute = 60_000;
const lengthDone = "feed-length-done";

export type FinishedChoice = { side: FeedSide | "both"; start: string; minutes?: number };
/** A feed already logged for this baby, for spotting the same one twice. `end` is missing when its length isn't known. */
export type LoggedFeed = { start: string; end?: string; label: string };

/** This baby's breastfeeds as a finished feed checks them for the same feed twice: the running one runs until now. */
export function loggedFeeds(rows: readonly BabyRecord[], childId: string, now: Date, running?: RunningFeed, dayRows: readonly BabyRecord[] = []): LoggedFeed[] {
  // The two reads overlap. A corrected time in either one supersedes the older version.
  const feeds = new Map<string, BabyRecord>();
  for (const source of [rows, dayRows]) for (const row of source) {
    if (row.kind !== "feeding" || row.child_id !== childId) continue;
    const previous = feeds.get(row.id);
    if (!previous || row.revision > previous.revision) feeds.set(row.id, row);
  }
  return [...feeds.values()].filter(row => row.data.method === "breast").map((row) => {
    const start = Date.parse(row.occurred_at),
      end = row.data.end_at ?? (row.data.duration_minutes ? new Date(start + row.data.duration_minutes * 60_000).toISOString()
        : running?.record.id === row.id ? now.toISOString() : undefined);
    return { start: row.occurred_at, end, label: careSummary("feeding", row.data, row.occurred_at) };
  });
}
/** A feed already logged that this one starts within minutes of, or overlaps. Only ever a warning: she may have fed twice. */
export function sameFeed(start: string, minutes: number | undefined, logged: readonly LoggedFeed[]) {
  const from = Date.parse(start), to = from + (minutes ?? 0) * minute;
  return logged.find((feed) => {
    const begin = Date.parse(feed.start), end = feed.end ? Date.parse(feed.end) : begin;
    return Math.abs(from - begin) < sameFeedWithin * minute || (from < end && begin < to);
  });
}

/**
 * A feed that's already over, logged in one save: the side, how long, and when it started (any day), which is just now
 * minus the length unless she says otherwise. It never starts a timer. What it will save is shown before Save.
 */
export function FinishedFeed({ side: firstSide, start: firstStart = null, now, timeZone, next, running, childId, rows, dayRows, pastDay, detail, onSave, onCancel }: {
  side?: FeedSide | "both";
  /** A start she already chose. Without one it ended just now. */
  start?: string | null; now: Date; timeZone?: string | null;
  /** The side to suggest, marked in words. Never chosen for her. */
  next?: FeedSide;
  running?: RunningFeed;
  /** This baby's feeds around then, to warn about logging one twice. */
  childId: string;
  rows: readonly BabyRecord[];
  dayRows?: readonly BabyRecord[];
  /** Another day: the start is the time she chose there, and "just now" means nothing. */
  pastDay?: boolean;
  detail?: string;
  onSave: (choice: FinishedChoice, onError: (message: string) => void) => Promise<void>; onCancel: () => void }) {
  const chip = useFeedChip(),
    [saveError, setSaveError] = useState(""),
    saving = useRef(false), [busy, setBusy] = useState(false),
    [side, setSide] = useState(firstSide), [input, setInput] = useState<FeedTimingInput>({ start: firstStart }),
    { start, length, problem, end } = feedInterval(input, now, running, timeZone),
    // Tracker only covers one day. Check both sides of midnight, without making offline saves wait.
    day = !problem && start && recordDay(start, timeZone),
    lookup = day && day !== recordDay(now.toISOString(), timeZone) ? day : undefined,
    history = useTodayCare({ child: childId, kinds: ["feeding"], skip: !lookup, poll: false, pages: 5, limit: 500,
      occurred_from: lookup ? dayRange(addDays(lookup, -1), timeZone).from : undefined,
      occurred_to: lookup ? dayRange(addDays(lookup, 1), timeZone).to : undefined }),
    logged = loggedFeeds(rows, childId, now, running, lookup ? [...(dayRows ?? []), ...history.all] : dayRows),
    checking = !!lookup && history.loading,
    twice = start && !problem ? sameFeed(start, length, logged) : undefined,
    ready = !!side && !problem && !busy,
    when = (iso: string) => friendlyTime(iso, now, timeZone),
    // Save precisely the interval checked for overlaps, even between clock ticks.
    save = async () => {
      if (!ready || !start || saving.current) return;
      saving.current = true;
      setSaveError("");
      setBusy(true);
      try { await onSave({ side, start, ...(length ? { minutes: length } : {}) }, setSaveError); }
      finally { saving.current = false; setBusy(false); }
    },
    cancel = () => { if (!saving.current) onCancel(); };
  return <Sheet visible title="Log a finished feed" busy={busy} onClose={cancel}>
    {detail && <Copy kind="label">{detail}</Copy>}
    <View accessibilityRole="radiogroup" accessibilityLabel="Side" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {(["left", "right", "both"] as const).map((choice) => chip(busy, choice === next ? `${word[choice]} · Next` : word[choice], side === choice, false,
        choice === next ? `${word[choice]}, Next` : word[choice], () => setSide(choice)))}
    </View>
    <FeedTiming input={input} change={setInput} side={side} busy={busy} now={now} timeZone={timeZone}
      justEnded={!pastDay} interval={{ start, length, end, problem }} />
    {input.end === undefined && <KeyboardDone id={lengthDone} save={ready && !twice ? { label: "Save feed", onPress: save } : null} />}
    {checking && <Copy kind="small">Checking earlier feeds… You can save now.</Copy>}
    {!!lookup && !checking && !!(history.error || history.incomplete || history.stale) && <Notice>Some feeds may be missing. Check for a duplicate before saving.</Notice>}
    {!!twice && <Notice>{`Already logged: ${twice.label}, ${when(twice.start)}. Save only if this is a different feed.`}</Notice>}
    <Button title={twice ? "Save anyway" : "Save feed"} busy={busy} disabled={!ready} onPress={save} />
    <SheetProblem>{saveError}</SheetProblem>
    <Button secondary disabled={busy} title="Cancel" onPress={cancel} />
  </Sheet>;
}
