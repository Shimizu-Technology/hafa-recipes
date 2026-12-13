import { authorizedCallSheetSteps } from "./call-sheet";
import { birthSteps, isBirthStep } from "./hospital-visit";
import { isLaborArrivalStep, isVisibleLaborArrival, resolveAuthorizedLaborChildScope, type PendingLaborProjection } from "./labor-association";
import { laborDisplay, type LaborDisplay } from "./labor-display";
import { effectiveLaborBootstrap } from "./labor-link-refresh";
import type { BabyRecord, Child, DeviceState } from "./models";
import { mutationRecordIds } from "./mutation-chain";
import { askingAgain } from "./outbox";
import { canChangeBaby } from "./spaces";

export type LaborScreen = "birth_day" | "call_sheet";

/**
 * The outbox's birth steps for this child, oldest first, as the labor selector reads them (#1114). Only a save the API
 * may already have counts as awaiting its reply. A conflict clears that signal. Older queues without an arrival
 * version retain their legacy behavior. Neither local field confers access.
 */
export function laborPending(state: Pick<DeviceState, "bootstrap" | "changes" | "laborGrantFloor" | "outbox" | "records">, owner: string | null | undefined, childId: string): PendingLaborProjection[] {
  const scope = resolveAuthorizedLaborChildScope(effectiveLaborBootstrap(state.bootstrap, state.changes, state.laborGrantFloor), childId);
  if (!owner || !scope) return [];
  const pending: PendingLaborProjection[] = [], gone = new Set<string>();
  for (const change of state.outbox) {
    if (askingAgain(change) || change.left_space || (change.type !== "save" && change.type !== "delete")) continue;
    // As `pendingRecords`: an edit the API answered 404 hides its row and whatever is queued after it.
    if (change.type === "save" && change.gone) gone.add(change.record.id);
    const revoked = mutationRecordIds(change).some((id) => gone.has(id));
    const prior = state.records.find((row) => row.id === change.record.id);
    const record: BabyRecord = change.type === "delete" ? change.record : {
      ...change.record, revision: change.record.revision ?? 0,
      created_at: prior?.created_at ?? change.record.occurred_at, updated_at: change.record.occurred_at,
      ...(prior && prior.created_by !== undefined ? { created_by: prior.created_by } : {}),
    };
    const space_id = change.space_id ?? record.space_id ?? prior?.space_id;
    const own = record.child_id === childId || (record.child_id == null && space_id === scope.personalSpaceId);
    if (!own || !isBirthStep(record)) continue;
    // A grant refresh cannot erase this parent's unsynced new arrival.
    // Keep it in the screen's legacy steps, outside private link selection.
    if (change.type === "save" && !revoked && !prior && record.revision === 0 && !record.labor_association &&
        change.arrivalAccessVersion !== undefined && change.arrivalAccessVersion < scope.childAccessVersion &&
        change.generation === scope.childGeneration && (record.created_by === undefined || record.created_by === owner) &&
        isVisibleLaborArrival({ ...record, space_id }, scope)) continue;
    // Creating a family moves the child but leaves personal Journal
    // steps with their author. Keep edits on the legacy timeline only.
    if (change.type === "save" && !revoked && record.child_id === childId &&
        scope.childSpaceId !== scope.personalSpaceId && space_id === scope.personalSpaceId &&
        change.generation === scope.personalGeneration && !record.labor_association &&
        (record.generation === undefined || record.generation === scope.personalGeneration) &&
        isLaborArrivalStep(record.data.birth_step)) {
      // An older vault may retain only the queued edit. A positive base
      // revision distinguishes it from a new arrival.
      if (!prior && record.revision > 0 && (record.created_by === undefined || record.created_by === owner)) continue;
      if (prior?.space_id === space_id && prior.child_id === childId && prior.created_by === owner &&
          (prior.generation === undefined || prior.generation === scope.personalGeneration) &&
          isLaborArrivalStep(prior.data.birth_step) && !prior.labor_association) continue;
    }
    pending.push({
      record: { ...record, ...(space_id ? { space_id } : {}) },
      author_id: owner, child_id: childId, child_space_id: scope.childSpaceId, child_generation: scope.childGeneration,
      access_version: change.arrivalAccessVersion ?? scope.childAccessVersion, generation: change.generation,
      // A retry conflict cannot tell us whether the original save
      // committed. Keep that evidence only for the same base revision.
      ...(change.type === "save" && change.sent && !change.gone &&
        (change.uncertainArrivalRevision === record.revision ||
          (!change.conflict && (!change.error || (record.revision === 0 && isLaborArrivalStep(record.data.birth_step)))))
        ? { awaitingSaveReply: true, ...(change.uncertainArrivalRevision === record.revision && change.uncertainArrivalAttachments
          ? { dispatchedAttachments: change.uncertainArrivalAttachments } : {}) } : {}),
      ...(change.type === "delete" ? { deleted: true } : {}),
      ...(revoked ? { revoked: true } : {}),
    });
  }
  return pending;
}

/** Birth day's and the call sheet's one way to the labor display: each keeps its own filter and who may see it. */
export function laborScreenDisplay(
  state: Pick<DeviceState, "bootstrap" | "changes" | "laborGrantFloor" | "outbox" | "records">,
  shown: readonly BabyRecord[],
  owner: string | null | undefined,
  child: Pick<Child, "id" | "birth_date" | "space_id"> | null | undefined,
  screen: LaborScreen,
  born?: Date | null,
): LaborDisplay {
  const visibleSteps = (rows: readonly BabyRecord[]) => !child ? [] : screen === "call_sheet"
    ? authorizedCallSheetSteps(rows, child, state.bootstrap, owner) : birthSteps(rows, child.id);
  const pending = child ? laborPending(state, owner, child.id) : [];
  // A permission refresh alone does not undo a queued deletion. Keep
  // the same revision hidden locally, but let a newer correction surface.
  const deletedRecordIds = pending.filter(({ deleted, record, generation }) =>
    deleted && isLaborArrivalStep(record.data.birth_step) && state.records.some(saved =>
      saved.id === record.id && saved.space_id === record.space_id && saved.revision === record.revision &&
      (saved.generation === undefined || saved.generation === generation))).map(entry => entry.record.id);
  return laborDisplay({
    eligible: !!child && canChangeBaby(state.bootstrap, child) && (screen === "birth_day" || !child.birth_date),
    bootstrap: effectiveLaborBootstrap(state.bootstrap, state.changes, state.laborGrantFloor),
    currentUserId: owner, childId: child?.id, records: state.records,
    pending, deletedRecordIds,
    legacySteps: visibleSteps(shown), visibleSteps, born,
  });
}

