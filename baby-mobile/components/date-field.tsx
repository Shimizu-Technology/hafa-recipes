import { useState } from "react";
import { Modal, Platform, View, useColorScheme } from "react-native";
import DateTimePicker from "@react-native-community/datetimepicker";
import { clockIn, keyDate, recordDay, withDay } from "@/lib/tracker";
import { pickerBounds } from "../lib/date-bounds";
import { Button, Card, Copy, useColors } from "./ui";

/** Small fixes for "that was a few minutes earlier", in minutes. Two taps cover 20 minutes. */
export const nudgeSteps = [-30, -15, -5, 5] as const;
export type NudgeBounds = { earliest?: Date; latest?: Date;
  /** Offer a fix only where it moves the time by exactly what it says: none stops short at a bound. */
  exact?: boolean };
/** `iso` moved by `minutes`, never outside its bounds: not before what it must follow, not after what it must precede or now. */
export function nudged(iso: string, minutes: number, { earliest, latest }: NudgeBounds = {}) {
  let time = new Date(iso).getTime() + minutes * 60_000;
  if (earliest) time = Math.max(time, earliest.getTime());
  // Last, so a time already ahead of now comes back to now, never further ahead.
  if (latest) time = Math.min(time, latest.getTime());
  return new Date(time).toISOString();
}
/** Whether a fix does something she can save: it moves the time, and not to before what it must follow. */
export function nudgeWorks(iso: string, minutes: number, bounds: NudgeBounds = {}) {
  const to = nudged(iso, minutes, bounds);
  if (bounds.exact && Date.parse(to) !== Date.parse(iso) + minutes * 60_000) return false;
  return Date.parse(to) !== Date.parse(iso) && (!bounds.earliest || Date.parse(to) >= bounds.earliest.getTime());
}
export function DateField({
  label,
  value,
  initialValue,
  onChange,
  dateOnly = false,
  optional = false,
  timeZone,
  minimumDate,
  maximumDate,
  trailing,
  nudges,
  hideUnavailableSteps,
  keepsSteps,
  disabled,
}: {
  label: string;
  value?: string | null;
  initialValue?: string | null;
  onChange: (iso: string) => void;
  dateOnly?: boolean;
  optional?: boolean;
  /** Show and pick the time on this clock rather than the phone's. */
  timeZone?: string | null;
  /** The latest date the picker allows. */
  maximumDate?: Date;
  /** The earliest date the picker allows. */
  minimumDate?: Date;
  /** Something that belongs on the same row, as All day does. */
  trailing?: React.ReactNode;
  /** Offer the minute fixes, kept inside these bounds, read when one is pressed (now moves on). A care time only. */
  hideUnavailableSteps?: boolean;
  /** Draws the minute fixes, off, while there's no time yet, so what's under them stays where it is. */
  keepsSteps?: boolean;
  nudges?: NudgeBounds | (() => NudgeBounds);
  /** Shown where it is, read only: a date already saved somewhere else. */
  disabled?: boolean;
}) {
  const [mode, setMode] = useState<"date" | "time" | null>(null);
  const { lower, upper } = pickerBounds(!!dateOnly, minimumDate, maximumDate);
  const parsed = value ? new Date(dateOnly ? value + "T12:00:00" : value) : initialValue ? new Date(initialValue) : new Date(),
    valid = Number.isFinite(parsed.getTime()) ? parsed : new Date();
  function change(date: Date, picked: "date" | "time") {
    if (dateOnly) return onChange(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`);
    // A new day keeps the time she chose, but never past the latest allowed: today at a time still to come.
    const moved = picked === "date" ? withDay(date, valid, timeZone) : date;
    onChange((maximumDate && moved > maximumDate ? maximumDate : moved).toISOString());
  }
  const bounds = () => (typeof nudges === "function" ? nudges() : nudges);
  const dateTitle = value
      ? (timeZone && !dateOnly ? keyDate(recordDay(valid.toISOString(), timeZone)) : valid).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
      : "Choose date",
    timeTitle = initialValue !== undefined && !value ? "Choose time" : clockIn(valid, timeZone);
  const showSteps = nudges && !dateOnly && (value ? !hideUnavailableSteps || nudgeSteps.some(step => nudgeWorks(value, step, bounds())) : keepsSteps);
  return (
    <View style={{ gap: 8 }}>
      <Copy kind="small">{label}</Copy>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Button
          secondary
          numeric
          title={dateTitle}
          // Each button names its field: a sheet with Started and Ended has two of each, and the word above is read apart.
          accessibilityLabel={dateOnly ? `${label}, ${dateTitle}` : `${label}, date, ${dateTitle}`}
          disabled={disabled}
          onPress={() => setMode("date")}
        />
        {!dateOnly && (
          <Button
            secondary
            numeric
            title={timeTitle}
            accessibilityLabel={`${label}, time, ${timeTitle}`}
            disabled={disabled}
            onPress={() => setMode("time")}
          />
        )}
        {optional && !!value && <Button variant="ghost" title="Clear date" onPress={() => onChange("")} />}
        {trailing}
      </View>
      {!!showSteps && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {nudgeSteps.map((minutes) => {
          // One that can't move the time, or would make it one she can't save, isn't offered.
          return <View key={minutes} style={{ flexGrow: 1, minWidth: "46%", maxWidth: "100%" }}>
            <Button secondary numeric title={`${minutes < 0 ? "−" : "+"}${Math.abs(minutes)} min`} disabled={disabled || !value || !nudgeWorks(value, minutes, bounds())}
              accessibilityLabel={`${Math.abs(minutes)} minutes ${minutes < 0 ? "earlier" : "later"}`}
              onPress={() => { const now = bounds(); if (!disabled && value && nudgeWorks(value, minutes, now)) onChange(nudged(value, minutes, now)); }} />
          </View>;
        })}
      </View>}
      {mode && <DatePicker label={label} value={valid} mode={mode} minimumDate={lower} maximumDate={upper} timeZone={dateOnly ? null : timeZone}
        onPick={(date) => change(date, mode)} onClose={() => setMode(null)} />}
    </View>
  );
}

/** The phone's own date or time picker, over the page. Mounted while open, for a field or for a date that opens it itself. */
export function DatePicker({ label, value, mode = "date", minimumDate, maximumDate, timeZone, onPick, onClose }: {
  label: string; value: Date; mode?: "date" | "time"; minimumDate?: Date; maximumDate?: Date; timeZone?: string | null; onPick: (date: Date) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(value), c = useColors(), scheme = useColorScheme(), zone = timeZone ? { timeZoneName: timeZone } : {};
  if (Platform.OS === "android") return <DateTimePicker
    value={value}
    mode={mode}
    minimumDate={minimumDate}
    maximumDate={maximumDate}
    {...zone}
    onChange={(event, date) => {
      onClose();
      if (event.type === "set" && date) onPick(date);
    }}
  />;
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: c.scrim, justifyContent: "flex-end", padding: 18, paddingBottom: 36 }}>
        <Card>
          <Copy kind="heading">{label}</Copy>
          <DateTimePicker
            value={draft}
            mode={mode}
            minimumDate={minimumDate}
            maximumDate={maximumDate}
            display="spinner"
            {...zone}
            themeVariant={scheme === "dark" ? "dark" : "light"}
            onChange={(_, date) => {
              if (date) setDraft(date);
            }}
          />
          <Button
            title={mode === "time" ? "Use this time" : "Use this date"}
            onPress={() => {
              onPick(draft);
              onClose();
            }}
          />
          <Button secondary title="Cancel" onPress={onClose} />
        </Card>
      </View>
    </Modal>
  );
}
