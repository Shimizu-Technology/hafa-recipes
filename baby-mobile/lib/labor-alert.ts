import { useEffect, useRef } from "react";
import { useBaby } from "@/lib/context";
import type { BabyRecord, DeviceState, HeldLaborAlert } from "./models";
import { generationOf, spaceOf, spacesLive } from "./spaces";
import { sessionGap } from "./contractions";
import { alertId, alertNotice, alertOver, cachedContractionHours, cachedContractionLimit, decideAlert, matchWords, ruleName, sameRule, type LaborDecision, type LaborRule } from "./labor-rule";
import type { Voice } from "./labor";
import { alertEffects } from "./labor-alert-effects";

/** One unborn baby the watcher keeps an eye on: the rule that applies to them now, and how they're talked about. */
export interface Watched { id: string; rule: LaborRule | null; voice: Voice; rows: readonly BabyRecord[]; midPass?: boolean }

/**
 * Whether this baby's rows are only some of what's coming (#979): its family's snapshot was reset and is being sent again (`changes.resync`), or its family's
 * pass of `/changes` still has pages (`changes.moreSpaces`; a phone that wrote only the older `more` means every family). Pages are by each row's CURRENT sequence,
 * which an edit or a delete moves to a later page, so a half pass is no earlier state of the family: a contraction shortened, deleted or a rule changed
 * later can still be on the page to come. Nothing is concluded from rows in this state: not a raise, a move, a retraction, nor that a session is over.
 * Another family's stalled pass says nothing about this baby's. With no spaces listed (the feature off) these marks mean nothing.
 */
export function midPass(state: Pick<DeviceState, "bootstrap" | "changes"> & Partial<Pick<DeviceState, "records">>, childId: string | null | undefined) {
  if (!spacesLive(state.bootstrap)) return false;
  const marks = state.changes;
  if (!marks) return false;
  if (!marks.moreSpaces && marks.more) return true;
  // Its family now, and the family of each of its contractions this phone holds: a baby that has just moved still has contractions here whose deletes may be on pages to come from where it was.
  const spaces = new Set<string | undefined>([state.bootstrap?.children.find((child) => child.id === childId)?.space_id ?? state.bootstrap?.personal_space_id]);
  for (const row of state.records ?? []) if (row.kind === "contraction" && row.child_id === childId) spaces.add(spaceOf(row, state.bootstrap?.personal_space_id));
  return [...spaces].some((space) => !!space && (!!marks.resync?.includes(space) || !!marks.moreSpaces?.includes(space)));
}

/**
 * The latest contraction the alert's session is seen to reach: from where it was last seen (or the alert), forward through
 * its unbroken run. Never earlier than what's kept, so a cache cut short after a relaunch can't take it back (#991).
 */
export function seenThrough(rows: readonly BabyRecord[], held: HeldLaborAlert) {
  let end = Math.max(Date.parse(held.at), held.through ? Date.parse(held.through) : -Infinity);
  for (const start of rows.map((row) => Date.parse(row.occurred_at)).filter((t) => t >= end).sort((a, b) => a - b)) {
    if (start - end > sessionGap) break;
    end = start;
  }
  return new Date(end).toISOString();
}

/**
 * Whether contractions older than the alert could have been let go from this phone rather than deleted: the cache keeps
 * the last 2 days, and the newest 500 of them at most (`persistedCache`). Short of both, what's here is the whole history,
 * so a break or a deletion it shows is real (#991).
 */
export function cacheCutShort(held: Pick<HeldLaborAlert, "at">, rows: readonly BabyRecord[], now: Date) {
  return rows.length >= cachedContractionLimit || Date.parse(held.at) < now.getTime() - cachedContractionHours * 3600_000;
}
/** The alert's own contraction is older than everything kept, which the cache could have let go, and its session was seen running on into what's kept. */
function ranIntoKept(held: HeldLaborAlert, rows: readonly BabyRecord[], now: Date) {
  const oldest = Math.min(...rows.map((row) => Date.parse(row.occurred_at)));
  return !!held.through && !!rows.length && cacheCutShort(held, rows, now) && Date.parse(held.at) < oldest && Date.parse(held.through) >= oldest - sessionGap
    ? oldest : null;
}

/**
 * A raise for the session the alert already holds: history the cache cut short hides the run that joined them, and the kept
 * rows run unbroken back to where it was cut. A break the kept rows show is real, so that raise stands (#991).
 */
