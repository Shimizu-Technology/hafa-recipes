/**
 * Bottle good for (Leon and Kami, Dec 19): a formula bottle's leftover is good for 1 hour from when that feed started
 * (CDC: use prepared formula within 1 hour of the start of the feed). Pure, with no clock of its own, so Today, the log and
 * a later widget snapshot all read the same answer from the same rows.
 *
 * The newest formula bottle that isn't from a leftover is the one in hand. A bottle logged with no `made` (an older build, or
 * no usual size set) is a new bottle too, with nothing known about its leftover, so it ends the last one's timer.
 *
 * The hour says what's safe, not what happened (Leon, Dec 30): the rest of a bottle given after it is still that bottle,
 * so it links to it, takes from it, counts as one bottle, and never starts a new hour.
 */
import { nbsp, ozToMl } from "./care-format";
import { newestFirst } from "./feed-reducer";
import type { BabyRecord, BottleSize, RecordData } from "./models";

/** How long a leftover is good for, from the feed's start. */
export const bottleGoodFor = 60 * 60_000;
/** How long the "past 1 hour" line stays after that, so whoever's next sees it, before it goes on its own. */
export const expiredShowsFor = 30 * 60_000;
/** How long the log still offers the same bottle, from its feed's start. After the hour a new bottle is where it starts. */
export const sameBottleFor = 4 * 60 * 60_000;
/** A phone's clock can run a little ahead. A bottle dated further ahead is a typo or a plan, not the one in hand. */
export const bottleSkew = 5 * 60_000;
/** The biggest bottle anyone makes, as the API allows it: about a litre. */
export const bottleMax: Record<BottleSize["unit"], number> = { ml: 1000, oz: 34 };
/** A bottle size the API keeps: more than none, and no more than `bottleMax`. */
export const bottleFits = (size: Pick<BottleSize, "amount" | "unit">) => size.amount > 0 && size.amount <= bottleMax[size.unit];

export function readBottleSize(value: unknown): BottleSize | null {
  const size = value as BottleSize | null | undefined;
  return size && typeof size.amount === "number" && (size.unit === "ml" || size.unit === "oz") && bottleFits(size) ? size : null;
}

