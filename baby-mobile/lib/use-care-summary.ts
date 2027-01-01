import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { activeInterval } from "./active-timers";
import { useFocusEffect } from "expo-router";
import { useBaby } from "./context";
import { otherDays } from "./care-days";
import { spacesLive } from "./spaces";
import { apiRow, type KnownRows } from "./care-summary";
import { askingAgain, mutationRecordId } from "./outbox";
import type { DeviceState } from "./models";
import type { CareDay } from "./tracker";

export const summaryPollMs = 15_000;
/** How long a change that just joined the queue gets to go, before its day is read without waiting for it. */
export const sendingMs = 2_000;

/**
 * What the API had for the entries an answer doesn't settle. Asking (the function this gives back) starts with what's
 * queued then: everything already sent is the answer's own. While that answer is `shown`, each entry that joins the queue
 * is added, as the API had it. Written only in effects, so a render React throws away can't lose one.
 */
export function useKnownRows(state: DeviceState, shown?: KnownRows) {
  const latest = useRef(state), add = (rows: Map<string, ReturnType<typeof apiRow>>, from: DeviceState) => {
    for (const change of from.outbox) {
      const id = mutationRecordId(change);
      if (id && !rows.has(id)) rows.set(id, apiRow(from, id));
    }
    return rows;
  };
  useEffect(() => {
    latest.current = state;
    if (shown) add(shown as Map<string, ReturnType<typeof apiRow>>, state);
  }, [state, shown]);
  return (): KnownRows => add(new Map(), latest.current);
}

/**
 * `/care/summary` for a range of calendar days, looked up by day, with what it knew (`dayOverlay`). `days` is undefined
 * until it answers, and days then come from this phone. Reads again on focus and whenever a queued change leaves, because
 * that change is now in its totals, and when another phone's changes arrive: on a timer if the API can't say when. An
 * answer on its way while the queue changes is dropped, and a new log gets a moment to go first: read beside its own
 * save, a day could have it already while it still shows as queued, and count it twice.
 */
export function useCareSummary(childId: string | null, from: string, to: string, { poll = false } = {}) {
  const b = useBaby(), key = JSON.stringify([b.owner, b.state.bootstrap?.generation, childId, from, to]),
    queue = b.state.outbox.map((change) => change.id).join(), queued = useRef({ reads: "", ids: [] as string[] }),
    [answer, setAnswer] = useState<{ key: string; days: Record<string, CareDay>; asked: KnownRows } | null>(null),
    current = answer?.key === key ? answer : undefined, rowsKnown = useKnownRows(b.state, current?.asked),
    asked = useRef(0), shown = useRef(0), timed = poll && !spacesLive(b.state.bootstrap), tick = b.changeTick ?? 0;
  useFocusEffect(useCallback(() => {
    let active = true;
    const was = queued.current, ids = queue ? queue.split(",") : [], reads = JSON.stringify([key, timed, tick]);
    queued.current = { reads, ids };
    const sending = was.reads === reads && ids.length > was.ids.length && was.ids.every((id) => ids.includes(id));
    const read = () => {
      // Answers can come back out of order. Only a newer question's answer replaces what's on screen.
      const ticket = ++asked.current, had = rowsKnown();
      return b.api.careSummary(from, to, childId).then((result) => {
        if (!active || ticket < shown.current) return;
        shown.current = ticket;
        setAnswer({ key, days: Object.fromEntries(result.days.map((day) => [day.date, day])), asked: had });
      }).catch(() => undefined);
    };
    const wait = sending ? setTimeout(() => { void read(); }, sendingMs) : undefined;
    if (!sending) void read();
    // The timer rests while the app isn't in front, and reads once on coming back.
    const stop = timed ? activeInterval(() => { if (AppState.currentState === "active") void read(); }, summaryPollMs, true) : undefined;
    return () => { active = false; clearTimeout(wait); stop?.(); };
  }, [key, queue, timed, tick]));
  return { days: current?.days, known: current?.asked };
}

/** Which days hold a note, question, contraction or kick session, by record, read again as `useCareSummary` is. */
export function useOtherDays(childId: string | null, from: string, to: string) {
  const b = useBaby(), timezone = b.state.bootstrap?.profile.timezone, key = JSON.stringify([b.owner, b.state.bootstrap?.generation, childId, from, to]),
    queue = b.state.outbox.map((change) => change.id).join(), tick = b.changeTick ?? 0,
    [answer, setAnswer] = useState<{ key: string; days: ReadonlyMap<string, readonly string[]> } | null>(null);
  useFocusEffect(useCallback(() => {
    let active = true;
    void otherDays(b, childId, from, to, timezone, () => active).then((days) => { if (active) setAnswer({ key, days }); }).catch(() => undefined);
    return () => { active = false; };
  }, [key, queue, tick]));
  return answer?.key === key ? answer.days : undefined;
}

/**
 * Everything deleted while this screen has been up. A delete leaves the queue before the next answer comes back, and its
 * dot goes with it. One taken back with Undo leaves the queue too, but its entry is still here, so its dot stays, as it does
 * while she's asked whether to still delete a log the other phone changed.
 */
export function useDeleted() {
  const b = useBaby(), gone = useRef(new Set<string>()), deleting = new Set<string>();
  for (const change of b.state.outbox) if (change.type === "delete" && !askingAgain(change)) { gone.current.add(change.record.id); deleting.add(change.record.id); }
  for (const row of b.state.records) if (gone.current.has(row.id) && !deleting.has(row.id)) gone.current.delete(row.id);
  return gone.current;
}
