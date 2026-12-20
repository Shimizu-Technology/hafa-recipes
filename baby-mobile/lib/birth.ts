import { displayMeasure, gramsFromPounds, inches, metricWeightInputHint, metricWeightNumber, poundsFromGrams, storedCm, storedGrams, type DisplayUnits, type LengthUnit } from "./units";
import type { BabyRecord, BirthDetails, Child, EditorDraft, HospitalDelta, HospitalDetails, RecordData } from "./models";
import { isCustomFirst, isMoment } from "./moments";
import { recordDay, zonedInstant } from "./tracker";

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

/** Pounds and ounces as she'd say them. Blank is no weight; anything else out of range is a problem to show. */
export function gramsFrom(lb: string, oz: string): number | null | "invalid" {
  const pounds = lb.trim(), ounces = oz.trim().replace(",", ".");
  if (!pounds && !ounces) return null;
  if ((pounds && !/^\d{1,2}$/.test(pounds)) || (ounces && !/^(\d{1,2}(\.\d{1,2})?|\.\d{1,2})$/.test(ounces))) return "invalid";
  if (Number(ounces || 0) >= 16) return "invalid";
  const grams = gramsFromPounds(Number(pounds || 0), Number(ounces || 0));
  return grams >= 100 && grams <= 10000 ? grams : "invalid";
}

/** What the hospital measured, as she types it: pounds, ounces and inches, or kilograms and centimetres. */
export interface BirthMeasures {
  unit: "imperial" | "metric" | "grams"; lengthUnit?: LengthUnit; headUnit?: LengthUnit; g?: string; lb: string; oz: string; kg: string; length: string; head: string;
  /** The exact value behind what a box shows, from Settings or a units switch, until she types in it, so rounding for show never changes it. */
  grams?: number | null; cm?: number | null; headCm?: number | null;
}
export const noMeasures = (unit: BirthMeasures["unit"]): BirthMeasures => ({ unit, lb: "", oz: "", kg: "", length: "", head: "" });
/** A change she typed: the box's exact value goes with it. */
export function typedMeasure(form: BirthMeasures, change: Partial<Pick<BirthMeasures, "lb" | "oz" | "kg" | "g" | "length" | "head">>): BirthMeasures {
  return { ...form, ...change, ...("lb" in change || "oz" in change || "kg" in change || "g" in change ? { grams: null } : {}), ...("length" in change ? { cm: null } : {}), ...("head" in change ? { headCm: null } : {}) };
}

/** "50,5" reads as 50.5. Blank is null, and anything else that isn't a plain number is NaN. */
function decimal(text: string) {
  const value = text.trim().replace(",", ".");
  if (!value) return null;
  return /^(\d+\.?\d*|\.\d+)$/.test(value) ? Number(value) : NaN;
}

export const birthWeightOptions: { label: string; value: BirthMeasures["unit"] }[] = [
  { label: "g", value: "grams" }, { label: "kg", value: "metric" }, { label: "lb & oz", value: "imperial" },
];
export const lengthOptions = [{ label: "cm", value: "cm" }, { label: "in", value: "in" }];
export const birthLengthUnit = (unit: BirthMeasures["unit"]): LengthUnit => unit === "imperial" ? "in" : "cm";

function metricGrams(form: { kg: string; g?: string }, unit: BirthMeasures["unit"]) {
  const inputUnit = unit === "grams" ? "g" : "kg", value = metricWeightNumber(form[inputUnit] ?? "", inputUnit);
  return value === null ? null : storedGrams(value, inputUnit);
}

function birthWeightError(form: { kg: string; g?: string }, unit: BirthMeasures["unit"], grams: number | "invalid", label: string) {
  if (unit === "imperial") return `Check the ${label}: pounds, and ounces under 16. Or leave it blank.`;
  const inputUnit = unit === "grams" ? "g" : "kg";
  if (Number.isNaN(grams) && form[inputUnit]?.includes(",")) return `Check the ${label}. ${metricWeightInputHint(inputUnit)}`;
  return `Check the ${label}: ${unit === "grams" ? "100 to 10,000 g" : "0.1 to 10 kg"}. Or leave it blank.`;
}

