import { asCm, asGrams, cmPerInch, displayMeasure, gramsPerPound, type DisplayUnits } from "./units";
import who from "../content/who_growth.json";
import cdc from "../content/cdc_growth.json";
import notes from "../content/growth_notes.json";
import { weightText } from "./care-format";
import type { BabyRecord, ChildDetails } from "./models";
import { keyDate, recordDay } from "./tracker";
import { isGoingHome } from "./birth-sync";

/**
 * WHO Child Growth Standards and the 2000 CDC Growth Charts are bundled from CDC's own files so they work with no signal.
 * The build scripts and the source metadata in each JSON document the files used. Nothing here interprets a measurement: a
 * percentile is the file's arithmetic, and what it means is for CDC's words and the baby's doctor.
 *
 * `growth_notes.json` holds agent-reviewed private-family wording (2026-11-07), not clinician approval. `approved` is the switch, and
 * `growth-chart.test.ts` pins the private-family release and its disclosure; public/paid builds have a separate gate.
 */
export const whoGrowth = who as unknown as { source: { name: string; url: string; files: string; retrieved: string; sha256: Record<string, string> }; units: Record<Measure, string>; columns: string[]; charts: Record<ChartSex, Record<Measure, number[][]>> };
export const growthNotes = notes;
export const visibleGrowthNotes = (batch: { approved: boolean; notes: string[] } = notes) => (batch.approved ? batch.notes : []);

export type ChartSex = "boys" | "girls";
export type Measure = "weight" | "length" | "head";
export type ChartMeasure = Measure | "bmi";
export type ChartUnit = "kg" | "lb" | "cm" | "in" | "kg/m²";
export type GrowthReference = "who" | "cdc";
export const cdcGrowthSource = cdc.source;
export const measureWords: Record<ChartMeasure, string> = { weight: "Weight", length: "Length", head: "Head", bmi: "BMI" };
export const measureLabel = (measure: ChartMeasure, reference: GrowthReference) =>
  measure === "head" ? "Head circumference" : measure === "length" && reference === "cdc" ? "Height" : measureWords[measure];
/** The columns of CDC's files, in order. The outer two are labelled 2nd and 98th, and sit at exactly two standard deviations. */
export const percentileLines = [2, 5, 10, 25, 50, 75, 90, 95, 98] as const;
export const cdcPercentileLines = [3, 10, 25, 50, 75, 90, 97] as const;
const lbInKg = gramsPerPound / 1000, daysInMonth = 30.4375;
export const lastMonth = 24;
export const lastCdcMonth = 240;

const toMetric = (value: number, unit: ChartUnit) => (unit === "lb" ? asGrams(value, "lb") / 1000 : unit === "in" ? asCm(value, "in") : value);
const fromMetric = (value: number, unit: ChartUnit) => (unit === "lb" ? value / lbInKg : unit === "in" ? value / cmPerInch : value);

const daysBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / 86_400_000);
export function ageMonths(birthDate: string, day: string) {
  const birth = keyDate(birthDate), date = keyDate(day);
  const birthday = (year: number) => new Date(year, birth.getMonth(), birth.getDate());
  const thisBirthday = birthday(date.getFullYear());
  const year = date.getFullYear() - Number(date < thisBirthday), years = year - birth.getFullYear();
  if (years < 2) return daysBetween(birth, date) / daysInMonth;
  // The references change on the second birthday and end on the twentieth.
  const start = birthday(year);
  return 12 * (years + daysBetween(start, date) / daysBetween(start, birthday(year + 1)));
}

const inReference = (reference: GrowthReference, measure: ChartMeasure, months: number) => reference === "who"
  ? measure !== "bmi" && months >= 0 && months <= lastMonth
  : measure !== "head" && months >= lastMonth && months <= lastCdcMonth;

export function referenceFor(measure: ChartMeasure, months: number): GrowthReference | null {
  if (inReference("cdc", measure, months)) return "cdc";
  if (inReference("who", measure, months)) return "who";
  return null;
}

/** Linearly interpolate LMS at the measurement's age, including CDC's half-month rows. */
export function lmsAt(sex: ChartSex, measure: ChartMeasure, months: number, reference = referenceFor(measure, months)) {
  const rows = reference === "who" && measure !== "bmi" ? whoGrowth.charts[sex][measure]
    : reference === "cdc" && measure !== "head" ? cdc.charts[sex][measure] : null;
  if (!rows || !(months >= rows[0][0] && months <= rows[rows.length - 1][0])) return null;
  const index = rows.findIndex(row => row[0] >= months), above = rows[index];
  const below = above[0] === months ? above : rows[index - 1];
  const part = above[0] === below[0] ? 0 : (months - below[0]) / (above[0] - below[0]);
  const between = (column: number) => below[column] + part * (above[column] - below[column]);
  return { L: between(1), M: between(2), S: between(3) };
}

