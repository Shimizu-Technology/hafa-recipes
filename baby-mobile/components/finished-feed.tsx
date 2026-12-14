import { useRef, useState } from "react";
import { Text, TextInput, View, useWindowDimensions } from "react-native";
import { useTodayCare } from "@/lib/today-care";
import { addDays, dayRange, recordDay } from "@/lib/tracker";
import type { BabyRecord } from "@/lib/models";
import type { RunningFeed } from "@/lib/feed-reducer";
import { careSummary, duration, friendlyTime } from "@/lib/care-format";
import type { FeedSide } from "@/lib/feed-timer";
import { Sheet, SheetProblem } from "./sheet";
import { DateField } from "./date-field";
import { Button, Copy, KeyboardDone, Notice, PressTarget, fonts, tap, useColors } from "./ui";

const word = { left: "Left", right: "Right", both: "Both" } as const;
/** Usual feed lengths, in minutes. Anything else is typed. */
export const feedLengths = [5, 10, 15, 20, 30, 45] as const;
/** The API's bound: longer can't be one feed. */
export const longestFeed = 1440;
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
  const c = useColors(), { fontScale } = useWindowDimensions(),
    [saveError, setSaveError] = useState(""),
    saving = useRef(false), [busy, setBusy] = useState(false),
    [side, setSide] = useState(firstSide), [chosen, setChosen] = useState<string | null>(firstStart),
    [minutes, setMinutes] = useState<number | undefined>(), [typed, setTyped] = useState(""),
    entered = typedMinutes(typed), length = typed.trim() ? entered.minutes : minutes,
    start = finishedStart(chosen, length, now),
    problem = entered.problem ?? finishedProblem(start, length, now, running, timeZone),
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
    end = start && length ? new Date(Date.parse(start) + length * minute).toISOString() : undefined,
    // With a start chosen, a length that runs past now is greyed, with why. Ending now, every length fits.
    fits = (value: number) => !chosen || Date.parse(chosen) + value * minute <= now.getTime(),
    when = (iso: string) => friendlyTime(iso, now, timeZone),
    preview = !side ? "Choose a side."
      : !start ? `${word[side]} · when it started isn't known yet`
      : end ? `${word[side]} · ${when(start)} to ${chosen ? when(end) : "now"} · ${duration(length!)}${side === "both" ? " total" : ""}`
      : `${word[side]} · started ${when(start)} · length not known`,
    // Saved as now minus the length at the moment she taps, so a slow tap doesn't leave a gap.
    save = async () => {
      const at = finishedStart(chosen, length, new Date());
      if (!ready || !at || saving.current) return;
      saving.current = true;
      setSaveError("");
      setBusy(true);
      try { await onSave({ side, start: at, ...(length ? { minutes: length } : {}) }, setSaveError); }
      finally { saving.current = false; setBusy(false); }
    },
    cancel = () => { if (!saving.current) onCancel(); },
    chip = (label: string, on: boolean, disabled: boolean, spoken: string, onPress: () => void) => <PressTarget key={label} accessibilityRole="radio" accessibilityLabel={spoken}
      accessibilityState={{ selected: on, checked: on, disabled: busy || disabled }} disabled={busy || disabled} onPress={() => { tap(); onPress(); }}
      style={{ flexGrow: 1, flexBasis: fontScale >= 1.5 ? "45%" : "30%", minWidth: 0, minHeight: 56, borderRadius: 16, paddingHorizontal: 8,
        alignItems: "center", justifyContent: "center", backgroundColor: on ? c.action : c.tile, opacity: disabled ? 0.45 : 1 }}>
      <Text key={fontScale} maxFontSizeMultiplier={1.6} style={{ fontFamily: fonts.semibold, fontSize: 16, lineHeight: 21, textAlign: "center", color: on ? c.onAction : c.text }}>{label}</Text>
    </PressTarget>;
  return <Sheet visible title="Log a finished feed" busy={busy} onClose={cancel}>
    {detail && <Copy kind="label">{detail}</Copy>}
    <View accessibilityRole="radiogroup" accessibilityLabel="Side" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {(["left", "right", "both"] as const).map((choice) => chip(choice === next ? `${word[choice]} · Next` : word[choice], side === choice, false,
        choice === next ? `${word[choice]}, Next` : word[choice], () => setSide(choice)))}
    </View>
    <Copy kind="small">{side === "both" ? "How long, both sides together?" : "How long?"}</Copy>
    <View accessibilityRole="radiogroup" accessibilityLabel="How long" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {feedLengths.map((value) => chip(duration(value), !typed.trim() && minutes === value, minutes !== value && !fits(value),
        fits(value) ? `${value} minutes` : `${value} minutes, would end after now`,
        () => { setTyped(""); setMinutes(minutes === value ? undefined : value); }))}
    </View>
    <TextInput key={`m:${fontScale}`} accessibilityLabel="Minutes, exact" value={typed} editable={!busy} onChangeText={(value) => { setMinutes(undefined); setTyped(value); }} placeholder="Or type minutes" placeholderTextColor={c.muted}
      keyboardType="number-pad" maxLength={4} returnKeyType="done" inputAccessoryViewID={lengthDone} selectionColor={c.accentText} maxFontSizeMultiplier={2}
      style={{ minHeight: 52, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 16, backgroundColor: c.tile, color: c.text, fontFamily: fonts.regular, fontSize: 16, lineHeight: 21 }} />
    <KeyboardDone id={lengthDone} save={ready && !twice ? { label: "Save feed", onPress: save } : null} />
    {chosen
      ? <>
        <DateField disabled={busy} label="Started" value={chosen} timeZone={timeZone} onChange={setChosen} />
        {!pastDay && <Button disabled={busy} variant="ghost" title="It just ended" accessibilityLabel="It just ended: work out the start from the length" onPress={() => { tap(); setChosen(null); }} />}
      </>
      : <>
        <Copy kind="small">{length ? "Ended just now. It started that long ago." : "Ended just now? Choose how long. Otherwise set when it started."}</Copy>
        <Button disabled={busy} secondary title="Set when it started" onPress={() => { tap(); setChosen(start ?? new Date(Math.floor((now.getTime() - 20 * minute) / minute) * minute).toISOString()); }} />
      </>}
    {!!start && !length && !problem && <Copy kind="small">Length not known: it's saved with its start only, never as zero.</Copy>}
    <Copy kind="label" numeric>{preview}</Copy>
    {!!problem && (!!start || !!entered.problem) && <Notice error>{problem}</Notice>}
    {checking && <Copy kind="small">Checking earlier feeds… You can save now.</Copy>}
    {!!lookup && !checking && !!(history.error || history.incomplete || history.stale) && <Notice>Some feeds may be missing. Check for a duplicate before saving.</Notice>}
    {!!twice && <Notice>{`Already logged: ${twice.label}, ${when(twice.start)}. Save only if this is a different feed.`}</Notice>}
    <Button title={twice ? "Save anyway" : "Save feed"} busy={busy} disabled={!ready} onPress={save} />
    <SheetProblem>{saveError}</SheetProblem>
    <Button secondary disabled={busy} title="Cancel" onPress={cancel} />
  </Sheet>;
}
