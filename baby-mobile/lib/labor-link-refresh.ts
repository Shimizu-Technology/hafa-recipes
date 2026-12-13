import { readAccessKey, removedFrom } from "./changes";
import { isBirthStep } from "./hospital-visit";
import {
  isValidLaborAssociationShape,
  isVisibleLaborArrival,
  resolveAuthorizedLaborChildScope,
  stripRevokedLaborAssociations,
} from "./labor-association";
import type { BabyRecord, BabySpace, Bootstrap, DeviceState, LaborLinkRefreshState, Mutation } from "./models";
import { accessConfirmed, spacesLive } from "./spaces";

export const LABOR_LINK_REFRESH_BATCH_SIZE = 25;
export const LABOR_LINK_REFRESH_MAX_BATCH_SIZE = 50;
export const LABOR_LINK_REFRESH_MAX_QUEUE = 500;
export const LABOR_LINK_REFRESH_MAX_BATCHES_PER_PASS = 4;

export interface ReconcileLaborLinkRefreshOptions {
  previous?: Pick<DeviceState, "bootstrap" | "records" | "changes" | "laborLinkRefresh">;
  recordsBeforeStrip?: readonly BabyRecord[];
  currentUserId?: string | null;
}

/**
 * Grant-fenced integration contract for one bounded private visit-link refresh batch (#1114).
 * Future network callers fetch only `recordIds` (without resetting the personal `/changes` cursor)
 * and pass the response plus this request token to `applyLaborLinkRefreshReply`.
 */
export interface LaborLinkRefreshRequest {
  owner: string;
  personalSpaceId: string;
  personalGeneration: number;
  arrivalVersion: number;
  accessKey: string;
  familyAccess: Record<string, number>;
  recordIds: string[];
  baseRevisions: Record<string, number>;
}

export interface LaborLinkRefreshReply {
  records?: readonly BabyRecord[];
  goneIds?: readonly string[];
  failedIds?: readonly string[];
}

export interface ApplyLaborLinkRefreshResult {
  state: DeviceState;
  appliedIds: string[];
  clearedIds: string[];
  rejectedIds: string[];
  remainingIds: string[];
  stale: boolean;
}

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function withoutLaborLinkRefresh(state: DeviceState): DeviceState {
  if (state.laborLinkRefresh === undefined) return state;
  const { laborLinkRefresh: _dropped, ...rest } = state;
  return rest;
}

function stripAssociation(record: BabyRecord): BabyRecord {
  if (record.labor_association === undefined) return record;
  const { labor_association: _stripped, ...clean } = record;
  return clean;
}

/** Reflects any higher `changes.access` version onto `bootstrap.spaces` so stale links strip immediately. */
export function effectiveLaborBootstrap(
  bootstrap: Bootstrap | null | undefined,
  changes: DeviceState["changes"] | undefined,
  floors?: DeviceState["laborGrantFloor"],
): Bootstrap | null | undefined {
  if (!bootstrap?.spaces?.length || (!changes?.access && !floors)) return bootstrap;
  let changed = false;
  const spaces = bootstrap.spaces.map((space) => {
    const floor = floors?.[space.id];
    const seen = Math.max(changes?.access?.[space.id] ?? 0, floor?.generation === space.generation ? floor.version : 0);
    if (typeof seen === "number" && Number.isSafeInteger(seen) && seen > space.access_version) {
      changed = true;
      return { ...space, access_version: seen };
    }
    return space;
  });
  return changed ? { ...bootstrap, spaces } : bootstrap;
}

function activePersonalScope(bootstrap: Bootstrap | null | undefined): { id: string; generation: number } | null {
  if (!bootstrap || bootstrap.active === false || !spacesLive(bootstrap) || !nonEmpty(bootstrap.personal_space_id)) {
    return null;
  }
  const personal = bootstrap.spaces?.find(
    (space) => space.id === bootstrap.personal_space_id && space.kind === "personal",
  );
  return personal && personal.generation === bootstrap.generation
    ? { id: personal.id, generation: personal.generation }
    : null;
}

