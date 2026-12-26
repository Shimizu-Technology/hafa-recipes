import guide from "../content/age_guide.json";
import cdc from "../content/cdc_milestones.json";
import { babyFeverCallLine, babyFeverCallSource, babyFeverCallUrl, babyFeverDays } from "./medical-wording";
import { calendarAge, profileToday } from "./timing";
import { canPreview } from "./weekly-content";

/**
 * "What's common at this age": a few sourced lines by topic for each age band, from the first day to school age.
 * Agent-reviewed 2026-12-26 for private family use at Leon’s direction; not clinician-reviewed. Every page was read
 * live on `read_on`; re-read them before each release, and cut a line whose page no longer says it.
 *
 * These are typical patterns about babies in general. Nothing here reads, counts or judges a child's own logs.
 */
export type GuideTopic = "feeding" | "sleep" | "diapers" | "body" | "doing" | "checkup" | "safety" | "call";
export interface GuideLine {
  text: string;
  source: string;
  url: string;
  page_date: string | null;
  /** CDC's own milestone words, which carry CDC's attribution (`milestones.attribution`) wherever they show. */
  cdc_words?: true;
}
type StoredLine = Omit<GuideLine, "cdc_words"> | { cdc_milestone: string };
export interface AgeBand {
  id: string;
  label: string;
  /** The day it starts: whole days from the birth date, or completed calendar months. */
  starts: { days: number } | { months: number };
  /** The one line Today's card shows. */
  card: GuideLine;
  topics: Partial<Record<GuideTopic, StoredLine[]>>;
}
export const ageGuide = guide as unknown as {
  batch: string; approved: boolean; read_on: string; topics: GuideTopic[];
  /** Each source page's name, by its address, for the Sources list. */
  pages: Record<string, string>; emergency: GuideLine; bands: AgeBand[];
};
export const ageBands: readonly AgeBand[] = ageGuide.bands;
/** Shown once approved, as the other content batches are; a development build may preview a batch still in review. */
export const guideVisible = (preview = false, batch: { approved: boolean } = ageGuide) => batch.approved || (preview && canPreview());

/** The fever rule and wording already in the app (#880), on actual age: under 12 weeks, call right away. */
export const feverLine: GuideLine = { text: babyFeverCallLine, source: babyFeverCallSource, url: babyFeverCallUrl, page_date: "2022-12-02" };
/** A link's name in Sources: who published it, and which page. The fever line's source names its page already. */
export function sourceName(line: Pick<GuideLine, "source" | "url">) {
  const ages = cdc.ages.find((age) => age.url === line.url), page = ageGuide.pages[line.url] ?? (ages && `Milestones by ${ages.label}`);
  return page ? `${line.source}: ${page}` : line.source;
}

const milestoneItems = new Map(cdc.ages.flatMap((age) => age.domains.flatMap((domain) =>
  domain.items.map((item) => [item.id, { text: item.text, source: "CDC", url: age.url, page_date: age.page_date, cdc_words: true }] as const))));
/** A stored line as it shows: a CDC milestone by its id, in CDC's words from cdc_milestones.json. */
export function guideLine(line: StoredLine): GuideLine {
  if (!("cdc_milestone" in line)) return line;
  const found = milestoneItems.get(line.cdc_milestone);
  if (!found) throw new Error(`Unknown CDC milestone ${line.cdc_milestone}`);
  return found;
}

/** A real calendar day, so 2026-02-30 is unreadable rather than March 2. */
const isDay = (value: string | null | undefined): value is string =>
  !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toJSON()?.slice(0, 10) === value;
const reached = (band: AgeBand, age: { days: number; months: number }) =>
  "months" in band.starts ? age.months >= band.starts.months : age.days >= band.starts.days;
/** The last band that has started by this age, so a band holds until the next one begins. */
export const bandForAge = (age: { days: number; months: number }) => [...ageBands].reverse().find((band) => reached(band, age)) ?? ageBands[0];

/**
 * A child's age today on the family's clock (the profile's time zone), or nothing with no birth date or one to come.
 * `now` is the moment itself: pass `new Date()`, never `profileToday(...)`, which is already converted and would shift twice.
 */
export function ageToday(birthDate: string | null | undefined, now = new Date(), timeZone?: string | null) {
  return isDay(birthDate) ? calendarAge(birthDate, profileToday(now, timeZone)) : null;
}
/** Today's band for this birth date, or nothing with no birth date or one still to come. */
export function ageBand(birthDate: string | null | undefined, now = new Date(), timeZone?: string | null) {
  const age = ageToday(birthDate, now, timeZone);
  return age ? bandForAge(age) : null;
}

/**
 * - `baby` under 2 years: the card's own line, and every topic.
 * - `older` from 2 years: the card shrinks to the age, the next visit and `cardSafety`. The page keeps every topic.
 * - `school` from 6 years: the next yearly checkup and one safety line, and nothing else.
 */
export type AgeVariant = "baby" | "older" | "school";
export interface AgePage {
  band: AgeBand;
  /** The band "May start doing" comes from: by `developmentDate` when there is one, otherwise the same as `band`. */
  doingBand: AgeBand;
  variant: AgeVariant;
  card: GuideLine;
  cardSafety: GuideLine;
  /** The 911 line, shown first and on its own, whatever else the page holds. */
  emergency: GuideLine;
  topics: Record<GuideTopic, GuideLine[]>;
}

/**
 * The page for a child today. "May start doing" goes by `developmentDate` (the due date, for a baby born early: the
 * caller decides when that applies) and everything else by the birth date, since checkups, the fever rule and safety
 * follow actual age. A development date still to come shows the first band's lines. Under 12 weeks, the fever line
 * leads "When to call". Nothing with no birth date or one still to come, or while the batch isn't approved.
 */
export function agePage(birthDate: string | null | undefined, { developmentDate, now = new Date(), timeZone, preview = false }:
  { developmentDate?: string | null; now?: Date; timeZone?: string | null; preview?: boolean } = {}): AgePage | null {
  const age = guideVisible(preview) ? ageToday(birthDate, now, timeZone) : null;
  if (!age) return null;
  const band = bandForAge(age), variant: AgeVariant = age.months >= 72 ? "school" : age.months >= 24 ? "older" : "baby",
    developed = isDay(developmentDate) ? ageToday(developmentDate, now, timeZone) : age,
    doingBand = developed ? bandForAge(developed) : ageBands[0],
    lines = (from: AgeBand, topic: GuideTopic) => (from.topics[topic] ?? []).map(guideLine),
    topics = Object.fromEntries(ageGuide.topics.map((topic) => [topic,
      variant === "school" && topic !== "checkup" && topic !== "safety" ? [] : lines(topic === "doing" ? doingBand : band, topic)])) as AgePage["topics"];
  if (variant === "school") topics.safety = topics.safety.slice(0, 1);
  if (age.days < babyFeverDays) topics.call = [feverLine, ...topics.call];
  return { band, doingBand, variant, card: band.card, cardSafety: topics.safety[0], emergency: ageGuide.emergency, topics };
}
