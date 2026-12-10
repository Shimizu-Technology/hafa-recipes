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
/** The banner's headline once contractions have stopped (`matchPast`): the same match, said as past, with no "last hour" that reads as now. */
export function matchedHeadline(rule: LaborRule, voice: Voice = "mine") {
  const name = ruleName(rule);
  return voice === "mine" ? `Your contractions matched your ${name} plan.`
    : voice === "neutral" ? `The contractions matched the ${name} plan.`
    : `${voice.name}’s contractions matched her ${name} plan.`;
}
/**
 * Whether the banner speaks of the match as past: nothing is timing, and no contraction has started for as long as would
 * break the rule's run (`longestGap`, the same gap `windowMet` allows). Words only; whether the alert shows is `decideAlert`'s.
 */
export function matchPast(rule: LaborRule, newestStart: string | undefined, timing: boolean, now = new Date()) {
  if (timing) return false;
  const since = newestStart ? now.getTime() - new Date(newestStart).getTime() : NaN;
  return !Number.isFinite(since) || since > longestGap(rule);
}
export const matchAction = (voice: Voice = "mine") => voice === "mine" ? "Call your provider or head in, as planned."
  : voice === "neutral" ? "Call the provider or head in, as planned." : "Call her provider or head in, as planned.";
export const matchWords = (rule: LaborRule, voice: Voice = "mine") => `${matchHeadline(rule, voice)} ${matchAction(voice)}`;
/** What a phone's Lock Screen shows: no numbers and no name, and on her partner's phone not "your". */
export const matchLockScreen = (voice: Voice = "mine") => voice === "mine" ? "Your contractions match your plan. Open Håfa Baby." : "Contractions match the plan. Open Håfa Baby.";

/** Over by this much on spacing, and short by this much on length, still counts as "about". */
export const spacingTolerancePercent = 10;
export const lengthSlackSeconds = 10;
/** One person's duplicate saves of one contraction (a tap saved twice, a Start repeated) start this close. Starts this close are one contraction. Two people's rows are never merged, whatever their starts. */
export const sameContractionMs = 60_000;
/** What the device cache keeps of contractions: every one in the last 48 hours, up to this many (`persistedCache`). */
export const cachedContractionLimit = 500;
export const cachedContractionHours = 48;
/**
 * A gap over this many times the allowed spacing breaks the hour, and never one over half the hour (nor over 2 hours).
 * A rejection only: it forgives nothing.
 */
export const gapFactor = 2.5;
/** The longest gap a run of the rule allows, by those three limits: `gapFactor` times its spacing (with its tolerance), 2 hours, and half its window. */
export function longestGap(rule: LaborRule) {
  const apart = (rule.apart_min * 60_000 * (100 + spacingTolerancePercent)) / 100;
  return Math.min(gapFactor * apart, sessionGap, (rule.hours * 60 * 60_000) / 2);
}

const time = (row: BabyRecord) => new Date(row.occurred_at).getTime();
/** Which of two saves of one contraction to keep: the one with an end, then the longer one. */
const better = (a: BabyRecord, b: BabyRecord) => {
  const x = lasted(a), y = lasted(b);
  return x === undefined ? y !== undefined : y !== undefined && y > x;
};
/** The longest a real contraction is (`ruleLimits.long_min`'s top): a row longer than this is a Stop forgotten, or a wrong end, not a contraction to merge others into. */
export const longestContractionMs = 3 * 60_000;
/** One save of a contraction, for measuring: where it began, and where it ended (none: it never was stopped). */
interface Save { start: number; end?: number }
/**
 * One person's saves of one contraction, kept as one cluster. `row` is the better save, kept WHOLE and unchanged (the stopped,
 * or longer, one): it is for identity, the alert's timestamp and its id, and nothing else. Every check measures the cluster
 * on its own worst side instead (`windowMet`), so that which save is kept can never help a check pass: `earliest` and `latest`
 * are the first and last start of any save in it, and `saves` is all of them.
 */
