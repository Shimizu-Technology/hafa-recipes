import { useEffect, useRef, useState } from "react";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { reconcileBirths, undoWindows } from "../lib/birth-sync";
import { undoWindow } from "../lib/running-feed";
import { activeTimeoutAt } from "../lib/active-timers";

/**
 * Puts what the Birth record says (a Hep B shot, a going-home weight) into Shots and Growth on a parent's phone: for
 * details the birth screen or an older build saved, and for the other parent's. Only once a whole sync pass has run
 * cleanly since the profile was read (so the other phone's rows are here), online, with no pages or reset still to come,
 * and never for a birth still being saved or inside its Undo. Nothing at all while nothing's needed, and nothing that
 * retries: each fixed id is tried once on this phone (`reconcileBirth`).
 */
export function BirthSyncRunner() {
  const b = useBaby(), fresh = b.ready && b.bootstrapFresh(), changes = b.state.changes, failed = !!b.error || b.unreachable,
    // A pass seen running since the profile was read, and then finished without a problem: the records and changes it pulled are in.
    pass = useRef<"none" | "running" | "done">("none"),
    // When this phone last saw each baby's birth change queued, on the monotonic clock, so its Undo window is waited out
    // even after it's sent, whatever the wall clock does meanwhile.
    seen = useRef(new Map<string, number>()), [tick, setTick] = useState(0);
  if (!fresh) pass.current = "none";
  else if (b.syncing) pass.current = "running";
  else if (pass.current === "running") pass.current = failed ? "none" : "done";
  const ready = pass.current === "done" && b.online && !b.syncing && !failed && !changes?.more && !changes?.resync?.length;
  useEffect(() => {
    const clock = performance.now();
    // What's rendered and what's held now: a birth that landed between the two is still seen.
    for (const m of [...b.state.outbox, ...b.latest().outbox]) if (m.type === "child_birth") seen.current.set(m.child_id, clock);
    const { recent, wait } = undoWindows(seen.current, clock, undoWindow(true));
    // Come back once the last birth seen is past its Undo window (measured again then, on the monotonic clock), or when the
    // app is next in front if that's later.
    const stop = wait === undefined ? undefined : activeTimeoutAt(() => setTick((value) => value + 1), Date.now() + wait);
    if (ready) {
      const before = b.latest(), all = (state: typeof before) => reconcileBirths(state, Crypto.randomUUID, Date.now(), recent);
      // Worked out first on what's held, so a phone with nothing to do writes nothing.
      if (all(before) !== before) void b.commit(all).then(() => b.sync()).catch(() => undefined);
    }
    return () => stop?.();
  }, [ready, b.state.bootstrap?.children, b.records, b.state.outbox, b.state.pendingNews, tick]);
  return null;
}
