import { useSyncExternalStore } from "react";
import { customProblem, type StatsChoice } from "./care-stats";
import { addDays, dayRange, recordDay } from "./tracker";
import type { StatRange } from "./stat-details";

/**
 * Stats' range and the custom dates being picked, kept for Stats and the logs it opens. A range chosen on either page
 * shows on both, so going back never finds the old one.
 */
export type SharedStatsChoice = { choice: StatsChoice; custom: { from: string; to: string } | null };

let shared: SharedStatsChoice = { choice: { range: "7d" }, custom: null };
const watchers = new Set<() => void>();
const watch = (told: () => void) => { watchers.add(told); return () => { watchers.delete(told); }; };
const read = () => shared;

export function setStatsChoice(next: Partial<SharedStatsChoice>) {
  shared = { ...shared, ...next };
  watchers.forEach((told) => told());
}
export const useStatsChoice = () => useSyncExternalStore(watch, read, read);
/** Back to 7 days and no dates of hers, at every sign-in boundary: one account's dates never open another's Stats. */
export function clearStatsChoice() {
  shared = { choice: { range: "7d" }, custom: null };
  watchers.forEach((told) => told());
}

/** Two weeks to today until she picks her own dates. */
export const customDraft = (custom: SharedStatsChoice["custom"], today: string) => custom ?? { from: addDays(today, -13), to: today };

/**
 * The window the API's `/care/stats` reads for this choice, worked out on this phone: the last 24 hours, the last N full
 * days plus today so far, or her dates with today ending now. Nothing for dates the API would refuse.
 */
export function choiceWindow(choice: StatsChoice, now: Date, zone?: string | null): StatRange | null {
  const to = now.getTime(), today = recordDay(now.toISOString(), zone);
  if (choice.range === "24h") return { from: to - 86_400_000, to, statsFrom: to - 86_400_000 };
  if (choice.range !== "custom") {
    const from = Date.parse(dayRange(addDays(today, -Number(choice.range.slice(0, -1))), zone).from);
    return { from, to, statsFrom: from };
  }
  if (customProblem(choice.from, choice.to, today)) return null;
  const from = Date.parse(dayRange(choice.from, zone).from), end = choice.to < today ? Date.parse(dayRange(choice.to, zone).to) : to;
  // Today only, at the stroke of midnight, has nothing in it yet.
  if (!Number.isFinite(from) || !Number.isFinite(end) || end <= from) return null;
  return { from, to: end, statsFrom: from };
}
