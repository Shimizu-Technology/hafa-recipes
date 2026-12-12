import { optimisticRecord, type BabyRecord } from "./models";

/**
 * Leon's phone on Dec 12, rebuilt from what he saw at 8:23 PM in Guam: timing began at 5:15 PM, 35 contractions, a
 * 49:50 gap after 6:05 PM, 16 in the last hour about 3:32 apart, the last 10 minutes about 2 minutes apart, about 0:39
 * long, a few logged short (0:14, 0:20, 0:21). Before this change the timer said "Avg apart 5:28" for it.
 */
export const leonTimeZone = "Pacific/Guam";
/** 8:23 PM in Guam (UTC+10), Dec 12 2026. */
export const leonNow = new Date("2026-12-12T10:23:00.000Z");
const guam = (clock: string) => new Date(`2026-12-12T${clock}+10:00`).getTime();
/** [start, seconds long], oldest first. */
export const leonTimes: readonly (readonly [string, number])[] = [
  // 5:15 to 6:05 PM, about 4:30 apart.
  ["17:15:00", 35], ["17:19:30", 40], ["17:24:10", 42], ["17:28:40", 38], ["17:33:10", 14], ["17:37:50", 41],
  ["17:42:20", 39], ["17:46:50", 44], ["17:51:30", 37], ["17:56:00", 40], ["18:00:40", 43], ["18:05:10", 38],
  // The 49:50 break, then 6:55 to 7:22 PM, 4:30 apart: the hour before the last.
  ["18:55:00", 40], ["18:59:30", 42], ["19:04:00", 21], ["19:08:30", 45], ["19:13:00", 41], ["19:17:30", 44], ["19:22:00", 40],
  // The last hour: 16, from 7:28 to 8:21 PM, closing to 2 minutes apart.
  ["19:28:00", 38], ["19:33:00", 42], ["19:37:50", 20], ["19:42:30", 44], ["19:47:00", 41], ["19:51:20", 39], ["19:55:30", 45], ["19:59:30", 37],
  ["20:03:20", 43], ["20:07:10", 40], ["20:11:00", 38], ["20:13:00", 42], ["20:15:00", 36], ["20:17:00", 44], ["20:19:00", 41], ["20:21:00", 34],
];
/** The rows, newest first, as the timer lists them: each one stopped, on the baby "baby". */
export function leonRows(child = "baby"): BabyRecord[] {
  return leonTimes.map(([clock, seconds], index) => {
    const start = guam(clock);
    return { ...optimisticRecord({ id: `dec12-${String(index).padStart(2, "0")}`, kind: "contraction", title: "Contraction", body: "", child_id: child,
      occurred_at: new Date(start).toISOString(), data: { end_at: new Date(start + seconds * 1000).toISOString() } }), revision: 1 };
  }).reverse();
}

/**
 * The same night, a little later (Leon, Dec 12): five more, two marked strong. 8:28 to 8:46 PM is 17:57, under the
 * 20-minute break, so it's spacing, not a break. [start, seconds long, strength].
 */
export const leonLaterNow = new Date("2026-12-12T11:00:00.000Z");
export const leonLaterTimes: readonly (readonly [string, number, "strong" | undefined])[] = [
  ["20:28:03", 32, undefined], ["20:46:00", 57, "strong"], ["20:50:00", 44, undefined], ["20:55:00", 58, "strong"], ["20:58:00", 11, undefined],
];
/** All 40, newest first: the 35 above, then these five with her marks. */
export function leonLaterRows(child = "baby"): BabyRecord[] {
  const later = leonLaterTimes.map(([clock, seconds, strength], index) => {
    const start = guam(clock);
    return { ...optimisticRecord({ id: `dec12-later-${index}`, kind: "contraction", title: "Contraction", body: "", child_id: child,
      occurred_at: new Date(start).toISOString(), data: { end_at: new Date(start + seconds * 1000).toISOString(), ...(strength ? { strength } : {}) } }), revision: 1 };
  }).reverse();
  return [...later, ...leonRows(child)];
}

/** Leon's whole day (item 8): the first strong one alone at 4:21 AM, 0:52 long, then the 35 from 5:15 PM. */
export function leonDayRows(child = "baby"): BabyRecord[] {
  const start = guam("04:21:00");
  return [...leonRows(child), { ...optimisticRecord({ id: "dec12-early", kind: "contraction", title: "Contraction", body: "", child_id: child,
    occurred_at: new Date(start).toISOString(), data: { end_at: new Date(start + 52_000).toISOString() } }), revision: 1 }];
}
/**
 * Earlier days, newest first: one stretch a day of `count` contractions 6 minutes apart from 1:10 PM Guam, for `days`
 * days before Dec 12, and on Dec 10 a second stretch from 11:50 PM running past midnight into Dec 11.
 */
export function earlierDayRows(days: number, count = 3, child = "baby", first = 1): BabyRecord[] {
  const rows: BabyRecord[] = [];
  for (let back = first; back < first + days; back++) {
    const day = new Date(Date.UTC(2026, 11, 12 - back)).toISOString().slice(0, 10);
    const at = (clock: string) => new Date(`${day}T${clock}+10:00`).getTime();
    const stretch = (from: number, prefix: string) => Array.from({ length: count }, (_, k) => from + k * 6 * 60_000).map((start, k) => ({
      ...optimisticRecord({ id: `${prefix}-${k}`, kind: "contraction", title: "Contraction", body: "", child_id: child, occurred_at: new Date(start).toISOString(),
        data: { end_at: new Date(start + 45_000).toISOString() } }), revision: 1 }));
    rows.push(...stretch(at("13:10:00"), `d${back}`));
    if (day === "2026-12-10") rows.push(...stretch(at("23:50:00"), "midnight"));
  }
  return rows.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
}
