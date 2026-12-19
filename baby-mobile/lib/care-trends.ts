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

/**
 * The days a care log began on, as the API counts sleep days: a feed, a diaper, or a sleep that started that day. A
 * sleep's pieces share its record, so one that also lies on the day before carried over from it; on the report's first
 * day, one cut at the report's start did. A sleep still going counts on the day it began. An API without pieces counts
 * every day with sleep minutes, as it did then.
 */
function loggedOn(stats: CareStats) {
  const start = Date.parse(stats.range.start),
    // A sleep still going has no pieces, but it began on its day: the API gives its start on the family's clock.
    asleep = new Set((stats.sleep.open ?? []).map(sleep => sleep.started_at.slice(0, 10)));
  return stats.days.map((day, i) => {
    if (day.feeding.count > 0 || day.diapers.count > 0 || asleep.has(day.date)) return true;
    if (!day.sleep.spans) return day.sleep.total_minutes > 0;
    const before = new Set(stats.days[i - 1]?.sleep.spans?.map(span => span.record_id));
    return day.sleep.spans.some(span => !before.has(span.record_id) && (i > 0 || Date.parse(span.from) > start));
  });
}

function period(days: StatsDay[], logged: boolean[], unit: BottleUnit) {
  const sum = (read: (day: StatsDay) => number) => Math.round(days.reduce((n, day) => n + read(day), 0) * 10) / 10;
  const ml = sum(d => d.feeding.bottle_ml), oz = sum(d => d.feeding.bottle_oz),
    slept = days.filter((d, i) => d.sleep.total_minutes > 0 && logged[i]);
  return {
    from: days[0].date, to: days[days.length - 1].date, size: days.length,
    feedingDays: days.filter(d => d.feeding.count > 0).length,
    diaperDays: days.filter(d => d.diapers.count > 0).length,
    // A day whose only sleep ran on from the night before isn't a sleep day, and its minutes stay out of the average.
    sleepDays: slept.length,
    sleep: sum(d => (slept.includes(d) ? d.sleep.total_minutes : 0)),
    // Every minute the period's bars show, a night carried over into it included.
    sleepShown: sum(d => d.sleep.total_minutes),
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
  const logged = loggedOn(stats);
  return [period(stats.days.slice(size), logged.slice(size), unit), period(stats.days.slice(0, size), logged.slice(0, size), unit)] as const;
}

export function countChange([recent, earlier]: readonly [Period, Period], label: CountLabel) {
  const covered = label === "Feeds" ? "feedingDays" : "diaperDays";
  if (recent[covered] !== recent.size || earlier[covered] !== earlier.size) return null;
  const difference = recent.count(label) - earlier.count(label);
  if (!difference) return "Same number logged";
  return `${Math.abs(difference)} ${difference > 0 ? "more" : "fewer"} logged`;
}