/** The profile keeps grams and centimetres. Growth takes the same values in kg and cm. */
export function birthMeasured(form: BirthMeasures): { grams: number | null; cm: number | null; growth: RecordData | null } | { error: string } {
  const typed = form.unit === "imperial" ? gramsFrom(form.lb, form.oz) : metricGrams(form, form.unit),
    grams = form.grams ?? typed, growth: Record<string, unknown> = {};
  if (grams !== null && !(typeof grams === "number" && grams >= 100 && grams <= 10000))
    return { error: birthWeightError(form, form.unit, grams, "weight") };
  if (grams !== null) Object.assign(growth, { weight: grams / 1000, weight_unit: "kg" });
  const lengthUnit = form.lengthUnit ?? birthLengthUnit(form.unit), headUnit = form.headUnit ?? birthLengthUnit(form.unit),
    length = decimal(form.length), head = decimal(form.head),
    cm = form.cm ?? (length === null ? null : storedCm(length, lengthUnit)),
    headCm = form.headCm ?? (head === null ? null : storedCm(head, headUnit));
  if (cm !== null && !(cm >= 15 && cm <= 80)) return { error: `Check the length: ${lengthUnit === "in" ? "6 to 31 in" : "15 to 80 cm"}. Or leave it blank.` };
  if (headCm !== null && !(headCm >= 20 && headCm <= 60)) return { error: `Check the head size: ${headUnit === "in" ? "8 to 23 in" : "20 to 60 cm"}. Or leave it blank.` };
  if (cm !== null) Object.assign(growth, { length: cm, length_unit: "cm" });
  if (headCm !== null) Object.assign(growth, { head: headCm, head_unit: "cm" });
  return { grams, cm, growth: Object.keys(growth).length ? growth as RecordData : null };
}

/** Keep the exact reading behind the converted field until it is typed in again. */
export function measuresIn(form: BirthMeasures, unit: BirthMeasures["unit"], lengthUnit = form.lengthUnit, headUnit = form.headUnit): BirthMeasures {
  const read = birthMeasured(form);
  if ("error" in read) return form;
  const headCm = typeof read.growth?.head === "number" ? read.growth.head : null,
    text = (cm: number | null, length: LengthUnit) => cm === null ? "" : String(length === "cm" ? cm : inches(cm));
  const newLength = lengthUnit ?? birthLengthUnit(unit), newHead = headUnit ?? birthLengthUnit(unit);
  return { ...form, ...(unit === form.unit ? {} : { ...weightBoxes(read.grams, unit), grams: read.grams }), unit, lengthUnit, headUnit,
    ...(newLength === (form.lengthUnit ?? birthLengthUnit(form.unit)) ? {} : { cm: read.cm, length: text(read.cm, newLength) }),
    ...(newHead === (form.headUnit ?? birthLengthUnit(form.unit)) ? {} : { headCm, head: text(headCm, newHead) }),
  };
}

/** When the birth entry is dated: the time of birth if she gave one, otherwise midday, as a date alone is kept. Never ahead of now. */
export function birthInstant(day: string, time: string | null, timeZone: string | null | undefined, now = new Date()) {
  const [hours, minutes] = time ? time.split(":").map(Number) : [12, 0], at = zonedInstant(day, hours, minutes, timeZone);
  return at.getTime() > now.getTime() ? now : at;
}

/**
 * What the birth flow sends with the date: only what she gave, so an answer already there isn't cleared. The hospital's
 * answers go only when they change something, and only the fields she changed.
 */
