/**
 * Pure cook-mode timer helpers.
 *
 * State updaters must stay free of side effects (React may invoke them more
 * than once), so countdown math lives here and the screen fires haptics,
 * vibration, and audio from an effect after the new state is committed.
 */

import type { TimerSoundOption } from '@/hooks/useTimerSound';

export interface CookTimerState {
  remaining: number;
  total: number;
  isPaused: boolean;
  endTime: number; // Unix timestamp (ms) when the timer will complete
}

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, eighteen: 18, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90 };
const FRACTIONS: Record<string, number> = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };
const TENS = '(?:twenty|thirty|forty|fifty)[\\s-](?:one|two|three|four|five|six|seven|eight|nine)';
const FRACTION = '[½¼¾⅓⅔]|[123]/[234](?!\\d)';
// "5", "1.5", "1½", "1 1/2", "1-1/2", "2 and a half", "½", "ten", "forty-five".
const AMOUNT = `(?:(?:\\d+(?:\\.\\d+)?|${TENS}|${Object.keys(WORDS).join('|')})(?:\\s+and\\s+(?:a\\s+half|${FRACTION})|\\s*[½¼¾⅓⅔]|(?:\\s+|-)[123]/[234](?!\\d))?|${FRACTION})`;
const UNIT = '(hours?|hrs?|h|minutes?|mins?|seconds?|secs?)(?![a-z\\d])';
const BETWEEN = '\\s*(?:-|–|—|\\bto\\b|\\bor\\b)\\s*';
const MORE = '(?:\\s+(?:more|additional|extra|full))?';
/** One amount or range with its unit, or a time said in words. Nothing right after a number, slash, dot or comma ("1,5 hours") is trusted. */
// By position, not by name: the phone's engine gives a pattern built like this no named groups, which crashed Cook Mode while every test passed.
const STEP_TIME = new RegExp([
  `(?<![\\d/.,½¼¾⅓⅔a-z])(${AMOUNT})(?:${BETWEEN}(${AMOUNT}))?${MORE}[\\s-]*(${UNIT})(\\s+and\\s+a\\s+half\\b)?`,
  `\\b(half|(?:a\\s+)?quarter|three[\\s-]quarters)[\\s-]+(?:of\\s+)?(?:an?\\s+)?(hour|minute)\\b`,
  // "an hour", not "once an hour" or "an hour or two".
  `(?<!\\b(?:once|twice|times|degrees)\\s)\\ban?\\s+(hour|minute)\\b(\\s+and\\s+a\\s+half\\b)?(?!\\s+or\\s+(?:two|three|more)\\b)`,
].join('|'), 'gi');

function amountOf(text: string): number {
  const clean = text.toLowerCase().trim();
  if (new RegExp(`^${TENS}$`).test(clean)) return clean.split(/[\s-]/).reduce((sum, word) => sum + WORDS[word], 0);
  return clean.replace(/\s+and\s+a\s+half/, ' ½').replace(/\s+and\s+/, ' ').split(/[\s-]+|(?=[½¼¾⅓⅔])/).reduce((sum, part) => {
    const [top, bottom] = part.split('/');
    return sum + (WORDS[part] ?? FRACTIONS[part] ?? (bottom ? Number(top) / Number(bottom) : Number(part)));
  }, 0);
}

/** "15 min", "1½ hours", "1 hour 15 min", "30 sec": how a length reads on a button. */
export function timeWords(seconds: number): string {
  const hours = Math.floor(seconds / 3600), minutes = Math.floor((seconds % 3600) / 60), rest = seconds % 60;
  if (hours && minutes === 30 && !rest) return `${hours}½ hours`;
  return [hours && `${hours} ${hours === 1 ? 'hour' : 'hours'}`, minutes && `${minutes} min`, rest && `${rest} sec`].filter(Boolean).join(' ');
}

