import type { BabyRecord } from "./models";
import { useTodayCare } from "@/lib/today-care";
import type { PatternKind } from "./daily-patterns";

/**
 * Feeds, diapers and sleep logged for one baby between two instants, for busiest times. One read each keeps a week of
 * one activity inside a single page, so "another phone changed logs" only shows when it might apply.
 */
export function usePatternRecords(child: string, start: string, end: string, skip = false) {
  const read = (one: PatternKind) => ({ kinds: [one], child, occurred_from: start, occurred_to: end, pages: 10, limit: 1000, poll: false, skip,
    accepts: (row: BabyRecord) => row.kind === one && row.child_id === child && Date.parse(row.occurred_at) >= Date.parse(start) && Date.parse(row.occurred_at) < Date.parse(end) });
  const reads = [useTodayCare(read("feeding")), useTodayCare(read("diaper")), useTodayCare(read("sleep"))];
  return { all: reads.flatMap(one => one.all), read: reads.every(one => one.read), loading: reads.some(one => one.loading),
    error: reads.find(one => one.error)?.error ?? "", incomplete: reads.some(one => one.incomplete), stale: reads.some(one => one.stale),
    multiPage: reads.some(one => one.multiPage), refresh: async () => { await Promise.all(reads.map(one => one.refresh())); } };
}
