import { describe, expect, it } from 'vitest';
import {
  findNewlyCompletedTimers,
  orderCookTimers,
  restoreCookTimers,
  shouldAlertInApp,
  stepTimes,
  syncTimersToClock,
  timerSlot,
  timerStep,
  timesOneSide,
  timeWords,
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
  it.each(['Sear for 2 minutes per side.', 'Grill until charred, about 6 minutes per side.', 'Cook 3-4 minutes on each side.', 'Fry 2 minutes 30 seconds a side.', 'Brown each side for about 5 min.', 'Sear 3 min/side.'])(
    'is true when the only time is for a side: %s', (step) => expect(timesOneSide(step)).toBe(true));
  it.each(['Sear for 2 minutes per side, then rest for 5 minutes.', 'Season each side. Bake for 20 minutes.', 'Bake for 20 minutes.', 'Oil every side.', 'Bake for 15 minutes on a side rack.', 'Rest 5 minutes on a side plate.'])(
    'is false when the timer covers something else: %s', (step) => expect(timesOneSide(step)).toBe(false));
});

it('puts running timers first, then paused, then finished, so a finished one never hides a running one', () => {
  const timer = (name: string, remaining: number, endTime: number, isPaused = false) =>
    ({ recipeId: name, remaining, endTime, isPaused } as CookTimer);
  const all = [timer('done first', 0, 10), timer('done last', 0, 20), timer('paused', 5, 15, true), timer('long', 900, 900), timer('soon', 30, 30)];
  expect(orderCookTimers(all).map((t) => t.recipeId)).toEqual(['soon', 'long', 'paused', 'done last', 'done first']);
  expect(orderCookTimers(all, true).map((t) => t.recipeId)).toEqual(['done last', 'done first', 'soon', 'long', 'paused']);
});

it('gives every time in a step its own number, and the first one the step’s, as saved timers have it', () => {
  expect([0, 1, 2].map((slot) => timerSlot(4, slot))).toEqual([4, 1004, 2004]);
  expect([4, 1004, 2004].map(timerStep)).toEqual([4, 4, 4]);
  const saved = { recipeId: 'r', recipeTitle: 'Red Rice', stepIndex: 4, stepText: 'Simmer.', sound: 'default', total: 60, isPaused: false, endTime: 50_000 };
  expect([...restoreCookTimers(JSON.stringify([saved]), 20_000).values()]).toEqual([{ ...saved, remaining: 30 }]);
});

it.each([[30, '30 sec'], [60, '1 min'], [90, '1 min 30 sec'], [3600, '1 hour'], [5400, '1½ hours'], [6300, '1 hour 45 min'], [7200, '2 hours']])(
  'says %s seconds as %s', (seconds, words) => expect(timeWords(seconds)).toBe(words));