type Found = { seconds: number; most?: number; unit: number; start: number; end: number; joined?: boolean };
/** "1h 30m" spelled out: an "m" means minutes only right after hours. */
const spelled = (step: string) => step.replace(/(\d)\s?h\s?(\d{1,2})\s?m\b/gi, '$1 h $2 min');
function findTimes(text: string): Found[] {
  const step = spelled(text);
  const found: Found[] = [];
  let doubted = -1;
  for (const match of step.matchAll(STEP_TIME)) {
    const [, low, high, name, , half, part, partUnit, oneUnit, oneHalf] = match as (string | undefined)[];
    const unit = { h: 3600, m: 60, s: 1 }[(name ?? partUnit ?? oneUnit)![0].toLowerCase() as 'h' | 'm' | 's'], start = match.index, end = start + match[0].length;
    let least = part ? (/^half/i.test(part) ? 0.5 : /^three/i.test(part) ? 0.75 : 0.25) : oneUnit ? 1 : amountOf(low!);
    let most = high ? amountOf(high) : undefined;
    if (half) { if (most) most += 0.5; else least += 0.5; }
    if (oneHalf) least += 0.5;
    // "one second" is an order as often as a time, "2/3 minutes" may be two to three, and a range that runs down isn't one.
    const unsure = !(least > 0) || (unit === 1 && /^one$/i.test(low ?? '')) || (most !== undefined && !(most > least))
      || (/^(?:2\/3|3\/4)$/.test(low ?? '') && /s$/i.test(name ?? '') && most === undefined);
    const last = found[found.length - 1], between = last && step.slice(last.end, start);
    const range = between !== undefined && /^\s*(?:-|–|—|to|or)\s*$/i.test(between);
    const more = between !== undefined && /^\s*(?:,|and|&)?\s*$/i.test(between) && unit < last.unit;
    // A time joined to one that couldn't be read would be only part of it.
    if (unsure || (doubted >= 0 && /^\s*(?:,|and|&|-|–|—|to|or)?\s*$/i.test(step.slice(doubted, start)))) { doubted = end; if (range || more) found.pop(); continue; }
    const seconds = Math.round(least * unit), upTo = most === undefined ? undefined : Math.round(most * unit);
    if (range && seconds >= last.seconds && last.most === undefined) Object.assign(last, { most: seconds, unit, end, joined: true });
    else if (more && last.most === undefined) Object.assign(last, { most: upTo === undefined ? undefined : last.seconds + upTo, seconds: last.seconds + seconds, unit, end, joined: true });
    // "1 hour to 1 hour 30 minutes": the end of the range has the rest.
    else if (more && last.most !== undefined) Object.assign(last, { most: last.most + seconds, unit, end });
    else found.push({ seconds, most: upTo, unit, start, end });
  }
  // "1 hour 30" leaves its minutes unsaid, and an hour alone would be short.
  return found.filter(({ end, unit }) => !(unit === 3600 && /^\s+(?:and\s+)?\d{1,2}\s*(?:[.,;)]|$)/.test(step.slice(end))));
}

/**
 * Every time in a step, in order and once each. "1 hour and 15 minutes" is one time; "grill for 45 minutes, then wrap and
 * cook for 30 minutes more" is two, and never adds up to a 75-minute timer nobody asked for. A range starts at its low end
 * and shows both. A time that can't be read for sure gives none: a wrong timer is worse than no timer.
 */
export function stepTimes(step: string): { seconds: number; display: string }[] {
  return findTimes(step).filter((time, index, all) => all.findIndex(({ seconds }) => seconds === time.seconds) === index).map(({ seconds, most, unit: written, joined }) => {
    // As the step says it: "90 minutes" stays 90 min.
    const words = (value: number) => written === 60 && !joined && value % 60 === 0 && value <= 7200 ? `${value / 60} min` : timeWords(value);
    const low = words(seconds), high = most === undefined || most <= seconds ? '' : words(most);
    const [, number, unit] = low.match(/^(\S+) (\D+)$/) ?? [], [, top, topUnit] = high.match(/^(\S+) (\D+)$/) ?? [];
    return { seconds, display: !high ? low : unit && topUnit && unit[0] === topUnit[0] ? `${number}–${top} ${topUnit}` : `${low} to ${high}` };
  });
}

const PER_SIDE = /^\s*(?:(?:on|for)\s+)?(?:per|each|a|every)\s+side\b(?!\s+(?:rack|plate|burner|dish|table|bowl|pan|counter))/i;
const EACH_SIDE = /\b(?:each|every)\s+side,?\s+(?:for\s+)?(?:(?:about|around)\s+)?$/i;
/** Whether the step's one time is for each side: not "2 minutes per side, then rest 5 minutes", which adds up to more. */
export function timesOneSide(step: string): boolean {
  const found = findTimes(step), words = spelled(step);
  return found.length === 1 && (PER_SIDE.test(words.slice(found[0].end)) || EACH_SIDE.test(words.slice(0, found[0].start)));
}

export type CookTimerMap = Map<number, CookTimerState>;

/** A timer with the recipe and step it belongs to, so it can be shown and reopened from anywhere. */
export interface CookTimer extends CookTimerState {
  recipeId: string;
  recipeTitle: string;
  /** The step, plus 1000 for each earlier time in it (see `timerSlot`). One number, so alerts and saved timers keep their shape. */
  stepIndex: number;
  stepText: string;
  sound: TimerSoundOption;
  scaleFactor?: number;
  servings?: number;
  /** Cooking a planned meal, at the servings it was planned for. */
  planned?: boolean;
}

const PER_STEP = 1000;
/** "Grill for 45 minutes, baste, then 30 more" has two timers, and each rings on its own. The first is the step's own number. */
export const timerSlot = (step: number, slot: number) => step + slot * PER_STEP;
/** The step a timer belongs to, whichever of its times it is. */
export const timerStep = (stepIndex: number) => stepIndex % PER_STEP;

/** Every timer in every recipe, keyed by `cookTimerKey`. */
export type CookTimers = Map<string, CookTimer>;
export const cookTimerKey = (recipeId: string, stepIndex: number) => `${recipeId}:${stepIndex}`;

export function timersForRecipe(timers: CookTimers, recipeId: string | undefined): Map<number, CookTimer> {
  return new Map([...timers.values()].filter(timer => timer.recipeId === recipeId).map(timer => [timer.stepIndex, timer]));
}

