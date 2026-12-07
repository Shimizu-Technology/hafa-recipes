import { useEffect, useRef } from "react";
import { useBaby } from "@/lib/context";
import type { BabyRecord, DeviceState } from "./models";
import { spacesLive } from "./spaces";
import { alertId, alertNotice, alertOver, decideAlert, matchWords, ruleName, sameRule, type LaborAlert, type LaborRule } from "./labor-rule";
import type { Voice } from "./labor";
import { alertEffects } from "./labor-alert-effects";

/** One unborn baby the watcher keeps an eye on: the rule that applies to them now, and how they're talked about. */
export interface Watched { id: string; rule: LaborRule | null; voice: Voice; rows: readonly BabyRecord[]; pass?: Pass }

/** Which kind of pass of `/changes` has this baby's rows only partly in: its family's snapshot sent again (`resync`), or a pass with pages left (`more`). */
export type Pass = "resync" | "more";
/**
 * Whether this baby's rows are only some of what's coming (#979): its family's snapshot was reset and is being sent again (`changes.resync`), or a pass
 * of `/changes` still has pages (`changes.more`, which isn't per family: a baby moving between spaces may be on a later page). With no spaces listed (the
 * feature off) these marks mean nothing. A reset wins: its rows are the family's snapshot rebuilt from nothing.
 */
export function passOf(state: Pick<DeviceState, "bootstrap" | "changes">, childId: string | null | undefined): Pass | null {
  if (!spacesLive(state.bootstrap)) return null;
  const space = state.bootstrap?.children.find((child) => child.id === childId)?.space_id;
  return !!space && !!state.changes?.resync?.includes(space) ? "resync" : state.changes?.more ? "more" : null;
}
/** Nothing is concluded from rows in either state: not that a session is over, nor that a contraction is gone. */
export const midPass = (state: Pick<DeviceState, "bootstrap" | "changes">, childId: string | null | undefined) => passOf(state, childId) !== null;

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
    for (const { id, rule, voice, rows, pass } of watched) {
      const held: LaborAlert | undefined = b.state.laborAlerts?.[id];
      // While a family's snapshot is sent again its rows are rebuilt from nothing: nothing is decided, neither a raise (a match from some of the rows may not hold
      // on all of them: early), nor a move or a retraction (a contraction missing now may be on a later page, and a retraction followed by a raise would lose a dismissal).
      if (pass === "resync") continue;
      const decision = decideAlert(rows, rule, now, held, b.owner);
      if (!decision) continue;
      // A pass with pages left (`more`) is a phone that last synced at the cursor it has reached, since pages come in order: what it holds is a real, earlier state of
      // the family's rows, so a match on it with no live alert held is raised, and this phone's own taps are never silenced by a pass that has stalled (backgrounded,
      // failed, capped). A move, a retraction, or a raise over a live alert waits for the last page, which is what could take them back.
      if (pass === "more" && (decision.kind !== "raise" || (held && !held.retracted))) continue;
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
  // Mid-pass the rows are only some of what's coming, so the session isn't judged over from them: what is held stays as it is.
  const b = useBaby(), held = childId ? b.state.laborAlerts?.[childId] : undefined, over = !!held && !midPass(b.state, childId) && alertOver(rows, held, now),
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