/** CDC's formula for an exact z-score from L, M and S. */
export function zScore(value: number, { L, M, S }: { L: number; M: number; S: number }) {
  const logRatio = Math.log(value / M);
  return Math.abs(L) < 1e-7 ? logRatio / S : Math.expm1(L * logRatio) / (L * S);
}

/** The share of a standard normal curve below z, to better than a hundredth of a percentile (Numerical Recipes' erfcc). */
export function normalCdf(z: number) {
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.5 * x),
    tail = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return z >= 0 ? 1 - tail / 2 : tail / 2;
}

export function percentile(sex: ChartSex, measure: ChartMeasure, months: number, metric: number, reference = referenceFor(measure, months)) {
  const lms = lmsAt(sex, measure, months, reference);
  return lms && metric > 0 ? normalCdf(zScore(metric, lms)) * 100 : null;
}

const ordinal = (value: number) => {
  const tens = value % 100, ones = value % 10;
  return `${value}${tens >= 11 && tens <= 13 ? "th" : ones === 1 ? "st" : ones === 2 ? "nd" : ones === 3 ? "rd" : "th"}`;
};
const lowLine = normalCdf(-2) * 100, highLine = normalCdf(2) * 100;
const cdcLowLine = normalCdf(-1.881) * 100, cdcHighLine = normalCdf(1.881) * 100;
/** Past the outermost lines CDC draws there's no meaningful number to give, so it says where it is against them. */
export function percentileWords(value: number, reference: GrowthReference | null = "who") {
  // The CDC files use z = ±1.881 for their 3rd/97th lines.
  const isCdc = reference === "cdc";
  if (value < (isCdc ? cdcLowLine : lowLine)) return `Below the ${isCdc ? "3rd" : "2nd"} percentile line`;
  if (value > (isCdc ? cdcHighLine : highLine)) return `Above the ${isCdc ? "97th" : "98th"} percentile line`;
  return `${ordinal(Math.round(value))} percentile`;
}

/** One of CDC's lines across the chart, in the unit being shown. */
export function curve(sex: ChartSex, measure: ChartMeasure, line: number, unit: ChartUnit, reference: GrowthReference = "who") {
  const rows = reference === "who" && measure !== "bmi" ? whoGrowth.charts[sex][measure]
    : reference === "cdc" && measure !== "head" ? cdc.charts[sex][measure] : [];
  const lines: readonly number[] = reference === "who" ? percentileLines : cdcPercentileLines;
  const index = lines.indexOf(line);
  return index < 0 ? [] : rows.map((row) => ({ months: row[0], value: fromMetric(row[4 + index], unit) }));
}

/** Where a measurement sits on a chart reading in this unit, whatever unit it was saved in. */
export const plottedIn = (point: Pick<GrowthPoint, "metric">, unit: ChartUnit) => fromMetric(point.metric, unit);

export interface GrowthPoint { /** Null for the measurement at birth, which comes from her setup answers rather than an entry. */ record: BabyRecord | null; atBirth?: boolean; /** The Birth record's going-home weight: never the birth measurement, even on the birth day. */ goingHome?: boolean; day: string; months: number; metric: number; shown: number; unit: ChartUnit; text: string; onChart: boolean; percentile: number | null }

// The units the API allows. A record with anything else is left off rather than read as metric.
const unitsFor: Record<Measure, readonly ChartUnit[]> = { weight: ["kg", "lb"], length: ["cm", "in"], head: ["cm", "in"] };

type AtBirth = Pick<ChildDetails, "weight_at_birth_g" | "length_at_birth_cm">;
/** What setup says for one measure, in CDC's units. Settings asks no head size; the birth screen puts it on the birth's Growth entry. */
const birthMetric = (details: AtBirth | null | undefined, measure: Measure) =>
  (measure === "weight" ? (details?.weight_at_birth_g ? details.weight_at_birth_g / 1000 : null) : measure === "length" ? details?.length_at_birth_cm ?? null : null);
