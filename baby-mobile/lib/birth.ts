import type { Child, ChildDetails, RecordData } from "./models";
import { zonedInstant } from "./tracker";

/** The birth date and, when she knows it, the time, on her profile's clock: a baby born at 11:40 PM is born that day. */
export function birthParts(iso: string, timeZone: string | null | undefined, timeKnown: boolean) {
  const at = new Date(iso), zone = timeZone || undefined;
  const parts = (options: Intl.DateTimeFormatOptions, locale: string) => {
    try { return new Intl.DateTimeFormat(locale, { ...options, timeZone: zone }).formatToParts(at); }
    catch { return new Intl.DateTimeFormat(locale, options).formatToParts(at); }
  };
  const day = parts({ year: "numeric", month: "2-digit", day: "2-digit" }, "en-CA"), get = (list: Intl.DateTimeFormatPart[], type: string) => list.find((p) => p.type === type)?.value ?? "";
  const clock = parts({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, "en-GB");
  return { birth_date: `${get(day, "year")}-${get(day, "month")}-${get(day, "day")}`, birth_time: timeKnown ? `${get(clock, "hour")}:${get(clock, "minute")}` : null };
}

const gramsPerOunce = 28.349523125;
/** Pounds and ounces as she'd say them. Blank is no weight; anything else out of range is a problem to show. */
export function gramsFrom(lb: string, oz: string): number | null | "invalid" {
  const pounds = lb.trim(), ounces = oz.trim().replace(",", ".");
  if (!pounds && !ounces) return null;
  if ((pounds && !/^\d{1,2}$/.test(pounds)) || (ounces && !/^\d{1,2}(\.\d)?$/.test(ounces))) return "invalid";
  const total = Number(pounds || 0) * 16 + Number(ounces || 0);
  if (Number(ounces || 0) >= 16) return "invalid";
  const grams = Math.round(total * gramsPerOunce);
  return grams >= 100 && grams <= 10000 ? grams : "invalid";
}

/** What the hospital measured, as she types it: pounds, ounces and inches, or kilograms and centimetres. */
export interface BirthMeasures {
  unit: "imperial" | "metric"; lb: string; oz: string; kg: string; length: string; head: string;
  /** The exact value behind what a box shows, from Settings or a units switch, until she types in it, so rounding for show never changes it. */
  grams?: number | null; cm?: number | null; headCm?: number | null;
}
export const noMeasures = (unit: BirthMeasures["unit"]): BirthMeasures => ({ unit, lb: "", oz: "", kg: "", length: "", head: "" });
/** A change she typed: the box's exact value goes with it. */
export function typedMeasure(form: BirthMeasures, change: Partial<Pick<BirthMeasures, "lb" | "oz" | "kg" | "length" | "head">>): BirthMeasures {
  return { ...form, ...change, ...("lb" in change || "oz" in change || "kg" in change ? { grams: null } : {}), ...("length" in change ? { cm: null } : {}), ...("head" in change ? { headCm: null } : {}) };
}

const cmPerInch = 2.54;
/** "50,5" reads as 50.5. Blank is null, and anything else that isn't a plain number is NaN. */
function decimal(text: string) {
  const value = text.trim().replace(",", ".");
  if (!value) return null;
  return /^(\d+\.?\d*|\.\d+)$/.test(value) ? Number(value) : NaN;
}

/**
 * The birth measurements, read once for both places they go: grams and centimetres for her baby's details, as Settings
 * has always kept them, and the first Growth entry in the units she typed. Blank is nothing, and a typo is a problem to
 * show, never a number guessed at. Head size has no place in the details, so it's only on the entry.
 */
export function birthMeasured(form: BirthMeasures): { grams: number | null; cm: number | null; growth: RecordData | null } | { error: string } {
  // The entry holds what the boxes show; the details keep the exact value behind them, when there is one.
  const imperial = form.unit === "imperial", growth: Record<string, unknown> = {};
  let grams: number | null;
  if (imperial) {
    const typed = gramsFrom(form.lb, form.oz);
    if (typed === "invalid" && form.grams == null) return { error: "Check the weight: pounds, and ounces under 16. Or leave it blank." };
    grams = form.grams ?? (typed === "invalid" ? null : typed);
    if (grams !== null) Object.assign(growth, { weight: Math.round((Number(form.lb.trim() || 0) + Number(form.oz.trim().replace(",", ".") || 0) / 16) * 10000) / 10000, weight_unit: "lb" });
  } else {
    const kg = decimal(form.kg);
    if (form.grams == null && kg !== null && !(kg >= 0.1 && kg <= 10)) return { error: "Check the weight: 0.1 to 10 kg. Or leave it blank." };
    grams = form.grams ?? (kg === null ? null : Math.round(kg * 1000));
    if (kg !== null) Object.assign(growth, { weight: kg, weight_unit: "kg" });
  }
  const length = decimal(form.length), cm = form.cm ?? (length === null ? null : Math.round((imperial ? length * cmPerInch : length) * 10) / 10);
  if (cm !== null && !(cm >= 15 && cm <= 80)) return { error: imperial ? "Check the length: 6 to 31 in. Or leave it blank." : "Check the length: 15 to 80 cm. Or leave it blank." };
  if (length !== null) Object.assign(growth, { length, length_unit: imperial ? "in" : "cm" });
  const head = decimal(form.head), headCm = form.headCm ?? (head === null ? null : imperial ? head * cmPerInch : head);
  if (headCm !== null && !(headCm >= 20 && headCm <= 60)) return { error: imperial ? "Check the head size: 8 to 23 in. Or leave it blank." : "Check the head size: 20 to 60 cm. Or leave it blank." };
  if (head !== null) Object.assign(growth, { head, head_unit: imperial ? "in" : "cm" });
  return { grams, cm, growth: Object.keys(growth).length ? growth as RecordData : null };
}

/** The same measurements in the other units, so nothing typed is lost to a switch. Only once they read. */
export function measuresIn(form: BirthMeasures, unit: BirthMeasures["unit"]): BirthMeasures {
  const read = birthMeasured(form);
  if (unit === form.unit || "error" in read) return form;
  const plain = (value: number) => String(Math.round(value * 10) / 10), head = decimal(form.head),
    headCm = form.headCm ?? (head === null ? null : form.unit === "imperial" ? head * cmPerInch : head);
  const next: BirthMeasures = { ...noMeasures(unit), grams: read.grams, cm: read.cm, headCm };
  if (read.grams !== null) {
    if (unit === "metric") next.kg = String(Math.round(read.grams) / 1000);
    else {
      const ounces = Math.round((read.grams / gramsPerOunce) * 10) / 10, pounds = Math.floor(ounces / 16);
      Object.assign(next, { lb: String(pounds), oz: plain(ounces - pounds * 16) });
    }
  }
  if (read.cm !== null) next.length = plain(unit === "metric" ? read.cm : read.cm / cmPerInch);
  if (headCm !== null) next.head = plain(unit === "metric" ? headCm : headCm / cmPerInch);
  return next;
}

/** When the birth entry is dated: the time of birth if she gave one, otherwise midday, as a date alone is kept. Never ahead of now. */
export function birthInstant(day: string, time: string | null, timeZone: string | null | undefined, now = new Date()) {
  const [hours, minutes] = time ? time.split(":").map(Number) : [12, 0], at = zonedInstant(day, hours, minutes, timeZone);
  return at.getTime() > now.getTime() ? now : at;
}

/** What the birth flow sends with the date: only what she gave, so an answer already there isn't cleared. */
export function birthWrite(child: Child, name: string, birthTime: string | null, grams: number | null, cm: number | null = null) {
  const details: Pick<ChildDetails, "birth_time" | "weight_at_birth_g" | "length_at_birth_cm"> = {};
  if (birthTime) details.birth_time = birthTime;
  if (grams !== null) details.weight_at_birth_g = grams;
  if (cm !== null) details.length_at_birth_cm = cm;
  const trimmed = name.trim();
  return { ...(trimmed && trimmed !== child.name ? { name: trimmed.slice(0, 120) } : {}), ...(Object.keys(details).length ? { details } : {}) };
}

export const welcome = (name: string) => name.trim() ? `Welcome, ${name.trim()}.` : "Welcome, little one.";
