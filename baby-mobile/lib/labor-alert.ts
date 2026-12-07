import { useEffect, useRef } from "react";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "./models";
import { alertOver, matchWords, ruleName, stillMet, toRaise, type LaborAlert, type LaborRule } from "./labor-rule";
import type { Voice } from "./labor";
import { alertEffects } from "./labor-alert-effects";

/**
 * Raises the alert: the first time her rule is met in a timing session, this phone keeps it (`laborAlerts`), gives a
 * haptic, says it aloud and schedules the Lock Screen notice. It runs once for the whole app, whichever screen she's on and
 * on her partner's phone too, over the synced contractions. The effects fire once per alert; only the save is retried.
 */
export function useLaborWatcher(childId: string | null, rows: readonly BabyRecord[], rule: LaborRule | null, now: Date, voice: Voice, read = false,
  onRaised?: (words: string) => void) {
  const b = useBaby(), held = childId ? b.state.laborAlerts?.[childId] : undefined, met = childId && rule ? toRaise(rows, rule, now, held, read) : null,
    key = met && childId && rule ? `${childId}:${met.at}:${ruleName(rule)}` : null, fired = useRef<string | null>(null), saving = useRef(false);
  useEffect(() => {
    if (!met || !childId || !rule || !key) return;
    if (fired.current !== key) {
      fired.current = key;
      alertEffects.buzz();
      void alertEffects.lockScreen(b.owner ?? "", childId, voice);
      alertEffects.announce(matchWords(rule, voice));
      onRaised?.(matchWords(rule, voice));
    }
    if (saving.current) return;
    saving.current = true;
    const alert: LaborAlert = { at: met.at, anchorId: met.anchorId, rule };
    // A save that fails is tried again on the next render, with no second buzz.
    void Promise.resolve(b.commit((s) => ({ ...s, laborAlerts: { ...s.laborAlerts, [childId]: alert } }))).catch(() => undefined).finally(() => { saving.current = false; });
  });
}

/**
 * The timer's view of this baby's alert. It shows until she dismisses it, and its session is over once nothing was timed
 * in the 2 hours after it. A dismissed one leaves a quiet "Show" (`parked`) for as long as the session is. If the contraction
 * it matched at is undone, deleted or reopened and the rule no longer holds as of it (judged only once the API has answered
 * and the list is complete), it's retracted and its notice taken away. Later slowing down never retracts it.
 */
export function useLaborAlert(childId: string | null, rows: readonly BabyRecord[], now: Date, read: boolean, incomplete: boolean) {
  const b = useBaby(), held = childId ? b.state.laborAlerts?.[childId] : undefined, over = !!held && alertOver(rows, held, now),
    gone = !!held && !over && read && !incomplete && !stillMet(rows, held, now);
  useEffect(() => {
    if (!gone || !childId) return;
    void alertEffects.clearLockScreen(childId);
    void Promise.resolve(b.commit((s) => { const { [childId]: _, ...rest } = s.laborAlerts ?? {}; return { ...s, laborAlerts: rest }; })).catch(() => undefined);
  }, [gone, childId, held?.at]);
  const live = !!childId && !!held && !over && !gone;
  const set = (dismissed: boolean) => !childId || !held ? Promise.resolve() : b.commit((s) => ({ ...s, laborAlerts: { ...s.laborAlerts, [childId]: { ...(s.laborAlerts?.[childId] ?? held), dismissed } } }));
  return {
    alert: live && !held!.dismissed ? held! : null,
    /** Dismissed, with the session still going: a way back to it. */
    parked: live && !!held!.dismissed ? held! : null,
    dismiss: async () => { await set(true); void alertEffects.clearLockScreen(childId!); },
    undo: () => set(false),
  };
}