export function birthWrite(child: Child, name: string, birthTime: string | null, grams: number | null, cm: number | null = null, hospital?: HospitalDelta) {
  const details: BirthDetails = {};
  if (birthTime) details.birth_time = birthTime;
  if (grams !== null) details.weight_at_birth_g = grams;
  if (cm !== null) details.length_at_birth_cm = cm;
  if (hospital && !sameHospital(withHospital(child.details?.hospital, hospital), child.details?.hospital)) details.hospital = hospital;
  const trimmed = name.trim();
  return { ...(trimmed && trimmed !== child.name ? { name: trimmed.slice(0, 120) } : {}), ...(Object.keys(details).length ? { details } : {}) };
}

export const welcome = (name: string) => name.trim() ? `Welcome, ${name.trim()}.` : "Welcome, little one.";

/** The hospital papers' answers as she types them. Ticks are only "done": unticked is "not written down". */
export interface HospitalForm {
  place: string; delivery: HospitalDetails["delivery"] | ""; apgar1: string; apgar5: string; blood: HospitalDetails["blood_type"] | "";
  screening: boolean; hearing: HospitalDetails["hearing"] | ""; vitaminK: boolean; hepB: boolean;
  lb: string; oz: string; kg: string; g?: string; /** The exact weight behind the boxes until she types in them. */ grams: number | null;
  home: string | null; notes: string;
}
export function hospitalForm(saved: HospitalDetails | null | undefined, unit: BirthMeasures["unit"]): HospitalForm {
  const h = saved ?? {}, grams = h.discharge_weight_g ?? null;
  return { place: h.place ?? "", delivery: h.delivery ?? "", apgar1: h.apgar_1 == null ? "" : String(h.apgar_1), apgar5: h.apgar_5 == null ? "" : String(h.apgar_5),
    blood: h.blood_type ?? "", screening: !!h.newborn_screening, hearing: h.hearing ?? "", vitaminK: !!h.vitamin_k, hepB: !!h.hep_b,
    ...weightBoxes(grams, unit), grams, home: h.discharge_date ?? null, notes: h.notes ?? "" };
}
export function weightBoxes(grams: number | null | undefined, unit: BirthMeasures["unit"]) {
  const blank = { lb: "", oz: "", kg: "", g: "" };
  if (grams == null) return blank;
  if (unit === "metric") return { ...blank, kg: String(grams / 1000) };
  if (unit === "grams") return { ...blank, g: String(grams) };
  const { lb, oz } = poundsFromGrams(grams);
  return { ...blank, lb: String(lb), oz: String(oz) };
}
/** The going-home weight in the other units, so a switch on the birth screen loses nothing. Only once it reads. */
export function hospitalIn(form: HospitalForm, from: BirthMeasures["unit"], to: BirthMeasures["unit"]): HospitalForm {
  const read = hospitalRead(form, from);
  return from === to || "error" in read ? form : { ...form, ...weightBoxes(read.hospital?.discharge_weight_g ?? null, to), grams: read.hospital?.discharge_weight_g ?? null };
}
/** What gets saved: blanks left out, and nothing at all is null. A typo is a problem to show, never a number guessed at. */
export function hospitalRead(form: HospitalForm, unit: BirthMeasures["unit"]): { hospital: HospitalDetails | null } | { error: string } {
  const h: HospitalDetails = {}, apgar = (text: string) => text.trim() ? /^\d{1,2}$/.test(text.trim()) && Number(text) <= 10 ? Number(text) : NaN : null;
  // One line, as the API keeps it: a name pasted with a line break or a control character in it can't stop the birth syncing.
  const place = form.place.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  if (place) h.place = place.slice(0, 120);
  if (form.delivery) h.delivery = form.delivery;
  const one = apgar(form.apgar1), five = apgar(form.apgar5);
  if (Number.isNaN(one) || Number.isNaN(five)) return { error: "Check the Apgar scores: each is 0 to 10. Or leave them blank." };
  if (one !== null) h.apgar_1 = one;
  if (five !== null) h.apgar_5 = five;
  if (form.blood) h.blood_type = form.blood;
  if (form.screening) h.newborn_screening = true;
  if (form.hearing) h.hearing = form.hearing;
  if (form.vitaminK) h.vitamin_k = true;
  if (form.hepB) h.hep_b = true;
  let grams = form.grams;
  if (grams === null) {
    const typed = unit === "imperial" ? gramsFrom(form.lb, form.oz) : metricGrams(form, unit);
    if (typed !== null && !(typeof typed === "number" && typed >= 100 && typed <= 10000))
      return { error: birthWeightError(form, unit, typed, "going-home weight") };
    grams = typed;
  }
  if (grams !== null) h.discharge_weight_g = grams;
  if (form.home) h.discharge_date = form.home;
  if (form.notes.trim()) h.notes = form.notes.trim().slice(0, 2000);
  return { hospital: Object.keys(h).length ? h : null };
}
/**
 * What a save changes in the hospital answers: only the fields she changed from the form she opened, with null for one
 * she emptied. The API merges them field by field onto what it has (#986), so a phone that hasn't got the other parent's
 * answers yet can't take them off, and a saved "not given" (false) she didn't touch stays. Untouched is `undefined`.
 */
