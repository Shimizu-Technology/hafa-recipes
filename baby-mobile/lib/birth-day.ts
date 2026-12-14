import * as Crypto from "expo-crypto";
import type { BabyRecord, Child, RecordData, RecordWrite } from "./models";
export { chooseWater, waterChoices, waterWords, type WaterKey } from "./water";
export {
  activeVisit,
  birthDayDetail,
  birthSteps,
  byInstant,
  checkExtrasWords,
  checkSummary,
  checkWords,
  chooseDilation,
  chooseDilationRange,
  chooseEffacement,
  chooseStation,
  commonDilationRanges,
  convertWeightInput,
  dilationValues,
  dilationWords,
  editWeightDraft,
  effacementValues,
  goingHomeTitle,
  groupBirthTimeline,
  hospitalCallSheetLines,
  hospitalSummaryLines,
  hospitalVisitSummary,
  initWeightDraft,
  isAdmittedStep,
  isBirthStep,
  isCheckStep,
  isFalseAlarm,
  isSentHomeStep,
  isWaterStep,
  latestCheck,
  latestCheckLine,
  maternalWeightWords,
  sentHomeReasons,
  sentHomeReasonWords,
  sentHomeSummary,
  stationValues,
  stationWords,
  stepDetailWords,
  stepTitle,
  switchWeightDraftUnit,
  toggleSentHomeReason,
  waterSummary,
  waterTitle,
  type TimelineItem,
  type VisitGroup,
  type VisitOutcome,
  type WeightDraft,
  type WeightUnit,
} from "./hospital-visit";
import { birthSteps, isFalseAlarm, isWaterStep, waterTitle } from "./hospital-visit";
import { birthInstant } from "./birth";
import { bothUnits } from "./care-format";
import { ownContractions, sessions } from "./contractions";
import { birthEntries } from "./growth-chart";

/**
 * The birth day, timed as it happens (Kami, Dec 9): when they left, checked in, checks, outcomes and labor started,
 * then the birth itself, which is the baby's own birth date and time, never a step of its own. Each step is a journal
 * entry in the baby's space, so both parents see it and a caregiver never does (journal isn't theirs to read), and it
 * keeps with no signal.
 */
export type BirthStep = NonNullable<RecordData["birth_step"]>;
export const fixedSteps = [
  { step: "left_home", title: "Left for the hospital", icon: "car-outline" },
  { step: "checked_in", title: "Checked in", icon: "business-outline" },
  { step: "labor", title: "Labor started", icon: "pulse-outline" },
] as const;
/** One tap each for common extra moments. "Going home" moved to the Sent home quick action; existing ones still group. */
export const otherSuggestions = ["Water broke", "Epidural", "Pushing started"];
const isWaterTitle = (title: string) => title.trim().toLowerCase() === waterTitle.toLowerCase();

/**
 * How long the water breaking counts as this labor's: two days. Cleveland Clinic says most providers deliver within 24 to 48
 * hours of the water breaking, so one older than that is from before, and the contraction screen offers a new one.
 */
export const waterRecent = 48 * 3600_000;
/**
 * This baby's latest water step from the last two days, or none. One "from the future" still counts: a clock that hasn't
 * caught up since the phone woke, or the other parent's phone running ahead, must never hide it and invite a second.
 * A false alarm is never the water breaking; `falseAlarm` asks for the latest of those instead.
 */
export function recentWater(records: readonly BabyRecord[], childId: string | null, now = new Date(), falseAlarm = false) {
  if (!childId) return undefined;
  return birthSteps(records, childId).filter((row) => isWaterStep(row) && isFalseAlarm(row) === falseAlarm && now.getTime() - Date.parse(row.occurred_at) <= waterRecent).at(-1);
}

/** From 37 weeks while she's expecting, and once there's a birth day to look back on. */
export const birthDayDue = (child: Pick<Child, "birth_date"> | null | undefined, week: number | undefined) => !!child && (!!child.birth_date || (week ?? 0) >= 37);

