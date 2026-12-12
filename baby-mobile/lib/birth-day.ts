import * as Crypto from "expo-crypto";
import type { BabyRecord, Child, RecordData, RecordWrite, WaterDetails } from "./models";
import { birthInstant } from "./birth";
import { friendlyTime, growthWords, weightText } from "./care-format";
import { ownContractions, sessions } from "./contractions";
import { recordDay } from "./tracker";
import { birthEntries } from "./growth-chart";
import { startingUnit } from "./child-setup";

/**
 * The birth day, timed as it happens (Kami, Dec 9): when they left, checked in and labor started, then the birth itself,
 * which is the baby's own birth date and time, never a step of its own. Each step is a journal entry in the baby's space,
 * so both parents see it and a caregiver never does (journal isn't theirs to read), and it keeps with no signal.
 */
export type BirthStep = NonNullable<RecordData["birth_step"]>;
export const fixedSteps = [
  { step: "left_home", title: "Left for the hospital", icon: "car-outline" },
  { step: "checked_in", title: "Checked in", icon: "business-outline" },
  { step: "labor", title: "Labor started", icon: "pulse-outline" },
] as const;
/** One tap each for the ones most families want. Anything else she types. */
export const otherSuggestions = ["Water broke", "Epidural", "Pushing started", "Going home"];
export const waterTitle = "Water broke";
const isWaterTitle = (title: string) => title.trim().toLowerCase() === waterTitle.toLowerCase();

/**
 * TACO (Kami, Dec 12): the step's time is the T; amount, color and odor are one tap each in its sheet, any left out.
 * `words` is how each reads on the row, the timeline and the call sheet. "Not sure" is said, so the care team hears it.
 */
export const waterChoices = [
  { key: "amount", label: "Amount", options: [{ value: "gush", label: "Gush", words: "gush" }, { value: "trickle", label: "Trickle", words: "trickle" },
    { value: "not_sure", label: "Not sure", words: "amount not sure" }] },
  { key: "color", label: "Color", options: [{ value: "clear", label: "Clear or pale", words: "clear or pale" }, { value: "pink", label: "Pink or bloody", words: "pink or bloody" },
    { value: "green", label: "Green or brown", words: "green or brown" }, { value: "not_sure", label: "Not sure", words: "color not sure" }] },
  { key: "odor", label: "Odor", options: [{ value: "none", label: "None or mild", words: "mild or no smell" }, { value: "strong", label: "Strong or bad", words: "strong or bad smell" },
    { value: "not_sure", label: "Not sure", words: "smell not sure" }] },
] as const;
export type WaterKey = (typeof waterChoices)[number]["key"];

/** The water step: marked so, or one she typed "Water broke" before it was, which has no details yet and can take them now. */
export const isWaterStep = (row: Pick<BabyRecord, "kind" | "title" | "data">) =>
  row.kind === "journal" && !!row.data.birth_step && (!!row.data.water || (row.data.birth_step === "other" && isWaterTitle(row.title)));

/** "Gush, clear or pale, mild or no smell": only what she chose, in TACO's order. Empty with nothing chosen. */
export function waterWords(water: WaterDetails | undefined, capitalized = true) {
  const words = waterChoices.flatMap(({ key, options }) => options.filter((option) => option.value === water?.[key]).map((option) => option.words)).join(", ");
  return capitalized ? capital(words) : words;
}

/** Her choice, or none when she taps the one already chosen. Nothing undefined is kept, so what's saved is what's shown. */
export function chooseWater(water: WaterDetails | undefined, key: WaterKey, value: string): WaterDetails {
  const { [key]: was, ...rest } = water ?? {};
  return was === value ? rest : { ...rest, [key]: value };
}

/**
 * How long the water breaking counts as this labor's: two days. Cleveland Clinic says most providers deliver within 24 to 48
 * hours of the water breaking, so one older than that is from before, and the contraction screen offers a new one.
 */
