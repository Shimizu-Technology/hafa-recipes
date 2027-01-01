import { asCm, asGrams, displayAdultWeight, displayMeasure, gramsPerPound, inches, poundsText, splitPounds, type DisplayUnits } from "./units";
import { kindName, type Child, type Kind, type RecordData } from "./models";
import { addDays, clockIn, keyDate, recordDay } from "./tracker";

import { spitUpLine } from "./spit-up";

export const ozToMl = 30;
/** Keeps a number and its unit on one line ("3\u00A0oz", "1\u00A0h 20\u00A0min") without changing saved data. */
export const nbsp = "\u00A0";
/** "Poo · Yellow", with each dot kept on the end of its line, so a wrapped line never starts with one. */
export const dots = (text: string) => text.replaceAll(" · ", `${nbsp}· `);
export const bottleAmountText = (value: number, unit?: "ml" | "oz" | null) => `${value}${nbsp}${unit === "oz" ? "oz" : "mL"}`;

export type BottleUnit = "mL" | "oz";
export interface BottleAmount { ml: number; oz: number }
/** The unit with more of the milk in it, by volume; mL on a tie. In whole tenths, so 8.3 oz and 249 mL tie. */
export const bottleUnit = ({ ml, oz }: BottleAmount): BottleUnit => (Math.round(oz * 10) * ozToMl > Math.round(ml * 10) ? "oz" : "mL");
const grouped = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
/**
 * As logged, to the tenth (a newborn's 2.5 mL stays 2.5). Converted mL are whole; a converted oz keeps its tenth under 10 oz.
 * Some milk never reads as 0: it shows the smallest step instead.
 */
function amount(value: number, unit: BottleUnit, exact: boolean) {
  const step = exact || (unit === "oz" && value < 10) ? 0.1 : 1, near = step === 1 ? Math.round(value) : Math.round(value * 10) / 10,
    shown = grouped(value > 0 ? Math.max(step, near) : near), one = shown === "1";
  return { text: `${shown}${nbsp}${unit}`, spoken: `${shown} ${unit === "mL" ? (one ? "milliliter" : "milliliters") : (one ? "ounce" : "ounces")}` };
}
/** A total as one number in `unit`, anything in the other unit converted, for a bar and its cap. A converted one rounds as `bottleTotal` does. */
export function bottleIn(total: BottleAmount, unit: BottleUnit) {
  const value = unit === "mL" ? total.ml + total.oz * ozToMl : total.oz + total.ml / ozToMl, converted = unit === "mL" ? total.oz > 0 : total.ml > 0;
  return { value, text: amount(value, unit, !converted && (unit === "oz" || value < 10)).text.replace(`${nbsp}${unit}`, "") };
}
/**
 * One bottle total in one unit: "450 mL" as logged, or "about 3,180 mL (106 oz)" when some were in the other unit.
 * `unit` lets two totals side by side share one. Nothing when no amount was logged.
 */
export function bottleTotal(total: BottleAmount, unit = bottleUnit(total)) {
  if (!total.ml && !total.oz) return null;
  const other: BottleUnit = unit === "mL" ? "oz" : "mL",
    logged = (u: BottleUnit) => (u === "mL" ? total.ml : total.oz),
    all = (u: BottleUnit) => (u === "mL" ? total.ml + total.oz * ozToMl : total.oz + total.ml / ozToMl);
  if (!logged(other)) return { ...amount(logged(unit), unit, true), converted: false };
  const main = amount(all(unit), unit, false), side = amount(all(other), other, !logged(unit));
  return { text: `about ${main.text} (${side.text})`, spoken: `about ${main.spoken}, or ${side.spoken}`, converted: true };
}
/** Said once, under totals that added oz to mL. */
export const bottleNote = `Some bottles were in oz and some in mL, so totals count 1${nbsp}oz as about ${ozToMl}${nbsp}mL.`;
const minute = 60_000;

export type PoopColor = NonNullable<RecordData["color"]>;
export const diaperColorSwatches: readonly { label: string; value: PoopColor; fill: string }[] = [
  { label: "Black", value: "black", fill: "#1A1512" }, { label: "Green", value: "green", fill: "#5E6B38" }, { label: "Yellow", value: "yellow", fill: "#D8AE3F" },
  { label: "Brown", value: "brown", fill: "#7A5230" }, { label: "Red", value: "red", fill: "#B3392F" }, { label: "White", value: "white", fill: "#F7F3EA" },
];