/** Grams and centimetres typed once, in the words a logged measurement of that unit would use. */
function birthText(metric: number, measure: Measure, unit: ChartUnit) {
  if (measure !== "weight") return `${Math.round(fromMetric(metric, unit) * 10) / 10} ${unit}`;
  return weightText(unit === "lb" ? fromMetric(metric, unit) : Math.round(metric * 100 + 1e-6) / 100, unit);
}
/**
 * A logged measure on the birth day is the same moment, so the page and the chart have it once. The going-home weight
 * never is, nor one taken at a checkup that day, which is that checkup's (D7): every "At birth" reads this one rule.
 */
export const isVisitMeasure = (row: Pick<BabyRecord, "data">) => !!row.data.event_id;
const birthDay = (child: { birth_date?: string | null }, day: string, row?: BabyRecord) => child.birth_date === day && !(row && (isGoingHome(row) || isVisitMeasure(row)));
/** Growth entries on the birth day: what the hospital measured. A measure in one stands for that measure at birth, on Growth and in Settings. */
export const birthEntries = (rows: readonly BabyRecord[], child: { id: string; birth_date?: string | null }, timeZone?: string | null) =>
  rows.filter((row) => row.kind === "growth" && row.child_id === child.id && birthDay(child, recordDay(row.occurred_at, timeZone), row)).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
/**
 * The words for each measure at birth, less what's listed on the birth day already (`logs`). The birth's Growth entry
 * (`entries`, read for the birth day whatever the dates) is what she last said, so it comes first, in the units she gave;
 * the details are only for a measure it doesn't have. Pounds and inches for those, unless she logs in another.
 */
export function birthWords(child: { birth_date?: string | null; details?: AtBirth | null }, logs: readonly BabyRecord[], timeZone?: string | null, entries: readonly BabyRecord[] = [], units?: DisplayUnits, dual = false) {
  const newest = (key: "weight_unit" | "length_unit") => logs.map((row) => (row.data as Record<string, unknown>)[key]).find(Boolean) as ChartUnit | undefined,
    measured = (rows: readonly BabyRecord[], measure: Measure) => rows.find((row) => {
      const data = row.data as Record<string, unknown>, value = data[measure];
      return row.kind === "growth" && typeof value === "number" && value > 0 && unitsFor[measure].includes(data[`${measure}_unit`] as ChartUnit) && birthDay(child, recordDay(row.occurred_at, timeZone), row);
    });
  return (["weight", "length", "head"] as const).flatMap((measure) => {
    if (!child.birth_date || measured(logs, measure)) return [];
    const entry = measured(entries, measure), data = entry?.data as Record<string, unknown> | undefined;
    if (data) {
      const value = data[measure] as number, unit = data[`${measure}_unit`] as ChartUnit;
      if (units) return [(measure === "head" ? "head " : "") + displayMeasure(measure, value, unit, units, dual)];
      return [measure === "weight" ? weightText(value, unit) : `${measure === "head" ? "head " : ""}${value} ${unit}`];
    }
    const metric = birthMetric(child.details, measure);
    if (units && metric) return [displayMeasure(measure, metric, measure === "weight" ? "kg" : "cm", units, dual)];
    return metric && measure !== "head" ? [birthText(metric, measure, newest(`${measure}_unit`) ?? (measure === "weight" ? "lb" : "in"))] : [];
  });
}

type VisitInfo = (id: string) => { child_id: BabyRecord["child_id"]; occurred_at: string; data: Pick<BabyRecord["data"], "completed_test" | "timezone"> } | undefined;

// A measurement follows the clinic calendar until its date is edited.
export function measurementDay(record: Pick<BabyRecord, "data" | "child_id" | "occurred_at">, profileDay: string, timeZone?: string | null, visitInfo?: VisitInfo) {
  const data = record.data, visit = typeof data.event_id === "string" ? visitInfo?.(data.event_id) : undefined;
  if (data.visit_time_edited || !visit?.data.completed_test || visit.child_id !== record.child_id) return profileDay;
  const zone = visit.data.timezone ?? timeZone, day = recordDay(record.occurred_at, zone);
  return day === recordDay(visit.occurred_at, zone) ? day : profileDay;
}

/**
 * The readings that may lead a new measurement (its Last and its units): already taken, and not before the baby's birth
 * by the measurement's own day, which for a clinic visit is the visit's calendar. The growth screen keeps the same ones.
 */
