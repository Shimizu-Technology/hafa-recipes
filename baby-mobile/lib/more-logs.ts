import type { BabyRecord, Kind, RecordData } from "./models";
import { kindName } from "./models";
import { methodWords } from "./care-format";
import { adultWeightUnit, asCm, asGrams, cmPerInch, metricWeightInputHint, metricWeightNumber, poundsFromGrams, splitPounds, storedCm, temperatureUnit, volumeUnit, type DisplayUnits, type WeightUnit } from "./units";
import { newestFirst } from "./feed-reducer";
import { trackerById, trackerFor, trackers } from "./trackers";

export { moreKinds } from "./trackers";
export const noteLabel = trackerById("note")!.dataLabel!;
export const feelingWords = ["Great", "Good", "Okay", "Tired", "Rough"] as const;

export interface LogForm {
  side: "left" | "right" | "both"; amount: string; amountUnit: "oz" | "ml"; minutes: string;
  name: string; dose: string;
  value: string; unit: "f" | "c"; method: keyof typeof methodWords | "";
  weightUnit: WeightUnit; lb: string; oz: string; kg: string; g?: string; length: string; lengthUnit: "in" | "cm"; head: string; headUnit: "in" | "cm";
  label: string;
  myWeight: string; myWeightUnit: "lb" | "kg";
  top: string; bottom: string;
  /** A saved weight and how it reads, so editing something else can't round it. */
  savedWeight?: { value: number; lb: string; oz: string };
  /** What she typed before a unit change converted it, so changing back gives it back exactly rather than a rounded copy. */
  typed?: { weight?: Converted<Pick<LogForm, "lb" | "oz" | "kg" | "g">>; length?: Converted<string>; head?: Converted<string> };
}
/** The text she typed and its unit, and what the conversion showed, which is only still hers while it's unchanged. */
interface Converted<T> { unit: string; text: T; shown: T }
const blank: LogForm = { side: "both", amount: "", amountUnit: "oz", minutes: "", name: "", dose: "", value: "", unit: "f", method: "",
  weightUnit: "lb", lb: "", oz: "", kg: "", length: "", lengthUnit: "in", head: "", headUnit: "in", label: "", myWeight: "", myWeightUnit: "lb", top: "", bottom: "" };

const newestOf = (rows: readonly BabyRecord[], id: string, childId: string | null) => rows.filter((row) => trackerFor(row)?.id === id && row.child_id === childId).sort(newestFirst);
/** A time ahead of the clock can't be the last time anything happened. */
export const happened = (rows: readonly BabyRecord[], now: Date) => rows.filter((row) => new Date(row.occurred_at).getTime() <= now.getTime());
export const lastLog = (rows: readonly BabyRecord[], id: string, childId: string | null) => newestOf(rows, id, childId)[0] as BabyRecord | undefined;

/** Growth starts in the viewer’s units. Other trackers use their last entry’s unit, then the viewer’s. */
export function startForm(id: string, rows: readonly BabyRecord[], childId: string | null, units?: DisplayUnits): LogForm {
  if (id === "growth" && units) {
    const lengthUnit = units === "us" ? "in" : "cm";
    return { ...blank, weightUnit: units === "us" ? "lb" : "g", lengthUnit, headUnit: lengthUnit };
  }
  if (id === "my_weight" && units) return { ...blank, myWeightUnit: adultWeightUnit(units) };
  const data = (lastLog(rows, id, childId)?.data ?? {}) as Record<string, unknown>,
    // Each from the newest entry that has it, so a head-only entry doesn't reset the others.
    lastUnit = (field: string) => newestOf(rows, id, childId).map((row) => (row.data as Record<string, unknown>)[field]).find(Boolean);
  return { ...blank,
    ...(id === "temperature" ? { unit: data.unit === "c" || data.unit === "f" ? data.unit : units ? temperatureUnit(units) : "f" } : {}),
    ...(id === "my_weight" && data.unit === "kg" ? { myWeightUnit: "kg" as const } : {}),
    ...(id === "growth" ? { weightUnit: lastUnit("weight_unit") === "kg" ? "kg" as const : "lb" as const, lengthUnit: lastUnit("length_unit") === "cm" ? "cm" as const : "in" as const, headUnit: lastUnit("head_unit") === "cm" ? "cm" as const : "in" as const } : {}),
  };
}