const activeFamilyParentSpaces = (bootstrap: Bootstrap | null | undefined): BabySpace[] =>
  (bootstrap?.spaces ?? []).filter((space) => space.kind === "family" && space.role === "parent");

function isEligiblePersonalLaborOriginal(
  row: BabyRecord,
  personalSpaceId: string,
  personalGeneration: number,
  currentUserId: string,
): boolean {
  return (
    row.kind === "journal" &&
    isBirthStep(row) &&
    row.space_id === personalSpaceId &&
    (row.generation === undefined || row.generation === personalGeneration) &&
    row.child_id === null &&
    row.created_by === currentUserId
  );
}

const hasAnyPendingDelete = (outbox: readonly Mutation[], recordId: string) =>
  outbox.some((m) => m.type === "delete" && !m.left_space && m.record.id === recordId);

const isPagingSpace = (state: Pick<DeviceState, "changes">, spaceId: string) => {
  const { resync, more, moreSpaces } = state.changes ?? {};
  return !!resync?.includes(spaceId) || (!!more && (!moreSpaces || moreSpaces.includes(spaceId)));
};

const sameStringList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

function validQueue(
  queue: LaborLinkRefreshState | undefined,
  currentUserId: string,
  personalGeneration: number,
): LaborLinkRefreshState | null {
  if (
    !queue ||
    typeof queue !== "object" ||
    queue.owner !== currentUserId ||
    queue.generation !== personalGeneration ||
    !Array.isArray(queue.record_ids)
  ) {
    return null;
  }
  return queue;
}

/**
 * Reconciles the durable, bounded `laborLinkRefresh` queue against the sanitized device state (#1114).
 * Tracks only personal record IDs (never family identifiers), clears on revocation/demotion/owner or
 * personal generation change, and avoids per-keystroke work on steady-state commits.
 */