export function leadingGrowth(rows: readonly BabyRecord[], now: Date, child: { birth_date?: string | null } | null | undefined,
  timeZone?: string | null, visitInfo?: VisitInfo) {
  return rows.filter((row) => Date.parse(row.occurred_at) <= now.getTime() && (row.kind !== "growth" || !child?.birth_date
    || measurementDay(row, recordDay(row.occurred_at, timeZone), timeZone, visitInfo) >= child.birth_date));
}

function reading(data: Readonly<Record<string, unknown>>, measure: ChartMeasure): { value: number; unit: ChartUnit } | null {
  if (measure === "bmi") {
    const weight = reading(data, "weight"), length = reading(data, "length");
    if (!weight || !length) return null;
    return { value: toMetric(weight.value, weight.unit) / (toMetric(length.value, length.unit) / 100) ** 2, unit: "kg/m²" };
  }
  const value = data[measure], unit = data[`${measure}_unit`] as ChartUnit;
  return typeof value === "number" && value > 0 && Number.isFinite(value) && unitsFor[measure].includes(unit) ? { value, unit } : null;
}

/** The child's measurements of one kind, oldest first. BMI uses weight and height from the same entry. */
export function measuredOn(rows: readonly BabyRecord[], child: { id: string; birth_date?: string | null; details?: AtBirth | null }, sex: ChartSex | null, measure: ChartMeasure, timeZone?: string | null, today?: string,
  visitInfo?: VisitInfo, units?: DisplayUnits, chart?: GrowthReference) {
  const points: GrowthPoint[] = [];
  for (const record of rows) {
    if (record.kind !== "growth" || record.child_id !== child.id || !child.birth_date) continue;
    const saved = reading(record.data, measure);
    if (!saved || !Number.isFinite(saved.value)) continue;
    const { value, unit } = saved;
    const profileDay = recordDay(record.occurred_at, timeZone), day = measurementDay(record, profileDay, timeZone, visitInfo);
    // Age follows the clinic calendar. Compare the measurement and today in the same profile zone.
    const months = ageMonths(child.birth_date, day), metric = toMetric(value, unit), reference = chart ?? referenceFor(measure, months);
    if (measure === "bmi" && months < lastMonth) continue;
    const onChart = (!today || profileDay <= today) && reference !== null && inReference(reference, measure, months);
    const selected = units ? displayChartUnit(measure, units) : unit;
    points.push({ record, ...(isGoingHome(record) ? { goingHome: true } : {}), day, months, metric, shown: selected === unit ? value : fromMetric(metric, selected), unit: selected, onChart,
      text: measure === "bmi" ? `${(Math.round(value * 10) / 10).toFixed(1)} ${unit}`
        : units ? displayMeasure(measure, value, unit, units, birthDay(child, day, record)) : measure === "weight" ? weightText(value, unit) : `${value} ${unit}`,
      percentile: sex && onChart ? percentile(sex, measure, months, metric, reference) : null });
  }
  points.sort((a, b) => a.months - b.months || Date.parse(a.record!.occurred_at) - Date.parse(b.record!.occurred_at));
  if (chart === "cdc" || measure === "bmi") return points;
  const metric = birthMetric(child.details, measure);
  if (metric && child.birth_date && !points.some((point) => point.day === child.birth_date && !point.goingHome && !(point.record && isVisitMeasure(point.record)))) {
    const unit = units ? displayChartUnit(measure, units) : chartUnit(points, measure);
    points.unshift({ record: null, atBirth: true, day: child.birth_date, months: 0, metric, shown: fromMetric(metric, unit), unit, onChart: true,
      text: units ? displayMeasure(measure, metric, measure === "weight" ? "kg" : "cm", units, true) : birthText(metric, measure, unit), percentile: sex ? percentile(sex, measure, 0, metric) : null });
  }
  return points;
}

/**
 * Which of CDC's two sets of charts the baby's profile points to. Nothing is assumed: "Not sure yet", or no answer, is
 * null, and the screen asks.
 */
export function chartFromChild(child: { details?: { sex?: string | null } | null }): ChartSex | null {
  const sex = child.details?.sex?.trim().toLowerCase();
  return sex === "girl" || sex === "female" ? "girls" : sex === "boy" || sex === "male" ? "boys" : null;
}
export const displayChartUnit = (measure: ChartMeasure, units: DisplayUnits): ChartUnit =>
  measure === "bmi" ? "kg/m²" : measure === "weight" ? units === "us" ? "lb" : "kg" : units === "us" ? "in" : "cm";

/** The chart reads in the unit of her latest measurement, and pounds and inches until there is one. */
export const chartUnit = (points: readonly GrowthPoint[], measure: Measure): ChartUnit => points[points.length - 1]?.unit ?? (measure === "weight" ? "lb" : "in");

