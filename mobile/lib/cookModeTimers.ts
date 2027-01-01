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

const WORDS = new Map(Object.entries({ one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: NaN }));
const FRACTIONS = new Map(Object.entries({ '¼': 1 / 4, '½': 1 / 2, '¾': 3 / 4, '⅓': 1 / 3, '⅔': 2 / 3, '1/4': 1 / 4, '1/2': 1 / 2, '3/4': 3 / 4, '1/3': 1 / 3, '2/3': 2 / 3 }));
const PARTS = new Map(Object.entries({ half: 2, third: 3, thirds: 3, quarter: 4, quarters: 4, fourth: 4, fourths: 4 }));
const HOUR_SECONDS = 3600, DAY_SECONDS = 24 * HOUR_SECONDS;
// Other languages share "min" and "h", so their hours are known too: "1 heure 15 minutes" is not 15 minutes.
const FOREIGN_UNIT = /^(?:heures?|horas?|stunden?|std|or[ae]|oras|uur|uren|tuntia?|minutos?|minuten|minuti)$/;
const AND = /^(?:and|&|et|y|e|und)$/, FOREIGN_AND = /^(?:et|y|e|i|ed|und|og|och)$/;
const TO = /^(?:[-–—]|to|or|up|à|bis|hasta|tot)$/;
const HEDGE = /^(?:about|around|approximately|approx|roughly|nearly|almost|maybe|~)$/;
const EXTRA = /^(?:more|additional|extra|full|further)$/;
/** What may stand between a number and a time without the two being one: "at 350 for 20 minutes", "4 steaks 5 minutes". */
const APART = /^(?:for|after|at|in|every|another|then|side|[.;:()!?])$/, THINGS = /^(?!plus$)[a-z]{3,}s$/;
const MEASURE = /^(?:cups?|tbsps?|tablespoons?|tsps?|teaspoons?|bags?|cans?|sticks?|inch|inches|pounds?|lbs?|ounces?|oz|kg|kilos?|liters?|litres?|lemons?|limes?|onions?)$/;
const WEIGHT = /^(?:pounds?|lbs?|kg|kilos?|kilograms?|g|grams?|ounces?|oz|inch|inches|cm)$/;
/** After a time that's complete: "an hour and a half, covered", "until tender". Any other word may belong to it. */
const DONE = /^(?:|[.,;:!?()–—-]|and|or|to|until|till|then|at|in|on|over|under|with|without|while|before|after|more|longer|later|per|each|every|for|from|if|when|covered|uncovered)$/;
const LATER = /^(?:before|after|later|earlier|more|longer)$/, LESS = /^(?:less|fewer|shorter|shy|minus)$/, TAKEN_OFF = /^(?:minus|less|subtract|subtracting)$/;
// No lookbehind or named groups here: the phone's engine gives a pattern built in pieces no named groups, which crashed Cook Mode while every test passed.
const TOKEN = /[.,]?\d+(?:[.,:/]\d+)*|[¼-¾⅐-⅞]|[a-zß-öø-ɏͰ-῿぀-힣]+|\S/g;

/** A number in words or figures, and NaN for one that can't be read for sure ("1,5", "1:30", "hundred"). */
const numberOf = (text: string) => WORDS.get(text) ?? FRACTIONS.get(text)
  ?? (/^[.,]?\d/.test(text) ? /^\d+(?:\.(?:\d|25|50|75))?$/.test(text) ? Number(text) : NaN : /^[⅐-⅞]$/.test(text) ? NaN : undefined);

function unitSeconds(text: string, after?: number): number | undefined {
  if (/^(?:h|hrs?|hours?)$/.test(text) || FOREIGN_UNIT.test(text)) return HOUR_SECONDS;
  // "m" and "s" are units only after a bigger one: "1h 30m", "1 min 30s".
  if (/^(?:mins?|minutes?)$/.test(text) || (text === 'm' && after === HOUR_SECONDS)) return 60;
  if (/^(?:secs?|seconds?)$/.test(text) || (text === 's' && after === 60)) return 1;
  return /^days?$/.test(text) ? DAY_SECONDS : undefined;
}

/** "15 min", "1½ hours", "1 hour 15 min", "30 sec": how a length reads on a button. */
export function timeWords(seconds: number): string {
  const hours = Math.floor(seconds / 3600), minutes = Math.floor((seconds % 3600) / 60), rest = seconds % 60;
  if (hours && minutes === 30 && !rest) return `${hours}½ hours`;
  return [hours && `${hours} ${hours === 1 ? 'hour' : 'hours'}`, minutes && `${minutes} min`, rest && `${rest} sec`].filter(Boolean).join(' ');
}

