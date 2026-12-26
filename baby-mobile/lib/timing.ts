import type { BabyRecord, Child, DeviceState, Relevance, TimingStage } from "./models";
import { babyAge, glanceChild } from "./care-glance";
import { olderChild } from "./child-home";
import { dayKey } from "./tracker";
import type { Stage } from "./trackers";

const day = 24 * 60 * 60_000;
/** Past 44 weeks 6 days without a birth date the due date is stale, not late pregnancy (the API's rule). */
const latestPregnancyDays = 44 * 7 + 6;

function localDay(value?: string | null) {
  const [year, month, date] = (value ?? "").split("-").map(Number);
  return year && month && date ? new Date(year, month - 1, date) : null;
}
function startOfDay(now: Date) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Today's calendar date in the profile's time zone (as the API counts it), at local midnight. */
export function profileToday(now = new Date(), timeZone?: string | null) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || undefined, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(now), part = (type: string) => Number(parts.find((value) => value.type === type)?.value);
    if (part("year") && part("month") && part("day")) return new Date(part("year"), part("month") - 1, part("day"));
  } catch { /* An unknown zone falls back to the device date. */ }
  return startOfDay(now);
}

function pregnancyDays(due: Date, now: Date) {
  return 280 - Math.round((due.getTime() - startOfDay(now).getTime()) / day);
}

/** Pregnant until a birth date on or before today; past 44w6d with no birth date the parent needs to add it. */
export function todayStage(child: Pick<Child, "birth_date" | "due_date"> | null | undefined, now = new Date()) {
  if (!child) return "none" as const;
  const birth = localDay(child.birth_date), due = localDay(child.due_date);
  if (birth && birth.getTime() <= startOfDay(now).getTime()) return "baby" as const;
  if (!due) return "none" as const;
  return pregnancyDays(due, now) > latestPregnancyDays ? ("needs_birth" as const) : ("pregnancy" as const);
}

/** Which trackers a child starts with. One with no dates yet gets a baby's, as Today shows them. */
export function trackerStage(child: Pick<Child, "birth_date" | "due_date">, now = new Date()): Stage {
  return ["pregnancy", "needs_birth"].includes(todayStage(child, now)) ? "expecting" : "born";
}

/** Feed, sleep and diaper logs start once a child is born; while every child is still expected the Add sheet leaves them out. */
export function careLogsStarted(children: Pick<Child, "birth_date" | "due_date">[], now = new Date()) {
  return !children.length || children.some((child) => !["pregnancy", "needs_birth"].includes(todayStage(child, now)));
}

/** Completed weeks and days of 280 - (due - today), from 0 up to the API's 44 weeks 6 days. */
export function pregnancyProgress(dueDate: string, now = new Date()) {
  const due = localDay(dueDate);
  if (!due) return null;
  const left = 280 - pregnancyDays(due, now),
    days = Math.max(0, Math.min(280 - left, latestPregnancyDays));
  return { week: Math.floor(days / 7), day: days % 7, daysLeft: left };
}

export type CareStage = "born" | "expecting" | "needs_birth" | "unknown";
/**
 * The widget's stage for a child on the profile's calendar, as the API's care_stage reads it: born from the birth date
 * on, expecting with a due date up to 44w6d (its weeks, days and days to go), needs_birth past that, unknown with
 * neither date. Only "born" logs diapers or feeds.
 */
export function careStage(child: Pick<Child, "birth_date" | "due_date">, now = new Date(), timeZone?: string | null) {
  const today = profileToday(now, timeZone), birth = localDay(child.birth_date), due = localDay(child.due_date);
  if (birth && birth.getTime() <= today.getTime()) return { stage: "born" as CareStage, pregnancy: null };
  if (!due) return { stage: "unknown" as CareStage, pregnancy: null };
  const daysToGo = Math.round((due.getTime() - today.getTime()) / day), days = 280 - daysToGo;
  if (days > latestPregnancyDays) return { stage: "needs_birth" as CareStage, pregnancy: null };
  const done = Math.max(0, days);
  return { stage: "expecting" as CareStage,
    pregnancy: { due_date: child.due_date!, week: Math.floor(done / 7), day: done % 7, days_to_go: daysToGo } };
}

