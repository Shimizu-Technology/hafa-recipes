import { useSyncExternalStore } from "react";
import { customProblem, type StatsChoice } from "./care-stats";
import { addDays, dayRange, keyDate, recordDay } from "./tracker";
import type { StatRange } from "./stat-details";

const unitDays = { day: 1, week: 7, month: 30 } as const;
export type StatsUnit = keyof typeof unitDays;
/**
 * What Stats shows: one calendar day, or the 7 or 30 days around it, or dates of hers. `day` is null for today, so a
 * phone left on Stats past midnight moves on with the day.
 */
export type StatsView = { unit: StatsUnit; day: string | null } | { unit: "custom"; from: string; to: string };
/**
 * Stats' view and the custom dates being picked, kept for Stats and the logs it opens. A day or range chosen on either
 * page shows on both, so going back never finds the old one.
 */
export type SharedStatsChoice = { view: StatsView; custom: { from: string; to: string } | null };

const start = (): SharedStatsChoice => ({ view: { unit: "day", day: null }, custom: null });
let shared = start();
const watchers = new Set<() => void>();
const watch = (told: () => void) => { watchers.add(told); return () => { watchers.delete(told); }; };
const read = () => shared;

export function setStatsChoice(next: Partial<SharedStatsChoice>) {
  shared = { ...shared, ...next };
  watchers.forEach((told) => told());
}
export const useStatsChoice = () => useSyncExternalStore(watch, read, read);
/** Back to today and no dates of hers, at every sign-in boundary: one account's dates never open another's Stats. */
export function clearStatsChoice() { setStatsChoice(start()); }

/** Two weeks to today until she picks her own dates. */
export const customDraft = (custom: SharedStatsChoice["custom"], today: string) => custom ?? { from: addDays(today, -13), to: today };

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
/**
 * The calendar days a view shows, inclusive. Weeks and months are 7 and 30 days counted back from today, not calendar
 * ones, so the newest is never a nearly empty Sunday or 1st, and stepping back never overlaps or skips a day.
 */
export function viewDays(view: StatsView, today: string) {
  if (view.unit === "custom") return { from: view.from, to: view.to };
  const size = unitDays[view.unit], back = view.day ? Math.max(0, Math.floor(daysBetween(view.day, today) / size)) : 0, to = addDays(today, -back * size);
  return { from: addDays(to, 1 - size), to };
}
/** One calendar day, which has totals and no averages or bars. */
export function singleDay(view: StatsView, today: string) {
  const { from, to } = viewDays(view, today);
  return from === to ? from : null;
}
/** Nothing newer to step to. */
export const atLatest = (view: StatsView, today: string) => viewDays(view, today).to >= today;
/** What the API is asked for. It answers any calendar days on the family's clock, and ends today at now. */
export const viewChoice = (view: StatsView, today: string): StatsChoice => ({ range: "custom", ...viewDays(view, today) });
/** The same view around another day. Today, or later, is null: it follows the date. */
export const viewAround = (unit: StatsUnit, day: string | null, today: string): StatsView => ({ unit, day: day && day < today ? day : null });
/** One day, 7 days or 30 days earlier (-1) or later (1), never past today. */
export function stepView(view: StatsView, today: string, by: -1 | 1): StatsView {
  if (view.unit === "custom") return view;
  return viewAround(view.unit, addDays(view.day && view.day < today ? view.day : today, by * unitDays[view.unit]), today);
}

/**
 * Both ends of days all in one past year, with the year once: "Nov 22 – Dec 21, 2025", or "Dec 21–27, 2025" in one month.
 * A phone that writes the day first has both dates whole.
 */
function pastDates(from: string, to: string) {
  const say = (key: string, how: Intl.DateTimeFormatOptions) => keyDate(key).toLocaleDateString(undefined, how),
    month = `${say(to, { month: "short" })} `, start = say(from, { month: "short", day: "numeric" }), end = say(to, { month: "short", day: "numeric", year: "numeric" });
  return from.slice(0, 7) === to.slice(0, 7) && end.startsWith(month) ? `${start}–${end.slice(month.length)}` : `${start} – ${end}`;
}
/** The stepper's words: "Yesterday" over "Sat, Dec 19", "Last 7 days" over "Dec 14 – Dec 20". */
export function viewTitle(view: Exclude<StatsView, { unit: "custom" }>, today: string) {
  const { from, to } = viewDays(view, today), year = (key: string) => (key.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" as const }),
    short = (key: string) => keyDate(key).toLocaleDateString(undefined, { month: "short", day: "numeric", ...year(key) }),
    size = unitDays[view.unit], latest = to === today;
  if (view.unit !== "day") {
    const past = from.slice(0, 4) === to.slice(0, 4) && to.slice(0, 4) !== today.slice(0, 4),
      dates = past ? pastDates(from, to) : `${short(from)} – ${short(to)}`, said = `${short(from)} to ${short(to)}`;
    return latest ? { title: `Last ${size} days`, detail: dates, spoken: `Last ${size} days, ${said}`, note: `Today so far, and the ${size - 1} days before` }
      : { title: dates, detail: `${size} days`, spoken: `${size} days, ${said}`, note: `${size} whole days` };
  }
  const ago = daysBetween(to, today), date = keyDate(to).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", ...year(to) }),
    long = keyDate(to).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", ...year(to) }),
    name = ago === 0 ? "Today" : ago === 1 ? "Yesterday" : null, detail = name ? date : `${ago} days ago`;
  return { title: name ?? date, detail, spoken: name ? `${name}, ${long}` : `${long}, ${detail}`, note: latest ? "So far, since midnight" : "Midnight to midnight" };
}

/**
 * The window the API's `/care/stats` reads for this view, worked out on this phone: whole days on the family's clock,
 * with today ending now. Nothing for dates the API would refuse.
 */
export function choiceWindow(view: StatsView, now: Date, zone?: string | null): StatRange | null {
  const today = recordDay(now.toISOString(), zone), days = viewDays(view, today);
  if (customProblem(days.from, days.to, today)) return null;
  const from = Date.parse(dayRange(days.from, zone).from), end = days.to < today ? Date.parse(dayRange(days.to, zone).to) : now.getTime();
  // Today only, at the stroke of midnight, has nothing in it yet.
  if (!Number.isFinite(from) || !Number.isFinite(end) || end <= from) return null;
  return { from, to: end, statsFrom: from };
}
