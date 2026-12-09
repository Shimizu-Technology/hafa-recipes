import { useEffect, useRef, useState } from "react";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { reconcileBirths } from "../lib/birth-sync";
import { undoWindow } from "../lib/running-feed";

/**
 * Puts what the Birth record says (a Hep B shot, a going-home weight) into Shots and Growth on a parent's phone: for
 * details the birth screen or an older build saved, and for the other parent's. Only once a whole sync pass has run
 * since the profile was read (so the other phone's rows are here), online, with no pages or reset still to come, and
 * never for a birth still being saved or inside its Undo. Nothing at all while nothing's needed, and nothing that
 * retries: each fixed id is tried once on this phone (`reconcileBirth`).
 */
export function BirthSyncRunner() {
  const b = useBaby(), fresh = b.ready && b.bootstrapFresh(), changes = b.state.changes,
    // A pass seen running since the profile was read, and then finished: the records and changes it pulled are in.
    pass = useRef<"none" | "running" | "done">("none"),
    // When this phone last saw each baby's birth change queued, so its Undo window is waited out even after it's sent.
    seen = useRef(new Map<string, number>()), [tick, setTick] = useState(0);
  if (!fresh) pass.current = "none";
  else if (b.syncing) pass.current = "running";
  else if (pass.current === "running") pass.current = "done";
  const ready = pass.current === "done" && b.online && !b.syncing && !changes?.more && !changes?.resync?.length;
  useEffect(() => {
    const now = Date.now(), window = undoWindow(true);
    for (const m of b.latest().outbox) if (m.type === "child_birth") seen.current.set(m.child_id, now);
    // Come back once the last birth seen is past its Undo window.
    const last = Math.max(0, ...seen.current.values()), wait = last + window - now;
    const timer = wait > 0 ? setTimeout(() => setTick((value) => value + 1), wait + 50) : undefined;
    if (ready) {
      const before = b.latest(), all = (state: typeof before) => reconcileBirths(state, Crypto.randomUUID, Date.now(), seen.current, window);
      // Worked out first on what's held, so a phone with nothing to do writes nothing.
      if (all(before) !== before) void b.commit(all).then(() => b.sync()).catch(() => undefined);
    }
    return () => clearTimeout(timer);
  }, [ready, b.state.bootstrap?.children, b.records, b.state.outbox, b.state.pendingNews, tick]);
  return null;
}
