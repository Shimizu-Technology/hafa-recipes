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
/** This baby's rule: what was saved, else 5-1-1. */
export const ruleOf = (child: Pick<Child, "details"> | null | undefined): LaborRule => readRule(child?.details?.labor_rule) ?? defaultRule;
/**
 * The rule the timer checks. Hers if she saved one, at any week. The app's own 5-1-1 only from 37 weeks (or when the week
 * isn't known): before that the preterm notice says don't wait for a pattern, and "5-1-1" isn't shown (`whenToCall`).
 */
export const activeRule = (child: Pick<Child, "details"> | null | undefined, week?: number): LaborRule | null =>
  readRule(child?.details?.labor_rule) ?? (week === undefined || week >= 37 ? defaultRule : null);
export const ruleSaved = (child: Pick<Child, "details"> | null | undefined) => !!readRule(child?.details?.labor_rule);
export const ruleName = (rule: LaborRule) => `${rule.apart_min}-${rule.long_min}-${rule.hours}`;
export const sameRule = (a: LaborRule, b: LaborRule) => a.apart_min === b.apart_min && a.long_min === b.long_min && a.hours === b.hours;
const forHours = (hours: number) => (hours === 1 ? "hour" : `${hours} hours`);
/** What the timer shows she's checking against, always. */
export const ruleLine = (rule: LaborRule) => `When to go: ${ruleName(rule)}`;
/** The banner's words: only the numbers of the rule she has, and only ever that the rule is met. On her partner's phone, about her by name. */
export function matchWords(rule: LaborRule, voice: Voice = "mine") {
  const name = ruleName(rule), last = forHours(rule.hours);
  return voice === "mine" ? `Your contractions match your ${name} plan for the last ${last}. Call your provider or head in, as planned.`
    : voice === "neutral" ? `The contractions match the ${name} plan for the last ${last}. Call the provider or head in, as planned.`
    : `${voice.name}’s contractions match her ${name} plan for the last ${last}. Call her provider or head in, as planned.`;
}
/** What a phone's Lock Screen shows: no numbers, no name. */
export const matchLockScreen = "Your contractions match your plan. Open Håfa Baby.";

/** Over by this much on spacing, and short by this much on length, still counts as "about". */
export const spacingTolerancePercent = 10;
export const lengthSlackSeconds = 10;

/**
 * THE MATCHING RULE. For (A minutes apart, D minutes long, H hours), `ruleMet` is true after the newest stopped
 * contraction (the anchor, at time t) when, among the contractions that began in the H hours up to t (`window`):
 *
 *   1. Spacing: they average A minutes apart or less, start to start, with 10% tolerance:
 *        (t - oldest start) / (count - 1)  <=  1.1 * A minutes          (count >= 2)
 *   2. Span, "for H hours": the oldest one began no more than 1.1 * A minutes after the window opened, so a long
 *      quiet stretch at the start of the hour (or timing begun 40 minutes ago) can't pass on a good average alone.
 *   3. Length, "each lasting D": of the contractions with an end, at least 3 in 4 lasted D minutes less 10 seconds,
 *      and at least half of the window's contractions have an end at all (a forgotten Stop is a forgotten tap, not
 *      a short contraction, but a window of nothing but those proves nothing).
 *
 * Only contractions that aren't still being timed count, and a contraction with no end counts for spacing but not
 * length. Not met when the newest stopped contraction began over 2 hours ago (a finished session, `sessionGap`).
 * It is worked out from the saved contractions alone, so every phone on the same records and rule agrees.
 *
 * Returns when it was met (the anchor's start) and which session, or null.
 */
export function ruleMet(rows: readonly BabyRecord[], rule: LaborRule, now = new Date()) {
  const stopped = rows.filter((row) => !isContractionTiming(row, now)), anchor = stopped.find((row) => row.data.end_at);
  if (!anchor) return null;
  const at = new Date(anchor.occurred_at).getTime();
  if (!Number.isFinite(at) || now.getTime() - at > sessionGap) return null;
  const hour = 60 * 60_000, apart = (rule.apart_min * 60_000 * (100 + spacingTolerancePercent)) / 100, opened = at - rule.hours * hour,
    window = stopped.filter((row) => { const started = new Date(row.occurred_at).getTime(); return started >= opened && started <= at; }),
    oldest = new Date(window[window.length - 1].occurred_at).getTime();
  if (window.length < 2 || (at - oldest) / (window.length - 1) > apart || oldest - opened > apart) return null;
  const lengths = window.flatMap((row) => { const seconds = lasted(row); return seconds === undefined ? [] : [seconds]; }),
    long = lengths.filter((seconds) => seconds >= rule.long_min * 60 - lengthSlackSeconds);
  if (lengths.length * 2 < window.length || long.length * 4 < lengths.length * 3) return null;
  // The session is named by its oldest contraction in the window's chain, so more contractions after this don't make it another one.
  return { at: anchor.occurred_at, session: sessionKey(rows, anchor) };
}
/** Which timing session a contraction belongs to: the id of the session's oldest contraction (a break over 2 hours starts another). */
export function sessionKey(newestFirst: readonly BabyRecord[], from: BabyRecord) {
  let key = from.id, last = new Date(from.occurred_at).getTime();
  for (const row of newestFirst.slice(newestFirst.findIndex((one) => one.id === from.id) + 1)) {
    const started = new Date(row.occurred_at).getTime();
    if (last - started > sessionGap) break;
    key = row.id;
    last = started;
  }
  return key;
}

/** What this phone remembers of the alert, by child: shown until she dismisses it, and never twice for one session. */
export interface LaborAlert { session: string; at: string; dismissed?: boolean }