describe('stepTimes', () => {
  const min = 60, hour = 3600;
  it.each<[string, ...[number, string][]]>([
    // As recipes say it.
    ['Bake at 350°F for 25 to 30 minutes.', [25 * min, '25–30 min']],
    ['Bake at 350, 25 to 30 minutes.', [25 * min, '25–30 min']],
    ['Bake at 350F/180C 25 minutes.', [25 * min, '25 min']],
    ['Preheat the oven to 180 and bake 20 min.', [20 * min, '20 min']],
    ['Simmer 1½ hours.', [1.5 * hour, '1½ hours']],
    ['Simmer 1 1/2 to 2 hours.', [1.5 * hour, '1½–2 hours']],
    ['Simmer 1-1/2 hours.', [1.5 * hour, '1½ hours']],
    ['Simmer 1.5 hours.', [1.5 * hour, '1½ hours']],
    ['Simmer 1-2 1/2 hours.', [hour, '1–2½ hours']],
    ['Simmer 2 and a half hours.', [2.5 * hour, '2½ hours']],
    ['Simmer for 90 minutes.', [90 * min, '90 min']],
    ['Let rest overnight.'],
    ['Chill for at least 4 hours or overnight.', [4 * hour, '4 hours']],
    ['Cook 2 minutes per side.', [2 * min, '2 min']],
    ['Grill 4 steaks 5 minutes per side.', [5 * min, '5 min']],
    ['Add 1 onion, about 10 minutes.', [10 * min, '10 min']],
    ['Cook until reduced by 1/2, 10 minutes.', [10 * min, '10 min']],
    ['Broil 5 minutes 4 inches from the heat.', [5 * min, '5 min']],
    ['Cook 8 minutes to 145°F.', [8 * min, '8 min']],
    ['Rest 15 mins. 2 servings.', [15 * min, '15 min']],
    ['Simmer 45 minutes; turn every 5 minutes.', [45 * min, '45 min'], [5 * min, '5 min']],
    ['Grill for 45 minutes, then wrap and cook for 30 minutes more.', [45 * min, '45 min'], [30 * min, '30 min']],
    ['Cook on HIGH 3-4 hours or LOW 6-8 hours.', [3 * hour, '3–4 hours'], [6 * hour, '6–8 hours']],
    ['Heat 1 to 2 minutes, add 3 cloves garlic, cook 30 seconds.', [1 * min, '1–2 min'], [30, '30 sec']],
    ['Take a 30-minute rest.', [30 * min, '30 min']],
    ['Cook 5 to 10 more minutes.', [5 * min, '5–10 min']],
    ['Cook twenty to twenty-five minutes.', [20 * min, '20–25 min']],
    ['Marinate 24 to 48 hours.', [24 * hour, '24–48 hours']],
    ['Chill 12 hours to 2 days.', [12 * hour, '12–48 hours']],
    ['Ferment 2 days.'],
    // Part of an hour.
    ...['1/2 an hour', '½ an hour', '1/2 of an hour', 'half an hour', 'a half hour', 'one half hour', '1/2 hour'].map((words): [string, [number, string]] => [`Cook for ${words}.`, [30 * min, '30 min']]),
    ...['3/4 of an hour', 'three-quarters of an hour', '3/4 hour'].map((words): [string, [number, string]] => [`Cook for ${words}.`, [45 * min, '45 min']]),
    ['Cook for 2/3 of an hour.', [40 * min, '40 min']],
    ['Cook for two thirds of an hour.', [40 * min, '40 min']],
    ['Cook for 1/3 of an hour.', [20 * min, '20 min']],
    ['Cook for a third of an hour.', [20 * min, '20 min']],
    ['Cook for 1/4 of an hour.', [15 * min, '15 min']],
    ['Cook for 1/2 a minute.', [30, '30 sec']],
    ['Cook for 1/4 of a minute.', [15, '15 sec']],
    ['Simmer half to three quarters of an hour.', [30 * min, '30–45 min']],
    ['After a third hour, check.'],
    // Hours and minutes together.
    ...['1 hr 30 min', '1 hr. 30 min.', '1 hr., 30 min', '1h 30m', '1h30min', '1 hour 30m', '1 hr 30 m', 'an hour and a half', '1 hour and 30 minutes'].map((words): [string, [number, string]] => [`Bake ${words}.`, [1.5 * hour, '1½ hours']]),
    ['Simmer an hour and a quarter.', [75 * min, '1 hour 15 min']],
    ['Cook for 1 min 30s.', [90, '1 min 30 sec']],
    ['Cook 1 minute 30 s.', [90, '1 min 30 sec']],
    ['Bake 1 hour, 5 minutes before it’s done add the cheese.', [hour, '1 hour'], [5 * min, '5 min']],
    ['Simmer 45 minutes to an hour.', [45 * min, '45 min to 1 hour']],
    ['Bake 1 hour 15 minutes to 1 hour 30 minutes.', [75 * min, '1 hour 15 min to 1½ hours']],
    // Words, and ranges said other ways.
    ['Cook for seventy-five minutes.', [75 * min, '75 min']],
    ['Cook for eighty-five minutes.', [85 * min, '85 min']],
    ['Cook for 5-to-10 minutes.', [5 * min, '5–10 min']],
    ['Simmer between 20 and 25 minutes.', [20 * min, '20–25 min']],
    ['Simmer 30 minutes or up to 1 hour.', [30 * min, '30 min to 1 hour']],
    ['Fry 5–10 min, or 5–15 min from frozen.', [5 * min, '5–10 min'], [5 * min, '5–15 min']],
    // What's measured after a time isn't part of it, and neither is the next stage.
    ['Simmer 2 minutes and a half cup of broth.', [2 * min, '2 min']],
    ['Cook 10 minutes and a half-cup of stock.', [10 * min, '10 min']],
    ['Boil 10 minutes and three quarters cup of cream.', [10 * min, '10 min']],
    ['Boil 10 minutes and 2 cups of cream.', [10 * min, '10 min']],
    ['Bake 25 minutes and a quarter inch of water in the pan.', [25 * min, '25 min']],
    ['Simmer an hour and a half, covered.', [1.5 * hour, '1½ hours']],
    ['Cook 1 hour and a third.', [80 * min, '1 hour 20 min']],
    ['Cook 1 hour and a fourth.', [75 * min, '1 hour 15 min']],
    ['Bake 1 hour and 5 minutes before serving, add herbs.', [hour, '1 hour'], [5 * min, '5 min']],
    ['Cook 1 hour and 10 minutes more if needed.', [hour, '1 hour'], [10 * min, '10 min']],
    ['Cook 1 hour, 10 minutes, then rest.', [70 * min, '1 hour 10 min']],
    ['Bake 25 to 30 min, 5 min less for dark pans.', [25 * min, '25–30 min']],
    ['Cook 1 hour (60 minutes).', [hour, '1 hour']],
    ['Cook 10 minutes and a half-pint of cream.', [10 * min, '10 min']],
    ['Bake 20 minutes and a half-sheet pan of vegetables.', [20 * min, '20 min']],
    ['Cook 1 hour and a half – 2 hours.', [1.5 * hour, '1½–2 hours']],
    ['Cook 1 hour and a half-head of cabbage.', [hour, '1 hour']],
    ['Cook 1 hour, 20 minutes to 1 hour, 30 minutes.', [80 * min, '1 hour 20 min to 1½ hours']],
    // The size of what's cooked isn't a rate.
    ['Bake 30 minutes for a 9-inch cake.', [30 * min, '30 min']],
    ['Bake 25 minutes for an 8-inch pan, 30 minutes for a 9-inch pan.', [25 * min, '25 min'], [30 * min, '30 min']],
    ['Bake 45 minutes for a 9x5 loaf.', [45 * min, '45 min']],
    ['Roast for 3 to 3½ hours for a 14-pound bird.', [3 * hour, '3–3½ hours']],
    ['Cook 3 minutes under the broiler.', [3 * min, '3 min']],
    ['Cook 35 minutes, less 5 minutes for convection.', [35 * min, '35 min']],
    ...['reduce by 5 minutes for dark pans', 'shorten by about 5 minutes in a convection oven', 'increase by 10 minutes from frozen'].map((words): [string, [number, string]] => [`Bake 30 minutes; ${words}.`, [30 * min, '30 min']]),
    ['Simmer and reduce 5 minutes.', [5 * min, '5 min']],
    // Only part of it can be read, so nothing is offered.
    ...['Roast 20 minutes per pound of turkey plus 20 minutes.', 'Roast 15 minutes per pound of meat, plus 15 minutes.', 'Cook 20 minutes per lb of beef + 20 minutes.', 'Cook 15 minutes for each pound.', 'Roast 15 minutes for every 500 g.',
      'Bake 1 hour, 5 minutes to broil.', 'Roast 1 hour, 15 minutes to brown.', 'Cook 1 hour minus about 10 minutes.', 'Cook pasta 2 minutes under package directions.', 'Cook 2 minutes under the package time.', '1 oras, at 30 min.'].map((step): [string] => [step]),
    ...['Cook for one hundred and twenty minutes.', 'Cook for 10, 12, or 15 minutes.', 'Bake for 1 hour 30 at 350°F.', 'Bake for 1 hour 30 until golden.', 'Bake 1 hour 30 to 2 hours.', 'Simmer 2 hours 45',
      'Cook 1 to 2 hours and 30 minutes.', 'Rest an hour or two.', 'Rest 5 minutes or 10 if large.', 'Bake 45 minutes to 1,5 hours.', 'Bake 1,5 hours.', 'Bake 1:30 hours.', 'Bake .5 hours.', 'Ferment 1 day and 12 hours.',
      'Cook 2/3 minutes.', 'Cook 3/4 hours.', 'Cook 10 to 5 minutes.', 'Pulse for 0.4 seconds.', 'Wait 0.001 minutes.', 'Wait one second.', 'Turn once an hour.', 'Roast 20 minutes per pound.', 'Roast 15 minutes per pound plus 15 minutes.', 'Roast 20 minutes per pound, plus 20 minutes.', 'Roast 15 minutes per lb + 15 minutes.',
      'Roast 20 minutes/lb.', 'Roast 15 minutes / pound.', 'Roast 20 minutes per half pound.', 'Roast 20 minutes per 1/2 lb.', 'Roast 20 minutes per 1.5 lb.', 'Cook 10 minutes per 2.5 cm.',
      'Cook 1 hour and a half bagful.', 'Bake 1 hour, 5 minutes on broil.', 'Roast 1 hour, 15 minutes at 425°F to brown.', 'Cook 2 hours, 30 minutes if frozen.', 'Grill 1 hour, 10 minutes per side.',
      'Cook pasta 1-2 minutes less than the package directions.', 'Cook 1 hour minus 10 minutes.'].map((step): [string] => [step]),
    // Other languages share "min" and "h".
    ...['Cuire 1 heure 15 minutes.', 'Cuire 1 heure et 30 minutes.', 'Hornear 1 hora y 30 min.', '1 Stunde 30 Min. backen.', '1 ora e 30 min', 'Cuire 1 h 30 à 180°C.', 'Cuire 20 ou 25 minutes.', '1時間 30 min', '1 uur en 30 min.', '1 oras at 30 min.', '1 tunti ja 30 min.'].map((step): [string] => [step]),
    ['Cuire 20 à 25 minutes.', [20 * min, '20–25 min']],
    ['Cocinar de 20 a 25 min.', [20 * min, '20–25 min']],
    ['20 bis 25 Min. backen.', [20 * min, '20–25 min']],
    ['Cuire 10 minutes à 180°C.', [10 * min, '10 min']],
  ])('%s', (step, ...expected) => expect(stepTimes(step)).toEqual(expected.map(([seconds, display]) => ({ seconds, display }))));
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
