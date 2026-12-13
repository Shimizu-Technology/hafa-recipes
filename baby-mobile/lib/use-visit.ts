import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { ApiError } from "./api";
import { currentListRows } from "./changes";
import { useBaby } from "./context";
import type { BabyRecord, Kind } from "./models";
import { allPages } from "./use-events";
import { readRecord, RecordReadInterrupted } from "./record-read";
import { withVisitRows } from "./visits";

/**
 * What a visit's screen has to hold: this visit's own questions, notes, measurements and shots, asked for by its id so private
 * journal entries aren't read to find them, and with `loose`, every question, for the ones she can add.
 */
export function visitReads(id: string, loose: boolean) {
  const kinds: Kind[] = loose ? ["question", "journal", "growth", "custom"] : ["question"];
  return [
    // A current API also sends her own private notes from it, which only her phone can read, and they're kept as they come.
    // An API from before them leaves them out of a complete answer, so they're never counted as this read's to drop: her
    // personal space's own sync takes one away when it's gone.
    { filters: { kinds, event_id: id }, belongs: (row: BabyRecord) => row.data.event_id === id && kinds.includes(row.kind) },
    ...(loose ? [{ filters: { kind: "question" as const }, belongs: (row: BabyRecord) => row.kind === "question" }] : []),
  ];
}
/** Keeps this phone's copy of them, read on focus, however old they are, so they're here with no signal. */
export function useVisitRecords(id: string | undefined, loose = false) {
  const b = useBaby(), latest = useRef(b);
  latest.current = b;
  useFocusEffect(useCallback(() => {
    if (!id) return;
    let active = true;
    const account = latest.current, lease = account.api.lease(), generation = account.state.bootstrap?.generation;
    void (async () => {
      for (const { filters, belongs } of visitReads(id, loose)) {
        const arrivalVersion = account.state.laborArrivalVersion;
        const rows = await allPages((page) => account.api.records({ ...filters, ...page }));
        if (!active || !account.current()) return;
        await account.commit((state) => {
          account.api.assertLease(lease);
          if (state.bootstrap?.generation !== generation) return state;
          const current = currentListRows(state, rows, arrivalVersion);
          return withVisitRows(state, belongs, current, current.length === rows.length && arrivalVersion === state.laborArrivalVersion);
        });
      }
    })().catch(() => undefined);
    return () => { active = false; };
  }, [id, loose, b.state.bootstrap?.generation]));
}

/** Occurrence lists omit the event's space; resolve it before offering a write. */
export function useVisitEvent(id: string | undefined) {
  const b = useBaby(), event = id ? b.records.find((row) => row.id === id && row.kind === "event") : undefined,
    [failure, setFailure] = useState<"missing" | "interrupted" | "retrying">(), [attempt, setAttempt] = useState(0), [, redraw] = useState(0), latest = useRef(b);
  latest.current = b;
  useEffect(() => {
    if (!id || event && !event.cache_partial) return;
    let active = true; setFailure(prior => prior === "retrying" ? prior : undefined);
    const account = latest.current, current = () => active && account.current();
    void readRecord(account, id, current).then((shown) => {
      if (!current()) return;
      if (shown) { setFailure(undefined); redraw((value) => value + 1); }
      else setFailure("missing");
    }).catch(error => {
      const transient = error instanceof RecordReadInterrupted ||
        (error instanceof ApiError && (error.status === 0 || error.status === 429 || (error.local && error.status === 410) || error.status >= 500));
      if (current()) setFailure(transient ? "interrupted" : "missing");
    });
    return () => { active = false; };
  }, [id, attempt, event?.id, event?.cache_partial, b.state.bootstrap?.generation]);
  const retrying = failure === "retrying";
  const retry = () => {
    if (retrying) return;
    setFailure("retrying");
    setAttempt(n => n + 1);
  };
  return { event, unavailable: !!failure, retrying, retry: retrying || failure === "interrupted" ? retry : undefined };
}