/** Whose timing "now" means, like the API: the selected child, else the one ongoing pregnancy, else the one dated child. */
export function timingChild(state: Pick<DeviceState, "bootstrap" | "selectedChild">, now = new Date()) {
  const children = state.bootstrap?.children ?? [], selected = children.find((child) => child.id === state.selectedChild);
  if (selected) return selected;
  const expecting = children.filter((child) => todayStage(child, now) === "pregnancy"),
    dated = children.filter((child) => localDay(child.birth_date) || localDay(child.due_date)),
    born = children.filter((child) => { const birth = localDay(child.birth_date); return !!birth && birth <= now; }),
    newborns = born.filter((child) => { const birth = localDay(child.birth_date)!; return now < new Date(birth.getFullYear() + 1, birth.getMonth(), birth.getDate()); });
  if (expecting.length === 1) return expecting[0];
  // A baby under a year and an older one: the baby is who she's here to log for.
  if (newborns.length === 1 && born.length > 1) return newborns[0];
  // Where the API would ask which child, keep the child Today already shows.
  return dated.length === 1 ? dated[0] : glanceChild(state);
}

/**
 * Who a care log is for when nobody's chosen: the selected child, else the one baby who's born (only a born baby takes a
 * diaper, a feed or a sleep), else whose timing it is. Today itself keeps to `timingChild`, as the API does (#970).
 */
export function careChild(state: Pick<DeviceState, "bootstrap" | "selectedChild">, now = new Date()) {
  const children = state.bootstrap?.children ?? [], selected = children.find((child) => child.id === state.selectedChild),
    born = children.filter((child) => { const birth = localDay(child.birth_date); return !!birth && birth <= now; });
  return selected ?? (born.length === 1 ? born[0] : timingChild(state, now));
}

/** "Due Dec 10 · 39 days to go". */
export function dueLine(dueDate: string, now = new Date()) {
  const due = localDay(dueDate), progress = pregnancyProgress(dueDate, now);
  if (!due || !progress) return "";
  const date = due.toLocaleDateString("en-US", { month: "short", day: "numeric" }), left = progress.daysLeft;
  if (left === 0) return `Due today · ${date}`;
  return left > 0 ? `Due ${date} · ${left} day${left === 1 ? "" : "s"} to go`
    : `Due ${date} · ${-left} day${left === -1 ? "" : "s"} past due`;
}

/** Completed baby age in weeks, as the API counts it. */
export function babyAgeWeeks(birthDate: string, now = new Date()) {
  const birth = localDay(birthDate);
  return birth ? Math.max(0, Math.min(520, Math.floor((startOfDay(now).getTime() - birth.getTime()) / day / 7))) : 0;
}

/**
 * Which after-birth card is today's: weeks 1 to 12 (week 1 is the first seven days), then completed calendar months from
 * 3 to 24. The days between the end of week 12 and three full months show month 3. Past 24 months there's no card.
 */
export function babyAgeCard(birthDate: string, now = new Date()): { unit: "week" | "month"; age: number } | null {
  const birth = localDay(birthDate), today = startOfDay(now);
  if (!birth) return null;
  const days = Math.round((today.getTime() - birth.getTime()) / day);
  if (days < 0) return null;
  if (days < 84) return { unit: "week", age: Math.floor(days / 7) + 1 };
  // Born on the 31st, the month turns on the last day of a shorter month.
  const monthEnd = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate(),
    months = (today.getFullYear() - birth.getFullYear()) * 12 + today.getMonth() - birth.getMonth()
      - (today.getDate() < Math.min(birth.getDate(), monthEnd) ? 1 : 0);
  return months > 24 ? null : { unit: "month", age: Math.max(3, months) };
}