export interface BottleLeftover {
  /** The feed the bottle was made for. A feed from its leftover links to it (`from_bottle`). */
  bottleId: string;
  childId: string | null;
  /** What's left, in the unit it was made in. */
  amount: number;
  unit: BottleSize["unit"];
  /** How much that bottle was made with. */
  made: BottleSize;
  /** When that feed started: the hour counts from here. */
  startedAt: string;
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
/** To the tenth of a mL, as amounts are logged (care-format), and the hundredth of an ounce. */
const tidy = (amount: number, unit: BottleSize["unit"]) => (unit === "ml" ? Math.round(amount * 10) / 10 : Math.round(amount * 100) / 100);
const drank = (row: Row, unit: BottleSize["unit"]) =>
  typeof row.data.amount === "number" && row.data.amount > 0 ? inUnit(row.data.amount, row.data.unit, unit) : 0;

/** What's left when she drank `amount` from a bottle this size: in the bottle's unit, never below none. */
export function leftAfter(made: BottleSize, amount: Pick<BottleSize, "amount" | "unit">) {
  return Math.max(0, tidy(made.amount - inUnit(amount.amount, amount.unit, made.unit), made.unit));
}

/**
 * Which bottle each feed came from: its own, or the earlier one it finished. One bottle over two feeds is one bottle, two
 * feeds. A link is followed on through these rows: an edit still waiting here can make a feed's bottle the rest of another.
 */
export function bottleFinder(rows: readonly Pick<Row, "id" | "data">[]) {
  const links = new Map(rows.flatMap(({ id, data }) => (data.contents === "formula" && data.from_bottle ? [[id, data.from_bottle] as const] : [])));
  return ({ id }: Pick<Row, "id">) => {
    const seen = new Set([id]);
    for (let next = links.get(id); next && !seen.has(next); next = links.get(id)) seen.add(id = next);
    return id;
  };
}

/**
 * The bottle in hand and what's left in it, for up to `sameBottleFor` from its feed: what the log can offer as the same
 * bottle, past its hour or not. `bottleLeftover` is the part of that Today still shows.
 */
export function bottleInHand(records: readonly Row[], now: Date, childId?: string | null): BottleLeftover | null {
  const latest = now.getTime() + bottleSkew,
    formula = records.filter((row) => isFormulaBottle(row) && (childId === undefined || row.child_id === childId) && !(Date.parse(row.occurred_at) > latest)),
    bottle = formula.filter((row) => !row.data.from_bottle).sort(newestFirst)[0],
    made = bottle?.data.made, start = bottle ? Date.parse(bottle.occurred_at) : NaN;
  if (!bottle || !made || !(made.amount > 0) || !Number.isFinite(start)) return null;
  const goodUntil = start + bottleGoodFor, at = now.getTime();
  if (at >= start + sameBottleFor) return null;
  // Each feed once: a phone's waiting copy and the API's can both be in the rows.
  const from = bottleFinder(formula), taken = [...new Map(formula.filter((row) => from(row) === bottle.id && row.child_id === bottle.child_id)
      .map((row) => [row.id, row])).values()].reduce((sum, row) => sum + drank(row, made.unit), 0),
    amount = tidy(made.amount - taken, made.unit);
  if (amount <= 0) return null;
  return { bottleId: bottle.id, childId: bottle.child_id, amount, unit: made.unit, made: { amount: made.amount, unit: made.unit },
    startedAt: new Date(start).toISOString(), goodUntil: new Date(goodUntil).toISOString(),
    expired: at >= goodUntil, msLeft: Math.min(bottleGoodFor, Math.max(0, goodUntil - at)) };
}

/**
 * The leftover formula for this baby (or the newest bottle's, with no baby given), or null when there's none to show. A
 * bottle dated more than `bottleSkew` after `now` doesn't count yet, so a typo'd time can't stretch the hour or hide the
 * bottle really in hand. Given a past `now`, it's the bottle that was in hand then.
 */
export function bottleLeftover(records: readonly Row[], now: Date, childId?: string | null): BottleLeftover | null {
  const left = bottleInHand(records, now, childId);
  return left && now.getTime() < Date.parse(left.goodUntil) + expiredShowsFor ? left : null;
}

export type BottleSource = "leftover" | "new";

/** Where the log starts: from the leftover while one is still good. */
export const sourceStart = (leftover: BottleLeftover | null): BottleSource => (leftover && !leftover.expired ? "leftover" : "new");

/**
 * The bottle in hand at `at`, from the rows as they are now, or null: only from that bottle's start on. A time up to
 * `bottleSkew` before the start still counts, as `bottleInHand` allows a bottle that far ahead of the clock.
 */
export function leftoverAt(records: readonly Row[], at: Date, childId: string | null): BottleLeftover | null {
  const left = bottleInHand(records, at, childId);
  return left && at.getTime() >= Date.parse(left.startedAt) - bottleSkew ? left : null;
}

/**
 * What a formula bottle adds to its feed, worked out as it saves. The same bottle links to the feed it was made for, however
 * long ago that was, or whatever was made since: it's what she drank from, and its hour never starts again. If that bottle
 * is gone (deleted on the other phone, or no longer a formula bottle) or the feed was moved to before it, it adds nothing,
 * never a new bottle. A new bottle adds the size made, which starts its hour; with no size known it adds nothing.
 */
export function formulaAdditions(fromBottle: string | null | undefined, made: BottleSize | null | undefined,
  records: readonly Row[], at: Date, childId: string | null): Pick<RecordData, "made" | "from_bottle"> {
  if (fromBottle) {
    const bottle = records.find((row) => row.id === fromBottle);
    return bottle && isFormulaBottle(bottle) && !bottle.data.from_bottle && bottle.child_id === childId
      && at.getTime() >= Date.parse(bottle.occurred_at) - bottleSkew ? { from_bottle: fromBottle } : {};
  }
  return made && bottleFits(made) ? { made: { amount: made.amount, unit: made.unit } } : {};
}

/** How far back a saved feed can say it finished a bottle, and how many it offers, newest first. */
const earlierWithin = 12 * 60 * 60_000, earlierShown = 3;
/** The formula bottles a saved feed could have been the rest of: this baby's, in the same space, started before it. */
export function earlierBottles<T extends Row & { space_id?: string | null }>(records: readonly T[], feed: Row & { space_id?: string | null }): T[] {
  const at = Date.parse(feed.occurred_at);
  return records.filter((row) => row.id !== feed.id && isFormulaBottle(row) && !row.data.from_bottle && row.child_id === feed.child_id
    && (feed.space_id === undefined || row.space_id === feed.space_id)
    && Date.parse(row.occurred_at) <= at && Date.parse(row.occurred_at) > at - earlierWithin).sort(newestFirst).slice(0, earlierShown);
}

/** Whether the bottle a feed names is another baby's: she moved the feed to this one, so it isn't from that bottle. */
export function othersBottle(feed: Pick<Row, "data" | "child_id">, records: readonly Row[], saved?: Pick<Row, "child_id">) {
  const bottle = feed.data.from_bottle ? records.find((row) => row.id === feed.data.from_bottle) : undefined, whose = bottle ?? saved;
  return !!feed.data.from_bottle && !!whose && whose.child_id !== feed.child_id;
}

export const amountWords = (amount: number, unit: BottleSize["unit"]) => `${Number(amount.toFixed(2))}${nbsp}${unit === "oz" ? "oz" : "mL"}`;
const minutesLeft = (left: BottleLeftover) => Math.max(1, Math.ceil(left.msLeft / 60_000));

/** "Bottle good for 42 min · 25 mL left". Whole minutes, rounded up, so it never says 0 while it's still good. */
export function leftoverLine(left: BottleLeftover) {
  return left.expired ? `Bottle past 1 hour · Toss the ${amountWords(left.amount, left.unit)} left`
    : `Bottle good for ${minutesLeft(left)}${nbsp}min · ${amountWords(left.amount, left.unit)} left`;
}

/** For VoiceOver, read when she reaches it rather than every tick. */
export function leftoverSpoken(left: BottleLeftover) {
  const shown = Number(left.amount.toFixed(2)),
    amount = `${shown} ${left.unit === "oz" ? (shown === 1 ? "ounce" : "ounces") : (shown === 1 ? "milliliter" : "milliliters")}`;
  if (left.expired) return `Leftover bottle is past 1 hour. Toss the ${amount} left.`;
  const minutes = minutesLeft(left);
  return `Leftover bottle, ${amount}, good for ${minutes} more ${minutes === 1 ? "minute" : "minutes"}.`;
}

/** The longest the line can be, to hold its room, so the card never changes height as it ticks or goes (UI-07). */
export const leftoverRoom = `Bottle past 1 hour · Toss the 999.99${nbsp}mL left`;
