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

const TIME = String.raw`\d+\s*(?:(?:-|–|to)\s*\d+\s*)?(?:hour|hr|minute|min|second|sec)s?\b`;
const ONE_TIME = `${TIME}(?:\\s+(?:and\\s+)?${TIME})?`;
const PER_SIDE = new RegExp(`${ONE_TIME}\\s+(?:(?:on|for)\\s+)?(?:per|each|a|every)\\s+side\\b(?!\\s+(?:rack|plate|burner|dish|table|bowl|pan|counter))|\\b(?:each|every)\\s+side,?\\s+(?:for\\s+)?(?:(?:about|around)\\s+)?${ONE_TIME}`, 'i');

/** Whether the step's one time is for each side: not "2 minutes per side, then rest 5 minutes", which adds up to more. */
export function timesOneSide(step: string): boolean {
  return PER_SIDE.test(step) && (step.match(new RegExp(ONE_TIME, 'gi')) ?? []).length === 1;
}

const FRACTIONS: Record<string, number> = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };
const AMOUNT = '\\d+(?:\\.\\d+)?(?:\\s*[¼½¾⅓⅔]|\\s+\\d/\\d)?|\\d/\\d|[¼½¾⅓⅔]';
// "5", "1 1/2" or "1½", with the far end of a range ("5 to 6", "12-15") left out, then the unit.
const STEP_TIME = `(?<![\\d/.])(${AMOUNT})(?:\\s*(?:-|–|—|to|or)\\s*(?:${AMOUNT}))?[\\s-]*(hour|hr|minute|min|second|sec)s?\\b`;
const UNITS = { hour: { seconds: 3600, word: 'hour' }, minute: { seconds: 60, word: 'min' }, second: { seconds: 1, word: 'sec' } };

function amountOf(text: string): number {
  return text.trim().split(/\s+|(?=[¼½¾⅓⅔])/).reduce((sum, part) => {
    const [top, bottom] = part.split('/');
    return sum + (FRACTIONS[part] ?? (bottom ? Number(top) / Number(bottom) : Number(part)));
  }, 0);
}

/**
 * Every time in a step, in order and once each. "1 hour and 15 minutes" is one time; "grill for 45 minutes, then wrap and
 * cook for 30 minutes more" is two, and never adds up to a 75-minute timer nobody asked for. A range starts at its low end.
 */
export function stepTimes(step: string): { seconds: number; display: string }[] {
  const found: { seconds: number; display: string; unit: number; end: number }[] = [];
  for (const match of step.matchAll(new RegExp(STEP_TIME, 'gi'))) {
    const name = match[2].toLowerCase(), unit = name.startsWith('h') ? UNITS.hour : name.startsWith('m') ? UNITS.minute : UNITS.second;
    const amount = amountOf(match[1]), seconds = Math.round(amount * unit.seconds);
    if (!Number.isFinite(seconds) || seconds <= 0) continue;
    const display = `${match[1].replace(/\s+/g, ' ')} ${unit.word}${unit === UNITS.hour && amount > 1 ? 's' : ''}`;
    const last = found[found.length - 1];
    if (last && unit.seconds < last.unit && /^\s*(?:,|and|&)?\s*$/i.test(step.slice(last.end, match.index))) {
      last.seconds += seconds; last.display += ` ${display}`; last.unit = unit.seconds; last.end = match.index + match[0].length;
    } else found.push({ seconds, display, unit: unit.seconds, end: match.index + match[0].length });
  }
  return found.filter((time, index) => found.findIndex(({ seconds }) => seconds === time.seconds) === index)
    .map(({ seconds, display }) => ({ seconds, display }));
}

export type CookTimerMap = Map<number, CookTimerState>;

/** A timer with the recipe and step it belongs to, so it can be shown and reopened from anywhere. */
export interface CookTimer extends CookTimerState {
  recipeId: string;
  recipeTitle: string;
  stepIndex: number;
  stepText: string;
  sound: TimerSoundOption;
  scaleFactor?: number;
  servings?: number;
}

/** Every timer in every recipe, keyed by `cookTimerKey`. */
export type CookTimers = Map<string, CookTimer>;
export const cookTimerKey = (recipeId: string, stepIndex: number) => `${recipeId}:${stepIndex}`;

export function timersForRecipe(timers: CookTimers, recipeId: string | undefined): Map<number, CookTimer> {
  return new Map([...timers.values()].filter(timer => timer.recipeId === recipeId).map(timer => [timer.stepIndex, timer]));
}

/** What to call a timer away from its own step. The step comes first, so a long title can be cut short. */
export const cookTimerPlace = (timer: CookTimer, currentRecipeId?: string) =>
  `Step ${timer.stepIndex + 1}${timer.recipeId === currentRecipeId ? '' : `, ${timer.recipeTitle}`}`;

/** Counting first, soonest to end; then paused; then finished, latest first. A finished one never pushes a running one out of sight. */
export function orderCookTimers(timers: Iterable<CookTimer>): CookTimer[] {
  const rank = (timer: CookTimer) => (timer.remaining === 0 ? 2 : timer.isPaused ? 1 : 0);
  return [...timers].sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? b.endTime - a.endTime : a.remaining - b.remaining));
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
