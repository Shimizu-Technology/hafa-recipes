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
 * A gap over this many times the allowed spacing breaks the hour, and never one over half the hour (nor over 2 hours).
 * A rejection only: it forgives nothing.
 */
export const gapFactor = 2.5;

const time = (row: BabyRecord) => new Date(row.occurred_at).getTime();
/** Which of two saves of one contraction to keep: the one with an end, then the longer one. */
const better = (a: BabyRecord, b: BabyRecord) => {
  const x = lasted(a), y = lasted(b);
  return x === undefined ? y !== undefined : y !== undefined && y > x;
};
/** The longest a real contraction is (`ruleLimits.long_min`'s top): a row longer than this is a Stop forgotten, or a wrong end, not a contraction to merge others into. */
export const longestContractionMs = 3 * 60_000;
/**
 * Rows of one person's one contraction count once (merging only lowers the count, which can only make the alert later). A row
 * joins the one kept before it (the cluster) when it:
 *  - started within a minute of the cluster's first start (a fixed reference, so a run of saves can't chain into one); or
 *  - runs any time into the row kept (not the old reference: when a longer row replaces the kept one, the interval moves
 *    with it). Only a row that itself ran 3 minutes or less can merge this way: one left running, or stopped hours late,
 *    never swallows real contractions.
 * The stopped (or longer) one is kept, but it takes the cluster's first start, so a merge never moves where the hour begins or
 * ends. Newest first in, newest first out. This is for ONE person's rows (`byAuthor`): two people's rows are never merged.
 */
export function oneEach(newestFirst: readonly BabyRecord[]) {
  const kept: BabyRecord[] = [];
  // `reference` is the cluster's first start (where the kept row is placed); `realStart` is where the kept row really began, which a replacement moves, and which overlap is checked against.
  let reference = NaN, realStart = NaN;
  for (const row of newestFirst) {
    const retained = kept[kept.length - 1];
    if (retained) {
      const start = time(row), end = row.data.end_at ? new Date(row.data.end_at).getTime() : NaN,
        overlaps = Number.isFinite(end) && end - start <= longestContractionMs && end > realStart;
      if (Math.abs(reference - start) <= sameContractionMs || overlaps) {
        if (better(retained, row)) {
          const seconds = lasted(row);
          // Its own length, from where the cluster began.
          kept[kept.length - 1] = { ...row, occurred_at: new Date(reference).toISOString(), ...(seconds === undefined ? {} : { data: { ...row.data, end_at: new Date(reference + seconds * 1000).toISOString() } }) };
          realStart = start;
        }
        continue;
      }
    }
    kept.push(row);
    reference = realStart = time(row);
  }
  return kept;
}
/** Whose timing a row is: its author, or, for one still queued on this phone, this phone's person. */
const authorOf = (row: BabyRecord, owner?: string | null) => row.created_by ?? owner ?? "";
/**
 * Each person's own stopped contractions, one each, newest first (`rows` newest first). The rule is judged on each person's alone:
 * one person's taps can't count twice, and nothing guesses which rows of two phones are the same contraction. If Leon and Kami take
 * turns timing, the alert waits until one of them has an hour of their own (late, never early). One still being timed isn't in it.
 */
