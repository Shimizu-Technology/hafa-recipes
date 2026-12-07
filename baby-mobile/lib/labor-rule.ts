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
/** What the device cache keeps of contractions: every one in the last 48 hours, up to this many (`persistedCache`). */
export const cachedContractionLimit = 500;
export const cachedContractionHours = 48;
/**
 * One missed tap is a gap of about twice the spacing. A gap over this many times the allowed spacing breaks the hour, and
 * never one over half the hour (nor over 2 hours): `longestGap`.
 */
export const gapFactor = 2.5;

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
  // Within a minute of the cluster's first start, not of the last one kept, so a run of saves can't chain into one.
  let first = NaN;
  for (const row of newestFirst) {
    if (kept.length && Math.abs(first - time(row)) <= sameContractionMs) { if (better(kept[kept.length - 1], row)) kept[kept.length - 1] = row; } else { kept.push(row); first = time(row); }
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
 *        (t - oldest start) / intervals  <=  1.1 * A minutes          (count >= 2)
 *      where intervals is count - 1 plus `forgiven`: a forgotten tap leaves a gap of about two usual gaps, and counts as
 *      two. Exactly this is forgiven, and nothing more: only when the hour is on pace (the median gap, `usual`, is within
 *      1.1 * A) and long gaps are rare (at most H gaps over 1.5 * `usual`, one per rule hour, whatever their length; with
 *      more, nothing is forgiven); and then only a gap from 1.7 to 2.5 times `usual`. So the alert may be late, never
 *      early: an hour whose true average is over 1.1 * A (uneven, fading, or mostly slow) is never rescued.
 *   2. Span, "for H hours": the oldest began no more than 1.1 * A minutes after the window opened, so timing begun 40
 *      minutes ago can't pass on a good average alone.
 *   3. No hole: no start-to-start gap in the window is over 2.5 * 1.1 * A minutes (and never over half of H; the 2 hour
 *      cap is a defensive guard that never binds today, since the window is at most 4 hours and half of it is 2). One
 *      missed tap (about 2 * A) passes; a quiet 30 minutes inside a good average doesn't.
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
  if (window.length < 2 || oldest - opened > apart) return null;
  const longest = Math.min(gapFactor * apart, sessionGap, (rule.hours * hour) / 2),
    gaps = window.slice(1).map((row, index) => time(window[index]) - time(row));
  if (gaps.some((gap) => gap > longest)) return null;
  // A forgotten tap is a gap of about two usual gaps (the median): it counts as two. Only when the hour is on pace (`usual` within the allowed spacing) and
  // long gaps are rare (no more than one per rule hour of gaps over 1.5 times `usual`, however long); then only those from 1.7 to 2.5 times `usual` count
  // as two. With more long gaps than that nothing is forgiven, and anything else counts once, so this can never make the alert early.
  const usual = [...gaps].sort((x, y) => x - y)[Math.floor(gaps.length / 2)], longGaps = gaps.filter((gap) => gap > 1.5 * usual),
    forgiven = usual <= apart && longGaps.length <= rule.hours ? longGaps.filter((gap) => gap >= 1.7 * usual && gap <= 2.5 * usual).length : 0;
  if ((at - oldest) / (gaps.length + forgiven) > apart) return null;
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

/**
 * What this phone remembers of the alert, by child: the rule that actually matched, and the contraction it matched at.
 * `retracted` is a tombstone: the contraction it matched at was undone or deleted, so it's withdrawn, and a later match is a new alert.
 */
export interface LaborAlert { at: string; anchorId: string; rule: LaborRule; dismissed?: boolean; retracted?: boolean }
type Met = NonNullable<ReturnType<typeof ruleMet>>;
/**
 * Whether a saved alert is for the session `met` is in, with the same rule. The alert's time falls inside the current
 * unbroken chain, or within 2 hours either side of it (no gap over 2 hours is proven, so its own contraction was only deleted or
 * hasn't synced). So a late sync, a deleted oldest contraction, or the cache being replaced by the full list never
 * makes it another session, and neither does a long unbroken labor: only a break of over 2 hours does. By time, never by id.
 */
export function sameAlert(held: LaborAlert | undefined, rule: LaborRule, met: Met) {
  if (!held || !sameRule(held.rule, rule)) return false;
  const at = new Date(held.at).getTime();
  // After the newest stopped one too, by up to 2 hours: its own contraction was deleted, and the one before it is the newest now.
  return at >= met.chainStart - sessionGap && at <= new Date(met.at).getTime() + sessionGap;
}
/**
 * Whether the contraction the alert matched at is provably gone: deleted, or undone and reopened. A stopped copy of it
 * (the other phone's save) within a minute still stands for it. Judged on the row alone, never on a list that may be short.
 */
export const anchorGone = (rows: readonly BabyRecord[], held: LaborAlert) => {
  const at = new Date(held.at).getTime();
  // Older than every contraction this phone has, in a list that's as long as the cache keeps: it may only have been cut short, so it's not proven gone.
  if (rows.length >= cachedContractionLimit && at < Math.min(...rows.map(time)) - sameContractionMs) return false;
  return !rows.some((row) => row.data.end_at && (row.id === held.anchorId || Math.abs(time(row) - at) <= sameContractionMs));
};
/**
 * Its session is over once nothing was timed in the 2 hours after it: the banner goes, though the alert is kept. Walks
 * forward from the alert through its own unbroken run only, so a contraction that starts a new session, hours later,
 * doesn't bring an old alert back.
 */
export function alertOver(rows: readonly BabyRecord[], held: LaborAlert, now = new Date()) {
  let end = new Date(held.at).getTime();
  for (const start of rows.map(time).filter((t) => t >= end - sameContractionMs).sort((a, b) => a - b)) {
    if (start - end > sessionGap) break;
    end = Math.max(end, start);
  }
  return now.getTime() - end > sessionGap;
}

/**
 * The newest contraction near the alert's own time (up to 2 hours before it, onward) at which its rule holds, or null: where an
 * alert whose contraction was deleted can follow to, if labor has slowed since.
 */
function nearMatch(rows: readonly BabyRecord[], held: LaborAlert, now: Date) {
  const list = settled(rows, now), floor = new Date(held.at).getTime() - sessionGap;
  for (let index = 0; index < list.length && time(list[index]) >= floor; index++) {
    if (!list[index].data.end_at) continue;
    const found = windowMet(list, index, held.rule);
    if (found) return { at: found.at, anchorId: found.anchorId, chainStart: time(found.session[found.session.length - 1]) };
  }
  return null;
}

export type LaborDecision = { kind: "raise" | "move"; met: Met } | { kind: "retract" } | null;
/**
 * The one decision for a baby, from one set of rows (`b.records`, which has the outbox's deletes, saves and undone stops
 * applied) and the alert this phone holds, so two lists can never disagree about it:
 *  - nothing held (or withdrawn): raise when the rule is met;
 *  - held and its contraction stands: nothing, except a different rule that is now met, or a session that began after a
 *    break of over 2 hours, which raises again;
 *  - held and its contraction is gone: a different rule now met raises. Otherwise the alert's own rule is looked for at each
 *    contraction near it, newest first (labor may have slowed since), and if it holds at one the alert moves there
 *    (nothing buzzes, a dismissal stays), but only when the deleted contraction was inside or next to that run: a run that
 *    began apart from it is a new session and raises. With no match anywhere it's withdrawn (retracted).
 * After any of these, deciding again on the same rows gives nothing.
 */
export function decideAlert(rows: readonly BabyRecord[], rule: LaborRule | null, now: Date, held: LaborAlert | undefined): LaborDecision {
  const met = rule ? ruleMet(rows, rule, now) : null, live = held && !held.retracted ? held : undefined;
  if (!live) return met ? { kind: "raise", met } : null;
  if (!anchorGone(rows, live)) return met && !sameAlert(live, rule!, met) ? { kind: "raise", met } : null;
  if (met && !sameRule(live.rule, rule)) return { kind: "raise", met };
  const near = nearMatch(rows, live, now);
  if (near && new Date(live.at).getTime() >= near.chainStart - sameContractionMs) return { kind: "move", met: near };
  return met ? { kind: "raise", met } : { kind: "retract" };
}
