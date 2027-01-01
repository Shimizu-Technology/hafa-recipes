import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";
import { activeInterval } from "./active-timers";
import { useFocusEffect } from "expo-router";
import { useBaby } from "./context";
import { otherDays } from "./care-days";
import { spacesLive } from "./spaces";
import type { SettlingChange } from "./care-summary";
import { askingAgain, mutationRecordId } from "./outbox";
import type { DeviceState } from "./models";
import type { CareDay } from "./tracker";

export const summaryPollMs = 15_000;

/**
 * `/care/summary` for a range of calendar days, looked up by day. It's undefined until it answers, and days then come
 * from this phone. Reads again on focus and whenever a queued change leaves, because that change is now in its totals,
 * and when another phone's changes arrive: on a timer if the API can't say when.
 */
export function useCareSummary(childId: string | null, from: string, to: string, { poll = false } = {}) {
  const b = useBaby(), key = JSON.stringify([b.owner, b.state.bootstrap?.generation, childId, from, to]),
    waiting = b.state.outbox.length,
    [answer, setAnswer] = useState<{ key: string; days: Record<string, CareDay> } | null>(null),
    asked = useRef(0), shown = useRef(0), timed = poll && !spacesLive(b.state.bootstrap), tick = b.changeTick ?? 0;
  useFocusEffect(useCallback(() => {
    let active = true;
    const read = () => {
      // Answers can come back out of order. Only a newer question's answer replaces what's on screen.
      const ticket = ++asked.current;
      return b.api.careSummary(from, to, childId).then((result) => {
        if (!active || ticket < shown.current) return;
        shown.current = ticket;
        setAnswer({ key, days: Object.fromEntries(result.days.map((day) => [day.date, day])) });
      }).catch(() => undefined);
    };
    void read();
    // The timer rests while the app isn't in front, and reads once on coming back.
    const stop = timed ? activeInterval(() => { if (AppState.currentState === "active") void read(); }, summaryPollMs, true) : undefined;
    return () => { active = false; stop?.(); };
  }, [key, waiting, timed, tick]));
  return answer?.key === key ? answer.days : undefined;
}

/**
 * Changes that left the queue since `days` (`useCareSummary`'s answer) was asked for, so its totals may not have them:
 * `dayOverlay` counts them from this phone until the next answer. Without this a feed dropped out of the day's count
 * between being sent and being counted.
 */
export function useSettling(days: Record<string, CareDay> | undefined): readonly SettlingChange[] {
  const { state } = useBaby(), last = useRef<Pick<DeviceState, "outbox" | "records">>(state), shown = useRef(days),
    left = useRef<readonly (SettlingChange & { change: string })[]>([]);
  // An answer clears what left before it was asked for, which is everything held here unless something left just now.
  if (shown.current !== days) { shown.current = days; left.current = []; }
  if (last.current.outbox !== state.outbox) {
    const waiting = new Set(state.outbox.map((change) => change.id)), { outbox, records } = last.current;
    const gone = outbox.flatMap((change) => {
      const id = waiting.has(change.id) ? undefined : mutationRecordId(change);
      return id ? [{ change: change.id, id, before: records.find((row) => row.id === id) ?? (change.type === "delete" ? change.record : undefined) }] : [];
    });
    if (gone.length) left.current = [...left.current, ...gone.filter(({ id }) => !left.current.some((one) => one.id === id))];
  }
  last.current = state;
  return left.current;
}

/** Which days hold a note, question, contraction or kick session, by record, read again as `useCareSummary` is. */
export function useOtherDays(childId: string | null, from: string, to: string) {
  const b = useBaby(), timezone = b.state.bootstrap?.profile.timezone, key = JSON.stringify([b.owner, b.state.bootstrap?.generation, childId, from, to]),
    waiting = b.state.outbox.length, tick = b.changeTick ?? 0,
    [answer, setAnswer] = useState<{ key: string; days: ReadonlyMap<string, readonly string[]> } | null>(null);
  useFocusEffect(useCallback(() => {
    let active = true;
    void otherDays(b, childId, from, to, timezone, () => active).then((days) => { if (active) setAnswer({ key, days }); }).catch(() => undefined);
    return () => { active = false; };
  }, [key, waiting, tick]));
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
