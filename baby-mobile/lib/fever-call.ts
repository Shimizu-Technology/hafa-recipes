import { babyFeverCutoff, babyFeverDays } from "./medical-wording";
import { keyDate, recordDay } from "./tracker";

const isDay = (value: string | null | undefined): value is string => !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * Whether a temperature just logged gets "Call your pediatrician now" (#880): AAP's 100.4°F (38.0°C) or higher, in the
 * scale she logged it in, for a baby under 12 weeks old on the day of the reading, on the family's clock. With no birth
 * date the age isn't known, so there's no line. It says nothing else about any reading.
 *
 * Family-only. A clinician review is required before any public release (docs/hafa-baby/DELIBERATE-EXCLUSIONS.md).
 */
export function feverCall(data: { value?: unknown; unit?: unknown }, birthDate: string | null | undefined, at: Date, timeZone?: string | null) {
  const cutoff = data.unit === "c" ? babyFeverCutoff.c : data.unit === "f" ? babyFeverCutoff.f : null, readOn = recordDay(at.toISOString(), timeZone);
  if (cutoff === null || typeof data.value !== "number" || !(data.value >= cutoff) || !isDay(birthDate) || !isDay(readOn)) return false;
  // Rounded, since a day across a daylight-saving change isn't 24 hours.
  const days = Math.round((keyDate(readOn).getTime() - keyDate(birthDate).getTime()) / 86_400_000);
  return days >= 0 && days < babyFeverDays;
}
