import type { CareStats, StatsDay } from "./care-stats";
import { bottleTotal, bottleUnit, type BottleUnit } from "./care-format";
import { addDays } from "./tracker";

export const trendRange = (today: string, size: number) => ({
  range: "custom" as const, from: addDays(today, -2 * size), to: addDays(today, -1),
});

const counts = {
  Feeds: (day: StatsDay) => day.feeding.count,
  Diapers: (day: StatsDay) => day.diapers.count,
  Pee: (day: StatsDay) => day.diapers.pee,
  Poo: (day: StatsDay) => day.diapers.poo,
};
export type CountLabel = keyof typeof counts;

function period(days: StatsDay[], unit: BottleUnit) {
  const sum = (read: (day: StatsDay) => number) => Math.round(days.reduce((n, day) => n + read(day), 0) * 10) / 10;
  const ml = sum(d => d.feeding.bottle_ml), oz = sum(d => d.feeding.bottle_oz);
  return {
    from: days[0].date, to: days[days.length - 1].date, size: days.length,
    feedingDays: days.filter(d => d.feeding.count > 0).length,
    diaperDays: days.filter(d => d.diapers.count > 0).length,
    sleepDays: days.filter(d => d.sleep.total_minutes > 0).length,
    sleep: sum(d => d.sleep.total_minutes),
    ml, oz,
    count: (label: CountLabel) => sum(counts[label]),
    nursing: sum(d => d.feeding.breast_minutes),
    // One unit for both periods, so they compare by eye. A missing unit bucket isn't a zero-volume bottle.
    bottles: bottleTotal({ ml, oz }, unit), unit,
  };
}

export type Period = ReturnType<typeof period>;

/** An average over the days something was logged, so a period with gaps isn't read as one that went quiet. */
export const perDay = (total: number, days: number) => (days ? Math.round(total / days * 10) / 10 : null);

/** Bottle amounts a day, in the one unit both periods share. Feed days are the base, so a nursing-only day counts as no bottle. */
export function dailyBottles(p: Period) {
  const days = p.feedingDays;
  if (!days || !p.bottles) return null;
  const ml = p.ml / days, oz = p.oz / days;
  // Anything in the other unit converts once, from the unrounded average. mL shown beside oz are whole from 10 mL, as elsewhere.
  if (p.unit === "mL" ? oz > 0 : ml > 0) return bottleTotal({ ml: !oz && ml >= 10 ? Math.round(ml) : ml, oz }, p.unit);
  // One unit is shown as is: whole mL, with a tenth under 10 mL and for oz, and never rounded away to nothing.
  const tenth = (n: number) => (n > 0 ? Math.max(0.1, Math.round(n * 10) / 10) : 0);
  return bottleTotal({ ml: ml >= 10 ? Math.round(ml) : tenth(ml), oz: tenth(oz) }, p.unit);
}

/** A single child-scoped response keeps both periods on the same snapshot. */
export function compareDays(stats: CareStats, today: string, size: number) {
  const first = trendRange(today, size).from;
  if (!stats.complete || stats.days.length !== size * 2 ||
    stats.days.some((day, i) => day.partial || day.date !== addDays(first, i))) return null;
  const unit = bottleUnit(stats.days.reduce((all, day) => ({ ml: all.ml + day.feeding.bottle_ml, oz: all.oz + day.feeding.bottle_oz }), { ml: 0, oz: 0 }));
  return [period(stats.days.slice(size), unit), period(stats.days.slice(0, size), unit)] as const;
}

export function countChange([recent, earlier]: readonly [Period, Period], label: CountLabel) {
  const covered = label === "Feeds" ? "feedingDays" : "diaperDays";
  if (recent[covered] !== recent.size || earlier[covered] !== earlier.size) return null;
  const difference = recent.count(label) - earlier.count(label);
  if (!difference) return "Same number logged";
  return `${Math.abs(difference)} ${difference > 0 ? "more" : "fewer"} logged`;
}
