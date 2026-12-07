import type { BabyRecord, Child } from "./models";
import { isContractionTiming, lasted, sessionGap } from "./contractions";
import type { Voice } from "./labor";

/**
 * Her doctor's "when to go" rule (#979, Leon's Dec 7 decision): contractions `apart_min` minutes apart (start to start),
 * each lasting `long_min` minutes, for `hours` hours. "5-1-1" until she changes it. It rides with the baby
 * (`child.details.labor_rule`), so both parents' phones check the same rule.
 *
 * The timer may now say that HER rule is met. It never says it isn't, never says it's too early, and the warning-signs
 * card never depends on any of this (docs/hafa-baby/DELIBERATE-EXCLUSIONS.md).
 */
export interface LaborRule { apart_min: number; long_min: number; hours: number }
export const defaultRule: LaborRule = { apart_min: 5, long_min: 1, hours: 1 };
/** The API's limits (`LaborRule`, api/app/domains/baby/schemas.py). */
export const ruleLimits = { apart_min: [2, 15], long_min: [1, 3], hours: [1, 4] } as const;

const whole = (value: unknown, [low, high]: readonly [number, number]) => typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;
/** A rule read from the profile, or nothing if it isn't one. A value the API would refuse is never trusted. */
export function readRule(value: unknown): LaborRule | null {
  const rule = value as Partial<LaborRule> | null | undefined;
  return rule && typeof rule === "object" && whole(rule.apart_min, ruleLimits.apart_min) && whole(rule.long_min, ruleLimits.long_min) && whole(rule.hours, ruleLimits.hours)
    ? { apart_min: rule.apart_min!, long_min: rule.long_min!, hours: rule.hours! } : null;
}
export const sameRule = (a: LaborRule | null | undefined, b: LaborRule | null | undefined) =>
  !!a && !!b && a.apart_min === b.apart_min && a.long_min === b.long_min && a.hours === b.hours;
/** This baby's rule for the editor: what was saved, else 5-1-1. */
export const ruleOf = (child: Pick<Child, "details"> | null | undefined): LaborRule => readRule(child?.details?.labor_rule) ?? defaultRule;
export const ruleSaved = (child: Pick<Child, "details"> | null | undefined) => !!readRule(child?.details?.labor_rule);
/** From this week the app's own rule applies. Before it, the preterm notice says don't wait for a pattern, and "5-1-1" isn't shown (`whenToCall`). */
export const defaultFromWeek = 37;
export const defaultApplies = (week?: number) => week !== undefined && week >= defaultFromWeek;
/**
 * The rule the timer checks: hers if she saved one, at any week. The app's own 5-1-1 only when the week is known and
 * it's 37 or later; with no week there's no default, the same as the preterm wording (`whenToCall`).
 */
export const activeRule = (child: Pick<Child, "details"> | null | undefined, week?: number): LaborRule | null =>
  readRule(child?.details?.labor_rule) ?? (defaultApplies(week) ? defaultRule : null);
export const ruleName = (rule: LaborRule) => `${rule.apart_min}-${rule.long_min}-${rule.hours}`;
const forHours = (hours: number) => (hours === 1 ? "hour" : `${hours} hours`);
/** What the timer shows she's checking against, always. */
export const ruleLine = (rule: LaborRule) => `When to go: ${ruleName(rule)}`;
/** The banner's two sentences: only the numbers of the rule that matched, and only ever that the rule is met. On her partner's phone, about her by name. */
export function matchHeadline(rule: LaborRule, voice: Voice = "mine") {
  const name = ruleName(rule), last = forHours(rule.hours);
  return voice === "mine" ? `Your contractions match your ${name} plan for the last ${last}.`
    : voice === "neutral" ? `The contractions match the ${name} plan for the last ${last}.`
    : `${voice.name}’s contractions match her ${name} plan for the last ${last}.`;
}
export const matchAction = (voice: Voice = "mine") => voice === "mine" ? "Call your provider or head in, as planned."
  : voice === "neutral" ? "Call the provider or head in, as planned." : "Call her provider or head in, as planned.";
