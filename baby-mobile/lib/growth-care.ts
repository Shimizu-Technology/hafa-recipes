import { useTodayCare } from "@/lib/today-care";

/** The same scoped growth history powers the chart and Tracker's latest readings. */
export function useGrowthCare(child: string | null, skip = false) {
  return useTodayCare({ kinds: ["growth"], pages: 5, limit: 500, poll: false, child, skip });
}
