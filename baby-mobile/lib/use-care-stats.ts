import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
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
    read = useCallback(() => {
      if (!choice) return Promise.resolve();
      const ticket = ++asked.current, fetchedAt = new Date();
      setReading(true);
      return b.api.careStats(choice, childId).then(
        (stats) => {
          if (ticket !== asked.current) return;
          setReading(false);
          setAnswer({ key, queue, stats, fetchedAt });
          return stats;
        },
        // What's on screen stays, with word of when it's from.
        (e) => {
          if (ticket !== asked.current) return;
          setReading(false);
          setAnswer((prior) => ({ ...(prior?.key === key ? prior : { key }), error: messageFor(e) }));
        });
    }, [key, queue]);
  const latestRead = useRef(read);
  latestRead.current = read;
  // Only while it's on screen and the app is in front. Coming back to either reads anyway.
  useEffect(() => {
    if (seenTick.current === tick) return;
    seenTick.current = tick;
    if (!shown.current || !choice) return;
    const timer = setTimeout(() => { if (shown.current && AppState.currentState === "active") void latestRead.current(); }, statsChangeWaitMs);
    return () => clearTimeout(timer);
  }, [tick]);
  useFocusEffect(useCallback(() => {
    void read();
    shown.current = true;
    if (!choice) return () => { asked.current++; shown.current = false; };
    const timer = rolling ? setInterval(() => { if (AppState.currentState === "active") void read(); }, rollingPollMs) : undefined,
      back = AppState.addEventListener("change", (state) => { if (state === "active") void read(); });
    return () => { asked.current++; shown.current = false; clearInterval(timer); back.remove(); };
  }, [read, rolling]));
  const current = answer?.key === key ? answer : undefined;
  return { stats: current?.stats, queueCurrent: !reading && current?.queue === queue, fetchedAt: current?.fetchedAt, error: current?.error, loading: !!choice && !current, refresh: read };
}