/**
 * Whole days and completed calendar months from the birth date to `now`'s calendar day (day 0 is the birth date), or
 * nothing with no date or one still to come. Months count as `babyAge` and `olderChild` count them, so the guide never
 * says "2 months" under a name that still says "8 weeks old": born on the 31st, a shorter month turns on the next 1st.
 */
export function calendarAge(birthDate: string | null | undefined, now = new Date()) {
  const birth = localDay(birthDate), today = startOfDay(now);
  if (!birth) return null;
  // Rounded, since a day across a daylight-saving change isn't 24 hours.
  const days = Math.round((today.getTime() - birth.getTime()) / day);
  return days < 0 ? null : { days, months: (today.getFullYear() - birth.getFullYear()) * 12 + today.getMonth() - birth.getMonth()
    - (today.getDate() < birth.getDate() ? 1 : 0) };
}

/**
 * How early a baby was born, for counting development from the due date. AAP ("Corrected Age for Preemies") subtracts the
 * weeks born early (40 less the weeks at birth) from the actual age "during the first 2 years": that's her actual age, so
 * this stops on the second birthday (as `olderChild` counts it), not at 24 months from the due date. Only under 37 completed weeks.
 *
 * With both weeks at birth and a due date saved, each has to say 22 to 36 weeks and they have to agree within two weeks;
 * the due date (which stays on the profile after the birth unless a parent changes it) then gives the exact day. Either one
 * alone is enough. Anything else, such as weeks under 22 or a due date that says 37 weeks or more, counts from the birth as
 * before. Days are calendar days on the family's clock, so a clock change never moves one.
 */
function bornEarly(child: Pick<Child, "birth_date" | "due_date" | "details"> | null | undefined, now: Date) {
  const birth = localDay(child?.birth_date), due = localDay(child?.due_date), weeks = child?.details?.weeks_at_birth, today = startOfDay(now);
  if (!birth || birth > today || olderChild({ birth_date: child!.birth_date }, today)) return null;
  const fromDue = due ? 280 - Math.round((due.getTime() - birth.getTime()) / day) : null;
  const early = (days: number) => days >= 22 * 7 && days < 37 * 7;
  let days = fromDue;
  if (typeof weeks === "number") {
    if (!Number.isInteger(weeks) || !early(weeks * 7) || (fromDue !== null && Math.abs(fromDue - weeks * 7) > 14)) return null;
    days ??= weeks * 7;
  }
  if (days === null || !early(days)) return null;
  // Counted from the same days as the date, so "6 weeks early · due Dec 13" always agrees with itself.
  return { date: new Date(birth.getFullYear(), birth.getMonth(), birth.getDate() + 280 - days), weeksEarly: Math.round((280 - days) / 7) };
}

/** The day a baby born early would have been 40 weeks, as YYYY-MM-DD, to count development from; `null` for everyone else. */
export function developmentDate(child: Pick<Child, "birth_date" | "due_date" | "details"> | null | undefined, now = new Date()) {
  const early = bornEarly(child, now);
  return early ? dayKey(early.date) : null;
}

/**
 * "3 weeks from due date" for a baby born early, or "born 6 weeks early · due Jan 4" before that day comes, so a corrected
 * age is never below zero. Empty for everyone else. It always follows the actual age, never replaces it.
 */