export const matchWords = (rule: LaborRule, voice: Voice = "mine") => `${matchHeadline(rule, voice)} ${matchAction(voice)}`;
/** What a phone's Lock Screen shows: no numbers and no name, and on her partner's phone not "your". */
export const matchLockScreen = (voice: Voice = "mine") => voice === "mine" ? "Your contractions match your plan. Open Håfa Baby." : "Contractions match the plan. Open Håfa Baby.";

/** Over by this much on spacing, and short by this much on length, still counts as "about". */
export const spacingTolerancePercent = 10;
export const lengthSlackSeconds = 10;
/** Two phones timing one contraction save two, a few seconds apart. Starts this close are one contraction. */
export const sameContractionMs = 60_000;
/** One missed tap is a gap of about twice the spacing. A gap over this many times the allowed spacing breaks the hour. */
export const gapFactor = 3;

const time = (row: BabyRecord) => new Date(row.occurred_at).getTime();
/** Which of two saves of one contraction to keep: the one with an end, then the longer one. */
const better = (a: BabyRecord, b: BabyRecord) => {
  const x = lasted(a), y = lasted(b);
  return x === undefined ? y !== undefined : y !== undefined && y > x;
};
/**
 * Contractions that started within a minute of each other are one: both parents' phones timing it, or one phone's tap
 * saved twice. The stopped (or longer) one is kept. Newest first in, newest first out.
 */
export function oneEach(newestFirst: readonly BabyRecord[]) {
  const kept: BabyRecord[] = [];
  for (const row of newestFirst) {
    const last = kept[kept.length - 1];
    if (last && Math.abs(time(last) - time(row)) <= sameContractionMs) { if (better(last, row)) kept[kept.length - 1] = row; } else kept.push(row);
  }
  return kept;
}
/** The stopped contractions, one each, newest first: what the rule is judged on. One still being timed isn't in it. */
const settled = (rows: readonly BabyRecord[], now: Date) => oneEach(rows.filter((row) => !isContractionTiming(row, now)));
/** From `from` back through the contractions with no break over 2 hours: one timing session, newest first. */
function chain(list: readonly BabyRecord[], from: number) {
  let end = from;
  while (end + 1 < list.length && time(list[end]) - time(list[end + 1]) <= sessionGap) end++;
  return list.slice(from, end + 1);
}

/**
 * THE MATCHING RULE. For (A minutes apart, D minutes long, H hours), the rule is met after the anchor (the newest
 * stopped contraction, at time t) when, in the anchor's own timing session (a break over 2 hours ends it, so an earlier
 * session never counts) and among the contractions that began in the H hours up to t (the window):
 *
 *   1. Spacing: they average A minutes apart or less, start to start, with 10% tolerance:
 *        (t - oldest start) / (count - 1)  <=  1.1 * A minutes          (count >= 2)
 *   2. Span, "for H hours": the oldest began no more than 1.1 * A minutes after the window opened, so timing begun 40
 *      minutes ago can't pass on a good average alone.
 *   3. No hole: no start-to-start gap in the window is over 3 * 1.1 * A minutes (and never over 2 hours). One missed
 *      tap (about 2 * A) still passes; a quiet 30 minutes inside a good average doesn't.
 *   4. Length: of those with an end, at least 3 in 4 lasted D minutes less 10 seconds, and at least half of the
 *      window's contractions have an end at all (a forgotten Stop is a forgotten tap, not a short contraction, but a
 *      window of nothing but those proves nothing).
 *
 * Contractions that start within a minute of each other are one (two phones timing it). One still being timed isn't
 * counted, and one with no end counts for spacing but not length. Not met when the anchor began over 2 hours ago (that
 * session is over). It is worked out from the saved contractions and the rule alone, so every phone agrees.
 */