/** "7.5h" or "40m", short enough for a bar's cap. Under a minute reads "<1m", as the spoken "under 1 min", never "0m". */
export const shortHours = (minutes: number) => (minutes > 0 && minutes < 1 ? "<1m" : minutes < 60 ? `${Math.round(minutes)}m` : `${(minutes / 60).toFixed(1).replace(/\.0$/, "")}h`);

/** "45 min", "1 h", "1 h 20 min"; never negative. Each number stays with its unit on one line. */
export function duration(minutes: number) {
  if (!Number.isFinite(minutes)) return "";
  if (minutes > 0 && minutes < 1) return `under 1${nbsp}min`;
  const total = Math.max(0, Math.round(minutes)),
    hours = Math.floor(total / 60),
    rest = total % 60;
  if (!hours) return `${rest}${nbsp}min`;
  return rest ? `${hours}${nbsp}h ${rest}${nbsp}min` : `${hours}${nbsp}h`;
}

/** "6:02 PM", "Yesterday 11:40 PM", "Oct 18, 9:15 AM", or with the year when it differs. On the family's clock when given one. */
/** For a row whose date block already says the day: the time, and the day only when the block's missing year matters. */
export function timeBesideDate(iso: string, now = new Date(), timeZone?: string | null) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return recordDay(iso, timeZone).slice(0, 4) === recordDay(now.toISOString(), timeZone).slice(0, 4) ? clockIn(date, timeZone) : friendlyTime(iso, now, timeZone);
}
/** `friendlyTime` after other words: "Last given yesterday 8:12 AM". */
export const friendlyTimeWithin = (...args: Parameters<typeof friendlyTime>) => friendlyTime(...args).replace(/^Yesterday/, "yesterday");
export function friendlyTime(iso: string, now = new Date(), timeZone?: string | null) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const time = clockIn(date, timeZone), key = recordDay(iso, timeZone), today = recordDay(now.toISOString(), timeZone);
  if (key === today) return time;
  if (key === addDays(today, -1)) return `Yesterday ${time}`;
  const day = keyDate(key).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(key.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
  });
  return `${day}, ${time}`;
}

/** "just now", "25 min ago", "2 h 10 min ago", "3 days ago". */
export function timeAgo(iso: string, now = new Date()) {
  const minutes = Math.floor((now.getTime() - new Date(iso).getTime()) / minute);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 48 * 60) return `${duration(minutes)} ago`;
  return `${Math.floor(minutes / (24 * 60))}${nbsp}days ago`;
}

/** A calendar date stored as YYYY-MM-DD, shown without timezone drift. */
export function friendlyDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return value;
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

const sides = { left: "Left side", right: "Right side", both: "Both sides" } as const;
/** Kami's words on screen; the stored values stay wet, dirty, both and dry so older entries still count. */
export const diaperWords = { wet: "Pee", dirty: "Poo", both: "Pee and poo", dry: "Dry" } as const;
export const colorWords = { black: "Black", green: "Green", yellow: "Yellow", brown: "Brown", red: "Red", white: "White" } as const;
const textureWords = { runny: "Runny", seedy: "Seedy", soft: "Soft", formed: "Formed", hard: "Hard", sticky: "Sticky", other: "Other" } as const;
export const textureOptions = Object.entries(textureWords).map(([value, label]) => ({ value, label }));
export const textureNoteLimit = 40;
export const hasPoo = (type: RecordData["type"]) => type === "dirty" || type === "both";

export function diaperTexture(data: RecordData) {
  if (!hasPoo(data.type) || !data.texture) return "";
  const note = data.texture === "other" ? data.texture_note?.trim() : "";
  return note ? `Other: ${note}` : textureWords[data.texture] ?? "";
}

/** PATCH keeps omitted fields. Use null for a cleared texture or a cleared Other note. */
export function withDiaperTexture(data: RecordData, texture: RecordData["texture"], note?: string | null): RecordData {
  if (texture && !hasPoo(data.type)) texture = null;
  const { texture_note: _note, ...rest } = data;
  return {
    ...rest, texture,
    ...(texture === "other" && note !== undefined ? { texture_note: note?.trim() || null } : {}),
  };
}

export const contentWords = { breast_milk: "Breast milk", formula: "Formula" } as const;