const text = (value: unknown) => (typeof value === "number" ? String(value) : "");
/** What a saved entry holds, for its editor. */
export function formFrom(id: string, data: RecordData, title = "", units?: DisplayUnits): LogForm {
  const d = data as Record<string, any>;
  if (id === "pumping") return { ...blank, side: d.side ?? "both", amount: text(d.amount), amountUnit: d.unit === "ml" || d.unit === "oz" ? d.unit : units ? volumeUnit(units) : "oz", minutes: text(d.duration_minutes) };
  if (id === "medicine") return { ...blank, name: d.name ?? "", dose: d.dose ?? "" };
  if (id === "temperature") return { ...blank, value: text(d.value), unit: d.unit === "c" ? "c" : "f", method: d.method ?? "" };
  if (id === "custom") return { ...blank, label: d.label ?? "" };
  if (id === "feeling" || id === "vitamins") return { ...blank, name: title };
  if (id === "my_weight") return { ...blank, myWeight: text(d.value), myWeightUnit: d.unit === "kg" ? "kg" : "lb" };
  if (id === "blood_pressure") { const [top = "", bottom = ""] = title.split("/"); return { ...blank, top, bottom }; }
  const ounces = typeof d.weight === "number" && d.weight_unit === "lb" ? splitPounds(d.weight) : null;
  const lb = ounces ? String(ounces.lb) : "", oz = ounces ? String(ounces.oz) : "";
  const stored: LogForm = { ...blank, weightUnit: d.weight_unit === "kg" ? "kg" : "lb", kg: d.weight_unit === "kg" ? text(d.weight) : "", lb, oz,
    ...(ounces === null ? {} : { savedWeight: { value: d.weight, lb, oz } }),
    length: text(d.length), lengthUnit: d.length_unit === "cm" ? "cm" : "in", head: text(d.head), headUnit: d.head_unit === "cm" ? "cm" : "in" };
  if (id !== "growth" || !units) return stored;
  const preferred = startForm(id, [], null, units);
  return changeLengthUnit(changeLengthUnit(changeWeightUnit(stored, preferred.weightUnit),
    "length", preferred.lengthUnit), "head", preferred.headUnit);
}

/** "37,5" reads as 37.5, as a phone in another language types it. Empty or not a number is NaN, as is "1,000", which could be either. */
const decimal = (value: string) => { const typed = value.trim(); return typed && !/,\d{3}$/.test(typed) ? Number(typed.replace(",", ".")) : Number.NaN; };
const hundredth = (value: number) => String(Math.round(value * 100) / 100);
const without = (typed: LogForm["typed"], field: keyof NonNullable<LogForm["typed"]>) => { const rest = { ...typed }; delete rest[field]; return rest; };
const weightShown = (form: LogForm) => ({ lb: form.lb, oz: form.oz, kg: form.kg, g: form.g ?? "" });
const same = (a: Pick<LogForm, "lb" | "oz" | "kg" | "g">, b: Pick<LogForm, "lb" | "oz" | "kg" | "g">) => a.lb === b.lb && a.oz === b.oz && a.kg === b.kg && (a.g ?? "") === (b.g ?? "");

type WeightFields = Pick<LogForm, "lb" | "oz" | "kg" | "g">;
function weightInGrams(unit: WeightUnit, fields: WeightFields) {
  let grams: number;
  if (unit !== "lb") {
    const input = fields[unit] ?? "", value = metricWeightNumber(input, unit);
    if (value === null) return null;
    if (Number.isNaN(value) && input.includes(",")) throw Error(metricWeightInputHint(unit));
    if (!(value > 0 && value <= (unit === "g" ? 500_000 : 500))) throw Error("Check that number.");
    grams = asGrams(value, unit);
  } else {
    if (!fields.lb.trim() && !fields.oz.trim()) return null;
    const lb = fields.lb.trim() ? decimal(fields.lb) : 0, oz = fields.oz.trim() ? decimal(fields.oz) : 0;
    if (!(lb >= 0)) throw Error("Check the pounds.");
    if (!(oz >= 0 && oz < 16)) throw Error("Keep the ounces under 16.");
    grams = asGrams(measured(String(lb + oz / 16), 500), "lb");
  }
  if (Math.round(grams) < 1) throw Error("Enter a weight that rounds to at least 1 g.");
  return grams;
}

/** Convert from the original typed value while the converted fields are untouched. */
export function changeWeightUnit(form: LogForm, weightUnit: WeightUnit): LogForm {
  if (form.weightUnit === weightUnit) return form;
  const before = form.typed?.weight, typed = without(form.typed, "weight");
  const origin = before && same(before.shown, weightShown(form)) ? before : { unit: form.weightUnit, text: weightShown(form) };
  if (origin.unit === weightUnit) return { ...form, ...origin.text, weightUnit, typed };
  let grams: number | null;
  try { grams = weightInGrams(origin.unit as WeightUnit, origin.text); } catch { return form; }
  if (grams === null) return { ...form, weightUnit, typed };
  const saved = form.savedWeight;
  if (origin.unit === "lb" && saved && saved.lb === origin.text.lb && saved.oz === origin.text.oz)
    grams = asGrams(saved.value, "lb");
  const { lb, oz } = poundsFromGrams(grams);
  if (weightUnit === "lb" && lb === 0 && oz === 0) return form;
  const next = {
    lb: weightUnit === "lb" ? String(lb) : "",
    oz: weightUnit === "lb" ? String(oz) : "",
    kg: weightUnit === "kg" ? String(Math.round(grams) / 1000) : "",
    g: weightUnit === "g" ? String(Math.round(grams)) : "",
  };
  return { ...form, ...next, weightUnit, typed: { ...typed, weight: { ...origin, shown: next } } };
}

