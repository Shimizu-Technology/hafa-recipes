import { Text, TextInput, View, useWindowDimensions } from "react-native";
import { duration, friendlyTime } from "../lib/care-format";
import type { FeedTimingInput, feedInterval } from "../lib/feed-timing";
import { DateField } from "./date-field";
import { Button, Copy, KeyboardDone, Notice, PressTarget, fonts, tap, useColors } from "./ui";

const word = { left: "Left", right: "Right", both: "Both" } as const;
export const feedLengths = [5, 10, 15, 20, 30, 45] as const;
const minute = 60_000;
export const onMinute = (iso: string) => new Date(Math.floor(Date.parse(iso) / minute) * minute).toISOString();

export function useFeedChip() {
  const c = useColors(), { fontScale } = useWindowDimensions();
  return (busy: boolean, label: string, on: boolean, disabled: boolean, spoken: string, onPress: () => void) => <PressTarget key={label} accessibilityRole="radio" accessibilityLabel={spoken}
      accessibilityState={{ selected: on, checked: on, disabled: busy || disabled }} disabled={busy || disabled} onPress={() => { tap(); onPress(); }}
      style={{ flexGrow: 1, flexBasis: fontScale >= 1.5 ? "45%" : "30%", minWidth: 0, minHeight: 56, borderRadius: 16, paddingHorizontal: 8,
        alignItems: "center", justifyContent: "center", backgroundColor: on ? c.action : c.tile, opacity: disabled ? 0.45 : 1 }}>
      <Text key={fontScale} maxFontSizeMultiplier={1.6} style={{ fontFamily: fonts.semibold, fontSize: 16, lineHeight: 21, textAlign: "center", color: on ? c.onAction : c.text }}>{label}</Text>
    </PressTarget>;
}

export function FeedTiming({ input, change, side, now, timeZone, busy, justEnded, interval, timerEnd, editor, startShown }: {
  input: FeedTimingInput; change: (value: FeedTimingInput) => void;
  side?: keyof typeof word; now: Date; timeZone?: string | null; busy: boolean;
  /** The form already shows Started, above. */
  startShown?: boolean;
  editor?: boolean; justEnded?: boolean; interval: ReturnType<typeof feedInterval>; timerEnd?: string | null;
}) {
  const c = useColors(), { fontScale } = useWindowDimensions(), chip = useFeedChip(),
    { start: chosen, typed = "" } = input,
    { start, end, length, problem } = interval,
    keepsTimer = !!timerEnd && input.end === timerEnd,
    byEnd = input.end !== undefined && !input.showDuration,
    minutes = input.showDuration ? length : input.minutes,
    fits = (value: number) => !chosen || Date.parse(chosen) + value * minute <= now.getTime(),
    recent = editor && !!chosen && !fits(5) && !byEnd,
    when = (iso: string) => friendlyTime(iso, now, timeZone),
    preview = !side ? "Choose a side."
      : !start ? `${word[side]} · when it started isn't known yet`
      : length === 0 ? `${word[side]} · started ${when(start)} · 0 min`
      : end && length != null ? `${word[side]} · ${when(start)} to ${chosen || input.endedNow ? when(end) : "now"} · ${duration(length)}${side === "both" ? " total" : ""}`
      : `${word[side]} · started ${when(start)} · length not known`;
  return <>
    {chosen !== null ? <>
      {!startShown && <DateField disabled={busy} label="Started" value={chosen || null} initialValue={now.toISOString()} timeZone={timeZone}
        nudges={editor ? () => ({ latest: new Date() }) : undefined}
        onChange={iso => change({ ...input, start: onMinute(iso) })} />}
      <View accessibilityRole="radiogroup" accessibilityLabel="Enter by" style={{ flexDirection: "row", gap: 8 }}>
        {chip(busy, "Duration", !byEnd, false, "Duration", () => {
          if (byEnd) change(keepsTimer ? { ...input, showDuration: true } : { start: chosen, minutes: length && length > 0 && length <= 1440 ? length : undefined });
        })}
        {chip(busy, "End time", byEnd, false, "End time", () => {
          if (!byEnd) change({ start: chosen, end: end ?? "" });
        })}
      </View>
    </> : <>
      <Button disabled={busy} secondary title="Set when it started" onPress={() => { tap(); change({ ...input, endedNow: undefined, start: start ? onMinute(start) : "" }); }} />
      <Copy kind="small">{length ? "Ended just now. It started that long ago." : "Ended just now? Choose how long. Otherwise set when it started."}</Copy>
    </>}
    {chosen === "" && <Copy kind="small">Choose when the feed started.</Copy>}
    {byEnd ? <DateField label="Ended" disabled={busy || !chosen} value={input.end || null} initialValue={chosen}
      onChange={iso => change({ start: chosen, end: onMinute(iso) })} timeZone={timeZone} /> : <>
    <Copy kind="small">{side === "both" ? "How long, both sides together?" : "How long?"}</Copy>
    {recent ? <Button secondary disabled={busy} title="It just ended" onPress={() => change({ start: null, endedNow: new Date().toISOString() })} />
      : <View accessibilityRole="radiogroup" accessibilityLabel="How long" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {feedLengths.map((value) => chip(busy, duration(value), !typed.trim() && minutes === value, minutes !== value && !fits(value),
        fits(value) ? `${value} minutes` : `${value} minutes, would end after now`,
        () => { change({ start: chosen, endedNow: input.endedNow, minutes: minutes === value ? undefined : value }); }))}
    </View>}
    <TextInput key={`m:${fontScale}`} accessibilityLabel="Minutes, exact" value={typed || (minutes != null && minutes > 0 && Number.isInteger(minutes) && !feedLengths.some(n => n === minutes) ? String(minutes) : "")} editable={!busy} onChangeText={(value) => { change({ start: chosen, endedNow: input.endedNow, typed: value }); }} placeholder={minutes != null && !Number.isInteger(minutes) ? "Replace with whole minutes" : "Or type minutes"} placeholderTextColor={c.muted}
      keyboardType="number-pad" maxLength={4} returnKeyType="done" inputAccessoryViewID="feed-length-done" selectionColor={c.accentText} maxFontSizeMultiplier={2}
      style={{ minHeight: 52, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 16, backgroundColor: c.tile, color: c.text, fontFamily: fonts.regular, fontSize: 16, lineHeight: 21 }} />
    </>}
    {editor && !byEnd && <KeyboardDone id="feed-length-done" />}
    {!!timerEnd && (keepsTimer && input.showDuration && !problem && length != null && length > 0 ? <>
      <Copy kind="small">Changing the start keeps the end and pauses. Using the duration instead replaces the timer history.</Copy>
      <Button secondary disabled={busy} title="Keep duration and move end" onPress={() => change({ start: chosen, minutes: length })} />
    </> : <Copy kind="small">{keepsTimer
      ? "Timer pauses are excluded. Entering a new duration or end replaces the timer history."
      : "Saving these times replaces the timer history."}</Copy>)}
    {!!start && length == null && !problem && <Copy kind="small">Length not known: it's saved with its start only, never as zero.</Copy>}
    {!problem && <Copy kind="label" numeric>{preview}</Copy>}
    {!!problem && (!!start || !!typed) && <Notice error>{problem}</Notice>}
    {justEnded && chosen !== null && <Button disabled={busy} variant="ghost" title="It just ended" accessibilityLabel="It just ended: work out the start from the length" onPress={() => { tap(); change({ start: null, minutes: problem ? undefined : length }); }} />}
  </>;
}
