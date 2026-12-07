import { useEffect, useState } from "react";
import type { BabyRecord } from "./models";

type Reader = { records: readonly BabyRecord[]; api: { record: (id: string) => Promise<BabyRecord> } };
/**
 * The titles of the visits entries were measured at. Ones this phone no longer holds (they fall out of what it keeps)
 * are read once by id; one that can't be read, gone or with no signal, has none, and the screen says "At a visit".
 */
export function useVisitTitles(b: Reader, ids: readonly (string | null | undefined)[]) {
  const held = (id: string) => b.records.find((row) => row.id === id && row.kind === "event"),
    [read, setRead] = useState<Record<string, string | null>>({}),
    missing = [...new Set(ids.filter((id): id is string => !!id))].filter((id) => !held(id) && !(id in read)).sort(), key = missing.join();
  useEffect(() => {
    if (!missing.length) return;
    let active = true;
    void Promise.all(missing.map((id) => b.api.record(id).then((row) => [id, row.kind === "event" ? row.title : null] as const, () => [id, null] as const)))
      .then((pairs) => { if (active) setRead((prior) => ({ ...prior, ...Object.fromEntries(pairs) })); });
    return () => { active = false; };
  }, [key]);
  return (id: string) => held(id)?.title ?? read[id] ?? undefined;
}