export function reconcileLaborLinkRefresh(
  state: DeviceState,
  options?: ReconcileLaborLinkRefreshOptions,
): DeviceState {
  if (!accessConfirmed(state.bootstrap)) return state;
  const currentUserId = options?.currentUserId;
  const personal = nonEmpty(currentUserId) ? activePersonalScope(state.bootstrap) : null;
  if (state.laborGrantFloor) {
    const { laborGrantFloor, ...rest } = state;
    const retained = Object.entries(laborGrantFloor).filter(([id, floor]) =>
      personal && state.bootstrap?.spaces?.some(space => space.kind === "family" && space.role === "parent" &&
        space.id === id && space.generation === floor.generation && space.access_version < floor.version));
    if (!retained.length) state = rest;
    else if (retained.length !== Object.keys(laborGrantFloor).length) state = { ...rest, laborGrantFloor: Object.fromEntries(retained) };
  }
  const effectiveNow = effectiveLaborBootstrap(state.bootstrap, state.changes, state.laborGrantFloor);
  const activeParents = personal ? activeFamilyParentSpaces(effectiveNow) : [];

  if (!personal || !nonEmpty(currentUserId) || !activeParents.length) {
    return withoutLaborLinkRefresh(state);
  }

  const activeParentById = new Map(activeParents.map((space) => [space.id, space]));
  const prevBootstrap = options?.previous?.bootstrap;
  const prevEffective = accessConfirmed(prevBootstrap)
    ? effectiveLaborBootstrap(prevBootstrap, options?.previous?.changes)
    : undefined;
  // When grants return after an unknown bootstrap, rediscover candidates
  // once. A vault reopen without a transition must not restart settled work.
  const prevParentById = options?.previous
    ? new Map(activeFamilyParentSpaces(prevEffective).map((space) => [space.id, space]))
    : null;

  let parentGrantRejoinedOrRegenerated = false;
  if (prevParentById) {
    for (const [id, space] of activeParentById) {
      const prior = prevParentById.get(id);
      if (!prior || prior.generation !== space.generation) {
        parentGrantRejoinedOrRegenerated = true;
        break;
      }
    }
  }

  const existingQueue = validQueue(state.laborLinkRefresh, currentUserId, personal.generation);
  const existingIds = existingQueue ? existingQueue.record_ids.filter(nonEmpty) : [];
  const beforeStrip = options?.recordsBeforeStrip;
  const noStripChange =
    beforeStrip !== undefined &&
    beforeStrip.length === state.records.length &&
    beforeStrip.every((row, index) => row === state.records[index]);

  const grantChanged = !!prevParentById &&
    activeParents.some(space => {
      const prior = prevParentById.get(space.id);
      return !prior || prior.generation !== space.generation || prior.access_version !== space.access_version;
    });
  const laborLinksEnabled = !!options?.previous &&
    prevBootstrap?.labor_links_available !== true &&
    state.bootstrap?.labor_links_available === true;
  const resetDuringGrantChange = isPagingSpace(state, personal.id) && (grantChanged || laborLinksEnabled);
  // The recent records list can replace a linked row without a grant change.
  // Recover only the ID and let the server authorize the link again.
  const priorRecords = options?.previous?.records;
  const linkedRowChanged = priorRecords !== state.records &&
    priorRecords?.some((row, index) => row.labor_association && row !== state.records[index]);
  if (!linkedRowChanged && !grantChanged && !laborLinksEnabled && existingQueue?.scanAfter === undefined && existingIds.length === 0 && !parentGrantRejoinedOrRegenerated && noStripChange) {
    return withoutLaborLinkRefresh(state);
  }

  const recordsById = new Map(state.records.map((row) => [row.id, row]));
  const candidateIds: string[] = [...existingIds];

  const sources = [noStripChange ? undefined : beforeStrip, linkedRowChanged ? priorRecords : undefined];
  for (const sourceBefore of sources) {
    if (!sourceBefore) continue;
    for (const prevRow of sourceBefore) {
      const prevAssoc = prevRow.labor_association;
      if (!isValidLaborAssociationShape(prevAssoc) || !activeParentById.has(prevAssoc.child_space_id)) continue;
      const currentRow = recordsById.get(prevRow.id);
      if (currentRow && currentRow.labor_association === undefined) candidateIds.push(currentRow.id);
    }
  }

  // Rediscover eligible unlinked originals on any parent grant change (including a
  // same-parent access_version bump after an association-free reply) or when
  // read-only labor link capability turns on.
  if (parentGrantRejoinedOrRegenerated || grantChanged || laborLinksEnabled) {
    for (const row of state.records) {
      if (
        row.labor_association === undefined &&
        isEligiblePersonalLaborOriginal(row, personal.id, personal.generation, currentUserId)
      ) {
        candidateIds.push(row.id);
      }
    }
  }

  const paging = existingQueue?.awaitingPersonalPage || isPagingSpace(state, personal.id);
  const eligible = (id: string) => {
    const row = recordsById.get(id);
    if (!row) return paging && !removedFrom(state, personal.id, id);
    // Pending deletes suspend requests, but discarding one keeps the original.
    return row.labor_association === undefined &&
      isEligiblePersonalLaborOriginal(row, personal.id, personal.generation, currentUserId);
  };

  // Prune before deciding whether the window has room. A personal reset can
  // temporarily remove every original, so don't advance the scan until it ends.
  let nextIds = [...new Set(candidateIds)].filter(eligible);
  let scanAfter = resetDuringGrantChange ? "" : existingQueue?.scanAfter;
  if (nextIds.length > LABOR_LINK_REFRESH_MAX_QUEUE) {
    nextIds.sort();
    nextIds.length = LABOR_LINK_REFRESH_MAX_QUEUE;
    const last = nextIds[nextIds.length - 1];
    if (paging) scanAfter = "";
    else if (scanAfter === undefined || last < scanAfter) scanAfter = last;
  }
  if (!paging && scanAfter !== undefined && nextIds.length < LABOR_LINK_REFRESH_MAX_QUEUE) {
    const after = scanAfter;
    const queued = new Set(nextIds);
    const tail = [...recordsById.keys()].filter(id => id > after && !queued.has(id) && eligible(id)).sort();
    const refill = tail.slice(0, LABOR_LINK_REFRESH_MAX_QUEUE - nextIds.length);
    nextIds.push(...refill);
    scanAfter = tail.length > refill.length ? refill[refill.length - 1] : undefined;
  }

  if (nextIds.length === 0 && scanAfter === undefined) return withoutLaborLinkRefresh(state);
  if (existingQueue && existingQueue.scanAfter === scanAfter && sameStringList(existingQueue.record_ids, nextIds)) return state;
  return {
    ...state,
    laborLinkRefresh: {
      owner: currentUserId, generation: personal.generation, record_ids: nextIds,
      ...(existingQueue?.awaitingPersonalPage ? { awaitingPersonalPage: true } : {}),
      ...(scanAfter !== undefined ? { scanAfter } : {}),
    },
  };
}