/**
 * Length and head circumference each have their own unit, as a saved entry can, and changing one converts its number
 * rather than relabelling it. Untouched, changing back gives back what she typed; a number it can't read stays as typed.
 */
export function changeLengthUnit(form: LogForm, field: "length" | "head", next: "in" | "cm"): LogForm {
  const unitKey = field === "length" ? "lengthUnit" : "headUnit", text = form[field], before = form.typed?.[field], typed = without(form.typed, field);
  if (form[unitKey] === next) return form;
  if (!text.trim()) return { ...form, [unitKey]: next, typed };
  if (before && before.shown === text && before.unit === next) return { ...form, [field]: before.text, [unitKey]: next, typed };
  const value = decimal(text);
  if (!(value > 0 && value <= (field === "length" ? 300 : 100))) return form;
  const shown = hundredth(next === "cm" ? asCm(value, "in") : value / cmPerInch), origin = before && before.shown === text ? before : { unit: form[unitKey], text };
  return { ...form, [field]: shown, [unitKey]: next, typed: { ...typed, [field]: { ...origin, shown } } };
}

const plainLabel = (label: string) => label.trim().toLowerCase().replace(/’/g, "'");
/** Labels that mean a tracker of their own. Saved as a custom log, one would turn into that tracker on the next read. */
const reservedLabels = new Set(trackers.flatMap((tracker) => (tracker.id === "custom" ? [] : [tracker.dataLabel, tracker.label])).filter((label): label is string => !!label).map(plainLabel));
const measured = (value: string, top: number) => {
  const number = decimal(value);
  if (!Number.isFinite(number) || number <= 0 || number > top) throw Error("Check that number.");
  return number;
};
/** The readings a thermometer can give on each scale, so a typo or the wrong scale is caught here and not by the API. It says nothing about the reading. */
const thermometer = { f: [68, 122], c: [20, 50] } as const;

