import { displayMeasure, gramsPerPound, type DisplayUnits } from "./units";
import type { BabyRecord, CheckDetails, SentHomeDetails, SentHomeReason } from "./models";
import { friendlyTime } from "./care-format";
import { clockIn, keyDate, recordDay } from "./tracker";
import { waterWords } from "./water";

/**
 * Pure birth-day check, outcome and hospital-visit helpers with no Expo/RN imports,
 * so doctor-summary, saved-details and unit tests can import them without mocking native modules.
 */
export const waterTitle = "Water broke";
export const goingHomeTitle = "Going home";
const isWaterTitle = (title: string) => title.trim().toLowerCase() === waterTitle.toLowerCase();
const isGoingHomeTitle = (title: string) => title.trim().toLowerCase() === goingHomeTitle.toLowerCase();
const sentHomeJoinWindowMs = 10 * 60_000;
const KG_PER_LB = gramsPerPound / 1000;

/** Dilation in cm: 0–10 in half-cm steps, plus one-tap ranges like 2–3. */
export const dilationValues = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10] as const;
export const commonDilationRanges: readonly [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [9, 10],
];
export const effacementValues = [0, 25, 50, 60, 70, 75, 80, 90, 100] as const;
export const stationValues = [-3, -2, -1, 0, 1, 2, 3] as const;
export const sentHomeReasons: readonly { value: SentHomeReason; label: string; words: string }[] = [
  { value: "not_dilated_enough", label: "Not dilated enough", words: "not dilated enough" },
  { value: "contractions_slowed", label: "Contractions slowed", words: "contractions slowed" },
  { value: "other", label: "Other", words: "other" },
];

const LABOR_DATA_KEYS = ["birth_step", "water", "check", "sent_home"] as const;

const hasLaborValue = (value: unknown) => value !== undefined && value !== null && value !== "";

/** Any Birth day / labor step (kept out of Ask). */
export const isBirthStep = (row: Pick<BabyRecord, "kind" | "data">) =>
  row.kind === "journal" && LABOR_DATA_KEYS.some((key) => hasLaborValue(row.data?.[key]));

export const isWaterStep = (row: Pick<BabyRecord, "kind" | "title" | "data">) =>
  row.kind === "journal" && !!row.data.birth_step && (!!row.data.water || (row.data.birth_step === "other" && isWaterTitle(row.title)));

export const isFalseAlarm = (row: Pick<BabyRecord, "kind" | "title" | "data">) => isWaterStep(row) && row.data.false_alarm === true;

export const waterSummary = (row: Pick<BabyRecord, "kind" | "title" | "data">) =>
  isWaterStep(row) ? [isFalseAlarm(row) && "False alarm", waterWords(row.data.water)].filter(Boolean).join(" · ") : "";

/** A cervix or exam check step. */
export const isCheckStep = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "journal" && row.data.birth_step === "check";
/** Staying (admitted) outcome step. */
export const isAdmittedStep = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "journal" && row.data.birth_step === "admitted";
/**
 * Sent home outcome step, including an existing "Going home" other-step from an earlier build when it came before the
 * baby's birth instant. After the birth, "Going home" stays a plain step (normal discharge).
 */
export const isSentHomeStep = (
  row: Pick<BabyRecord, "kind" | "title" | "data"> & { occurred_at?: string },
  born?: Date | null,
) =>
  row.kind === "journal" && (
    row.data.birth_step === "sent_home" ||
    (row.data.birth_step === "other" && isGoingHomeTitle(row.title) && (!born || !row.occurred_at || Date.parse(row.occurred_at) < born.getTime()))
  );

/** Earlier first by the instant, not the text: "…T23:00-04:00" is after "…T01:00Z" (#1023). */
export const byInstant = (a: string, b: string) => Date.parse(a) - Date.parse(b);

/** This baby's steps, in the order they happened. Two phones logging the same step both show; the first leads. */
export const birthSteps = (records: readonly BabyRecord[], childId: string) => records
  .filter((row) => row.kind === "journal" && !!row.data.birth_step && row.child_id === childId)
  .sort((a, b) => byInstant(a.occurred_at, b.occurred_at) || a.id.localeCompare(b.id));

const plainNum = (value: number) => String(Math.round(value * 10) / 10);