export function hospitalEdit(opened: HospitalDetails | null | undefined, form: HospitalForm, unit: BirthMeasures["unit"]): { hospital: HospitalDelta | undefined } | { error: string } {
  const now = hospitalRead(form, unit);
  if ("error" in now) return now;
  const before = hospitalRead(hospitalForm(opened, unit), unit) as { hospital: HospitalDetails | null }, was = before.hospital ?? {}, is = now.hospital ?? {};
  const keys = [...new Set([...Object.keys(was), ...Object.keys(is)])] as (keyof HospitalDetails)[],
    changed = keys.filter((key) => JSON.stringify(was[key] ?? null) !== JSON.stringify(is[key] ?? null));
  return { hospital: changed.length ? Object.fromEntries(changed.map((key) => [key, is[key] ?? null])) as HospitalDelta : undefined };
}
/** What puts those fields back as they were, for Undo: only the fields the change touched, so Undo can't take off anyone else's. */
export const hospitalReverse = (change: HospitalDelta, current: HospitalDetails | null | undefined): HospitalDelta =>
  Object.fromEntries(Object.keys(change).map((key) => [key, current?.[key as keyof HospitalDetails] ?? null])) as HospitalDelta;
/** A change applied to the answers this phone has, as the API applies it: field by field, and `null` alone clears them all. */
export function withHospital(current: HospitalDetails | null | undefined, change: HospitalDelta | null): HospitalDetails | null {
  if (change === null) return null;
  const merged = Object.fromEntries(Object.entries({ ...current, ...change }).filter(([, value]) => value !== null && value !== undefined));
  return Object.keys(merged).length ? merged as HospitalDetails : null;
}
export const sameHospital = (a: HospitalDetails | null | undefined, b: HospitalDetails | null | undefined) =>
  JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());

