import { recordDay } from "./tracker";
import { useEffect, useState } from "react";
import type { BabyRecord } from "./models";

type VisitInfo = Pick<BabyRecord, "title" | "child_id" | "occurred_at"> & { data: Pick<BabyRecord["data"], "timezone" | "completed_test"> };
type Reader = { records: readonly BabyRecord[]; api: { record: (id: string) => Promise<BabyRecord> } };
/**
 * The titles of the visits entries were measured at. Ones this phone no longer holds (they fall out of what it keeps)
 * are read once by id; one that can't be read, gone or with no signal, has none, and the screen says "At a visit".
 */
export function useVisitInfo(b: Reader, ids: readonly (string | null | undefined)[], refresh?: number) {
  const held = (id: string) => b.records.find((row) => row.id === id && row.kind === "event"),
    [read, setRead] = useState<Record<string, VisitInfo | null>>({}),
    uncached = [...new Set(ids.filter((id): id is string => !!id))].filter(id => !held(id)).sort(),
    key = uncached.join(), missing = uncached.filter(id => !(id in read));
  useEffect(() => {
    if (!missing.length) return;
    let active = true;
    void Promise.all(missing.map((id) => b.api.record(id).then((row) => [id, row.kind === "event" ? {
      title: row.title, child_id: row.child_id, occurred_at: row.occurred_at,
      data: { completed_test: row.data.completed_test, timezone: row.data.timezone },
    } : null] as const, (error) => [id, error?.status === 404 || error?.status === 410 ? null : undefined] as const)))
      .then((pairs) => { if (active) setRead((prior) => ({ ...prior, ...Object.fromEntries(pairs.flatMap(([id, value]) => value === undefined ? [] : [[id, value] as const])) })); });
    return () => { active = false; };
  }, [key, refresh]);
  return (id: string) => held(id) ?? read[id] ?? undefined;
}

export function useVisitTitles(b: Reader, ids: readonly (string | null | undefined)[]) {
  const info = useVisitInfo(b, ids);
  return (id: string) => info(id)?.title;
}

/** A linked shot uses the recorded clinic day until its date is corrected. */
export function shotTimeZone(row: BabyRecord, visitInfo: (id: string) => VisitInfo | undefined, profile: string) {
  const visit = typeof row.data.event_id === "string" && visitInfo(row.data.event_id);
  if (!visit || visit.child_id !== row.child_id || !visit.data.completed_test || row.data.visit_time_edited) return profile;
  const zone = visit.data.timezone ?? profile;
  return recordDay(row.occurred_at, zone) === recordDay(visit.occurred_at, zone) ? zone : profile;
}