/** A difference in the latest one's unit, from the numbers as typed when both are in it, so nothing is rounded twice. */
export function growthChange(latest: GrowthPoint, previous: GrowthPoint, measure: Measure, units?: DisplayUnits) {
  const raw = previous.unit === latest.unit ? latest.shown - previous.shown : fromMetric(latest.metric - previous.metric, latest.unit);
  if (measure === "weight" && latest.unit === "lb") {
    const ounces = Math.round(Math.abs(raw) * 160) / 10;
    return { sign: Math.sign(raw), text: !ounces ? "less than 0.1 oz" : ounces >= 16 ? weightText(ounces / 16, "lb") : `${ounces} oz` };
  }
  if (units && latest.unit === "kg") {
    const grams = Math.round(Math.abs(raw) * 1000);
    return { sign: Math.sign(raw), text: grams ? displayMeasure("weight", grams, "g", units) : "less than 1 g" };
  }
  if (units) {
    const step = Math.round(Math.abs(raw) * 10) / 10;
    return { sign: Math.sign(raw), text: `${step || "less than 0.1"} ${latest.unit}` };
  }
  const step = Math.round(Math.abs(raw) * 100) / 100;
  return { sign: Math.sign(raw), text: `${step || "less than 0.01"} ${latest.unit}` };
}
const dayWords = (day: string) => keyDate(day).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/**
 * The latest of one measure beside the one before it, for this baby, in the latest one's unit, with each one's date and
 * where it came from. Only what has happened counts. It says how much and over how long, and nothing about what that means.
 * `entries` are the growth entries on hand, so a newer one of this baby's that left this measure out says so, rather
 * than reading as no change.
 */
export function latestChange(points: readonly GrowthPoint[], measure: Measure, { child, entries, now, timeZone, visitInfo, source, dateWords = dayWords, units, reference = "who" }: {
  child: { id: string }; entries: readonly BabyRecord[]; now: Date; timeZone?: string | null; visitInfo?: VisitInfo; source: (point: GrowthPoint) => string; dateWords?: (day: string) => string; units?: DisplayUnits; reference?: GrowthReference }) {
  const happened = points.filter((point) => point.months >= 0 && (!point.record || Date.parse(point.record.occurred_at) <= now.getTime())), latest = happened[happened.length - 1];
  if (!latest) return null;
  const previous = happened[happened.length - 2] ?? null, name = measureLabel(measure, reference).toLowerCase(),
    from = (point: GrowthPoint) => [dateWords(point.day), source(point)].filter(Boolean).join(", "),
    measured = new Set(points.map(point => point.record?.id)),
    // Use the chart's day order, breaking same-day ties by the actual instant.
    skipped = entries.filter(row => row.kind === "growth" && row.child_id === child.id && !measured.has(row.id) && Date.parse(row.occurred_at) <= now.getTime())
      .map(row => ({ day: measurementDay(row, recordDay(row.occurred_at, timeZone), timeZone, visitInfo), at: Date.parse(row.occurred_at) }))
      .filter(row => row.day > latest.day || (row.day === latest.day && latest.record && row.at > Date.parse(latest.record.occurred_at)))
      .sort((a, b) => b.day.localeCompare(a.day) || b.at - a.at)[0],
    lines = [`Latest: ${latest.text} (${from(latest)})`];
  if (previous) {
    const converted = plottedIn(previous, latest.unit),
      before = previous.unit === latest.unit ? previous.text
        : `${measure === "weight" ? weightText(latest.unit === "kg" ? Math.round(converted * 100) / 100 : converted, latest.unit) : `${Math.round(converted * 100) / 100} ${latest.unit}`}, saved as ${previous.text}`,
      { sign, text } = growthChange(latest, previous, measure, units),
      days = Math.round((keyDate(latest.day).getTime() - keyDate(previous.day).getTime()) / 86_400_000),
      over = days === 0 ? "on the same day" : `over ${days} day${days === 1 ? "" : "s"}`;
    lines.push(`Before: ${before} (${from(previous)})`, sign ? `${sign > 0 ? "Up" : "Down"} ${text} ${over}` : `No change ${over}`);
  } else lines.push(`No earlier ${name} to compare with.`);
  if (skipped) lines.push(`The ${dateWords(skipped.day)} entry has no ${name}, so it isn’t compared.`);
  return { latest, previous, lines };
}
