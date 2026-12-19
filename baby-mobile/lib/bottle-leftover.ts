/**
 * Bottle good for (Leon and Kami, Dec 19): a formula bottle's leftover is good for 1 hour from when that feed started
 * (CDC: use prepared formula within 1 hour of the start of the feed). Pure, with no clock of its own, so Today, the log and
 * a later widget snapshot all read the same answer from the same rows.
 *
 * The newest formula bottle that isn't from a leftover is the one in hand. A bottle logged with no `made` (an older build, or
 * no usual size set) is a new bottle too, with nothing known about its leftover, so it ends the last one's timer.
 */
import { ozToMl } from "./care-format";
import { newestFirst } from "./feed-reducer";
import type { BabyRecord, BottleSize, RecordData } from "./models";

/** How long a leftover is good for, from the feed's start. */
export const bottleGoodFor = 60 * 60_000;
/** How long the "past 1 hour" line stays after that, so whoever's next sees it, before it goes on its own. */
export const expiredShowsFor = 30 * 60_000;

export interface BottleLeftover {
  /** The feed the bottle was made for. A feed from its leftover links to it (`from_bottle`). */
  bottleId: string;
  childId: string | null;
  /** What's left, in the unit it was made in. */
  amount: number;
  unit: BottleSize["unit"];
  /** How much that bottle was made with. */
  made: BottleSize;
  goodUntil: string;
  expired: boolean;
  /** Time left, never more than the hour (a clock ahead) or less than none. */
  msLeft: number;
}

type Row = Pick<BabyRecord, "id" | "kind" | "child_id" | "occurred_at" | "data">;

const isFormulaBottle = (row: Row) => row.kind === "feeding" && row.data.method === "bottle" && row.data.contents === "formula";
/** An amount with no unit is shown as mL, as the totals count it. */
const inUnit = (amount: number, from: BottleSize["unit"] | undefined, to: BottleSize["unit"]) =>
  (from ?? "ml") === to ? amount : to === "ml" ? amount * ozToMl : amount / ozToMl;
const tidy = (amount: number, unit: BottleSize["unit"]) => (unit === "ml" ? Math.round(amount) : Math.round(amount * 100) / 100);
const drank = (row: Row, unit: BottleSize["unit"]) =>
  typeof row.data.amount === "number" && row.data.amount > 0 ? inUnit(row.data.amount, row.data.unit, unit) : 0;

/** What's left when she drank `amount` from a bottle this size: in the bottle's unit, never below none. */
export function leftAfter(made: BottleSize, amount: Pick<BottleSize, "amount" | "unit">) {
  return Math.max(0, tidy(made.amount - inUnit(amount.amount, amount.unit, made.unit), made.unit));
}

/** The leftover formula for this baby (or the newest bottle's, with no baby given), or null when there's none to show. */
export function bottleLeftover(records: readonly Row[], now: Date, childId?: string | null): BottleLeftover | null {
  const formula = records.filter((row) => isFormulaBottle(row) && (childId === undefined || row.child_id === childId)),
    bottle = formula.filter((row) => !row.data.from_bottle).sort(newestFirst)[0],
    made = bottle?.data.made, start = bottle ? Date.parse(bottle.occurred_at) : NaN;
  if (!bottle || !made || !(made.amount > 0) || !Number.isFinite(start)) return null;
  const goodUntil = start + bottleGoodFor, at = now.getTime();
  if (at >= goodUntil + expiredShowsFor) return null;
  // Each feed once: a phone's waiting copy and the API's can both be in the rows.
  const taken = [...new Map(formula.filter((row) => row.id === bottle.id || (row.data.from_bottle === bottle.id && row.child_id === bottle.child_id))
      .map((row) => [row.id, row])).values()].reduce((sum, row) => sum + drank(row, made.unit), 0),
    amount = tidy(made.amount - taken, made.unit);
  if (amount <= 0) return null;
  return { bottleId: bottle.id, childId: bottle.child_id, amount, unit: made.unit, made: { amount: made.amount, unit: made.unit }, goodUntil: new Date(goodUntil).toISOString(),
    expired: at >= goodUntil, msLeft: Math.min(bottleGoodFor, Math.max(0, goodUntil - at)) };
}

export type BottleSource = "leftover" | "new";

/** Where the log starts: from the leftover while one is still good. */
export const sourceStart = (leftover: BottleLeftover | null): BottleSource => (leftover && !leftover.expired ? "leftover" : "new");

/**
 * What a formula bottle adds to its feed. From a good leftover it links to that bottle and keeps its hour; otherwise it's a
 * new bottle of `made`, which starts a new hour and replaces the old leftover. With no size known it adds nothing.
 */
export function formulaAdditions(source: BottleSource, leftover: BottleLeftover | null, made: BottleSize | null): Pick<RecordData, "made" | "from_bottle"> {
  if (source === "leftover" && leftover && !leftover.expired) return { from_bottle: leftover.bottleId };
  return made && made.amount > 0 ? { made: { amount: made.amount, unit: made.unit } } : {};
}

export const amountWords = (amount: number, unit: BottleSize["unit"]) => `${Number(amount.toFixed(2))} ${unit === "oz" ? "oz" : "mL"}`;
const minutesLeft = (left: BottleLeftover) => Math.max(1, Math.ceil(left.msLeft / 60_000));

/** "Bottle good for 42 min · 25 mL left". Whole minutes, rounded up, so it never says 0 while it's still good. */
export function leftoverLine(left: BottleLeftover) {
  return left.expired ? `Bottle past 1 hour · Toss the ${amountWords(left.amount, left.unit)} left`
    : `Bottle good for ${minutesLeft(left)} min · ${amountWords(left.amount, left.unit)} left`;
}

/** For VoiceOver, read when she reaches it rather than every tick. */
export function leftoverSpoken(left: BottleLeftover) {
  const amount = `${Number(left.amount.toFixed(2))} ${left.unit === "oz" ? "ounces" : "milliliters"}`;
  if (left.expired) return `Leftover bottle is past 1 hour. Toss the ${amount} left.`;
  const minutes = minutesLeft(left);
  return `Leftover bottle, ${amount}, good for ${minutes} more ${minutes === 1 ? "minute" : "minutes"}.`;
}

/** The longest the line can be, to hold its room, so the card never changes height as it ticks or goes (UI-07). */
export const leftoverRoom = "Bottle past 1 hour · Toss the 1000 mL left";
