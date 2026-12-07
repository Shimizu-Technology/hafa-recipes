import { useEffect, useRef } from "react";
import { useBaby } from "@/lib/context";
import type { BabyRecord } from "./models";
import { alertId, alertNotice, alertOver, decideAlert, matchWords, ruleName, sameRule, type LaborAlert, type LaborRule } from "./labor-rule";
import type { Voice } from "./labor";
import { alertEffects } from "./labor-alert-effects";

/** One unborn baby the watcher keeps an eye on: the rule that applies to them now, and how they're talked about. */
export interface Watched { id: string; rule: LaborRule | null; voice: Voice; rows: readonly BabyRecord[]; resyncing?: boolean }

/**
 * THE ONE DECIDER for every baby's alert (#979). It reads one set of rows per baby (`b.records` with the outbox's deletes,
 * saves and undone stops applied, which the watcher hands in), and the alert this phone holds, and acts on `decideAlert`:
 *  - raise: keep it (`laborAlerts`), haptic, say it aloud, schedule the Lock Screen notice;
 *  - move: the contraction it matched at is gone but the rule still holds in that session: follow it, quietly;
 *  - retract: it's gone and the rule doesn't hold: a tombstone (`retracted`), and its notice is taken away.
 * The timer only reads `laborAlerts`; it never raises or retracts, so nothing can fight this. Effects fire once per alert (and
 * again after a retraction, for a new match); only the save is tried again after a failure.
 */
export function useLaborWatcher(watched: readonly Watched[], now: Date, onRaised?: (id: string, words: string) => void) {
  const b = useBaby(), fired = useRef<Record<string, string>>({}), saving = useRef(new Set<string>());
  useEffect(() => {
    for (const { id, rule, voice, rows, resyncing } of watched) {
      const held: LaborAlert | undefined = b.state.laborAlerts?.[id];
      // Mid-reset the rows are only some of the family's: no conclusion is drawn from what's missing (no move, no retraction, no same-rule re-raise) while an alert is held,
      // and a same-rule match waits for the last page (later, never early). With none held, a match from the rows that are here is a match.
      const decision = decideAlert(rows, rule, now, held, b.owner);
      if (!decision) continue;
      // Only a match for a different rule is let through while an alert is held.
      if (resyncing && held && !held.retracted && !(decision.kind === "raise" && !sameRule(held.rule, rule))) continue;
      let next: LaborAlert;
      if (decision.kind === "retract") {
        // Once. A new match after this fires again.
        if (fired.current[id] !== `retracted:${held!.at}`) { fired.current[id] = `retracted:${held!.at}`; void alertEffects.clearLockScreen(b.owner ?? "", id, alertNotice(held!)); }
        next = { ...held!, retracted: true };
      } else {
        const { met } = decision;
        // The words and the key are the rule of a raise (the one now met), never of a move (which follows the alert's own rule, and may happen with none in force).
        if (decision.kind === "raise") {
          const key = `${id}:${met.at}:${ruleName(rule!)}`;
          if (fired.current[id] !== key) {
            fired.current[id] = key;
            alertEffects.buzz();
            void alertEffects.lockScreen(b.owner ?? "", id, voice, alertNotice({ at: met.at, rule: rule! }));
            alertEffects.announce(matchWords(rule!, voice));
            onRaised?.(id, matchWords(rule!, voice));
          }
        }
        // Moving keeps the rule it matched and a dismissal as it is when the write applies (read inside the update, not as it was at render); a raise is new.
        next = decision.kind === "move" ? { ...held!, at: met.at, anchorId: met.anchorId, author: met.author } : { at: met.at, anchorId: met.anchorId, rule: rule!, notice: met.at, author: met.author };
      }
      if (saving.current.has(id)) continue;
      saving.current.add(id);
      const kind = decision.kind, was = held ? alertId(held) : undefined;
      // A save that fails is tried again on the next render, with no second buzz.
      void Promise.resolve(b.commit((s) => {
        const current = s.laborAlerts?.[id], same = !!current && alertId(current) === was && !!held && sameRule(current.rule, held.rule);
        // A move follows what's stored now: if it was dismissed, undone or withdrawn meanwhile, that stands; one that's gone, or another alert by now, isn't touched.
        const written = kind === "move" ? (same && !current!.retracted ? { ...current!, at: next.at, anchorId: next.anchorId, author: next.author, notice: alertId(current!) } : undefined) : kind === "retract" ? (same ? { ...current!, retracted: true } : undefined) : next;
        return written ? { ...s, laborAlerts: { ...s.laborAlerts, [id]: written } } : s;
      })).catch(() => undefined).finally(() => { saving.current.delete(id); });
    }
  });
}

/**
 * The timer's view of this baby's alert: it only reads what the watcher kept. It shows until she dismisses it, and its
 * session is over once nothing was timed in the 2 hours after it (`alertOver`, from the alert forward). A dismissed one leaves a quiet
 * "Show" (`parked`) while its session goes on. A withdrawn one shows nothing.
 */
export function useLaborAlert(childId: string | null, rows: readonly BabyRecord[], now: Date) {
  const b = useBaby(), held = childId ? b.state.laborAlerts?.[childId] : undefined, over = !!held && alertOver(rows, held, now),
    live = !!childId && !!held && !held.retracted && !over;
  // Only that alert's `dismissed`, and only while it's still there: a stale Undo never brings back one that was withdrawn, cleared or replaced by another rule.
  const set = (dismissed: boolean) => !childId || !held ? Promise.resolve() : b.commit((s) => {
    const current = s.laborAlerts?.[childId];
    return current && !current.retracted && alertId(current) === alertId(held) && sameRule(current.rule, held.rule) ? { ...s, laborAlerts: { ...s.laborAlerts, [childId]: { ...current, dismissed } } } : s;
  });
  return {
    alert: live && !held!.dismissed ? held! : null,
    /** Dismissed, with the session still going: a way back to it. */
    parked: live && !!held!.dismissed ? held! : null,
    dismiss: async () => { await set(true); void alertEffects.clearLockScreen(b.owner ?? "", childId!, alertNotice(held!)); },
    undo: () => set(false),
  };
}