export function byAuthor(rows: readonly BabyRecord[], now: Date, owner?: string | null) {
  const groups = new Map<string, BabyRecord[]>();
  for (const row of rows) {
    if (isContractionTiming(row, now)) continue;
    const who = authorOf(row, owner), group = groups.get(who);
    if (group) group.push(row); else groups.set(who, [row]);
  }
  return [...groups.values()].map(oneEach);
}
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
 *   1. Spacing: they average A minutes apart or less, start to start, with 10% tolerance, plainly:
 *        (t - oldest start) / (count - 1)  <=  1.1 * A minutes          (count >= 2)
 *      A forgotten tap is absorbed only by that 10% (one missed tap at the nominal pace: 5:00 gives 3600/11 = 5:27, 4:00
 *      gives 4:17, 3:00 gives 3:09); nothing else is forgiven, because no rule can tell a missed tap from a genuinely
 *      slower hour. A slower hour with a missed tap alerts later, never earlier.
 *   2. Span, "for H hours": the oldest began no more than 1.1 * A minutes after the window opened, so timing begun 40
 *      minutes ago can't pass on a good average alone.
 *   3. No hole: no start-to-start gap in the window is over 2.5 * 1.1 * A minutes (and never over half of H; the 2 hour
 *      cap is a defensive guard that never binds today, since the window is at most 4 hours and half of it is 2). This
 *      only ever rejects: a quiet 30 minutes inside a good average doesn't pass.
 *   3b. On a rule of more than one hour, the newest hour must also pass on its own (the same rule for 1 hour), so a fast
 *      first hour can't carry a slow newest one.
 *   4. Length: of those with an end, at least 3 in 4 lasted D minutes less 10 seconds, and at least half of the
 *      window's contractions have an end at all (a forgotten Stop is a forgotten tap, not a short contraction, but a
 *      window of nothing but those proves nothing).
 *
 * All of this is judged on ONE person's own timing at a time (`byAuthor`: a row's `created_by`, or this phone's person for one
 * still queued), and the rule is met when any one person's timing meets it. Rows of one person's one contraction count once
 * (within a minute of its start, or running any time into it, if the row ran 3 minutes or less); two people's rows are never
 * merged or guessed at, so two phones can't make the alert earlier than one person alone would. If two people take turns
 * timing, the alert waits until one of them has an hour of their own: late, never early. One still being timed isn't
 * counted, and one with no end counts for spacing but not length. Not met when the anchor began over 2 hours ago (that
 * session is over). It is worked out from the saved contractions, the rule and whose phone this is, so it can be late but not early.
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
  // Plain: no gap is ever counted as more than one interval, so this can never make the alert early.
  if ((at - oldest) / gaps.length > apart) return null;
  // The newest hour of a longer rule has to hold on its own.
  if (rule.hours > 1 && !windowMet(list, from, { ...rule, hours: 1 })) return null;
  const lengths = window.flatMap((row) => { const seconds = lasted(row); return seconds === undefined ? [] : [seconds]; }),
    long = lengths.filter((seconds) => seconds >= rule.long_min * 60 - lengthSlackSeconds);
  if (lengths.length * 2 < window.length || long.length * 4 < lengths.length * 3) return null;
  return { at: session[0].occurred_at, anchorId: session[0].id, session };
}
/**
 * Whether the rule is met now, and the anchor it was met at. `rows` newest first. It's met when any one person's own timing meets
 * it (`byAuthor`; a row still queued here is `owner`'s), and the match is the newest such person's: so two phones can never make
 * it earlier than one person alone would be.
 */
export function ruleMet(rows: readonly BabyRecord[], rule: LaborRule, now = new Date(), owner?: string | null) {
  let best: { at: string; anchorId: string; chainStart: number } | null = null;
  for (const list of byAuthor(rows, now, owner)) {
    const from = list.findIndex((row) => row.data.end_at);
    if (from < 0 || now.getTime() - time(list[from]) > sessionGap) continue;
    const found = windowMet(list, from, rule);
    if (found && (!best || new Date(found.at).getTime() > new Date(best.at).getTime())) best = { at: found.at, anchorId: found.anchorId, chainStart: time(found.session[found.session.length - 1]) };
  }
  return best;
}

/**
 * What this phone remembers of the alert, by child: the rule that actually matched, and the contraction it matched at.
 * `retracted` is a tombstone: the contraction it matched at was undone or deleted, so it's withdrawn, and a later match is a new alert.
 */
export interface LaborAlert {
  at: string; anchorId: string; rule: LaborRule; dismissed?: boolean; retracted?: boolean;
  /** The moment its Lock Screen notice was named for (the `at` it was raised at). A move changes `at` and keeps this, so the right notice is the one cleared. */
  notice?: string;
}
/** Which alert it is, for telling one from another: the notice it was raised with. */
export const alertId = (alert: Pick<LaborAlert, "at" | "notice">) => alert.notice ?? alert.at;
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
function nearMatch(rows: readonly BabyRecord[], held: LaborAlert, now: Date, owner?: string | null) {
  const floor = new Date(held.at).getTime() - sessionGap;
  let best: { at: string; anchorId: string; chainStart: number } | null = null;
  for (const list of byAuthor(rows, now, owner)) {
    for (let index = 0; index < list.length && time(list[index]) >= floor; index++) {
      if (!list[index].data.end_at) continue;
      const found = windowMet(list, index, held.rule);
      if (found) {
        if (!best || new Date(found.at).getTime() > new Date(best.at).getTime()) best = { at: found.at, anchorId: found.anchorId, chainStart: time(found.session[found.session.length - 1]) };
        break;
      }
    }
  }
  return best;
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
export function decideAlert(rows: readonly BabyRecord[], rule: LaborRule | null, now: Date, held: LaborAlert | undefined, owner?: string | null): LaborDecision {
  const met = rule ? ruleMet(rows, rule, now, owner) : null, live = held && !held.retracted ? held : undefined;
  if (!live) return met ? { kind: "raise", met } : null;
  if (!anchorGone(rows, live)) return met && !sameAlert(live, rule!, met) ? { kind: "raise", met } : null;
  if (met && !sameRule(live.rule, rule)) return { kind: "raise", met };
  const near = nearMatch(rows, live, now, owner);
  if (near && new Date(live.at).getTime() >= near.chainStart - sameContractionMs) return { kind: "move", met: near };
  return met ? { kind: "raise", met } : { kind: "retract" };
}