export const waterRecent = 48 * 3600_000;
/** This baby's latest water step from the last two days, or none. */
export function recentWater(records: readonly BabyRecord[], childId: string | null, now = new Date()) {
  if (!childId) return undefined;
  const ago = (row: BabyRecord) => now.getTime() - Date.parse(row.occurred_at);
  return birthSteps(records, childId).filter((row) => isWaterStep(row) && ago(row) <= waterRecent && ago(row) >= -60_000).at(-1);
}

/** From 37 weeks while she's expecting, and once there's a birth day to look back on. */
export const birthDayDue = (child: Pick<Child, "birth_date"> | null | undefined, week: number | undefined) => !!child && (!!child.birth_date || (week ?? 0) >= 37);

/** Earlier first by the instant, not the text: "…T23:00-04:00" is after "…T01:00Z" (#1023). */
export const byInstant = (a: string, b: string) => Date.parse(a) - Date.parse(b);

/** This baby's steps, in the order they happened. Two phones logging the same step both show; the first leads. */
export const birthSteps = (records: readonly BabyRecord[], childId: string) => records
  .filter((row) => row.kind === "journal" && !!row.data.birth_step && row.child_id === childId)
  .sort((a, b) => byInstant(a.occurred_at, b.occurred_at) || a.id.localeCompare(b.id));

/** A fixed step logged again, as when both parents tap it: the first leads its row, and these are listed to change too. */
export const repeatedSteps = (steps: readonly BabyRecord[]) =>
  steps.filter((row, index) => row.data.birth_step !== "other" && steps.findIndex((one) => one.data.birth_step === row.data.birth_step) !== index);

/** A new step, in the baby's space: a family's reaches the other parent. */
export function stepWrite(child: Pick<Child, "id" | "space_id">, step: BirthStep, at: Date, title: string): RecordWrite {
  return { id: Crypto.randomUUID(), kind: "journal", title: title.trim().slice(0, 80), body: "", child_id: child.id, occurred_at: at.toISOString(),
    // The water breaking is marked as such at the tap, so its sheet opens and its details have somewhere to go.
    data: { birth_step: step, ...(step === "other" && isWaterTitle(title) ? { water: {} } : {}) }, ...(child.space_id ? { space_id: child.space_id } : {}) };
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
 * What the hospital measured, as she gave it at the birth: the birth's own growth entry, or the baby's details, in the
 * units she uses (her bottles' unit, as setup reads it).
 */
export function bornMeasures(records: readonly BabyRecord[], child: Pick<Child, "id" | "birth_date" | "details">, timeZone: string | null | undefined) {
  // The birth day's growth entries, never the going-home weight on that day (`birthEntries`).
  const growth = birthEntries(records, child, timeZone)[0];
  if (growth) return growthWords(growth.data);
  const grams = child.details?.weight_at_birth_g, cm = child.details?.length_at_birth_cm;
  if (startingUnit([...records]) === "metric") return [grams && `${Math.round(grams / 10) / 100} kg`, cm && `${Math.round(cm * 10) / 10} cm`].filter(Boolean).join(" · ");
  return [grams && weightText(grams / 453.59237, "lb"), cm && `${Math.round((cm / 2.54) * 10) / 10} in`].filter(Boolean).join(" · ");
}

/** Today's one line for the birth day: the latest step she logged, or what it's for. */
export function birthDayDetail(steps: readonly BabyRecord[], now: Date, timeZone: string | null | undefined) {
  const last = steps[steps.length - 1];
  return last ? [last.title, friendlyTime(last.occurred_at, now, timeZone), isWaterStep(last) && waterWords(last.data.water)].filter(Boolean).join(" · ") : "Log when you leave, check in and more";
}
/** A step as the timeline says it: its title, with how the water broke when she said. */
export const stepTitle = (row: Pick<BabyRecord, "kind" | "title" | "data">) => [row.title, isWaterStep(row) && waterWords(row.data.water)].filter(Boolean).join(" · ");
