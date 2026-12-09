import { useEffect } from "react";
import * as Crypto from "expo-crypto";
import { useBaby } from "@/lib/context";
import { reconcileBirth } from "../lib/birth-sync";
import { withPendingBirths } from "../lib/outbox";

/**
 * Puts what the Birth record says (a Hep B shot, a going-home weight) into Shots and Growth on a parent's phone, once the
 * profile is fresh: for details the birth screen or an older build saved, and for the other parent's. Nothing at all
 * while nothing's needed, and nothing that retries: each fixed id is tried once on this phone (`reconcileBirth`).
 */
export function BirthSyncRunner() {
  const b = useBaby(), children = b.state.bootstrap?.children, records = b.records, fresh = b.ready && b.bootstrapFresh();
  useEffect(() => {
    if (!fresh) return;
    const ids = (withPendingBirths(b.latest()).bootstrap?.children ?? []).map((child) => child.id),
      all = (state: ReturnType<typeof b.latest>) => ids.reduce((next, id) => reconcileBirth(next, id, Crypto.randomUUID), state);
    // Worked out first on what's held, so a phone with nothing to do writes nothing.
    const before = b.latest();
    if (all(before) === before) return;
    void b.commit(all).then(() => b.sync()).catch(() => undefined);
  }, [fresh, children, records]);
  return null;
}