/** The saved shape of each tracker, as the API validates it, or an error she can act on. `base` keeps what the form doesn't show. */
export function dataFrom(id: string, form: LogForm, base: Record<string, unknown> = {}): RecordData {
  const made: Record<string, unknown> = {}, dataLabel = trackerById(id)?.dataLabel;
  if (id === "pumping") {
    made.side = form.side;
    if (form.amount.trim()) { made.amount = measured(form.amount, 10000); made.unit = form.amountUnit; }
    if (form.minutes.trim()) made.duration_minutes = measured(form.minutes, 1440);
    return { ...withoutKeys(base, ["amount", "unit", "duration_minutes"]), ...made } as RecordData;
  }
  if (id === "medicine") {
    const name = form.name.trim(), dose = form.dose.trim();
    if (!name) throw Error("Add the medicine’s name.");
    return { name, ...(dose ? { dose } : {}) } as unknown as RecordData;
  }
  if (id === "temperature") {
    if (!form.value.trim()) throw Error("Enter the temperature.");
    const value = decimal(form.value), [low, high] = thermometer[form.unit];
    if (!Number.isFinite(value) || value < low || value > high) throw Error("Check the number and whether it’s °F or °C.");
    return { value, unit: form.unit, ...(form.method ? { method: form.method } : {}) } as unknown as RecordData;
  }
  if (id === "custom") {
    const label = form.label.trim();
    if (!label) throw Error("Say what it is.");
    if (reservedLabels.has(plainLabel(label))) throw Error(`“${label}” has its own place. Try another name.`);
    return { ...base, label } as RecordData;
  }
  if (id === "feeling") {
    if (!form.name.trim()) throw Error("Say how you’re feeling.");
    return { label: dataLabel };
  }
  if (id === "vitamins") {
    if (!form.name.trim()) throw Error("Say what you took.");
    return { label: dataLabel };
  }
  if (id === "my_weight") {
    if (!form.myWeight.trim()) throw Error("Enter your weight.");
    return { label: dataLabel, value: measured(form.myWeight, 1000), unit: form.myWeightUnit } as unknown as RecordData;
  }
  if (id === "blood_pressure") {
    if (!form.top.trim() || !form.bottom.trim()) throw Error("Enter both numbers.");
    measured(form.top, 999); measured(form.bottom, 999);
    return { label: dataLabel };
  }
  const weight = form.typed?.weight, exactWeight = weight && same(weight.shown, weightShown(form)),
    weightUnit = exactWeight ? weight.unit as WeightUnit : form.weightUnit,
    fields = exactWeight ? weight.text : form, saved = form.savedWeight;
  // Keep the original reading even if the input boxes had to round it.
  if (weightUnit === "lb" && saved && saved.lb === fields.lb && saved.oz === fields.oz) {
    made.weight = saved.value;
    made.weight_unit = "lb";
  } else if (weightUnit === "kg" && base.weight_unit === "kg" && typeof base.weight === "number" && fields.kg === String(base.weight)) {
    made.weight = base.weight;
    made.weight_unit = "kg";
  } else {
    const grams = weightInGrams(weightUnit, fields);
    if (grams !== null) {
      made.weight = measured(String(Math.round(grams) / 1000), 500);
      made.weight_unit = "kg";
    }
  }
  for (const field of ["length", "head"] as const) {
    if (!form[field].trim()) continue;
    const unitKey = `${field}_unit`, converted = form.typed?.[field], original = converted?.shown === form[field] ? converted : undefined;
    const unit = (original?.unit ?? form[`${field}Unit`]) as "cm" | "in";
    const max = field === "length" ? 300 : 100, value = measured(original?.text ?? form[field], max);
    const unchanged = base[field] === value && base[unitKey] === unit;
    made[field] = unchanged ? value : measured(String(storedCm(value, unit)), max);
    made[unitKey] = unchanged ? unit : "cm";
  }
  if (!Object.keys(made).length) throw Error("Enter a measurement.");
  // Taken at a visit, it stays on that visit through an edit. An explicit null is the link taken off, and goes as one.
  return ("event_id" in base ? { ...made, event_id: base.event_id } : made) as RecordData;
}
const withoutKeys = (data: Record<string, unknown>, keys: string[]) => Object.fromEntries(Object.entries(data).filter(([key]) => !keys.includes(key)));

/** The entry's title. For a `custom` log that's what she said, as a shot's title is its name, since the API keeps no other field for it. */
export function logTitle(id: string, form: LogForm) {
  if (id === "medicine" || id === "feeling" || id === "vitamins") return form.name.trim();
  if (id === "custom") return form.label.trim();
  if (id === "blood_pressure") return `${form.top.trim()}/${form.bottom.trim()}`;
  const tracker = trackerById(id);
  return tracker?.dataLabel ?? kindName[tracker?.kind ?? "custom"];
}

/**
 * A medicine to log again in one tap, once each however often she gave it or however the dose was typed, with its newest
 * time. No timing or dosing advice comes with it.
 */
export function recentMedicines(rows: readonly BabyRecord[], childId: string | null, count = 3, now = new Date()) {
  const seen = new Set<string>(), found: { name: string; dose: string; at: string }[] = [];
  for (const row of happened(newestOf(rows, "medicine", childId), now)) {
    const { name, dose } = row.data as unknown as { name?: string; dose?: string }, key = name?.trim().toLowerCase();
    if (name && key && !seen.has(key)) { seen.add(key); found.push({ name, dose: dose ?? "", at: row.occurred_at }); }
  }
  return found.slice(0, count);
}
/** The last time this medicine was logged, for a name she's typing that may not be one of those offered. */
export const lastDose = (rows: readonly BabyRecord[], childId: string | null, name: string, now = new Date()) =>
  name.trim() ? recentMedicines(rows, childId, Infinity, now).find((one) => one.name.trim().toLowerCase() === name.trim().toLowerCase()) : undefined;
export function recentVitamins(rows: readonly BabyRecord[], childId: string | null, count = 3, now = new Date()) {
  const seen = new Set<string>(), found: { name: string; at: string }[] = [];
  for (const row of happened(newestOf(rows, "vitamins", childId), now)) {
    if (!seen.has(row.title.toLowerCase())) { seen.add(row.title.toLowerCase()); found.push({ name: row.title, at: row.occurred_at }); }
  }
  return found.slice(0, count);
}
/** Labels she has made up herself. A shot, a note and the trackers with their own label are never offered as one. */
export function recentCustomLabels(rows: readonly BabyRecord[], childId: string | null, count = 4) {
  const labels = newestOf(rows, "custom", childId).map((row) => row.data.label).filter((label): label is string => !!label && !trackers.some((tracker) => tracker.dataLabel === label));
  return [...new Set(labels)].slice(0, count);
}
