import { useEffect, useRef } from "react";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "./models";
import { matchWords, ruleMet, type LaborAlert, type LaborRule } from "./labor-rule";
import type { Voice } from "./labor";
import { alertEffects } from "./labor-alert-effects";

/**
 * The contraction timer's alert for this baby on this phone. The first time the rule is met in a timing session, it's
 * kept (`laborAlerts`), with a haptic and a Lock Screen notice; from then it shows until she dismisses it, even if
 * later contractions slow down, and it's never raised again for that session. A new session can raise it again. Her
 * partner's phone works it out from the same saved contractions and rule, so it shows there on its next sync.
 */
export function useLaborAlert(childId: string | null, rows: readonly BabyRecord[], rule: LaborRule | null, now: Date, voice: Voice) {
  const b = useBaby(), held: LaborAlert | undefined = childId ? b.state.laborAlerts?.[childId] : undefined, met = childId && rule ? ruleMet(rows, rule, now) : null,
    raised = useRef<string | null>(null), fresh = !!met && (!held || held.session !== met.session) && raised.current !== `${childId}:${met.session}`;
  useEffect(() => {
    if (!met || !childId || !fresh) return;
    const key = `${childId}:${met.session}`;
    raised.current = key;
    void b.commit((s) => ({ ...s, laborAlerts: { ...s.laborAlerts, [childId]: { session: met.session, at: met.at } } })).catch(() => { if (raised.current === key) raised.current = null; });
    alertEffects.buzz();
    void alertEffects.lockScreen(b.owner ?? "", childId);
    alertEffects.announce(matchWords(rule!, voice));
  }, [fresh, childId, met?.session]);
  const shown = !!childId && !!held && !held.dismissed ? held : null;
  /** Hides it, and takes the Lock Screen notice away. Undo brings it back. */
  const set = (dismissed: boolean) => { if (!childId || !held) return Promise.resolve(); return b.commit((s) => ({ ...s, laborAlerts: { ...s.laborAlerts, [childId]: { ...(s.laborAlerts?.[childId] ?? held), dismissed } } })); };
  return {
    alert: shown,
    dismiss: async () => { await set(true); void alertEffects.clearLockScreen(childId!); },
    undo: () => set(false),
  };
}
