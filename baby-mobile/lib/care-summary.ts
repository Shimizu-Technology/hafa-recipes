import type { BabyRecord, DeviceState } from "./models";
import { mutationRecordId, pendingRecords } from "./outbox";
import { dayRange, dayTotals, mergedMs, onDay, recordDay, type CareDay } from "./tracker";

/** What the API had for each entry this phone has changed, as of its answer. Nothing for one it didn't have yet. */
export type KnownRows = ReadonlyMap<string, BabyRecord | undefined>;
/** The API's copy of an entry, as last heard: a delete can be of one this phone no longer holds. */
export const apiRow = (state: Pick<DeviceState, "records" | "outbox">, id: string) => state.records.find((row) => row.id === id)
  ?? state.outbox.flatMap((change) => (change.type === "delete" && change.record.id === id ? [change.record] : []))[0];

const count = (day: CareDay, kind: "feeding" | "diaper") => (kind === "feeding" ? day.feeding.count : day.diapers.count);

/**
 * The API's days with this phone's changes laid over them, by the same rules. Each entry changed here swaps what the
 * API had when it answered (`known`) for what it is now, so a change that has just been sent counts until the next
 * answer has it. Sleep spans merge, so a day with a queued sleep is summed again: the API's spans for the
 * sleeps not touched, and the queued ones. The total stays the API's if it didn't send spans, because this phone only
 * holds some of the day's sleeps and adding up those would lose the rest.
 */
export function dayOverlay(state: DeviceState, childId: string | null, timeZone?: string | null, now = new Date(), known?: KnownRows) {
  const rows = pendingRecords(state).filter((row) => row.child_id === childId),
    changed = new Map(known);
  for (const change of state.outbox) {
    const id = mutationRecordId(change);
    if (id && !changed.has(id)) changed.set(id, apiRow(state, id));
  }
  const before = [...changed.values()].filter((row) => row?.child_id === childId) as BabyRecord[],
    after = rows.filter((row) => changed.has(row.id));
  return (base: CareDay | undefined, key: string): CareDay => {
    if (!base) return dayTotals(rows, key, timeZone, now);
    if (!before.length && !after.length) return base;
    const was = dayTotals(before, key, timeZone, now), will = dayTotals(after, key, timeZone, now),
      moved = (group: "pee" | "poo" | "dry" | "count") => Math.max(0, base.diapers[group] - was.diapers[group] + will.diapers[group]),
      feeds = Math.max(0, count(base, "feeding") - count(was, "feeding") + count(will, "feeding")),
      diapers = moved("count"),
      sleeps = (list: BabyRecord[]) => list.filter((row) => row.kind === "sleep" && onDay(row, key, timeZone, now)),
      sleeping = sleeps(before).length + sleeps(after).length > 0,
      startedOpen = (list: BabyRecord[]) => sleeps(list).some((row) => !row.data.end_at && recordDay(row.occurred_at, timeZone) === key);
    let sleep = base.sleep, slept = base.dots.includes("sleep") || sleeps(after).length > 0;
    if (sleeping && base.sleep.spans) {
      const { from, to } = dayRange(key, timeZone),
        kept = base.sleep.spans.filter((span) => !changed.has(span.record_id)).map((span) => [span.from, span.to] as const),
        queued = sleeps(after).flatMap((row) => (row.data.end_at ? [[row.occurred_at, row.data.end_at] as const] : [])),
        total_minutes = mergedMs([...kept, ...queued], from, to, now) / 60_000,
        // The API's dot with no minutes is a sleep still going. It stays unless that sleep is the one queued here.
        stillOpen = !base.sleep.total_minutes && base.dots.includes("sleep") && !startedOpen(before);
      sleep = { ...base.sleep, total_minutes };
      slept = total_minutes > 0 || stillOpen || startedOpen(after);
    }
    return { date: key, feeding: { count: feeds }, diapers: { count: diapers, pee: moved("pee"), poo: moved("poo"), dry: moved("dry") }, sleep,
      dots: [feeds && "feeding", diapers && "diaper", slept && "sleep"].filter(Boolean) as string[] };
  };
}
