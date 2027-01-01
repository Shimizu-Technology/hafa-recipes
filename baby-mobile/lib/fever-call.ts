import { babyFeverCutoff, babyFeverDays } from "./medical-wording";
import type { DeviceState } from "./models";
import { pendingRecords } from "./outbox";
import { keyDate, recordDay } from "./tracker";

const isDay = (value: string | null | undefined): value is string => !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);

/** Whole days from the birth date to the day of `at`, on the family's clock: day 0 is the birth date. Null when either isn't known. */
export function daysOld(birthDate: string | null | undefined, at: Date, timeZone?: string | null) {
  // A time that can't be read is no time to work out an age from.
  const day = Number.isFinite(at.getTime()) ? recordDay(at.toISOString(), timeZone) : null;
  if (!isDay(birthDate) || !isDay(day)) return null;
  // Rounded, since a day across a daylight-saving change isn't 24 hours.
  return Math.round((keyDate(day).getTime() - keyDate(birthDate).getTime()) / 86_400_000);
}

/**
 * Whether a temperature just logged gets "Call your pediatrician now" (#880): AAP's 100.4°F (38.0°C) or higher, in the
 * scale she logged it in, for a baby under 12 weeks old on the day of the reading, on the family's clock. With no birth
 * date the age isn't known, so there's no line. It says nothing else about any reading.
 *
 * Family-only. A clinician review is required before any public release (docs/hafa-baby/DELIBERATE-EXCLUSIONS.md).
 */
export function feverCall(data: { value?: unknown; unit?: unknown }, birthDate: string | null | undefined, at: Date, timeZone?: string | null) {
  const cutoff = data.unit === "c" ? babyFeverCutoff.c : data.unit === "f" ? babyFeverCutoff.f : null, days = daysOld(birthDate, at, timeZone);
  if (cutoff === null || typeof data.value !== "number" || !(data.value >= cutoff) || days === null) return false;
  return days >= 0 && days < babyFeverDays;
}

/** A saved temperature as the log flow keeps it: the record, when it was saved for, and the reading as typed. */
export interface SavedReading { recordId?: string; at?: string; temperature?: { childId: string; value: unknown; unit: unknown } }
/**
 * `feverCall` for a saved temperature, from the reading as it is now: a new time, value or scale, or a changed birth
 * date, decides it again, so a reading moved before the birth or past day 83 loses the line. What was typed stands in
 * until the record is on this phone.
 */
export function readingFever(saved: SavedReading, state: Pick<DeviceState, "records" | "outbox" | "bootstrap">) {
  const reading = saved.temperature, row = pendingRecords(state as DeviceState).find((one) => one.id === saved.recordId),
    child = state.bootstrap?.children.find((one) => one.id === reading?.childId), at = row?.occurred_at ?? saved.at;
  return !!reading && !!child && !!at && feverCall(row?.data ?? reading, child.birth_date, new Date(at), state.bootstrap?.profile.timezone);
}