const deliveryWords = { vaginal: "Vaginal birth", c_section: "C-section" } as const;
/** The hospital's answers as plain lines, for the birth record and the doctor summary. Only what she wrote down. */
export function hospitalLines(h: HospitalDetails | null | undefined, unit: "lb" | "kg" = "lb", units?: DisplayUnits) {
  if (!h) return [];
  const weight = (grams: number) => units ? displayMeasure("weight", grams, "g", units) : unit === "kg" ? `${Math.round(grams) / 1000} kg` : (({ lb, oz }) => `${lb} lb ${oz} oz`)(weightBoxes(grams, "imperial")),
    done = [h.newborn_screening && "newborn screening", h.vitamin_k && "vitamin K", h.hep_b && "hep B shot"].filter(Boolean) as string[];
  return [
    h.place && `Born at ${h.place}`,
    h.delivery && deliveryWords[h.delivery],
    (h.apgar_1 != null || h.apgar_5 != null) && `Apgar ${[h.apgar_1 != null && `${h.apgar_1} at 1 minute`, h.apgar_5 != null && `${h.apgar_5} at 5 minutes`].filter(Boolean).join(", ")}`,
    h.blood_type && `Blood type ${h.blood_type}`,
    done.length > 0 && `Done in hospital: ${done.join(", ")}`,
    h.hearing && (h.hearing === "passed" ? "Hearing test passed" : "Hearing test needs a recheck"),
    (h.discharge_weight_g != null || h.discharge_date) && `Went home${h.discharge_date ? ` ${new Date(`${h.discharge_date}T12:00:00`).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}` : ""}${h.discharge_weight_g != null ? ` at ${weight(h.discharge_weight_g)}` : ""}`,
    h.notes && `Notes: ${h.notes}`,
  ].filter(Boolean) as string[];
}

/**
 * The baby's birth record: an all-day event on the birth day that holds the hospital papers, so they keep the private
 * attachment rules a visit's papers have (a caregiver never sees them). Every event stays in this phone's cache. If two
 * phones each made one with no signal, the first is used and the papers of every one are shown.
 */
export const birthRecords = (records: readonly BabyRecord[], childId: string) => records
  .filter((row) => row.kind === "event" && row.data.birth_record === true && row.child_id === childId)
  .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
/** One made when the first paper is added, in the baby's own space, so a family's reaches both parents. */
export function newBirthRecord(child: Child, id: string, timeZone: string): BabyRecord {
  const now = new Date().toISOString();
  return { id, kind: "event", title: "Birth record", body: "", child_id: child.id, occurred_at: zonedInstant(child.birth_date!, 0, 0, timeZone).toISOString(),
    data: { all_day: true, timezone: timeZone, category: "other", attendees: [], attachment_ids: [], birth_record: true },
    revision: 0, created_at: now, updated_at: now, ...(child.space_id ? { space_id: child.space_id } : {}) };
}

/**
 * The baby's photos from the birth: moments and firsts she kept for that baby on the birth day. They stay moments, shared
 * like any other (#988), and the birth record only lists them. A moment she moves to another day leaves the list.
 */
export const birthMoments = (records: readonly BabyRecord[], child: Pick<Child, "id" | "birth_date">, timeZone: string | null | undefined) => records
  .filter((row) => row.child_id === child.id && (isMoment(row) || isCustomFirst(row)) && !!child.birth_date && recordDay(row.occurred_at, timeZone) === child.birth_date)
  .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.id.localeCompare(b.id));
/** Where photos of the baby picked after the birth go: on the birth day, so they stay with it. On the day itself, now. */
export const birthPhotoInstant = (child: Pick<Child, "birth_date" | "details">, timeZone: string | null | undefined, now = new Date()) =>
  child.birth_date && child.birth_date < recordDay(now.toISOString(), timeZone) ? birthInstant(child.birth_date, child.details?.birth_time ?? null, timeZone, now) : now;
/**
 * An unfinished photo from the birth, still on the birth date it was put on after that date was corrected, goes to the new
 * one (#1017). One she moved to another day, a saved entry, or one with no birth date behind it stays as it is.
 */
export function onCorrectedBirth<T extends Pick<EditorDraft, "born_on" | "existing" | "child_id" | "occurred_at">>(draft: T, children: readonly Pick<Child, "id" | "birth_date" | "details">[], timeZone: string | null | undefined): T {
  const baby = draft.born_on && !draft.existing ? children.find((one) => one.id === draft.child_id) : undefined;
  return baby?.birth_date && baby.birth_date !== draft.born_on && recordDay(draft.occurred_at, timeZone) === draft.born_on
    ? { ...draft, occurred_at: birthPhotoInstant(baby, timeZone).toISOString(), born_on: baby.birth_date } : draft;
}
