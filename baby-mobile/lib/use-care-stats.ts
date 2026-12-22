import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { activeInterval } from "./active-timers";
import { useFocusEffect } from "expo-router";
import { useBaby } from "./context";
import { messageFor } from "./models";
import type { CareStats, StatsChoice } from "./care-stats";

/** A rolling 24 hours loses and gains a minute each minute. */
const rollingPollMs = 60_000;
/** Another phone's changes come in bursts (a page at a time, a pull every few seconds): one read after the burst settles. */
export const statsChangeWaitMs = 1_500;

/**
 * `/care/stats` while Stats is showing, and when it was read. Reads on focus, on coming back to the app, whenever the
 * queue changes, shortly after another phone's changes arrive (`changeTick`), and each minute for a rolling range. Only the API's numbers: `waitingEntries` says what they're missing.
 * The last answer is kept while nothing's chosen, so a range that comes back has its old numbers until `reading` ends.
 */
export function useCareStats(choice: StatsChoice | null, childId: string | null) {
  const b = useBaby(), key = choice && JSON.stringify([b.owner, b.state.bootstrap?.generation, b.state.bootstrap?.profile.timezone, childId, choice]),
    queue = b.state.outbox.map((change) => change.id).join(),
    rolling = choice?.range === "24h",
    [answer, setAnswer] = useState<{ key: string | null; queue?: string; stats?: CareStats; fetchedAt?: Date; error?: string } | null>(null),
    [reading, setReading] = useState(false),
    asked = useRef(0),
    tick = b.changeTick ?? 0,
    seenTick = useRef(tick),
    shown = useRef(false),
    // The read waiting for a burst of changes to settle. Any read meanwhile takes its place.
    waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    // An asked-for read still out (focus, coming back, `refresh`), by its ticket. Doctor Summary checks its totals with one
    // before sharing, so a read for another phone's changes never takes its place: it waits, and goes once that one is back.
    asking = useRef(0),
    after = useRef(false),
    read = useCallback((changed = false) => {
      clearTimeout(waiting.current);
      waiting.current = undefined;
      if (!choice) return Promise.resolve();
      const ticket = ++asked.current, fetchedAt = new Date();
      if (!changed) { asking.current = ticket; after.current = false; }
      setReading(true);
      return b.api.careStats(choice, childId).then(
        (stats) => {
          answered(ticket);
          if (ticket !== asked.current) return;
          setReading(false);
          setAnswer({ key, queue, stats, fetchedAt });
          return stats;
        },
        // What's on screen stays, with word of when it's from.
        (e) => {
          answered(ticket);
          if (ticket !== asked.current) return;
          setReading(false);
          setAnswer((prior) => ({ ...(prior?.key === key ? prior : { key }), error: messageFor(e) }));
        });
    }, [key, queue]);
  const latestRead = useRef(read);
  latestRead.current = read;
  /** Changes waited for the asked-for read: one read for them, after the usual wait. */
  function answered(ticket: number) {
    if (asking.current !== ticket) return;
    asking.current = 0;
    if (after.current) { after.current = false; readForChanges(); }
  }
  // Only while it's on screen and the app is in front. Coming back to either reads anyway.
  function readForChanges() {
    if (!shown.current) return;
    clearTimeout(waiting.current);
    waiting.current = setTimeout(() => {
      waiting.current = undefined;
      if (!shown.current || AppState.currentState !== "active") return;
      if (asking.current) after.current = true;
      else void latestRead.current(true);
    }, statsChangeWaitMs);
  }
  useEffect(() => {
    if (seenTick.current === tick) return;
    seenTick.current = tick;
    if (choice) readForChanges();
  }, [tick]);
  useFocusEffect(useCallback(() => {
    void read();
    if (!choice) return () => { asked.current++; asking.current = 0; };
    shown.current = true;
    // The rolling poll rests while the app isn't in front; coming back reads either way.
    const timer = rolling ? activeInterval(() => { if (AppState.currentState === "active") void read(); }, rollingPollMs) : undefined,
      back = AppState.addEventListener("change", (state) => { if (state === "active") void read(); });
    return () => { asked.current++; asking.current = 0; after.current = false; shown.current = false; clearTimeout(waiting.current); waiting.current = undefined; timer?.(); back.remove(); };
  }, [read, rolling]));
  // Always an asked-for read, whatever a caller passes it.
  const refresh = useCallback(() => read(), [read]), current = answer?.key === key ? answer : undefined;
  return { stats: current?.stats, queueCurrent: !reading && current?.queue === queue, fetchedAt: current?.fetchedAt, error: current?.error, loading: !!choice && !current, reading: !!choice && reading, refresh };
}