/** Convert a typed weight between lb and kg (rounded to one decimal). Blank or invalid text stays unchanged. */
export function convertWeightInput(text: string, from: WeightUnit, to: WeightUnit): string {
  if (from === to) return text;
  const clean = text.trim().replace(",", ".");
  if (!clean || !/^(\d+\.?\d*|\.\d+)$/.test(clean)) return text;
  const value = Number(clean);
  if (!Number.isFinite(value) || value <= 0) return text;
  const converted = from === "lb" ? value * KG_PER_LB : value / KG_PER_LB;
  return String(Math.round(converted * 10) / 10);
}

export type WeightUnit = "lb" | "kg";
export interface WeightDraft {
  input: string;
  unit: WeightUnit;
  origin: { input: string; unit: WeightUnit } | null;
}

/** Start a weight draft anchored to the initial saved/typed input so repeated unit toggles never drift. */
export function initWeightDraft(input: string, unit: WeightUnit): WeightDraft {
  return {
    input,
    unit,
    origin: input.trim() ? { input, unit } : null,
  };
}

/** Update the weight input; any non-empty edit establishes a new original in the current unit, and clearing drops it. */
export function editWeightDraft(draft: WeightDraft, input: string): WeightDraft {
  return initWeightDraft(input, draft.unit);
}

/** Toggle lb/kg while preserving the original typed weight: returning to the origin unit restores the exact typed value. */
export function switchWeightDraftUnit(draft: WeightDraft, nextUnit: WeightUnit): WeightDraft {
  if (nextUnit === draft.unit) return draft;
  if (!draft.origin) return { input: draft.input, unit: nextUnit, origin: null };
  if (nextUnit === draft.origin.unit) {
    return { input: draft.origin.input, unit: nextUnit, origin: draft.origin };
  }
  return {
    input: convertWeightInput(draft.origin.input, draft.origin.unit, nextUnit),
    unit: nextUnit,
    origin: draft.origin,
  };
}

/** "2–3 cm", "2.5 cm", "0 cm", or empty when no dilation was entered. */
export function dilationWords(check?: CheckDetails) {
  if (typeof check?.dilation_cm !== "number") return "";
  if (typeof check.dilation_to_cm === "number") return `${plainNum(check.dilation_cm)}–${plainNum(check.dilation_to_cm)} cm`;
  return `${plainNum(check.dilation_cm)} cm`;
}
/** "-1 station", "0 station", "+2 station", or empty. */
export function stationWords(station?: number) {
  if (typeof station !== "number") return "";
  return `${station > 0 ? `+${station}` : station} station`;
}
/** "189 lb" or "85.7 kg", or empty. */
export function maternalWeightWords(weight?: number, unit?: "lb" | "kg", units?: DisplayUnits) {
  if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0 || !unit) return "";
  return units ? displayMeasure("weight", weight, unit, units) : `${plainNum(weight)} ${unit}`;
}
/** "2–3 cm · 60% effaced · -1 station · 189 lb", omitting anything left out. */
export function checkWords(check?: CheckDetails, units?: DisplayUnits) {
  if (!check) return "";
  return [
    dilationWords(check),
    typeof check.effacement_pct === "number" && `${check.effacement_pct}% effaced`,
    stationWords(check.station),
    maternalWeightWords(check.weight, check.weight_unit, units),
  ].filter(Boolean).join(" · ");
}
/** Everything on a check except dilation, for a secondary line under "Last check: 2–3 cm at 11:00 PM". */
export function checkExtrasWords(check?: CheckDetails, units?: DisplayUnits) {
  if (!check) return "";
  return [
    typeof check.effacement_pct === "number" && `${check.effacement_pct}% effaced`,
    stationWords(check.station),
    maternalWeightWords(check.weight, check.weight_unit, units),
  ].filter(Boolean).join(" · ");
}
/** "Not dilated enough, contractions slowed" (or lowercase for inline summaries). */
export function sentHomeReasonWords(reasons?: readonly SentHomeReason[], capitalized = true) {
  if (!reasons?.length) return "";
  const words = sentHomeReasons.filter((one) => reasons.includes(one.value)).map((one) => one.words).join(", ");
  return capitalized && words ? words.charAt(0).toUpperCase() + words.slice(1) : words;
}
export const checkSummary = (row: Pick<BabyRecord, "kind" | "data">, units?: DisplayUnits) => (isCheckStep(row) ? checkWords(row.data.check, units) : "");
export const sentHomeSummary = (row: Pick<BabyRecord, "kind" | "title" | "data"> & { occurred_at?: string }, born?: Date | null) =>
  isSentHomeStep(row, born) ? sentHomeReasonWords(row.data.sent_home?.reasons) : "";