export interface Cluster { row: BabyRecord; earliest: number; latest: number; saves: Save[] }
const start = (cluster: Cluster) => time(cluster.row);
/**
 * Rows of one person's one contraction count once (merging only lowers the count, which can only make the alert later). A row
 * joins the cluster before it when it is a duplicate of the cluster's OLDEST save so far, whichever of them is kept (so a
 * run of re-taps around a contraction is always one cluster, however the better save moves):
 *  - it started within a minute of it; or
 *  - it ran into it: it ended after that start, and ran 3 minutes or less (one left running, or stopped hours late,
 *    never swallows real contractions); and such a save also joins every cluster before it that it ran into the oldest save of, so a middle
 *    re-tap that began a cluster of its own can't split one contraction in two.
 * A cluster can be a chain of saves, so it can hold two contractions that are provably distinct (each save only a duplicate of
 * its neighbour): it is then counted as the most it could be wherever that would make the alert earlier (`distinct`).
 * Newest first in, newest first out. This is for ONE person's rows (`byAuthor`): two people's rows are never merged.
 */
export function clusterRows(newestFirst: readonly BabyRecord[]): Cluster[] {
  const clusters: Cluster[] = [];
  for (const row of newestFirst) {
    const cluster = clusters[clusters.length - 1], begun = time(row), end = row.data.end_at ? new Date(row.data.end_at).getTime() : NaN, save: Save = { start: begun, end: Number.isFinite(end) ? end : undefined };
    if (cluster && (cluster.earliest - begun <= sameContractionMs || (save.end !== undefined && save.end - begun <= longestContractionMs && save.end > cluster.earliest))) {
      cluster.earliest = Math.min(cluster.earliest, begun);
      cluster.saves.push(save);
      if (better(cluster.row, row)) cluster.row = row;
    } else clusters.push({ row, earliest: begun, latest: begun, saves: [save] });
    // A save that ran into the oldest save of the cluster BEFORE the last one (a middle re-tap having started a cluster of its own) joins it to that one, so one
    // contraction saved three ways is never two. Merging only lowers the count and widens a cluster's [earliest, latest].
    if (save.end !== undefined && save.end - begun <= longestContractionMs) {
      while (clusters.length > 1 && clusters[clusters.length - 2].earliest < save.end) {
        const last = clusters.pop()!, before = clusters[clusters.length - 1];
        before.earliest = Math.min(before.earliest, last.earliest);
        before.saves.push(...last.saves);
        if (better(before.row, last.row)) before.row = last.row;
      }
    }
  }
  return clusters;
}
/** How long a save lasted, in seconds: nothing for one never stopped. */
const seconds = (save: Save) => save.end === undefined ? undefined : Math.max(0, (save.end - save.start) / 1000);
/**
 * The most of these saves that are provably different contractions: none within a minute of the next, and none running into the next
 * (the two ways one save is a duplicate of another). Picked newest first, which gives the most there can be.
 */
