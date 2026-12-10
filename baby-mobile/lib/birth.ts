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
  lb: string; oz: string; kg: string; /** The exact weight behind the boxes until she types in them. */ grams: number | null;
  home: string | null; notes: string;
}
export function hospitalForm(saved: HospitalDetails | null | undefined, unit: BirthMeasures["unit"]): HospitalForm {
  const h = saved ?? {}, grams = h.discharge_weight_g ?? null;
  return { place: h.place ?? "", delivery: h.delivery ?? "", apgar1: h.apgar_1 == null ? "" : String(h.apgar_1), apgar5: h.apgar_5 == null ? "" : String(h.apgar_5),
    blood: h.blood_type ?? "", screening: !!h.newborn_screening, hearing: h.hearing ?? "", vitaminK: !!h.vitamin_k, hepB: !!h.hep_b,
    ...weightBoxes(grams, unit), grams, home: h.discharge_date ?? null, notes: h.notes ?? "" };
}
function weightBoxes(grams: number | null, unit: BirthMeasures["unit"]) {
  if (grams === null) return { lb: "", oz: "", kg: "" };
  if (unit === "metric") return { lb: "", oz: "", kg: String(grams / 1000) };
  const ounces = Math.round((grams / gramsPerOunce) * 10) / 10, pounds = Math.floor(ounces / 16);
  return { lb: String(pounds), oz: String(Math.round((ounces - pounds * 16) * 10) / 10), kg: "" };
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
    const kg = decimal(form.kg), typed = unit === "imperial" ? gramsFrom(form.lb, form.oz) : kg === null ? null : kg >= 0.1 && kg <= 10 ? Math.round(kg * 1000) : "invalid";
    if (typed === "invalid" || Number.isNaN(kg)) return { error: unit === "imperial" ? "Check the going-home weight: pounds, and ounces under 16. Or leave it blank." : "Check the going-home weight: 0.1 to 10 kg. Or leave it blank." };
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
export function hospitalLines(h: HospitalDetails | null | undefined, unit: "lb" | "kg" = "lb") {
  if (!h) return [];
  const weight = (grams: number) => unit === "kg" ? `${Math.round(grams) / 1000} kg` : (({ lb, oz }) => `${lb} lb ${oz} oz`)(weightBoxes(grams, "imperial")),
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