/**
 * Selects the next bounded batch of personal record IDs needing visit-link revalidation with a grant fence.
 * Waits until `bootstrap.spaces` has caught up to `changes.access` to prevent fetch/strip loops.
 */
export function nextLaborLinkRefreshBatch(
  state: DeviceState,
  currentUserId: string | null | undefined,
  options?: { limit?: number; excludeIds?: ReadonlySet<string> },
): LaborLinkRefreshRequest | null {
  if (!nonEmpty(currentUserId) || !accessConfirmed(state.bootstrap)) return null;
  const personal = activePersonalScope(state.bootstrap);
  const queue = personal ? validQueue(state.laborLinkRefresh, currentUserId, personal.generation) : null;
  if (!personal || !queue || queue.awaitingPersonalPage || state.changes?.resync?.includes(personal.id)) return null;

  const activeParents = activeFamilyParentSpaces(state.bootstrap);
  if (!activeParents.length) return null;

  const familyAccess: Record<string, number> = Object.create(null);
  for (const space of activeParents) {
    const floor = state.laborGrantFloor?.[space.id];
    if ((floor?.generation === space.generation && floor.version > space.access_version) ||
        (state.changes?.access?.[space.id] ?? 0) > space.access_version) return null;
    familyAccess[space.id] = space.access_version;
  }

  const limit = Math.max(
    1,
    Math.min(LABOR_LINK_REFRESH_MAX_BATCH_SIZE, Math.floor(options?.limit ?? LABOR_LINK_REFRESH_BATCH_SIZE)),
  );
  const recordsById = new Map(state.records.map((row) => [row.id, row]));
  const recordIds: string[] = [];
  const baseRevisions: Record<string, number> = Object.create(null);

  for (const id of queue.record_ids) {
    if (recordIds.length >= limit) break;
    if (options?.excludeIds?.has(id)) continue;
    const row = recordsById.get(id);
    if (
      !row ||
      row.labor_association !== undefined ||
      !isEligiblePersonalLaborOriginal(row, personal.id, personal.generation, currentUserId) ||
      hasAnyPendingDelete(state.outbox, id)
    ) {
      continue;
    }
    recordIds.push(id);
    baseRevisions[id] = row.revision;
  }

  if (!recordIds.length) return null;
  return {
    owner: currentUserId,
    personalSpaceId: personal.id,
    personalGeneration: personal.generation,
    arrivalVersion: state.laborArrivalVersion ?? 0,
    accessKey: readAccessKey(state.bootstrap),
    familyAccess,
    recordIds,
    baseRevisions,
  };
}

/**
 * Applies a refreshed batch reply under grant, owner, space, revision, and pending-delete guards.
 * Updates only top-level `labor_association` on eligible personal originals, preserving all original and ordinary data.
 */