/** One-tap single dilation chip: tapping the selected one clears it; picking a value clears any range upper bound. */
export function chooseDilation(check: CheckDetails | undefined, value: number): CheckDetails {
  const { dilation_cm, dilation_to_cm, ...rest } = check ?? {};
  if (dilation_cm === value && dilation_to_cm === undefined) return rest;
  return { ...rest, dilation_cm: value };
}
/** One-tap dilation range chip (e.g. 2–3): tapping the selected range clears both. */
export function chooseDilationRange(check: CheckDetails | undefined, from: number, to: number): CheckDetails {
  const { dilation_cm, dilation_to_cm, ...rest } = check ?? {};
  if (dilation_cm === from && dilation_to_cm === to) return rest;
  return { ...rest, dilation_cm: from, dilation_to_cm: to };
}
/** One-tap effacement % chip: tapping the selected one clears it. */
export function chooseEffacement(check: CheckDetails | undefined, value: number): CheckDetails {
  const { effacement_pct, ...rest } = check ?? {};
  return effacement_pct === value ? rest : { ...rest, effacement_pct: value };
}
/** One-tap station chip: tapping the selected one clears it. */
export function chooseStation(check: CheckDetails | undefined, value: number): CheckDetails {
  const { station, ...rest } = check ?? {};
  return station === value ? rest : { ...rest, station: value };
}
/** One-tap sent-home reason chip: toggles this reason while keeping canonical order. */
export function toggleSentHomeReason(sentHome: SentHomeDetails | undefined, reason: SentHomeReason): SentHomeDetails {
  const current = new Set(sentHome?.reasons ?? []);
  if (current.has(reason)) current.delete(reason);
  else current.add(reason);
  const reasons = sentHomeReasons.map((one) => one.value).filter((value) => current.has(value));
  const { reasons: _prev, ...rest } = sentHome ?? {};
  return reasons.length ? { ...rest, reasons } : rest;
}

export type VisitOutcome = "admitted" | "sent_home" | "in_progress";
export interface VisitGroup {
  kind: "visit";
  number: number;
  steps: BabyRecord[];
  outcome: VisitOutcome;
}
export type TimelineItem = { kind: "step"; row: BabyRecord } | VisitGroup;

const startsVisit = (row: BabyRecord, born?: Date | null) =>
  row.data.birth_step === "left_home" ||
  row.data.birth_step === "checked_in" ||
  row.data.birth_step === "check" ||
  row.data.birth_step === "admitted" ||
  isSentHomeStep(row, born);

/**
 * Group chronological steps into hospital visits ("Visit 1", "Visit 2") and standalone entries.
 * - Left, Checked in, Check, Staying or Sent home with no open visit opens one.
 * - Only Sent home (or an existing "Going home" before the baby's birth instant) closes a visit.
 * - A duplicate Sent home with no steps since the last close, or within 10 minutes of the last Sent home, joins that
 *   closed visit instead of opening a phantom next visit.
 */
export function groupBirthTimeline(steps: readonly BabyRecord[], born?: Date | null): TimelineItem[] {
  const items: TimelineItem[] = [];
  let current: VisitGroup | null = null;
  let lastClosed: VisitGroup | null = null;
  let lastSentHomeAt: number | null = null;
  let stepsSinceClose = 0;
  let visitCount = 0;

  for (const row of steps) {
    const sent = isSentHomeStep(row, born);
    if (current) {
      current.steps.push(row);
      if (sent) {
        current.outcome = "sent_home";
        lastClosed = current;
        lastSentHomeAt = Date.parse(row.occurred_at);
        stepsSinceClose = 0;
        current = null;
      } else if (isAdmittedStep(row)) {
        current.outcome = "admitted";
      }
      continue;
    }
    if (
      sent &&
      lastClosed &&
      (stepsSinceClose === 0 || (lastSentHomeAt !== null && Date.parse(row.occurred_at) - lastSentHomeAt <= sentHomeJoinWindowMs))
    ) {
      lastClosed.steps.push(row);
      lastSentHomeAt = Date.parse(row.occurred_at);
      continue;
    }
    if (startsVisit(row, born)) {
      visitCount += 1;
      const visit: VisitGroup = {
        kind: "visit",
        number: visitCount,
        steps: [row],
        outcome: sent ? "sent_home" : isAdmittedStep(row) ? "admitted" : "in_progress",
      };
      items.push(visit);
      if (sent) {
        lastClosed = visit;
        lastSentHomeAt = Date.parse(row.occurred_at);
        stepsSinceClose = 0;
      } else {
        current = visit;
        lastClosed = null;
        lastSentHomeAt = null;
        stepsSinceClose = 0;
      }
    } else {
      items.push({ kind: "step", row });
      if (lastClosed) stepsSinceClose += 1;
    }
  }
  return items;
}