/** What to call a timer away from its own step. The step comes first, so a long title can be cut short. */
export const cookTimerPlace = (timer: CookTimer, currentRecipeId?: string) =>
  `Step ${timerStep(timer.stepIndex) + 1}${timer.recipeId === currentRecipeId ? '' : `, ${timer.recipeTitle}`}`;

/** Counting first, soonest to end; then paused; then finished, latest first. A finished one never pushes a running one out of sight. */
export function orderCookTimers(timers: Iterable<CookTimer>, finishedFirst = false): CookTimer[] {
  const rank = (timer: CookTimer) => (timer.remaining === 0 ? finishedFirst ? -1 : 2 : timer.isPaused ? 1 : 0);
  return [...timers].sort((a, b) => rank(a) - rank(b) || (a.remaining === 0 ? b.endTime - a.endTime : a.remaining - b.remaining));
}

const HOUR = 60 * 60 * 1000;
/** A finished timer still matters for a while after the app reopens; yesterday's does not. */
const KEEP_FINISHED_MS = HOUR;
const KEEP_PAUSED_MS = 12 * HOUR;
const isStale = (timer: CookTimerState, now: number) => now - timer.endTime > (timer.isPaused ? KEEP_PAUSED_MS : KEEP_FINISHED_MS);

/** Forget timers that stopped mattering while the app was away. Returns `prev` when nothing did. */
export function dropStaleTimers(prev: CookTimers, now: number): CookTimers {
  const next = new Map([...prev].filter(([, timer]) => !isStale(timer, now)));
  return next.size === prev.size ? prev : next;
}

/** Saved form. A running timer is its end time alone, so the text changes on start, pause and stop, not every tick. */
export function serializeCookTimers(timers: CookTimers): string {
  return JSON.stringify([...timers.values()].map(({ remaining, ...timer }) => timer.isPaused ? { ...timer, remaining } : timer));
}

/** Rebuild saved timers against the clock: time kept passing while the app was closed. */
export function restoreCookTimers(saved: string | null, now: number): CookTimers {
  const timers: CookTimers = new Map();
  if (!saved) return timers;
  let rows: unknown;
  try { rows = JSON.parse(saved); } catch { return timers; }
  if (!Array.isArray(rows)) return timers;
  for (const row of rows as CookTimer[]) {
    if (!row || typeof row.recipeId !== 'string' || !Number.isInteger(row.stepIndex) || !Number.isFinite(row.endTime) || !(row.total > 0)) continue;
    if (row.isPaused && !(row.remaining > 0)) continue;
    if (isStale(row, now)) continue;
    const remaining = row.isPaused ? row.remaining : Math.max(0, Math.floor((row.endTime - now) / 1000));
    timers.set(cookTimerKey(row.recipeId, row.stepIndex), { ...row, remaining });
  }
  return timers;
}

/** Recompute remaining seconds for running timers. Returns `prev` when nothing changed. */
export function syncTimersToClock<K, T extends CookTimerState>(prev: Map<K, T>, now: number): Map<K, T> {
  let next: Map<K, T> | null = null;
  prev.forEach((timer, stepIndex) => {
    if (timer.isPaused || timer.remaining <= 0) return;
    const remaining = Math.max(0, Math.floor((timer.endTime - now) / 1000));
    if (remaining === timer.remaining) return;
    if (!next) next = new Map(prev);
    next.set(stepIndex, { ...timer, remaining });
  });
  return next ?? prev;
}

/** Keys whose timer moved from running to finished between two committed states. */
export function findNewlyCompletedTimers<K>(prev: Map<K, CookTimerState>, next: Map<K, CookTimerState>): K[] {
  const completed: K[] = [];
  next.forEach((timer, stepIndex) => {
    if (timer.remaining !== 0) return;
    const before = prev.get(stepIndex);
    if (before && before.remaining > 0 && before.endTime === timer.endTime) {
      completed.push(stepIndex);
    }
  });
  return completed;
}

export interface AwayWindow {
  /** When the app last left the active state, or null if it has not. */
  leftAt: number | null;
  /** When the app last returned to the active state (null while still away). */
  returnedAt: number | null;
}

/**
 * Decide whether finished timers need an in-app alert.
 *
 * A timer that finished while the app was away already alerted the cook via
 * its scheduled local notification, so replaying sound and vibration on
 * return would double-alert. If no notification was scheduled (for example,
 * notification permission was denied) the in-app alert is the only signal.
 */
export function shouldAlertInApp<T extends { stepIndex: number; endTime: number }>(
  completed: T[],
  away: AwayWindow,
  hasScheduledNotification: (stepIndex: number, timer: T) => boolean,
): boolean {
  return completed.some((timer) => {
    const { stepIndex, endTime } = timer;
    if (!hasScheduledNotification(stepIndex, timer)) return true;
    const finishedWhileAway = away.leftAt !== null
      && endTime >= away.leftAt
      && (away.returnedAt === null || endTime <= away.returnedAt);
    return !finishedWhileAway;
  });
}
