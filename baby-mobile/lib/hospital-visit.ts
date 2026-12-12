import type { BabyRecord, CheckDetails, SentHomeDetails, SentHomeReason } from "./models";
import { friendlyTime } from "./care-format";
import { clockIn } from "./tracker";
import { waterWords } from "./water";

/**
 * Pure birth-day check, outcome and hospital-visit helpers with no Expo/RN imports,
 * so doctor-summary, saved-details and unit tests can import them without mocking native modules.
 */
export const waterTitle = "Water broke";
export const goingHomeTitle = "Going home";
const isWaterTitle = (title: string) => title.trim().toLowerCase() === waterTitle.toLowerCase();
const isGoingHomeTitle = (title: string) => title.trim().toLowerCase() === goingHomeTitle.toLowerCase();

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

export const isWaterStep = (row: Pick<BabyRecord, "kind" | "title" | "data">) =>
  row.kind === "journal" && !!row.data.birth_step && (!!row.data.water || (row.data.birth_step === "other" && isWaterTitle(row.title)));

export const isFalseAlarm = (row: Pick<BabyRecord, "kind" | "title" | "data">) => isWaterStep(row) && row.data.false_alarm === true;

export const waterSummary = (row: Pick<BabyRecord, "kind" | "title" | "data">) =>
  isWaterStep(row) ? [isFalseAlarm(row) && "False alarm", waterWords(row.data.water)].filter(Boolean).join(" · ") : "";

/** A cervix or exam check step. */
export const isCheckStep = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "journal" && row.data.birth_step === "check";
/** Staying (admitted) outcome step. */
export const isAdmittedStep = (row: Pick<BabyRecord, "kind" | "data">) => row.kind === "journal" && row.data.birth_step === "admitted";
/** Sent home outcome step, including an existing "Going home" other-step from an earlier build. */
export const isSentHomeStep = (row: Pick<BabyRecord, "kind" | "title" | "data">) =>
  row.kind === "journal" && (row.data.birth_step === "sent_home" || (row.data.birth_step === "other" && isGoingHomeTitle(row.title)));

/** Earlier first by the instant, not the text: "…T23:00-04:00" is after "…T01:00Z" (#1023). */
export const byInstant = (a: string, b: string) => Date.parse(a) - Date.parse(b);

/** This baby's steps, in the order they happened. Two phones logging the same step both show; the first leads. */
export const birthSteps = (records: readonly BabyRecord[], childId: string) => records
  .filter((row) => row.kind === "journal" && !!row.data.birth_step && row.child_id === childId)
  .sort((a, b) => byInstant(a.occurred_at, b.occurred_at) || a.id.localeCompare(b.id));

const plainNum = (value: number) => String(Math.round(value * 10) / 10);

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
export function maternalWeightWords(weight?: number, unit?: "lb" | "kg") {
  if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0 || !unit) return "";
  return `${plainNum(weight)} ${unit}`;
}
/** "2–3 cm · 60% effaced · -1 station · 189 lb", omitting anything left out. */
export function checkWords(check?: CheckDetails) {
  if (!check) return "";
  return [
    dilationWords(check),
    typeof check.effacement_pct === "number" && `${check.effacement_pct}% effaced`,
    stationWords(check.station),
    maternalWeightWords(check.weight, check.weight_unit),
  ].filter(Boolean).join(" · ");
}
/** Everything on a check except dilation, for a secondary line under "Last check: 2–3 cm at 11:00 PM". */
export function checkExtrasWords(check?: CheckDetails) {
  if (!check) return "";
  return [
    typeof check.effacement_pct === "number" && `${check.effacement_pct}% effaced`,
    stationWords(check.station),
    maternalWeightWords(check.weight, check.weight_unit),
  ].filter(Boolean).join(" · ");
}
/** "Not dilated enough, contractions slowed" (or lowercase for inline summaries). */
export function sentHomeReasonWords(reasons?: readonly SentHomeReason[], capitalized = true) {
  if (!reasons?.length) return "";
  const words = sentHomeReasons.filter((one) => reasons.includes(one.value)).map((one) => one.words).join(", ");
  return capitalized && words ? words.charAt(0).toUpperCase() + words.slice(1) : words;
}
export const checkSummary = (row: Pick<BabyRecord, "kind" | "data">) => (isCheckStep(row) ? checkWords(row.data.check) : "");
export const sentHomeSummary = (row: Pick<BabyRecord, "kind" | "title" | "data">) =>
  isSentHomeStep(row) ? sentHomeReasonWords(row.data.sent_home?.reasons) : "";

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

const startsVisit = (row: Pick<BabyRecord, "kind" | "title" | "data">) =>
  row.data.birth_step === "left_home" || row.data.birth_step === "checked_in" || row.data.birth_step === "admitted" || isSentHomeStep(row);

/**
 * Group chronological steps into hospital visits ("Visit 1", "Visit 2") and standalone entries (e.g. an office check or
 * cramps note before leaving, or notes logged between trips). Only "Sent home" (or an existing "Going home" other-step)
 * closes a visit so the next trip starts "Visit 2".
 */