export const methodWords = { armpit: "Armpit", rectal: "Rectal", oral: "Oral", ear: "Ear", forehead: "Forehead", other: "Other" } as const;
/** "7 lb 8 oz", as a doctor says it, or "3.4 kg". */
export function weightText(value: number, unit: unknown) {
  if (unit !== "lb") return `${value} kg`;
  return poundsText(splitPounds(value));
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

const readMeasure = (data: Record<string, any>, measure: "weight" | "length" | "head", units?: DisplayUnits) => {
  const value = data[measure], unit = data[`${measure}_unit`];
  if (!finite(value)) return "";
  return units ? displayMeasure(measure, value, unit, units) : measure === "weight" ? weightText(value, unit) : `${value} ${unit}`;
};
export function growthWords(data: Record<string, any>, units?: DisplayUnits) {
  const head = readMeasure(data, "head", units);
  return [readMeasure(data, "weight", units), readMeasure(data, "length", units), head && `Head ${head}`].filter(Boolean).join(" · ");
}
export const measurementLabels = (data: Record<string, unknown>, units?: DisplayUnits, height = false) =>
  ([["weight", "Weight"], ["length", height ? "Height" : "Length"], ["head", "Head circumference"]] as const)
    .map(([measure, label]) => { const value = readMeasure(data, measure, units); return value && `${label} ${value}`; }).filter(Boolean).join(" · ");

const tenth = (value: number) => Math.round(value * 10) / 10;
const gramsText = (grams: number) => `${grams.toLocaleString("en-US")} g`;
// Shift the decimal point in the stored value without introducing floating-point tails.
function metricWeightText(kg: number) {
  const text = String(kg);
  if (text.includes("e")) return `${text} kg`;
  const [whole, fraction = ""] = text.split(".");
  const grams = Number(whole + fraction.padEnd(3, "0").slice(0, 3));
  const rest = fraction.slice(3);
  return `${grams.toLocaleString("en-US")}${rest ? "." + rest : ""} g`;
}
// Convert just the decimal part so subtracting whole pounds cannot add rounding noise.
function imperialWeightText(lb: number) {
  const text = String(lb);
  if (text.includes("e")) return `${text} lb`;
  const [pounds, fraction = ""] = text.split(".");
  const ounces = Number((Number(`0.${fraction}`) * 16).toFixed(fraction.length));
  return `${pounds} lb ${ounces} oz`;
}
/**
 * One birth measurement in both systems, pounds and inches first: "7 lb 8 oz · about 3,400 g". The value she gave is
 * shown as stored; the other is worked out from it, so it says "about" and keeps to what the first can tell (whole
 * ounces, the nearest 10 g). A unit the app doesn't know is shown as given, with nothing worked out.
 */
export function bothUnits(measure: "weight" | "length" | "head", value: number, unit: unknown, units?: DisplayUnits) {
  const head = measure === "head" ? "Head " : "";
  if (units) return head + displayMeasure(measure, value, unit, units, true);
  if (measure === "weight" && unit === "lb") return `${imperialWeightText(value)} · about ${gramsText(Math.round((asGrams(value, "lb")) / 10) * 10)}`;
  if (measure === "weight" && unit === "kg") {
    // Whole ounces carried into pounds, so 127.6 oz is 8 lb 0 oz, never 7 lb 16 oz.
    const ounces = Math.round(value * 1000 / gramsPerPound * 16);
    return `About ${Math.floor(ounces / 16)} lb ${ounces % 16} oz · ${metricWeightText(value)}`;
  }
  if (measure !== "weight" && unit === "in") return `${head}${value} in · about ${tenth(asCm(value, "in"))} cm`;
  if (measure !== "weight" && unit === "cm") return `${head}${head ? "about" : "About"} ${inches(value)} in · ${value} cm`;
  return `${head}${value}${typeof unit === "string" ? ` ${unit}` : ""}`;
}
/** A birth growth entry's measurements, one line each in both systems. */
export const birthMeasureLines = (data: Record<string, any>, units?: DisplayUnits) =>
  (["weight", "length", "head"] as const).filter((measure) => finite(data[measure])).map((measure) => bothUnits(measure, data[measure], data[`${measure}_unit`], units));

export function careSummary(kind: Kind, data: RecordData, occurredAt: string, now = new Date(), timeZone?: string | null, units?: DisplayUnits) {
  if (kind === "feeding") {
    const parts = [data.method === "breast" ? "Breastfeeding" : data.method === "bottle" ? "Bottle" : "Feeding"];
    if (data.method === "breast" && data.side && sides[data.side]) parts.push(sides[data.side]);
    if (data.method === "bottle" && data.contents && contentWords[data.contents]) parts.push(contentWords[data.contents]);
    if (finite(data.amount)) parts.push(bottleAmountText(data.amount, data.unit));
    if (finite(data.duration_minutes)) parts.push(duration(data.duration_minutes));
    // The rest of an earlier bottle: another feed, not another bottle, as Stats counts it.
    if (data.method === "bottle" && data.contents === "formula" && data.from_bottle) parts.push("same bottle");
    return parts.join(" · ");
  }
  if (kind === "sleep") {
    const start = new Date(occurredAt).getTime();
    if (!data.end_at) {
      const open = (now.getTime() - start) / minute;
      // A sleep nobody ended is not still happening a day later.
      if (!Number.isFinite(open)) return "Sleep in progress";
      // A sleep entered ahead of time has not started yet.
      if (open < -2) return `Sleep starts ${friendlyTime(occurredAt, now, timeZone)}`;
      if (open > 24 * 60) return `Sleep not ended · started ${friendlyTime(occurredAt, now, timeZone)}`;
      // A sleep that began moments ago (or a clock a beat behind its start) reads the same everywhere.
      return open < 1 ? "Sleeping now · just started" : `Sleeping now · ${duration(open)}`;
    }
    const slept = duration((new Date(data.end_at).getTime() - start) / minute);
    return slept ? `Slept ${slept}` : "Sleep recorded";
  }
  if (kind === "spit_up") return spitUpLine(data);
  if (kind === "diaper") {
    const parts = ["Diaper"];
    if (data.type && data.type in diaperWords) parts.push(diaperWords[data.type as keyof typeof diaperWords]);
    if (data.color && colorWords[data.color]) parts.push(colorWords[data.color]);
    const texture = diaperTexture(data);
    if (texture) parts.push(texture);
    return parts.join(" · ");
  }
  const d = data as Record<string, any>;
  if (kind === "pumping") return [kindName.pumping, sides[d.side as "left"], finite(d.amount) && bottleAmountText(d.amount, d.unit), finite(d.duration_minutes) && duration(d.duration_minutes)].filter(Boolean).join(" · ");
  if (kind === "medicine") return [kindName.medicine, d.name, d.dose].filter(Boolean).join(" · ");
  if (kind === "temperature") return [kindName.temperature, finite(d.value) && `${d.value} °${d.unit === "c" ? "C" : "F"}`, methodWords[d.method as "armpit"]].filter(Boolean).join(" · ");
  if (kind === "growth") return [kindName.growth, growthWords(d, units)].filter(Boolean).join(" · ");
  if (kind === "custom" && finite(d.value)) return [d.label ?? kindName.custom, d.label === "My weight" ? displayAdultWeight(d.value, d.unit, units) : `${d.value}${d.unit ? ` ${d.unit}` : ""}`].join(" · ");
  return "";
}

/** Whether a row's one-line summary already says its title. Most do. A custom entry's numbers don't, so its own title still shows. */
export const summaryHoldsTitle = (kind: Kind, title: string, summary: string) => !!summary && (kind !== "custom" || summary.includes(title));

export function isCare(kind: Kind) {
  return kind === "feeding" || kind === "sleep" || kind === "diaper" || kind === "spit_up";
}

/** The child a new entry belongs to. Care goes to the selected baby, the only baby, or the only one born: under
 * Everything with a baby and a pregnancy, a feed, a sleep or a diaper can only be the baby's (#970). With several babies
 * born and none selected the parent chooses, so a log is never filed to the wrong one.
 * An event is the parent's own while she's expecting, and the baby's once born: the selected one or the only one. */
export function defaultChild(kind: Kind, selected: string | null, children: Pick<Child, "id" | "birth_date">[], today?: string) {
  // Born by today on the family's clock: a birth date still ahead is a typo or a plan, not a baby.
  const born = children.filter((child) => !!child.birth_date && (!today || child.birth_date <= today));
  if (kind === "event") {
    // A selected baby still on the way means her own visit, even with an older one born.
    if (selected && children.some((child) => child.id === selected)) return born.find((child) => child.id === selected)?.id ?? null;
    return born.length === 1 ? born[0].id : null;
  }
  if (selected && children.some((child) => child.id === selected)) return selected;
  if (!isCare(kind)) return null;
  return children.length === 1 ? children[0].id : born.length === 1 ? born[0].id : null;
}