export function stillItsSession(held: HeldLaborAlert | undefined, rule: LaborRule | null, decision: LaborDecision, rows: readonly BabyRecord[], now: Date) {
  if (decision?.kind !== "raise" || !held || held.retracted || !rule || !sameRule(held.rule, rule)) return false;
  const oldest = ranIntoKept(held, rows, now);
  return oldest !== null && decision.met.chainStart <= oldest;
}

/**
 * A retraction only because the alert's own contraction was let go by the cache, not deleted. With nothing the cache could
 * have let go, or an anchor inside what's kept, a missing contraction was deleted, and the alert is withdrawn (#991).
 */
export function onlyLetGo(held: HeldLaborAlert | undefined, rows: readonly BabyRecord[], decision: LaborDecision, now: Date) {
  return decision?.kind === "retract" && !!held && ranIntoKept(held, rows, now) !== null;
}

/**
 * Where the alert's session is judged from to tell whether it's over, when the cache let its own contraction go: the oldest
 * one kept, or where it was last seen if that's earlier. Never later than what's kept, since `through` can be a contraction
 * deleted since (one that joined two runs, or the last one), and the kept rows carry it on from there. Otherwise the alert
 * itself, so a break the kept rows show ends it. The banner and its Lock Screen notice use the same, so neither outlasts
 * the other (#991, #1054).
 */
export function sessionEndOf(held: HeldLaborAlert, rows: readonly BabyRecord[], now: Date): HeldLaborAlert {
  const oldest = ranIntoKept(held, rows, now);
  if (oldest === null) return held;
  const from = Math.min(Date.parse(held.through!), oldest);
  return from > Date.parse(held.at) ? { ...held, at: new Date(from).toISOString() } : held;
}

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
    for (const { id, rule, voice, rows, midPass: partial } of watched) {
      const held: HeldLaborAlert | undefined = b.state.laborAlerts?.[id];
      // While the baby's family is mid-pass (a snapshot sent again, or pages to come) the rows are only some of what's coming: nothing is decided, neither a raise (a match
      // from some of the rows may not hold on all of them: early), nor a move or a retraction (a contraction missing now may be on a later page, and a retraction followed
      // by a raise would lose a dismissal). It's decided on the last page: a pass left unfinished offline delays the alert for that family until the next complete one.
      if (partial) continue;
      const decided = decideAlert(rows, rule, now, held, b.owner), decision = stillItsSession(held, rule, decided, rows, now) || onlyLetGo(held, rows, decided, now) ? null : decided;
      if (!decision) {
        // Kept up to date while the session runs, so it's there to go by after a relaunch.
        const through = held && !held.retracted ? seenThrough(rows, held) : undefined;
        if (!through || Date.parse(through) <= Date.parse(held!.through ?? held!.at) || saving.current.has(id)) continue;
        saving.current.add(id);
        void Promise.resolve(b.commit((s) => {
          const current = s.laborAlerts?.[id];
          return current && alertId(current) === alertId(held!) && sameRule(current.rule, held!.rule) && Date.parse(through) > (current.through ? Date.parse(current.through) : -Infinity)
            ? { ...s, laborAlerts: { ...s.laborAlerts, [id]: { ...current, through } } } : s;
        })).catch(() => undefined).finally(() => { saving.current.delete(id); });
        continue;
      }
      let next: HeldLaborAlert;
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
        // A raise keeps the family and generation it's for (#991): a reset or leaving that family takes it, whatever the snapshot holds.
        const space = spaceOf({ space_id: b.state.bootstrap?.children.find((child) => child.id === id)?.space_id }, b.state.bootstrap?.personal_space_id),
          generation = generationOf(b.state.bootstrap, space);
        next = decision.kind === "move" ? { ...held!, at: met.at, anchorId: met.anchorId, author: met.author }
          : { at: met.at, anchorId: met.anchorId, rule: rule!, notice: met.at, author: met.author, through: met.at, ...(space ? { space_id: space } : {}), ...(generation !== undefined ? { generation } : {}) };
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
  // From the latest it was seen to reach, so a cache cut short after a relaunch doesn't end a session still going (#991).
  const b = useBaby(), held = childId ? b.state.laborAlerts?.[childId] : undefined,
    over = !!held && !midPass(b.state, childId) && alertOver(rows, sessionEndOf(held, rows, now), now),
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