export function applyLaborLinkRefreshReply(
  state: DeviceState,
  request: LaborLinkRefreshRequest,
  reply: LaborLinkRefreshReply,
  currentUserId: string | null | undefined,
): ApplyLaborLinkRefreshResult {
  const staleResult = (): ApplyLaborLinkRefreshResult => ({
    state,
    appliedIds: [],
    clearedIds: [],
    rejectedIds: [...request.recordIds],
    remainingIds: [...(state.laborLinkRefresh?.record_ids ?? [])],
    stale: true,
  });

  if (!nonEmpty(currentUserId) || currentUserId !== request.owner || !accessConfirmed(state.bootstrap)) {
    return staleResult();
  }
  const personal = activePersonalScope(state.bootstrap);
  if (
    !personal ||
    (state.laborArrivalVersion ?? 0) !== request.arrivalVersion ||
    personal.id !== request.personalSpaceId ||
    personal.generation !== request.personalGeneration ||
    readAccessKey(state.bootstrap) !== request.accessKey
  ) {
    return staleResult();
  }

  const activeParents = activeFamilyParentSpaces(state.bootstrap);
  if (!activeParents.length) return staleResult();
  const activeParentById = new Map(activeParents.map((space) => [space.id, space]));
  for (const space of activeParents) {
    const floor = state.laborGrantFloor?.[space.id];
    if ((floor?.generation === space.generation && floor.version > space.access_version) ||
        (state.changes?.access?.[space.id] ?? 0) > space.access_version) return staleResult();
    if (request.familyAccess[space.id] !== space.access_version) return staleResult();
  }

  const queue = validQueue(state.laborLinkRefresh, request.owner, personal.generation);
  if (!queue || queue.awaitingPersonalPage || state.changes?.resync?.includes(personal.id)) return staleResult();
  const queued = new Set(queue.record_ids);
  const requestedSet = new Set(request.recordIds);
  const goneSet = new Set(reply.goneIds ?? []);
  const failedSet = new Set(reply.failedIds ?? []);
  const replyById = new Map<string, BabyRecord>();
  for (const row of reply.records ?? []) {
    if (!requestedSet.has(row.id)) continue;
    const prev = replyById.get(row.id);
    if (!prev || row.revision >= prev.revision) replyById.set(row.id, row);
  }

  const recordsById = new Map(state.records.map((row) => [row.id, row]));
  // Fence the whole batch before applying any row. A later response at the
  // old version must not settle work while bootstrap is still catching up.
  let nextFloor = state.laborGrantFloor;
  for (const [id, row] of replyById) {
    const link = row.labor_association;
    if (!queued.has(id) || failedSet.has(id) || !isValidLaborAssociationShape(link) ||
        !isEligiblePersonalLaborOriginal(row, personal.id, personal.generation, request.owner)) continue;
    const space = activeParentById.get(link.child_space_id);
    if (space && space.generation === link.child_generation && link.access_version > space.access_version) {
      const existingFloor = nextFloor?.[space.id];
      const version = existingFloor?.generation === space.generation
        ? Math.max(existingFloor.version, link.access_version)
        : link.access_version;
      nextFloor = { ...nextFloor, [space.id]: { generation: space.generation, version } };
    }
  }
  if (nextFloor !== state.laborGrantFloor) {
    return { ...staleResult(), state: { ...state, laborGrantFloor: nextFloor } };
  }
  const updatedById = new Map<string, BabyRecord>();
  const settledIds = new Set<string>();
  const appliedIds: string[] = [];
  const clearedIds: string[] = [];
  const rejectedIds: string[] = [];

  for (const id of request.recordIds) {
    if (!queued.has(id) || failedSet.has(id)) continue;
    if (hasAnyPendingDelete(state.outbox, id)) {
      rejectedIds.push(id);
      continue;
    }

    const existing = recordsById.get(id);
    if (!existing && isPagingSpace(state, personal.id)) continue;
    if (!existing || !isEligiblePersonalLaborOriginal(existing, personal.id, personal.generation, request.owner)) {
      rejectedIds.push(id);
      settledIds.add(id);
      continue;
    }

    if (existing.labor_association !== undefined || existing.revision !== request.baseRevisions[id]) {
      rejectedIds.push(id);
      if (existing.labor_association !== undefined) settledIds.add(id);
      continue;
    }
    if (goneSet.has(id)) {
      const clean = stripAssociation(existing);
      if (clean !== existing) updatedById.set(id, clean);
      clearedIds.push(id);
      settledIds.add(id);
      continue;
    }

    const incoming = replyById.get(id);
    if (!incoming) continue;

    if (!isEligiblePersonalLaborOriginal(incoming, personal.id, personal.generation, request.owner)) {
      rejectedIds.push(id);
      settledIds.add(id);
      continue;
    }

    const baseRev = request.baseRevisions[id] ?? 0;
    if (
      typeof incoming.revision !== "number" ||
      !Number.isSafeInteger(incoming.revision) ||
      incoming.revision < existing.revision ||
      incoming.revision < baseRev
    ) {
      rejectedIds.push(id);
      if (existing.revision <= baseRev) settledIds.add(id);
      continue;
    }

    const nextAssoc = incoming.labor_association;
    if (nextAssoc === null || nextAssoc === undefined) {
      const clean = stripAssociation(existing);
      if (clean !== existing) updatedById.set(id, clean);
      clearedIds.push(id);
      settledIds.add(id);
      continue;
    }

    if (!isValidLaborAssociationShape(nextAssoc)) {
      rejectedIds.push(id);
      settledIds.add(id);
      continue;
    }

    const parentSpace = activeParentById.get(nextAssoc.child_space_id);
    const scope = resolveAuthorizedLaborChildScope(state.bootstrap, nextAssoc.child_id);
    // Cached rows alone cannot prove a restore. The ordered change feed
    // clears the removal marker and invalidates requests from before it.
    const arrival = nextAssoc.visit_id ? recordsById.get(nextAssoc.visit_id) : undefined;
    if (nextAssoc.visit_id && (
      hasAnyPendingDelete(state.outbox, nextAssoc.visit_id) ||
      removedFrom(state, nextAssoc.child_space_id, nextAssoc.visit_id) ||
      (arrival && (arrival.cache_partial || !scope || !isVisibleLaborArrival(arrival, scope)))
    )) {
      rejectedIds.push(id);
      continue;
    }
    if (
      !scope &&
      parentSpace &&
      parentSpace.generation === nextAssoc.child_generation &&
      parentSpace.access_version === nextAssoc.access_version &&
      isPagingSpace(state, parentSpace.id)
    ) {
      continue;
    }

    const validated = stripRevokedLaborAssociations(
      [{ ...existing, labor_association: nextAssoc }],
      state.bootstrap,
      request.owner,
    )[0];

    if (!validated.labor_association) {
      rejectedIds.push(id);
      settledIds.add(id);
      continue;
    }

    updatedById.set(id, { ...existing, labor_association: validated.labor_association });
    appliedIds.push(id);
    settledIds.add(id);
  }

  const nextRecords = updatedById.size ? state.records.map((row) => updatedById.get(row.id) ?? row) : state.records;
  // Move failed or unanswered IDs behind work that has not been attempted.
  const pending = queue.record_ids.filter(id => !settledIds.has(id));
  const record_ids = [...pending.filter(id => !requestedSet.has(id)), ...pending.filter(id => requestedSet.has(id))];
  const nextState = reconcileLaborLinkRefresh(
    { ...state, records: nextRecords, laborLinkRefresh: { ...queue, record_ids } },
    { currentUserId, recordsBeforeStrip: nextRecords },
  );
  const remainingIds = nextState.laborLinkRefresh?.record_ids ?? [];
  return { state: nextState, appliedIds, clearedIds, rejectedIds, remainingIds, stale: false };
}
