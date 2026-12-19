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
    count: (label: CountLabel) => sum(counts[label]),
    nursing: sum(d => d.feeding.breast_minutes),
    // One unit for both periods, so they compare by eye. A missing unit bucket isn't a zero-volume bottle.
    bottles: bottleTotal({ ml, oz }, unit),
  };
}

export type Period = ReturnType<typeof period>;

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