function windowMet(list: readonly BabyRecord[], from: number, rule: LaborRule) {
  const session = chain(list, from), at = time(session[0]), hour = 60 * 60_000,
    apart = (rule.apart_min * 60_000 * (100 + spacingTolerancePercent)) / 100, opened = at - rule.hours * hour,
    window = session.filter((row) => time(row) >= opened);
  const oldest = time(window[window.length - 1]);
  if (window.length < 2 || (at - oldest) / (window.length - 1) > apart || oldest - opened > apart) return null;
  const longest = Math.min(gapFactor * apart, sessionGap);
  if (window.some((row, index) => index > 0 && time(window[index - 1]) - time(row) > longest)) return null;
  const lengths = window.flatMap((row) => { const seconds = lasted(row); return seconds === undefined ? [] : [seconds]; }),
    long = lengths.filter((seconds) => seconds >= rule.long_min * 60 - lengthSlackSeconds);
  if (lengths.length * 2 < window.length || long.length * 4 < lengths.length * 3) return null;
  return { at: session[0].occurred_at, anchorId: session[0].id, session };
}
/** Whether the rule is met now, and the anchor it was met at. `rows` newest first. */
export function ruleMet(rows: readonly BabyRecord[], rule: LaborRule, now = new Date()) {
  const list = settled(rows, now), from = list.findIndex((row) => row.data.end_at);
  if (from < 0 || now.getTime() - time(list[from]) > sessionGap) return null;
  const found = windowMet(list, from, rule);
  return found && { at: found.at, anchorId: found.anchorId, chainStart: time(found.session[found.session.length - 1]) };
}

/** What this phone remembers of the alert, by child: the rule that actually matched, and the contraction it matched at. */
export interface LaborAlert { at: string; anchorId: string; rule: LaborRule; dismissed?: boolean }
/**
 * Whether a saved alert is for the session `met` is in, with the same rule: its time falls inside the current unbroken
 * chain, so a contraction that syncs late, one deleted, or the cache being replaced by the full list never makes it another
 * session. Judged by time, never by a contraction's id.
 */
export function sameAlert(held: LaborAlert | undefined, rule: LaborRule, met: NonNullable<ReturnType<typeof ruleMet>>) {
  if (!held || !sameRule(held.rule, rule)) return false;
  const at = new Date(held.at).getTime();
  return at >= met.chainStart && at <= new Date(met.at).getTime();
}
/**
 * Whether the alert's own moment still stands: the contraction it matched at is still stopped (not undone, deleted or
 * reopened) and the rule still holds as of it. Later slowing down doesn't retract it.
 */
export function stillMet(rows: readonly BabyRecord[], held: LaborAlert, now = new Date()) {
  const list = settled(rows, now), at = new Date(held.at).getTime(),
    from = list.findIndex((row) => row.data.end_at && (row.id === held.anchorId || Math.abs(time(row) - at) <= sameContractionMs));
  return from >= 0 && !!windowMet(list, from, held.rule);
}
/** Its session is over once nothing was timed in the 2 hours after it: the banner goes, though the alert is kept. */
export function alertOver(rows: readonly BabyRecord[], held: LaborAlert, now = new Date()) {
  const newest = rows.reduce((latest, row) => Math.max(latest, time(row)), new Date(held.at).getTime());
  return now.getTime() - newest > sessionGap;
}

/**
 * Whether the rule has just been met in a session this phone hasn't raised it for. A saved alert is the same session when
 * its time is inside the current unbroken run of contractions, with the same rule (`sameAlert`); a different rule met in the
 * same session is new, even if the old alert was dismissed. Rows that may be only what this phone had (`read` false) can't
 * show a break, so with an alert for the same rule held they only raise a new one after a gap of over 2 hours.
 */
export function toRaise(rows: readonly BabyRecord[], rule: LaborRule, now: Date, held: LaborAlert | undefined, read: boolean) {
  const met = ruleMet(rows, rule, now);
  if (!met) return null;
  if (!held || !sameRule(held.rule, rule)) return met;
  if (new Date(met.at).getTime() - new Date(held.at).getTime() > sessionGap) return met;
  return !read || sameAlert(held, rule, met) ? null : met;
}
