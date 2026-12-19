import type { CareStats, StatsDay } from "./care-stats";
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

function period(days: StatsDay[]) {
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
    // Preserve the amounts as logged. A missing unit bucket isn't a zero-volume bottle.
    bottles: [ml && `${ml} mL`, oz && `${oz} oz`].filter(Boolean).join(" + "),
  };
}

export type Period = ReturnType<typeof period>;

/** An average over the days something was logged, so a period with gaps isn't read as one that went quiet. */
export const perDay = (total: number, days: number) => (days ? Math.round(total / days * 10) / 10 : null);

/** Bottle amounts a day, in the units they were logged in. Feed days are the base, so a nursing-only day counts as no bottle. */
export function dailyBottles(p: Period) {
  const days = p.feedingDays;
  return days ? [p.ml && `${Math.round(p.ml / days)} mL`, p.oz && `${perDay(p.oz, days)} oz`].filter(Boolean).join(" + ") : "";
}

/** A single child-scoped response keeps both periods on the same snapshot. */
export function compareDays(stats: CareStats, today: string, size: number) {
  const first = trendRange(today, size).from;
  if (!stats.complete || stats.days.length !== size * 2 ||
    stats.days.some((day, i) => day.partial || day.date !== addDays(first, i))) return null;
  return [period(stats.days.slice(size)), period(stats.days.slice(0, size))] as const;
}

export function countChange([recent, earlier]: readonly [Period, Period], label: CountLabel) {
  const covered = label === "Feeds" ? "feedingDays" : "diaperDays";
  if (recent[covered] !== recent.size || earlier[covered] !== earlier.size) return null;
  const difference = recent.count(label) - earlier.count(label);
  if (!difference) return "Same number logged";
  return `${Math.abs(difference)} ${difference > 0 ? "more" : "fewer"} logged`;
}