/** `least` is NaN when the words are a time, but not one that can be read for sure. `next` is the token after it. */
type Span = { least: number; most?: number; unit: number; next: number; inMinutes: boolean; mostInMinutes: boolean };
type Found = Span & { start: number; end: number };

/** Reads the step word by word: an amount, then its unit, then whatever belongs to the same time. */
function findTimes(step: string): Found[] {
  const tokens = [...step.toLowerCase().matchAll(TOKEN)].map((match) => ({ text: match[0], start: match.index, end: match.index + match[0].length }));
  const at = (i: number) => tokens[i]?.text ?? '';
  const pastDash = (i: number) => at(i) === '-' ? i + 1 : i;
  /** A number that could be part of a time: not 350, 90°C or 5%. */
  const isCount = (i: number) => numberOf(at(i)) !== undefined && !(numberOf(at(i))! >= 150) && !/^(?:[°º%fc]|degrees?)$/.test(at(i + 1));

  /** "½", "1/2", "half", "a quarter", "two-thirds". */
  const fraction = (i: number): { value: number; next: number } | undefined => {
    if (FRACTIONS.has(at(i))) return { value: FRACTIONS.get(at(i))!, next: i + 1 };
    const count = at(i) === 'a' ? 1 : WORDS.get(at(i)), name = count ? pastDash(i + 1) : i, parts = PARTS.get(at(name));
    // "A third hour" is the one after the second; "a third of an hour" is 20 minutes.
    const isOrdinal = /^(?:third|fourth)$/.test(at(name)) && at(i) !== 'one' && at(name + 1) !== 'of';
    if (!parts || (count ?? 1) >= parts || isOrdinal) return undefined;
    return { value: (count ?? 1) / parts, next: name + 1 };
  };

  const amount = (i: number): { value: number; next: number } | undefined => {
    const part = fraction(i);
    if (part) {
      const next = at(part.next) === 'of' ? part.next + 1 : part.next;
      return { value: part.value, next: /^an?$/.test(at(next)) ? next + 1 : part.next };
    }
    if (/^an?$/.test(at(i))) return /^(?:hour|minute)$/.test(at(EXTRA.test(at(i + 1)) ? i + 2 : i + 1)) ? { value: 1, next: i + 1 } : undefined;
    let value = numberOf(at(i)), next = i + 1;
    if (value === undefined) return undefined;
    const ones = WORDS.get(at(pastDash(next)));
    if (WORDS.has(at(i)) && value >= 20 && ones !== undefined && ones < 10) { value += ones; next = pastDash(next) + 1; }
    // "1½", "1 1/2", "1-1/2", "2 and a half".
    const isJoined = at(next) === '-' && tokens[i].end === tokens[next].start && tokens[next].end === tokens[next + 1]?.start;
    const rest = at(next) === 'and' ? fraction(next + 1) : FRACTIONS.has(at(isJoined ? next + 1 : next)) ? fraction(isJoined ? next + 1 : next) : undefined;
    return rest ? { value: value + rest.value, next: rest.next } : { value, next };
  };

  /** Past "to", "-", "or up to about"; `and` is for "between 20 and 25". */
  const pastTo = (i: number, and = false) => {
    if (!TO.test(at(i)) && !(and && at(i) === 'and') && !(at(i) === 'a' && /^\d/.test(at(i + 1)))) return undefined;
    let next = i + 1;
    while (TO.test(at(next)) || HEDGE.test(at(next))) next++;
    return next;
  };
  const isBetween = (i: number): boolean => HEDGE.test(at(i - 1)) ? isBetween(i - 1) : at(i - 1) === 'between';

  /** One amount or range with one unit: "5 to 10 more minutes". */
  const piece = (i: number, after?: number): Span | undefined => {
    const low = amount(i), to = low && pastTo(low.next, isBetween(i)), high = to === undefined ? undefined : amount(to);
    if (!low) return undefined;
    let next = (high ?? low).next;
    if (EXTRA.test(at(next))) next++;
    while (at(next) === '-') next++;
    const name = at(next), unit = unitSeconds(name, after);
    if (!unit) return undefined;
    const least = Math.round(low.value * unit), most = high && Math.round(high.value * unit);
    // "One second" is an order as often as a time, and "2/3 minutes" may be two to three.
    const unsure = FOREIGN_UNIT.test(name) || (unit === 1 && at(i) === 'one') || (/^(?:1\/2|2\/3|3\/4)$/.test(at(i)) && !high && !/^(?:h|hr|hour|minute|second)$/.test(name))
      || (most !== undefined && !(most > least));
    return { least: unsure ? NaN : least, most, unit, next: next + 1, inMinutes: unit === 60, mostInMinutes: unit === 60 };
  };
  /** Past the dot of "1 hr. 30 min.", which doesn't end the sentence. */
  const pastDot = (i: number) => at(i) === '.' && /^(?:h|hrs?|mins?|secs?)$/.test(at(i - 1)) && (at(i + 1) === ',' || isCount(i + 1)) ? i + 1 : i;

  /** Everything that adds up to one length: "1 hour and 15 minutes", "an hour and a half". */
  const span = (i: number): Span | undefined => {
    let time = piece(i);
    if (!time) return undefined;
    const name = pastDash(time.next + 2), parts = PARTS.get(at(name)), count = at(time.next + 1) === 'a' ? 1 : 3;
    if (at(time.next) === 'and' && /^(?:a|three)$/.test(at(time.next + 1)) && parts && !/^(?:of|an?)$/.test(at(name + 1)) && !unitSeconds(at(pastDash(name + 1)))) {
      // "2 minutes and a half cup of broth" is 2 minutes; "1 hour and a half tray" could be either.
      if (MEASURE.test(at(pastDash(name + 1)))) return time;
      // "And a half-sheet pan" is a pan: that dash holds a word, not a range.
      const isHeld = at(name + 1) === '-' && tokens[name + 1].end === tokens[name + 2]?.start && !isCount(name + 2);
      if (isHeld) return time;
      const isWhole = time.most === undefined && count < parts && DONE.test(at(name + 1));
      return { ...time, least: isWhole ? Math.round(time.least + count / parts * time.unit) : NaN, next: name + 1, inMinutes: false };
    }
    for (;;) {
      const comma: boolean = at(pastDot(time.next)) === ',', joiner = pastDot(time.next) + (comma ? 1 : 0);
      const isJoined = comma || AND.test(at(joiner)), rest = piece(AND.test(at(joiner)) ? joiner + 1 : joiner, time.unit);
      // "Bake 1 hour, 5 minutes before it's done add the cheese" is two times.
      if (!rest || rest.unit >= time.unit || (isJoined && LATER.test(at(rest.next)))) return time;
      // "1 to 2 hours and 30 minutes" could start at 1 hour or at 1½, and "1 hour, 15 minutes at 425" could be one time or two.
      const isOne: boolean = time.most === undefined && (!comma || (at(rest.next) === 'to' ? isCount(rest.next + 1) : /^(?:|[.,;:!?)–—-]|or|until|till|and|then)$/.test(at(rest.next))));
      time = { ...rest, least: isOne ? time.least + rest.least : NaN, most: rest.most && time.least + rest.most, inMinutes: false, mostInMinutes: false };
    }
  };

  const range = (i: number): Span | undefined => {
    let time = span(i);
    if (!time) return undefined;
    const to = time.most === undefined ? pastTo(pastDot(time.next), isBetween(i)) : undefined, top = to === undefined ? undefined : span(to);
    if (top && top.most === undefined && top.least > time.least) time = { ...time, most: top.least, mostInMinutes: top.inMinutes, next: top.next };
    // A number left over ("1 hour 30", "an hour or two", "5 minutes or 1:30") means only part of the time was read.
    const dot = time.unit === HOUR_SECONDS ? pastDot(time.next) : time.next, joined = AND.test(at(dot)) ? dot + 1 : pastTo(dot), left = joined ?? dot;
    // "Broil 5 minutes 4 inches from the heat" has nothing left over.
    const isApart = joined === undefined && time.unit < HOUR_SECONDS && numberOf(at(left))! >= 1 && numberOf(at(left))! < 10;
    // Nor has "10 minutes and 2 cups of cream".
    const ofWhat = PARTS.has(at(pastDash(left + 1))) ? pastDash(pastDash(left + 1) + 1) : pastDash(left + 1);
    const isLeft = !MEASURE.test(at(ofWhat)) && ((isCount(left) && !isApart) || (joined !== undefined && PARTS.has(at(left))));
    if (isLeft && !(span(left)?.least! > 0)) time = { ...time, least: NaN };
    // "20 minutes per pound" isn't a time yet.
    const isFor = at(time.next) === 'for', per = isFor ? time.next + 1 : time.next;
    // "For a 9-inch pan" is which pan, and the time is whole.
    const isSize = isFor && /^an?$/.test(at(per)) && numberOf(at(per + 1)) !== undefined;
    if (!isSize && /^(?:per|an?|each|every|\/)$/.test(at(per)) && (WEIGHT.test(at(per + 1)) || PARTS.has(at(per + 1)) || numberOf(at(per + 1)) !== undefined)) {
      let next = per + 1;
      while (next < per + 4 && !WEIGHT.test(at(next))) next++;
      if (!WEIGHT.test(at(next++))) return { ...time, least: NaN, next: per + 2 };
      // "Per pound of turkey, plus 20 minutes": the 20 is only the end of the sum.
      for (let sum = next; sum < next + 6 && !/^(?:|[.;:!?])$/.test(at(sum)); sum++) if (/^(?:plus|\+)$/.test(at(sum))) return { ...time, least: NaN, next: sum };
      return { ...time, least: NaN, next };
    }
    // "1 minute less than the package says" is how much to take off.
    const isUnder = at(time.next) === 'under' && /^(?:package|packet|box|recommended|al)$/.test(at(at(time.next + 1) === 'the' ? time.next + 2 : time.next + 1));
    return LESS.test(at(time.next)) || isUnder ? { ...time, least: NaN } : time;
  };

  const found: Found[] = [];
  let last = 0, lastUnsure = false, lastForeign = false;
  /** Whether the words before a time say it's only the end of one: "10, 12, or 15 minutes", "20 ou 25 minutes", "once an hour". */
  const isCutOff = (i: number) => {
    const isOne = /^an?$/.test(at(i));
    // "1 uur en 30 min", "1 oras, at 30 min": whatever the word between is, the hour belongs to it.
    if ((lastForeign && i - last <= (at(last) === ',' ? 2 : 1)) || FOREIGN_AND.test(at(i - 1)) || (isOne && /^(?:once|twice|times|degrees)$/.test(at(i - 1)))) return true;
    let before = i - 1;
    while (HEDGE.test(at(before))) before--;
    // "Reduce by 5 minutes" and "increase by 5" are changes to a time, never one of their own.
    if (at(before) === 'by' || TAKEN_OFF.test(at(before))) return true;
    before = i - 1;
    while (before >= last && (TO.test(at(before)) || HEDGE.test(at(before)) || /^(?:,|and|&|plus|\+)$/.test(at(before)))) before--;
    if (before < last) return lastUnsure;
    return (isCount(before) && !FRACTIONS.has(at(before))) || (before === i - 1 && before > last && isCount(before - 1) && !APART.test(at(before)) && (isOne || !THINGS.test(at(before))));
  };
  for (let i = 0; i < tokens.length;) {
    const time = range(i);
    if (!time) { i++; continue; }
    lastUnsure = !(time.least > 0) || isCutOff(i);
    if (!lastUnsure && piece(i)!.unit < DAY_SECONDS) found.push({ ...time, start: tokens[i].start, end: tokens[time.next - 1].end });
    lastForeign = tokens.slice(i, time.next).some(({ text }) => FOREIGN_UNIT.test(text));
    last = i = time.next;
  }
  return found;
}

