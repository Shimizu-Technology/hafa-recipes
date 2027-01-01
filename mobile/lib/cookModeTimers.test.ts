import { describe, expect, it } from 'vitest';
import {
  findNewlyCompletedTimers,
  orderCookTimers,
  shouldAlertInApp,
  stepTimes,
  syncTimersToClock,
  timesOneSide,
  type CookTimer,
  type CookTimerMap,
} from './cookModeTimers';

const timers = (entries: [number, { remaining: number; endTime: number; isPaused?: boolean }][]): CookTimerMap =>
  new Map(entries.map(([step, t]) => [step, { total: 60, isPaused: false, ...t }]));

describe('syncTimersToClock', () => {
  it('returns the same map when nothing changed', () => {
    const prev = timers([[0, { remaining: 10, endTime: 10_000 }]]);
    expect(syncTimersToClock(prev, 0)).toBe(prev);
  });

  it('updates running timers without mutating the previous state and skips paused ones', () => {
    const prev = timers([
      [0, { remaining: 10, endTime: 10_000 }],
      [1, { remaining: 30, endTime: 5_000, isPaused: true }],
    ]);
    const next = syncTimersToClock(prev, 12_000);
    expect(next).not.toBe(prev);
    expect(next.get(0)?.remaining).toBe(0);
    expect(next.get(1)?.remaining).toBe(30);
    expect(prev.get(0)?.remaining).toBe(10);
  });
});

describe('findNewlyCompletedTimers', () => {
  it('reports each timer once, on the transition to zero', () => {
    const running = timers([[2, { remaining: 1, endTime: 1_000 }]]);
    const done = syncTimersToClock(running, 1_500);
    expect(findNewlyCompletedTimers(running, done)).toEqual([2]);
    // A later tick (or a duplicate updater invocation) does not re-report it.
    expect(findNewlyCompletedTimers(done, syncTimersToClock(done, 3_000))).toEqual([]);
  });

  it('ignores timers that were restarted rather than finished', () => {
    const prev = timers([[0, { remaining: 5, endTime: 5_000 }]]);
    const next = timers([[0, { remaining: 0, endTime: 9_000 }]]);
    expect(findNewlyCompletedTimers(prev, next)).toEqual([]);
  });
});

describe('shouldAlertInApp', () => {
  const scheduled = () => true;
  const unscheduled = () => false;

  it('alerts for timers that finish while the app is active', () => {
    expect(shouldAlertInApp([{ stepIndex: 0, endTime: 500 }], { leftAt: 1_000, returnedAt: 2_000 }, scheduled)).toBe(true);
    expect(shouldAlertInApp([{ stepIndex: 0, endTime: 500 }], { leftAt: null, returnedAt: null }, scheduled)).toBe(true);
  });

  it('does not double-alert when the scheduled notification already fired while away', () => {
    expect(shouldAlertInApp([{ stepIndex: 0, endTime: 1_500 }], { leftAt: 1_000, returnedAt: 2_000 }, scheduled)).toBe(false);
    expect(shouldAlertInApp([{ stepIndex: 0, endTime: 1_500 }], { leftAt: 1_000, returnedAt: null }, scheduled)).toBe(false);
  });

  it('still alerts on return when no notification was scheduled', () => {
    expect(shouldAlertInApp([{ stepIndex: 0, endTime: 1_500 }], { leftAt: 1_000, returnedAt: 2_000 }, unscheduled)).toBe(true);
  });
});

describe('timesOneSide', () => {
  it.each(['Sear for 2 minutes per side.', 'Grill until charred, about 6 minutes per side.', 'Cook 3-4 minutes on each side.', 'Fry 2 minutes 30 seconds a side.', 'Brown each side for about 5 min.'])(
    'is true when the only time is for a side: %s', (step) => expect(timesOneSide(step)).toBe(true));
  it.each(['Sear for 2 minutes per side, then rest for 5 minutes.', 'Season each side. Bake for 20 minutes.', 'Bake for 20 minutes.', 'Oil every side.', 'Bake for 15 minutes on a side rack.', 'Rest 5 minutes on a side plate.'])(
    'is false when the timer covers something else: %s', (step) => expect(timesOneSide(step)).toBe(false));
});

it('puts running timers first, then paused, then finished, so a finished one never hides a running one', () => {
  const timer = (name: string, remaining: number, endTime: number, isPaused = false) =>
    ({ recipeId: name, remaining, endTime, isPaused } as CookTimer);
  const all = [timer('done first', 0, 10), timer('done last', 0, 20), timer('paused', 5, 15, true), timer('long', 900, 900), timer('soon', 30, 30)];
  expect(orderCookTimers(all).map((t) => t.recipeId)).toEqual(['soon', 'long', 'paused', 'done last', 'done first']);
});

it('reads times on an engine without named groups, like the phone’s', () => {
  const matchAll = String.prototype.matchAll;
  String.prototype.matchAll = function (this: string, pattern: RegExp) {
    return [...matchAll.call(this, pattern)].map((match) => Object.assign(match, { groups: undefined }))[Symbol.iterator]() as ReturnType<typeof matchAll>;
  };
  try {
    expect(stepTimes('Chill for at least 4 hours or overnight.').map(({ display }) => display)).toEqual(['4 hours']);
    expect(stepTimes('Grill 45 minutes, baste, then half an hour more.').map(({ seconds }) => seconds)).toEqual([2700, 1800]);
  } finally { String.prototype.matchAll = matchAll; }
});
