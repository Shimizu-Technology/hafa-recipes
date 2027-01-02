import type { BabyRecord, RecordData } from "./models";

export const spitUpTypes = [{ value: "spit_up", label: "Spit-up" }, { value: "vomit", label: "Vomit" }] as const;
export const spitUpSizes = [{ value: "small", label: "Small" }, { value: "half", label: "About half" }, { value: "most", label: "Most of the feed" }] as const;
export const spitUpSize = (data: RecordData) => spitUpSizes.find(({ value }) => value === data.size)?.label ?? "";
export const spitUpFlags = (data: RecordData) => [data.bile && "Green or yellow", data.blood && "Blood"].filter(Boolean).join(" · ");
export const spitUpLabel = (data: RecordData) => data.type === "vomit" ? "Vomit" : "Spit-up";
export const spitUpLine = (data: RecordData) => [spitUpLabel(data), spitUpSize(data), spitUpFlags(data)].filter(Boolean).join(" · ");

type Event = Pick<BabyRecord, "id" | "child_id" | "occurred_at" | "data">;
const hour = 3_600_000;
export function spitUpWindow(at: string, hoursBefore: number, hoursAfter = 0) {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return undefined;
  return { occurred_from: new Date(time - hoursBefore * hour).toISOString(), occurred_to: new Date(time + hoursAfter * hour + 1).toISOString() };
}

export function feedsBeforeSpitUp(rows: readonly BabyRecord[], event: Event) {
  const at = Date.parse(event.occurred_at);
  return rows.filter((row) => row.kind === "feeding" && !!event.child_id && row.child_id === event.child_id && Date.parse(row.occurred_at) <= at)
    .sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at));
}

/** Undefined follows the time being logged. Null is an explicit choice and stays empty. */
export function spitUpFeedId(event: Event, feeds: readonly BabyRecord[], existing = false): string | null {
  if (event.data.feed_id !== undefined || existing) return event.data.feed_id ?? null;
  return feedsBeforeSpitUp(feeds, event).find((feed) => Date.parse(feed.occurred_at) >= Date.parse(event.occurred_at) - 2 * hour)?.id ?? null;
}

export function linkedToFeed(event: BabyRecord, feed: BabyRecord, personalSpace?: string | null) {
  return event.kind === "spit_up" && feed.kind === "feeding" && !!event.child_id &&
    event.child_id === feed.child_id && (event.space_id ?? personalSpace) === (feed.space_id ?? personalSpace) && event.data.feed_id === feed.id;
}

/** Why an entry asks for a call: green or yellow, blood, or the third forceful vomit in a day. */
export type SpitUpCall = "bile" | "blood" | "vomits";
/**
 * Family release only. Exact health wording needs clinician review before public release, as in fever-call.ts. Green or
 * yellow comes before blood, since only it adds where to go (`spitUpErLine`).
 */
export function spitUpCall(event: Event, rows: readonly BabyRecord[]): SpitUpCall | null {
  if (event.data.bile) return "bile";
  if (event.data.blood) return "blood";
  return thirdVomit(event, rows) ? "vomits" : null;
}
function thirdVomit(event: Event, rows: readonly BabyRecord[]) {
  if (event.data.type !== "vomit" || !event.child_id) return false;
  const at = Date.parse(event.occurred_at);
  const nearby = new Map([[event.id, at]]);
  for (const row of rows) {
    const time = Date.parse(row.occurred_at);
    if (row.kind === "spit_up" && row.child_id === event.child_id && row.id !== event.id &&
        row.data.type === "vomit" && Math.abs(time - at) < 24 * hour) nearby.set(row.id, time);
  }
  // A backdated third event may have happened before the other two.
  const times = [...nearby.values()].sort((a, b) => a - b);
  return times.some((time, index) => index >= 2 && time >= at && times[index - 2] <= at && time - times[index - 2] < 24 * hour);
}

export function validSpitUpTime(at: string, now = Date.now()) {
  const time = Date.parse(at);
  return Number.isFinite(time) && time <= now + 60_000;
}

export function spitUpFeedDetail(record: BabyRecord, rows: readonly BabyRecord[], clock: (at: string) => string, personalSpace?: string | null) {
  if (!record.child_id || !record.data.feed_id) return "";
  const feed = rows.find(row => row.id === record.data.feed_id && linkedToFeed(record, row, personalSpace));
  return feed ? `After feed at ${clock(feed.occurred_at)}` : "Linked feed";
}

export interface SpitUpCounts { count: number; vomits: number; most: number; flagged: number }

export function countSpitUps(rows: readonly BabyRecord[]): SpitUpCounts {
  const events = rows.filter(row => row.kind === "spit_up");
  return { count: events.length, vomits: events.filter(row => row.data.type === "vomit").length,
    most: events.filter(row => row.data.size === "most").length, flagged: events.filter(row => spitUpFlags(row.data)).length };
}

export function spitUpCountsLine(counts?: SpitUpCounts) {
  if (!counts) return "";
  const { count, vomits, most, flagged } = counts, spitUps = count - vomits;
  return [spitUps > 0 && `${spitUps} spit-up${spitUps === 1 ? "" : "s"}`, vomits > 0 && `${vomits} vomit${vomits === 1 ? "" : "s"}`,
    most > 0 && `${most} most of a feed`, flagged > 0 && `${flagged} with blood or green/yellow`].filter(Boolean).join(" · ");
}