function distinct(saves: readonly Save[]) {
  let count = 0, oldest = Infinity;
  for (const save of [...saves].sort((a, b) => b.start - a.start)) {
    if (oldest - save.start > sameContractionMs && !(save.end !== undefined && save.end - save.start <= longestContractionMs && save.end > oldest)) { count++; oldest = save.start; }
  }
  return count;
}
/** The kept save of each cluster: one person's contractions, one each. */
export const oneEach = (newestFirst: readonly BabyRecord[]) => clusterRows(newestFirst).map((cluster) => cluster.row);
/** Whose timing a row is: its author, or, for one still queued on this phone, this phone's person. One whose author is gone (`null`: every deleted account shares this one group) is nobody's current person, and never this phone's. */
const authorOf = (row: BabyRecord, owner?: string | null) => row.created_by === undefined ? owner ?? "" : row.created_by ?? "\0former";
/**
 * Each person's own stopped contractions as clusters, newest first (`rows` newest first). The rule is judged on each person's alone:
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
  return [...groups].map(([who, group]) => ({ who, list: clusterRows(group) }));
}
/** From `from` back through the clusters with no break over 2 hours: one timing session, newest first. */
function chain(list: readonly Cluster[], from: number) {
  let end = from;
  while (end + 1 < list.length && start(list[end]) - start(list[end + 1]) <= sessionGap) end++;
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
 * (a save within a minute of the cluster's oldest save so far, or running into it, if the row ran 3 minutes or less); and where a cluster's
 * saves differ, each check takes its own worst case over all of them (below), so that which one was kept can never help a check pass.
 * Two people's rows are never merged or guessed at, so two phones can't make the alert earlier than one person alone would. If two people take turns
 * timing, the alert waits until one of them has an hour of their own: late, never early. One still being timed isn't
 * counted, and one with no end counts for spacing but not length. Not met when the anchor began over 2 hours ago (that
 * session is over). It is worked out from the saved contractions, the rule and whose phone this is, so it can be late but not early.
 */
function windowMet(list: readonly Cluster[], from: number, rule: LaborRule, now?: number): { at: string; anchorId: string; session: Cluster[] } | null {
  const session = chain(list, from), head = session[0], hour = 60 * 60_000,
    apart = (rule.apart_min * 60_000 * (100 + spacingTolerancePercent)) / 100;
  // THE CONSERVATIVE PRINCIPLE: a cluster is several saves of one contraction, and which one was really the contraction isn't known, so each
  // check takes its own worst case over ALL of a cluster's saves, and the kept row never helps any check pass. The window can open as early as
  // the anchor's earliest save (`widest`) or as late as its latest (`narrowest`): a cluster with any save in the widest window may be in it (`wide`),
  // and only one wholly inside the narrowest is surely in it (`narrow`).
  const widest = head.earliest - rule.hours * hour, narrowest = head.latest - rule.hours * hour, within = (from: number, ok: (cluster: Cluster) => boolean) => { let end = from; while (end < session.length && ok(session[end])) end++; return session.slice(0, end); },
    wide = within(0, (cluster) => cluster.latest >= widest), narrow = within(0, (cluster) => cluster.earliest >= narrowest && cluster.latest >= widest);
  if (narrow.length < 2) return null;
  // A save of the newest contraction that was never stopped may be the real one: then the newest stopped one is the one before it, and the hour anchored there has to pass too (its session as well).
  if (head.saves.some((save) => save.end === undefined)) {
    const next = list.findIndex((cluster, index) => index > from && cluster.row.data.end_at);
    if (next < 0 || (now !== undefined && now - list[next].earliest > sessionGap) || !windowMet(list, next, rule, now)) return null;
  }
  // Span: the oldest sure one began no more than 1.1 * A after the widest window opened, where its LAST save is the one measured.
  if (narrow[narrow.length - 1].latest - widest > apart) return null;
  // No hole, anywhere in the widest window: from the older cluster's earliest start to the newer one's latest.
  const longest = longestGap(rule);
  if (wide.slice(1).some((cluster, index) => wide[index].latest - cluster.earliest > longest)) return null;
  // Plain average: no gap is ever counted as more than one interval. From the anchor's latest start back to the oldest's earliest, for the sure ones
  // and for each cluster that may be in as well, so none of them can pull the average over.
  for (let oldest = narrow.length - 1; oldest < wide.length; oldest++) if ((head.latest - wide[oldest].earliest) / oldest > apart) return null;
  // The newest hour of a longer rule has to hold on its own.
  if (rule.hours > 1 && !windowMet(list, from, { ...rule, hours: 1 })) return null;
  // Length, "about D minutes long". Each cluster's worst case: it is as long as its shortest ended save, and holds as many short contractions as it
  // has provably different short saves (a repeated Start can chain two real ones into one cluster). It counts as long only if it is surely in the
  // window and has no save left running (that save could be the contraction). One that may be in the window counts if it has a short save, and is left out if not.
  const bar = rule.long_min * 60 - lengthSlackSeconds, sure = new Set(narrow);
  let counted = 0, ended = 0, lengths = 0, long = 0;
  for (const cluster of wide) {
    const shorts = distinct(cluster.saves.filter((save) => save.start >= widest && (seconds(save) ?? Infinity) < bar)), open = cluster.saves.some((save) => save.end === undefined);
    lengths += shorts;
    if (!shorts && sure.has(cluster) && !open) { lengths++; long++; }
    // At least half of the window's contractions have an end at all.
    if (open) counted += distinct(cluster.saves);
    else if (sure.has(cluster)) { counted++; ended++; }
  }
  if (ended * 2 < counted || long * 4 < lengths * 3) return null;
  return { at: head.row.occurred_at, anchorId: head.row.id, session };
}
/**
 * Whether the rule is met now, and the anchor it was met at. `rows` newest first. It's met when any one person's own timing meets
 * it (`byAuthor`; a row still queued here is `owner`'s), and the match is the newest such person's: so two phones can never make
 * it earlier than one person alone would be.
 */
export function ruleMet(rows: readonly BabyRecord[], rule: LaborRule, now = new Date(), owner?: string | null) {
  let best: Found | null = null;
  for (const { who, list } of byAuthor(rows, now, owner)) {
    const from = list.findIndex((cluster) => cluster.row.data.end_at);
    if (from < 0 || now.getTime() - list[from].earliest > sessionGap) continue;
    const found = windowMet(list, from, rule, now.getTime());
    if (found && (!best || new Date(found.at).getTime() > new Date(best.at).getTime())) best = { at: found.at, anchorId: found.anchorId, author: who, chainStart: found.session[found.session.length - 1].earliest };
  }
  return best && { ...best, chainStart: Math.min(best.chainStart, sessionStart(rows, new Date(best.at).getTime(), now)) };
}
/** A match: where it was met, by whom, and where its session began. */
type Found = { at: string; anchorId: string; author: string; chainStart: number };
/**
 * Where the session holding `at` began, over EVERYONE's stopped rows: a hand-over between two people is one session (one person
 * takes over from the other with no break), and only a gap of over 2 hours in all of them starts another. A person's own chain
 * can begin later than the labor does, so the match's `chainStart` is never later than this.
 */
function sessionStart(rows: readonly BabyRecord[], at: number, now: Date) {
  let start = at;
  for (const t of rows.filter((row) => !isContractionTiming(row, now)).map(time).filter((t) => t <= at).sort((a, b) => b - a)) {
    if (start - t > sessionGap) break;
    start = Math.min(start, t);
  }
  return start;
}

/**
 * What this phone remembers of the alert, by child: the rule that actually matched, and the contraction it matched at.
 * `retracted` is a tombstone: the contraction it matched at was undone or deleted, so it's withdrawn, and a later match is a new alert.
 */
export interface LaborAlert {
  at: string; anchorId: string; rule: LaborRule; dismissed?: boolean; retracted?: boolean;
  /** Whose timing it matched on (`byAuthor`). Its contraction is only "the same" for another row by this person. */
  author?: string;
  /** The moment its Lock Screen notice was named for (the `at` it was raised at). A move changes `at` and keeps this, so the right notice is the one cleared. */
  notice?: string;
}
/** Which alert it is, for telling one from another: the notice it was raised with. */
export const alertId = (alert: Pick<LaborAlert, "at" | "notice">) => alert.notice ?? alert.at;
/** What its Lock Screen notice is named for: the alert and its rule, so clearing one alert's can never cancel a replacement raised for another rule at the same moment. */
export const alertNotice = (alert: Pick<LaborAlert, "at" | "notice" | "rule">) => `${alertId(alert)}:${ruleName(alert.rule)}`;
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
 * Whether the contraction the alert matched at is provably gone: deleted, or undone and reopened. A stopped save of it by the same
 * person within a minute still stands for it (their own duplicate); another person's row, however close, does not, and an alert
 * with no author recorded accepts any. The row with its own id always counts. Judged on the row alone, never on a list that may be short.
 */
export const anchorGone = (rows: readonly BabyRecord[], held: LaborAlert, owner?: string | null) => {
  const at = new Date(held.at).getTime();
  // Older than every contraction this phone has, in a list that's as long as the cache keeps: it may only have been cut short, so it's not proven gone.
  if (rows.length >= cachedContractionLimit && at < Math.min(...rows.map(time)) - sameContractionMs) return false;
  return !rows.some((row) => row.data.end_at && (row.id === held.anchorId || (Math.abs(time(row) - at) <= sameContractionMs && (held.author === undefined || authorOf(row, owner) === held.author))));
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
  let best: Found | null = null;
  for (const { who, list } of byAuthor(rows, now, owner)) {
    for (let index = 0; index < list.length && start(list[index]) >= floor; index++) {
      if (!list[index].row.data.end_at) continue;
      const found = windowMet(list, index, held.rule, now.getTime());
      if (found) {
        if (!best || new Date(found.at).getTime() > new Date(best.at).getTime()) best = { at: found.at, anchorId: found.anchorId, author: who, chainStart: found.session[found.session.length - 1].earliest };
        break;
      }
    }
  }
  return best && { ...best, chainStart: Math.min(best.chainStart, sessionStart(rows, new Date(best.at).getTime(), now)) };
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
  if (!anchorGone(rows, live, owner)) return met && !sameAlert(live, rule!, met) ? { kind: "raise", met } : null;
  if (met && !sameRule(live.rule, rule)) return { kind: "raise", met };
  const near = nearMatch(rows, live, now, owner);
  if (near && new Date(live.at).getTime() >= near.chainStart - sameContractionMs) return { kind: "move", met: near };
  return met ? { kind: "raise", met } : { kind: "retract" };
}