export function groupBirthTimeline(steps: readonly BabyRecord[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  let current: VisitGroup | null = null;
  let visitCount = 0;
  for (const row of steps) {
    if (current) {
      current.steps.push(row);
      if (isSentHomeStep(row)) {
        current.outcome = "sent_home";
        current = null;
      } else if (isAdmittedStep(row)) {
        current.outcome = "admitted";
      }
      continue;
    }
    if (startsVisit(row)) {
      visitCount += 1;
      const sent = isSentHomeStep(row);
      const visit: VisitGroup = {
        kind: "visit",
        number: visitCount,
        steps: [row],
        outcome: sent ? "sent_home" : isAdmittedStep(row) ? "admitted" : "in_progress",
      };
      items.push(visit);
      if (!sent) current = visit;
    } else {
      items.push({ kind: "step", row });
    }
  }
  return items;
}

/** The currently open hospital visit, or null when no visit is in progress (including right after "Sent home"). */
export function activeVisit(steps: readonly BabyRecord[]): VisitGroup | null {
  const last = [...groupBirthTimeline(steps)].reverse().find((item): item is VisitGroup => item.kind === "visit");
  return last && last.outcome !== "sent_home" ? last : null;
}

/** The most recent check step, in chronological order, or undefined. */
export const latestCheck = (steps: readonly BabyRecord[]) => steps.filter(isCheckStep).at(-1);

const formatAt = (iso: string, timeZone: string | null | undefined, now?: Date) =>
  now ? friendlyTime(iso, now, timeZone) : clockIn(new Date(iso), timeZone);

/** "Last check: 2–3 cm at 11:00 PM", or empty when no check has been logged. Neutral wording only. */
export function latestCheckLine(steps: readonly BabyRecord[], timeZone: string | null | undefined, now?: Date) {
  const row = latestCheck(steps);
  if (!row) return "";
  const at = formatAt(row.occurred_at, timeZone, now);
  const dilation = dilationWords(row.data.check);
  if (dilation) return `Last check: ${dilation} at ${at}`;
  const details = checkWords(row.data.check);
  return details ? `Last check: ${details} at ${at}` : `Last check: ${at}`;
}

/**
 * Neutral one-line summary of one hospital visit for the doctor summary and call sheet, e.g.:
 * "Hospital visit 1: checked in 11:00 PM, 2–3 cm, sent home 12:15 AM (not dilated enough)"
 */
export function hospitalVisitSummary(visit: VisitGroup, timeZone: string | null | undefined, now?: Date) {
  const at = (row: BabyRecord) => formatAt(row.occurred_at, timeZone, now);
  const parts: string[] = [];
  const checkedIn = visit.steps.find((row) => row.data.birth_step === "checked_in");
  const leftHome = visit.steps.find((row) => row.data.birth_step === "left_home");
  if (checkedIn) parts.push(`checked in ${at(checkedIn)}`);
  else if (leftHome) parts.push(`left for hospital ${at(leftHome)}`);

  const checks = visit.steps.filter(isCheckStep);
  for (const check of checks) {
    const details = checkWords(check.data.check).replace(/ · /g, ", ");
    if (details) parts.push(checks.length > 1 ? `${details} at ${at(check)}` : details);
    else parts.push(`check ${at(check)}`);
  }

  const sentHome = visit.steps.find(isSentHomeStep);
  const admitted = visit.steps.find(isAdmittedStep);
  let instructions = "";
  if (sentHome) {
    const reasons = sentHomeReasonWords(sentHome.data.sent_home?.reasons, false);
    parts.push(`sent home ${at(sentHome)}${reasons ? ` (${reasons})` : ""}`);
    instructions = sentHome.data.sent_home?.instructions?.trim() ?? "";
  } else if (admitted) {
    parts.push(`staying (admitted) ${at(admitted)}`);
  }

  const line = `Hospital visit ${visit.number}: ${parts.join(", ")}`;
  return instructions ? `${line}. What they said to do: ${instructions}` : line;
}

/** Latest check and hospital visit lines for the doctor summary and call sheet. Neutral facts only. */
export function hospitalSummaryLines(steps: readonly BabyRecord[], timeZone: string | null | undefined, now?: Date) {
  const latest = latestCheck(steps);
  const extras = latest ? checkExtrasWords(latest.data.check) : "";
  const baseCheck = latestCheckLine(steps, timeZone, now);
  const latestLine = baseCheck && dilationWords(latest?.data.check) && extras ? `${baseCheck} (${extras.replace(/ · /g, ", ")})` : baseCheck;
  const visits = groupBirthTimeline(steps)
    .filter((item): item is VisitGroup => item.kind === "visit")
    .map((visit) => hospitalVisitSummary(visit, timeZone, now));
  return { latestCheck: latestLine, visits };
}

/** Additive lines for the contraction call sheet: latest check + hospital visit history, or empty when none exist. */
export function hospitalCallSheetLines(records: readonly BabyRecord[], childId: string | null, now: Date, timeZone: string | null | undefined): string[] {
  if (!childId) return [];
  const steps = birthSteps(records, childId);
  const { latestCheck: latest, visits } = hospitalSummaryLines(steps, timeZone, now);
  return [latest, ...visits].filter(Boolean);
}

/** Structured details for any birth-day step: water, check, or sent-home reasons. */
export const stepDetailWords = (row: Pick<BabyRecord, "kind" | "title" | "data">) =>
  waterSummary(row) || checkSummary(row) || sentHomeSummary(row);

/** Today's one line for the birth day: the latest step she logged, or what it's for. */
export function birthDayDetail(steps: readonly BabyRecord[], now: Date, timeZone: string | null | undefined) {
  const last = steps[steps.length - 1];
  return last ? [last.title, friendlyTime(last.occurred_at, now, timeZone), stepDetailWords(last)].filter(Boolean).join(" · ") : "Log when you leave, check in and more";
}
/** A step as the timeline says it: its title, with check, sent-home or water details when recorded. */
export const stepTitle = (row: Pick<BabyRecord, "kind" | "title" | "data">) => [row.title, stepDetailWords(row)].filter(Boolean).join(" · ");