/**
 * Every time in a step, in order and once each. "1 hour and 15 minutes" is one time; "grill for 45 minutes, then wrap and
 * cook for 30 minutes more" is two, and never adds up to a 75-minute timer nobody asked for. A range starts at its low end
 * and shows both. A time that can't be read for sure gives none: a wrong timer is worse than no timer.
 */
export function stepTimes(step: string): { seconds: number; display: string }[] {
  const times = findTimes(step).map(({ least, most, inMinutes, mostInMinutes }) => {
    // As the step says it: "90 minutes" stays 90 min.
    const words = (value: number, minutes: boolean) => minutes && value % 60 === 0 && value <= 7200 ? `${value / 60} min` : timeWords(value);
    const low = words(least, inMinutes), high = most === undefined ? '' : words(most, mostInMinutes);
    const [, number, unit] = low.match(/^(\S+) (\D+)$/) ?? [], [, top, topUnit] = high.match(/^(\S+) (\D+)$/) ?? [];
    return { seconds: least, most, display: !high ? low : unit && topUnit && unit[0] === topUnit[0] ? `${number}–${top} ${topUnit}` : `${low} to ${high}` };
  });
  // "1 hour (60 minutes)" is one timer; "5–10 min, or 5–15 from frozen" is two.
  return times.filter((time, index) => times.findIndex(({ seconds, most }) => seconds === time.seconds && most === time.most) === index).map(({ seconds, display }) => ({ seconds, display }));
}

const PER_SIDE = /^\s*(?:(?:(?:on|for)\s+)?(?:per|each|a|every)\s+|\/\s*)side\b(?!\s+(?:rack|plate|burner|dish|table|bowl|pan|counter))/i;
const EACH_SIDE = /\b(?:each|every)\s+side,?\s+(?:for\s+)?(?:(?:about|around)\s+)?$/i;
/** Whether the step's one time is for each side: not "2 minutes per side, then rest 5 minutes", which adds up to more. */
export function timesOneSide(step: string): boolean {
  const found = findTimes(step);
  return found.length === 1 && (PER_SIDE.test(step.slice(found[0].end)) || EACH_SIDE.test(step.slice(0, found[0].start)));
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