/** The currently open hospital visit, or null when no visit is in progress (including right after "Sent home"). */
export function activeVisit(steps: readonly BabyRecord[], born?: Date | null): VisitGroup | null {
  const last = [...groupBirthTimeline(steps, born)].reverse().find((item): item is VisitGroup => item.kind === "visit");
  return last && last.outcome !== "sent_home" ? last : null;
}

/** The latest check with details entered, falling back to the latest check only when none have details. */
export function latestCheck(steps: readonly BabyRecord[]) {
  const checks = steps.filter(isCheckStep);
  return checks.filter((row) => !!checkWords(row.data.check)).at(-1) ?? checks.at(-1);
}

/** Format a step timestamp: relative when `now` is given, or clock + weekday when the day differs from `baseDay`. */
function formatAt(iso: string, timeZone: string | null | undefined, now?: Date, baseDay?: string) {
  if (now) return friendlyTime(iso, now, timeZone);
  const time = clockIn(new Date(iso), timeZone);
  if (!baseDay) return time;
  const day = recordDay(iso, timeZone);
  if (day === baseDay) return time;
  const diffDays = Math.abs(Math.round((keyDate(day).getTime() - keyDate(baseDay).getTime()) / 86_400_000));
  if (diffDays <= 6) {
    const weekday = keyDate(day).toLocaleDateString("en-US", { weekday: "short" });
    return `${weekday} ${time}`;
  }
  const shortDate = keyDate(day).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${shortDate}, ${time}`;
}

/** "Last check: 2–3 cm at 11:00 PM", or empty when no check has been logged. Neutral wording only. */
export function latestCheckLine(steps: readonly BabyRecord[], timeZone: string | null | undefined, now?: Date, baseDay?: string, units?: DisplayUnits) {
  const row = latestCheck(steps);
  if (!row) return "";
  const at = formatAt(row.occurred_at, timeZone, now, baseDay);
  const dilation = dilationWords(row.data.check);
  if (dilation) return `Last check: ${dilation} at ${at}`;
  const details = checkWords(row.data.check, units);
  return details ? `Last check: ${details} at ${at}` : `Last check: ${at}`;
}

export type HospitalSummaryMode = "call_sheet" | "doctor_summary";
export interface HospitalSummaryOptions {
  /** "doctor_summary" shows dilation and outcomes only (omits her weight); "call_sheet" keeps full check details. */
  mode?: HospitalSummaryMode;
  units?: DisplayUnits;
  born?: Date | null;
  baseDay?: string;
}

/**
 * Neutral one-line summary of one hospital visit for the doctor summary and call sheet, e.g.:
 * "Hospital visit 1: checked in 11:00 PM, 2–3 cm, sent home Sun 12:15 AM (not dilated enough)"
 * Bare empty checks are omitted; returns empty string if nothing meaningful can be stated.
 */
export function hospitalVisitSummary(
  visit: VisitGroup,
  timeZone: string | null | undefined,
  now?: Date,
  options: HospitalSummaryOptions = {},
) {
  const { mode = "call_sheet", born, baseDay, units } = options;
  const at = (row: BabyRecord) => formatAt(row.occurred_at, timeZone, now, baseDay);
  const parts: string[] = [];
  const checkedIn = visit.steps.find((row) => row.data.birth_step === "checked_in");
  const leftHome = visit.steps.find((row) => row.data.birth_step === "left_home");
  if (checkedIn) parts.push(`checked in ${at(checkedIn)}`);
  else if (leftHome) parts.push(`left for hospital ${at(leftHome)}`);

  const checksWithDetails = visit.steps
    .filter(isCheckStep)
    .map((row) => ({
      row,
      details: mode === "doctor_summary"
        ? dilationWords(row.data.check)
        : checkWords(row.data.check, units).replace(/ · /g, ", "),
    }))
    .filter(({ details }) => !!details);

  for (const { row, details } of checksWithDetails) {
    parts.push(checksWithDetails.length > 1 ? `${details} at ${at(row)}` : details);
  }

  const sentHomes = visit.steps.filter((row) => isSentHomeStep(row, born));
  const admitted = visit.steps.find(isAdmittedStep);
  let instructions = "";
  if (sentHomes.length > 0) {
    const mergedReasons = sentHomeReasons
      .map((one) => one.value)
      .filter((value) => sentHomes.some((row) => row.data.sent_home?.reasons?.includes(value)));
    const reasons = sentHomeReasonWords(mergedReasons, false);
    parts.push(`sent home ${at(sentHomes[0])}${reasons ? ` (${reasons})` : ""}`);
    instructions = sentHomes.map((row) => row.data.sent_home?.instructions?.trim() ?? "").find(Boolean) ?? "";
  } else if (admitted) {
    parts.push(`staying (admitted) ${at(admitted)}`);
  }

  if (!parts.length) return "";
  const line = `Hospital visit ${visit.number}: ${parts.join(", ")}`;
  return instructions ? `${line}. What they said to do: ${instructions}` : line;
}

/** Latest check and hospital visit lines for the doctor summary and call sheet. Neutral facts only. */
export function hospitalSummaryLines(
  steps: readonly BabyRecord[],
  timeZone: string | null | undefined,
  now?: Date,
  options: HospitalSummaryOptions = {},
) {
  const { mode = "call_sheet", born, units } = options;
  const baseDay = options.baseDay ?? (!now && steps.length ? recordDay(steps[0].occurred_at, timeZone) : undefined);

  let latestLine = "";
  if (mode === "doctor_summary") {
    const latestDil = steps.filter((row) => isCheckStep(row) && !!dilationWords(row.data.check)).at(-1);
    if (latestDil) {
      latestLine = `Last check: ${dilationWords(latestDil.data.check)} at ${formatAt(latestDil.occurred_at, timeZone, undefined, baseDay)}`;
    }
  } else {
    const latest = latestCheck(steps);
    const extras = latest ? checkExtrasWords(latest.data.check, units) : "";
    const baseCheck = latestCheckLine(steps, timeZone, now, baseDay, units);
    latestLine = baseCheck && dilationWords(latest?.data.check) && extras ? `${baseCheck} (${extras.replace(/ · /g, ", ")})` : baseCheck;
  }

  const visits = groupBirthTimeline(steps, born)
    .filter((item): item is VisitGroup => item.kind === "visit")
    .map((visit) => hospitalVisitSummary(visit, timeZone, now, { mode, born, baseDay, units }))
    .filter(Boolean);
  return { latestCheck: latestLine, visits };
}

/** Additive lines for the contraction call sheet: latest check + hospital visit history, or empty when none exist. */
export function hospitalCallSheetLines(
  records: readonly BabyRecord[],
  childId: string | null,
  now: Date,
  timeZone: string | null | undefined,
  born?: Date | null,
): string[] {
  if (!childId) return [];
  const steps = birthSteps(records, childId);
  const { latestCheck: latest, visits } = hospitalSummaryLines(steps, timeZone, now, { mode: "call_sheet", born });
  return [latest, ...visits].filter(Boolean);
}

/** Structured details for any birth-day step: water, check, or sent-home reasons. */
export const stepDetailWords = (row: Pick<BabyRecord, "kind" | "title" | "data"> & { occurred_at?: string }, born?: Date | null, units?: DisplayUnits) =>
  waterSummary(row) || checkSummary(row, units) || sentHomeSummary(row, born);

/** Today's one line for the birth day: the latest step she logged, or what it's for. */
export function birthDayDetail(steps: readonly BabyRecord[], now: Date, timeZone: string | null | undefined, born?: Date | null, units?: DisplayUnits) {
  const last = steps[steps.length - 1];
  return last ? [last.title, friendlyTime(last.occurred_at, now, timeZone), stepDetailWords(last, born, units)].filter(Boolean).join(" · ") : "Log when you leave, check in and more";
}
/** A step as the timeline says it: its title, with check, sent-home or water details when recorded. */
export const stepTitle = (row: Pick<BabyRecord, "kind" | "title" | "data"> & { occurred_at?: string }, born?: Date | null, units?: DisplayUnits) =>
  [row.title, stepDetailWords(row, born, units)].filter(Boolean).join(" · ");