export function bornEarlyLine(child: Pick<Child, "birth_date" | "due_date" | "details"> | null | undefined, now = new Date()) {
  const early = bornEarly(child, now), today = startOfDay(now);
  if (!early) return "";
  if (today < early.date)
    return `born ${early.weeksEarly} weeks early · due ${early.date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
  const age = babyAge({ birth_date: dayKey(early.date) }, today);
  return age === "Born today" ? "due date today" : age.replace(/ old$/, " from due date");
}

/**
 * Whether "Born early? Add weeks at birth" would change anything: a born baby under 2 with nothing that already says how
 * early (no weeks saved, no early count, and no due date, which says it on its own). Who may add them is the caller's to check.
 */
export function asksWeeksAtBirth(child: Pick<Child, "birth_date" | "due_date" | "details">, now = new Date()) {
  return todayStage(child, now) === "baby" && !child.due_date && child.details?.weeks_at_birth == null
    && !developmentDate(child, now) && !olderChild({ birth_date: child.birth_date }, now);
}

/** `bornEarlyLine` after what comes before it. Words that already say "born" aren't followed by its own: "Born today, 6 weeks early · due Jan 15". */
export const thenBornEarly = (first: string, early: string) =>
  /^born /i.test(first) && early.startsWith("born ") ? `${first}, ${early.slice(5)}` : [first, early].filter(Boolean).join(" · ");
/** The age under a baby's name: actual age first, then, for a baby born early, the age from the due date. */
export const ageLine = (child: Pick<Child, "birth_date" | "due_date" | "details">, now = new Date()) =>
  thenBornEarly(babyAge(child, now), bornEarlyLine(child, now));

export const weeksToMonths = (weeks: number) => Math.round((weeks * 12) / 52);
export const monthsToWeeks = (months: number) => Math.round((months * 52) / 12);

function range(min: number | null | undefined, max: number | null | undefined, unit: string, single: string) {
  const has = (value: number | null | undefined): value is number => typeof value === "number";
  if (has(min) && has(max)) return min === max ? `${single} ${min}` : `${min}–${max} ${unit}`;
  if (has(min)) return `From ${min} ${unit}`;
  if (has(max)) return `Up to ${max} ${unit}`;
  return "";
}

/** One quiet line describing only what the source (or the parent) stated. */
export function timingLabel(relevance?: Relevance | null) {
  if (!relevance) return "";
  const pregnancy = range(relevance.pregnancy_week_min, relevance.pregnancy_week_max, "weeks", "Week");
  if (pregnancy) return pregnancy;
  const months = relevance.baby_age_unit === "months",
    convert = (value?: number | null) => (typeof value === "number" && months ? weeksToMonths(value) : value),
    baby = range(convert(relevance.baby_age_min_weeks), convert(relevance.baby_age_max_weeks),
      months ? "months" : "weeks", months ? "Month" : "Week");
  if (baby) return baby;
  return relevance.stage === "pregnancy" ? "During pregnancy" : relevance.stage === "postpartum" ? "After birth"
    : relevance.stage === "baby" ? "Baby" : "";
}

export interface TimingContext {
  stage: "pregnancy" | "baby";
  value: number;
}
export function timingContext(child: Pick<Child, "birth_date" | "due_date"> | null | undefined, now = new Date()): TimingContext | null {
  const stage = todayStage(child, now);
  if (stage === "baby") return { stage, value: babyAgeWeeks(child!.birth_date!, now) };
  const progress = stage === "pregnancy" ? pregnancyProgress(child!.due_date!, now) : null;
  return progress ? { stage: "pregnancy", value: progress.week } : null;
}

function bounds(relevance: Relevance | null | undefined, stage: TimingContext["stage"]) {
  if (!relevance) return null;
  const pregnancy = stage === "pregnancy",
    low = pregnancy ? relevance.pregnancy_week_min : relevance.baby_age_min_weeks,
    high = pregnancy ? relevance.pregnancy_week_max : relevance.baby_age_max_weeks,
    stages: (TimingStage | null | undefined)[] = pregnancy ? ["pregnancy"] : ["postpartum", "baby"];
  const stated = (value: number | null | undefined): value is number => typeof value === "number";
  return stages.includes(relevance.stage) || stated(low) || stated(high)
    ? { low: stated(low) ? low : null, high: stated(high) ? high : null } : null;
}

/** The API's "now"/"upcoming" rules, used for cached tips while offline. */
export function matchesTiming(record: Pick<BabyRecord, "kind" | "data">, mode: "now" | "upcoming", context: TimingContext) {
  const range = record.kind === "source" ? bounds(record.data.relevance, context.stage) : null;
  if (!range) return false;
  return mode === "now" ? (range.low === null || range.low <= context.value) && (range.high === null || range.high >= context.value)
    : range.low !== null && range.low > context.value;
}

/** Soonest first, as the API orders "Coming up". */
export function byStart(stage: TimingContext["stage"]) {
  return (a: Pick<BabyRecord, "data">, b: Pick<BabyRecord, "data">) =>
    (bounds(a.data.relevance, stage)?.low ?? Infinity) - (bounds(b.data.relevance, stage)?.low ?? Infinity);
}

/** The parent's own category first, then an extracted topic. A pending AI suggestion isn't hers yet, so it never shows here. */
export function tipTopic(record: Pick<BabyRecord, "id" | "data">, collections: readonly Pick<BabyRecord, "kind" | "title" | "data">[]) {
  const filed = collections.find((row) => row.kind === "collection" && row.data.record_ids?.includes(record.id));
  return filed?.title || record.data.topics?.[0] || "";
}

/** The simple editor's shape: when it's useful, and an optional start/end. */
export interface TimingForm {
  stage: "pregnancy" | "baby" | "none";
  from: string;
  to: string;
  unit: "weeks" | "months";
}
export function timingForm(relevance?: Relevance | null): TimingForm {
  const months = relevance?.baby_age_unit === "months", text = (value?: number | null) => typeof value === "number" ? String(value) : "";
  if (relevance && (relevance.stage === "pregnancy" || typeof relevance.pregnancy_week_min === "number" || typeof relevance.pregnancy_week_max === "number"))
    return { stage: "pregnancy", from: text(relevance.pregnancy_week_min), to: text(relevance.pregnancy_week_max), unit: "weeks" };
  if (relevance && (relevance.stage || typeof relevance.baby_age_min_weeks === "number" || typeof relevance.baby_age_max_weeks === "number")) {
    const convert = (value?: number | null) => text(typeof value === "number" && months ? weeksToMonths(value) : value);
    return { stage: "baby", from: convert(relevance.baby_age_min_weeks), to: convert(relevance.baby_age_max_weeks), unit: months ? "months" : "weeks" };
  }
  return { stage: "none", from: "", to: "", unit: "months" };
}

/** Validate the editor and build the API value. `null` clears timing; an unchanged form keeps the source's quote. */
export function relevanceFromForm(form: TimingForm, prior?: Relevance | null): { relevance: Relevance | null } | { error: string } {
  if (form.stage === "none") return { relevance: null };
  const limit = form.stage === "pregnancy" ? 45 : form.unit === "months" ? 120 : 520,
    noun = form.stage === "pregnancy" ? "week" : form.unit === "months" ? "month" : "week";
  const read = (value: string) => {
    const text = value.trim();
    if (!text) return null;
    return /^\d{1,3}$/.test(text) && Number(text) <= limit ? Number(text) : NaN;
  };
  const from = read(form.from), to = read(form.to);
  if (Number.isNaN(from) || Number.isNaN(to)) return { error: `Enter a ${noun} from 0 to ${limit}.` };
  if (from !== null && to !== null && from > to) return { error: "The start needs to come before the end." };
  const weeks = (value: number | null) => value === null ? null : form.unit === "months" ? monthsToWeeks(value) : value;
  const value: Relevance = form.stage === "pregnancy"
    ? { stage: "pregnancy", pregnancy_week_min: from, pregnancy_week_max: to, baby_age_min_weeks: null, baby_age_max_weeks: null, baby_age_unit: null }
    : { stage: prior?.stage === "postpartum" ? "postpartum" : "baby", pregnancy_week_min: null, pregnancy_week_max: null,
      baby_age_min_weeks: weeks(from), baby_age_max_weeks: weeks(to), baby_age_unit: form.unit };
  const stated = (key: keyof Relevance, from?: Relevance | null) =>
    key === "baby_age_unit" && value.stage !== "pregnancy" ? from?.[key] ?? "weeks" : from?.[key] ?? null;
  const same = prior && (Object.keys(value) as (keyof Relevance)[]).every((key) => stated(key, prior) === stated(key, value));
  return { relevance: { ...value, quote: same ? prior.quote ?? null : null } };
}