/** A fixed step logged again, as when both parents tap it: the first leads its row, and these are listed to change too. */
export const repeatedSteps = (steps: readonly BabyRecord[]) =>
  steps.filter((row, index) => row.data.birth_step !== "other" && steps.findIndex((one) => one.data.birth_step === row.data.birth_step) !== index);

/** A new step, in the baby's space: a family's reaches the other parent. */
export function stepWrite(
  child: Pick<Child, "id" | "space_id">,
  step: BirthStep,
  at: Date,
  title: string,
  extra?: { body?: string; data?: Partial<RecordData> },
): RecordWrite {
  const defaults: RecordData = {
    birth_step: step,
    ...(step === "other" && isWaterTitle(title) ? { water: {} } : {}),
    ...(step === "check" ? { check: {} } : {}),
    ...(step === "sent_home" ? { sent_home: {} } : {}),
    ...extra?.data,
  };
  return {
    id: Crypto.randomUUID(),
    kind: "journal",
    title: title.trim().slice(0, 80),
    body: extra?.body ?? "",
    child_id: child.id,
    occurred_at: at.toISOString(),
    data: defaults,
    ...(child.space_id ? { space_id: child.space_id } : {}),
  };
}

/** When the baby was born, to the minute, on her profile's clock. Only when the time is known: a date alone has none to count from. */
export const bornAt = (child: Pick<Child, "birth_date" | "details">, timeZone: string | null | undefined) =>
  child.birth_date && child.details?.birth_time ? birthInstant(child.birth_date, child.details.birth_time, timeZone) : null;

/**
 * Labor's start, offered from the contractions she timed: the first of the latest session, while it's from the last day.
 * Never saved on its own; she taps it.
 */
export function laborSuggestion(records: readonly BabyRecord[], childId: string, now = new Date()) {
  const [latest] = sessions(ownContractions(records, childId)), first = latest?.[latest.length - 1];
  return first && now.getTime() - Date.parse(latest[0].occurred_at) <= 24 * 3600_000 ? first.occurred_at : null;
}

/** A length of time as she'd say it: "about 45 minutes", "about 2½ hours", "about 14 hours". */
export function aboutWords(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return `about ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const halves = Math.round(minutes / 30), hours = Math.floor(halves / 2), half = halves % 2 ? "½" : "";
  return `about ${hours}${half} hour${hours === 1 && !half ? "" : "s"}`;
}

/** The lines worth keeping: from leaving home to meeting the baby, and how long labor was. Only when both ends are known. */
export function birthDayLines(steps: readonly BabyRecord[], born: Date | null, name: string) {
  if (!born) return [];
  const first = (step: BirthStep) => steps.find((row) => row.data.birth_step === step),
    span = (row?: BabyRecord) => (row ? born.getTime() - Date.parse(row.occurred_at) : 0),
    left = span(first("left_home")), labor = span(first("labor")), who = name.trim() || "your baby";
  return [
    left > 0 && `${capital(aboutWords(left))} from leaving home to meeting ${who}`,
    labor > 0 && `Labor: ${aboutWords(labor)}`,
  ].filter(Boolean) as string[];
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * What the hospital measured at the birth, one line a measure in both systems (`bothUnits`): the birth's own growth
 * entry as she gave it, or the baby's details, which keep grams and centimetres.
 */
export function bornMeasures(records: readonly BabyRecord[], child: Pick<Child, "id" | "birth_date" | "details">, timeZone: string | null | undefined): string[] {
  // The birth day's growth entries, never the going-home weight on that day (`birthEntries`).
  const entries = birthEntries(records, child, timeZone);
  const grams = child.details?.weight_at_birth_g, cm = child.details?.length_at_birth_cm;
  return (["weight", "length", "head"] as const).flatMap((measure) => {
    for (const { data } of entries) {
      const value = data[measure];
      if (typeof value === "number" && value > 0) return [bothUnits(measure, value, data[`${measure}_unit`])];
    }
    if (measure === "weight" && grams) return [bothUnits("weight", grams / 1000, "kg")];
    if (measure === "length" && cm) return [bothUnits("length", cm, "cm")];
    return [];
  });
}
