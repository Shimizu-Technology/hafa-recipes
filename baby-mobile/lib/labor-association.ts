import { same } from "./same";
import { byInstant, isBirthStep } from "./hospital-visit";
import type { BabyRecord, Bootstrap, LaborAssociation, LaborPhase, LaborTimePrecision } from "./models";
import { spacesLive } from "./spaces";

export type { LaborAssociation, LaborPhase, LaborTimePrecision } from "./models";

const LABOR_PHASES: ReadonlySet<LaborPhase> = new Set(["pre_delivery", "delivery", "postpartum", "unclassified"]);
const LABOR_TIME_PRECISIONS: ReadonlySet<LaborTimePrecision> = new Set(["exact", "approximate", "range", "unknown"]);
/** Shared arrival steps that can serve as an immutable `visit_id` anchor (#1114). */
const LABOR_ARRIVAL_STEPS: ReadonlySet<string> = new Set(["left_home", "checked_in", "admitted"]);

export const isLaborArrivalStep = (step: unknown) => typeof step === "string" && LABOR_ARRIVAL_STEPS.has(step);

export type LaborAssociationBootstrap = Pick<
  Bootstrap,
  "active" | "children" | "generation" | "personal_space_id" | "spaces"
>;

export type LaborVisitAnchorStatus = "anchored" | "ungrouped" | "anchor_missing" | "anchor_unresolved";

export interface LaborChildScope {
  personalSpaceId: string;
  personalGeneration: number;
  childId: string;
  childSpaceId: string;
  childGeneration: number;
  childAccessVersion: number;
  isFamilyChild: boolean;
}

export interface PendingLaborProjection {
  /** Local pending private record or shared arrival (new create or pending edit). */
  record: BabyRecord;
  /** Optional local pending author-only association projection (overrides `record.labor_association` when defined). */
  labor_association?: LaborAssociation | null;
  /** Capture the actor and target grant at enqueue time, including for deletes. */
  author_id: string;
  child_id: string;
  child_space_id: string;
  child_generation: number;
  access_version: number;
  /** Only for a dispatched edit whose outcome is still unknown. Never
   * infer this from matching text, an offline queue, or the original author.
   * A conflict on the first attempt clears it. A replay can still conflict
   * with the original save. This only preserves Undo while the save settles. */
  awaitingSaveReply?: boolean;
  /** For comparison only. Never attach these files to the displayed draft. */
  dispatchedAttachments?: string[];
  /** True when the pending operation deletes this record and must hide any saved copy. */
  deleted?: boolean;
  /** True when the pending projection was revoked or marked gone and must be hidden. */
  revoked?: boolean;
  /** Generation of the original record space at enqueue time. */
  generation: number;
}

export interface SelectLaborAssociationsInput {
  bootstrap: LaborAssociationBootstrap | null | undefined;
  /** Current viewer's stable application user ID. */
  currentUserId: string | null | undefined;
  /** Target child ID being viewed (e.g. Birth day or call sheet). */
  childId: string | null | undefined;
  /** Saved/visible records (both personal journal originals and shared family arrivals). */
  records: readonly BabyRecord[];
  /** Optional local pending private records and shared arrivals, oldest first. */
  pending?: readonly PendingLaborProjection[];
  /** Optional record IDs known to be deleted or gone locally. */
  deletedRecordIds?: ReadonlySet<string> | readonly string[];
}

export interface AuthorizedLaborProjection {
  /** Immutable record ID of the personal journal original (dedupe key). */
  id: string;
  /** The personal journal original, kept intact with its original `child_id` and `data`. */
  record: BabyRecord;
  /** Keep the requested ID during partial reads. Clear only a known invalid or deleted link. */
  association: LaborAssociation;
  /** Resolved immutable arrival record ID, or `null` when ungrouped or anchor disappeared. */
  visitId: string | null;
  /** Unresolved means the arrival has not loaded yet. */
  visitStatus: LaborVisitAnchorStatus;
  /** True when the displayed projection comes from a local pending item rather than only the saved row. */
  pending: boolean;
}

export interface LaborAssociationSelection {
  /** Local removals plus queued deletions and revocations validated for this viewer. */
  deletedIds: ReadonlySet<string>;
  /** A stale delete can hide the newer saved arrival from the optimistic list. */
  outdatedDeleteIds: ReadonlySet<string>;
  /** Authorized projections for the target child, deduped by record ID and ordered chronologically. */
  items: AuthorizedLaborProjection[];
  /** Valid visible arrival records for the target child, keyed by immutable record ID. */
  arrivalsById: Record<string, BabyRecord>;
  /** Authorized projections grouped by validated immutable arrival record ID. */
  byVisitId: Record<string, AuthorizedLaborProjection[]>;
  /** Authorized projections without a resolved visit, including those awaiting hydration. */
  ungrouped: AuthorizedLaborProjection[];
  /** Show a pending sync notice without displaying content from an older grant. */
  pendingRecheck: boolean;
}

const emptySelection = (deleted?: ReadonlySet<string> | readonly string[]): LaborAssociationSelection => ({
  deletedIds: new Set(deleted),
  outdatedDeleteIds: new Set(),
  items: [],
  arrivalsById: {},
  byVisitId: {},
  ungrouped: [],
  pendingRecheck: false,
});

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** Runtime shape check for a `LaborAssociation` projection. Rejects malformed or partial objects. */
export function isValidLaborAssociationShape(value: unknown): value is LaborAssociation {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  for (const version of [candidate.access_version, candidate.revision]) {
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) return false;
  }
  if (!nonEmpty(candidate.child_id)) return false;
  if (!nonEmpty(candidate.child_space_id)) return false;
  if (
    typeof candidate.child_generation !== "number" ||
    !Number.isInteger(candidate.child_generation) ||
    candidate.child_generation <= 0
  ) {
    return false;
  }
  if (candidate.visit_id !== null && !nonEmpty(candidate.visit_id)) return false;
  if (!nonEmpty(candidate.phase) || !LABOR_PHASES.has(candidate.phase as LaborPhase)) {
    return false;
  }
  if (
    !nonEmpty(candidate.time_precision) ||
    !LABOR_TIME_PRECISIONS.has(candidate.time_precision as LaborTimePrecision)
  ) {
    return false;
  }
  return true;
}

function resolvePersonalScope(
  bootstrap: LaborAssociationBootstrap | null | undefined,
): { personalSpaceId: string; personalGeneration: number } | null {
  if (!bootstrap || bootstrap.active === false || !spacesLive(bootstrap) || !nonEmpty(bootstrap.personal_space_id)) {
    return null;
  }
  const personalSpace = bootstrap.spaces?.find(
    (space) => space.id === bootstrap.personal_space_id && space.kind === "personal",
  );
  if (!personalSpace) return null;
  if (bootstrap.generation !== personalSpace.generation) return null;
  return { personalSpaceId: personalSpace.id, personalGeneration: personalSpace.generation };
}

/** Resolve active personal and child parent-grant scope for labor association reads. Fails closed on missing/demoted/stale grants. */
export function resolveAuthorizedLaborChildScope(
  bootstrap: LaborAssociationBootstrap | null | undefined,
  childId: string | null | undefined,
): LaborChildScope | null {
  return resolveChildScope(bootstrap, childId);
}

// Only cache cleanup can defer a missing child. Reads always require the child itself.
function resolveChildScope(
  bootstrap: LaborAssociationBootstrap | null | undefined,
  childId: string | null | undefined,
  pendingSpace?: string,
): LaborChildScope | null {
  if (!nonEmpty(childId)) return null;
  const personal = resolvePersonalScope(bootstrap);
  if (!personal || !bootstrap) return null;
  const child = bootstrap.children.find((one) => one.id === childId);
  const childSpaceId = child ? child.space_id ?? personal.personalSpaceId : pendingSpace;
  if (!childSpaceId) return null;
  const childSpace = bootstrap.spaces?.find((space) => space.id === childSpaceId);
  if (!childSpace) return null;
  if (childSpace.kind === "family" && childSpace.role !== "parent") return null;
  if (childSpace.kind === "personal" && childSpace.id !== personal.personalSpaceId) return null;
  if (child?.generation !== undefined && child.generation !== childSpace.generation) return null;
  return {
    ...personal,
    childId,
    childSpaceId: childSpace.id,
    childGeneration: childSpace.generation,
    childAccessVersion: childSpace.access_version,
    isFamilyChild: childSpace.kind === "family",
  };
}

/** True when `record` is a visible arrival step (`left_home`, `checked_in`, `admitted`) for the exact child, space and generation. */
export function isVisibleLaborArrival(
  record: Pick<BabyRecord, "kind" | "child_id" | "space_id" | "generation" | "data">,
  scope: LaborChildScope,
): boolean {
  if (record.kind !== "journal" || (scope.isFamilyChild && record.data.just_me === true)) return false;
  if (!isLaborArrivalStep(record.data?.birth_step)) return false;
  if (record.child_id !== scope.childId) return false;
  const recordSpaceId = record.space_id ?? scope.personalSpaceId;
  if (recordSpaceId !== scope.childSpaceId) return false;
  if (record.generation !== undefined && record.generation !== scope.childGeneration) return false;
  return true;
}

// JournalData adds defaults to writes and omits unset fields. Match only
// those wire differences when comparing a dispatched arrival to the feed.
const omittedFlags = new Set(["just_me", "concern", "moment", "caregivers", "false_alarm"]);
function arrivalData(data: BabyRecord["data"]) {
  return {
    attachment_ids: [], provenance: "caregiver_observation",
    ...Object.fromEntries(Object.entries(data).filter(([key, value]) =>
      value != null && !(value === false && omittedFlags.has(key)))),
  };
}

interface CandidateValidation {
  record: BabyRecord;
  association: unknown;
  scope: LaborChildScope;
  currentUserId: string;
  pending: boolean;
  pendingAuthorId?: string | null;
  pendingGeneration?: number;
  savedRecord?: BabyRecord;
}

function validateCandidate({
  record,
  association,
  scope,
  currentUserId,
  pending,
  pendingAuthorId,
  pendingGeneration,
  savedRecord,
}: CandidateValidation): LaborAssociation | null {
  if (!isValidLaborAssociationShape(association)) return null;
  if (association.child_id !== scope.childId) return null;
  if (association.child_space_id !== scope.childSpaceId) return null;
  if (association.child_generation !== scope.childGeneration || association.access_version !== scope.childAccessVersion) return null;

  // Must be a personal labor journal original; never project family rows or ordinary non-labor notes.
  if (record.kind !== "journal" || !isBirthStep(record)) return null;
  if (record.space_id !== scope.personalSpaceId) return null;
  if (record.generation !== undefined && record.generation !== scope.personalGeneration) return null;
  if (pendingGeneration !== undefined && pendingGeneration !== scope.personalGeneration) return null;

  // Cross-space child_id on a personal original for a family child must stay null.
  if (scope.isFamilyChild) {
    if (record.child_id !== null) return null;
  } else if (record.child_id !== null && record.child_id !== scope.childId) {
    return null;
  }

  // Strict current-author validation; never infer authorship from record ownership on synced rows.
  if (!pending) {
    if (record.created_by !== currentUserId) return null;
  } else {
    if (savedRecord && savedRecord.created_by !== undefined && savedRecord.created_by !== currentUserId) return null;
    if (record.created_by !== undefined && record.created_by !== currentUserId) return null;
    if (pendingAuthorId !== currentUserId) return null;
  }

  return association;
}

/**
 * Pure read-side selector for authorized author-only `labor_association` projections (#1114).
 *
 * - Reads only top-level `labor_association` (never `record.data`).
 * - Validates current author, personal scope/generation, active parent grant, and matching child/space/generation.
 * - Validates `visit_id` against visible arrivals for the same child/space/generation; known invalid anchors become ungrouped
 *   (`visitId: null`, `visitStatus: "anchor_missing"`) without guessing another visit.
 * - Deduplicates by record ID across saved and pending rows, hides stale/revoked/deleted projections, and keeps every
 *   personal original intact.
 */
export function selectAuthorizedLaborAssociations({
  bootstrap,
  currentUserId,
  childId,
  records,
  pending,
  deletedRecordIds,
}: SelectLaborAssociationsInput): LaborAssociationSelection {
  if (!nonEmpty(currentUserId)) return emptySelection(deletedRecordIds);
  const scope = resolveAuthorizedLaborChildScope(bootstrap, childId);
  if (!scope) return emptySelection(deletedRecordIds);

  const deletedIds = new Set<string>(deletedRecordIds ?? []);
  const savedById = new Map<string, BabyRecord>();
  const linkRank = (row: BabyRecord) => validateCandidate({
    record: row, association: row.labor_association, scope, currentUserId, pending: false,
  })?.revision ?? 0;
  for (const row of records) {
    const existing = savedById.get(row.id);
    if (existing && existing.revision > row.revision) continue;
    if (existing && existing.revision === row.revision) {
      // The server can unlink an arrival without changing the journal text.
      // Rank the association separately from the completeness of cached data.
      const complete = row.cache_partial && !existing.cache_partial ? existing : row;
      const other = complete === row ? existing : row;
      const preferLink = linkRank(other) > linkRank(complete);
      const sameOriginal = complete.created_by === currentUserId && complete.space_id === scope.personalSpaceId &&
        complete.generation === other.generation && complete.child_id === other.child_id && isBirthStep(complete);
      savedById.set(row.id, preferLink && sameOriginal
        ? { ...complete, labor_association: other.labor_association }
        : preferLink ? other : complete);
    } else {
      savedById.set(row.id, row);
    }
  }

  // Process pending entries oldest-first so the latest local intent per record ID wins,
  // while never reviving a record marked deleted or revoked.
  const possibleEchoes = new Map<string, number>();
  const outdatedDeleteIds = new Set<string>();
  let pendingRecheck = false;
  const latestPendingById = new Map<string, PendingLaborProjection>();
  for (const entry of pending ?? []) {
    const row = entry.record;
    if (entry.author_id !== currentUserId || entry.child_id !== scope.childId ||
      entry.child_space_id !== scope.childSpaceId || entry.child_generation !== scope.childGeneration ||
      !Number.isSafeInteger(entry.access_version) || entry.access_version < 1) continue;
    const personal = row.space_id === scope.personalSpaceId;
    if (!personal && row.space_id !== scope.childSpaceId) continue;
    if (entry.generation !== (personal ? scope.personalGeneration : scope.childGeneration) ||
      (row.generation !== undefined && row.generation !== entry.generation)) continue;
    if (personal && row.created_by !== undefined && row.created_by !== currentUserId) continue;
    const saved = savedById.get(row.id);
    if (saved && saved.space_id !== row.space_id) continue;
    const staleGrant = entry.access_version !== scope.childAccessVersion;
    const staleRevision = saved && saved.revision > row.revision;
    // A local edit can reach the feed before its save reply. Only count
    // the exact next revision with matching content and a following
    // delete on the same base. A previous grant can suppress an exact
    // match locally, never authorize a pending row or a private link.
    if (entry.access_version <= scope.childAccessVersion && saved && saved.revision === row.revision + 1 &&
        isVisibleLaborArrival(saved, scope) && isVisibleLaborArrival(row, scope)) {
      if (entry.deleted && possibleEchoes.get(row.id) === row.revision) {
        deletedIds.add(row.id);
        continue;
      }
      // RecordWrite omits created_by. On edit the server retains the
      // original creator, who may be the other parent.
      const creatorFits = (row.created_by === undefined || saved.created_by === row.created_by) &&
        (row.revision > 0 || saved.created_by === currentUserId);
      const sentData = entry.dispatchedAttachments
        ? { ...row.data, attachment_ids: entry.dispatchedAttachments } : row.data;
      if (entry.awaitingSaveReply && !entry.deleted && !entry.revoked && creatorFits &&
          saved.title === row.title && saved.body === row.body &&
          Date.parse(saved.occurred_at) === Date.parse(row.occurred_at) && same(arrivalData(saved.data), arrivalData(sentData))) {
        possibleEchoes.set(row.id, row.revision);
      }
    }
    // A solo parent's ordinary arrival is in the personal space too. A
    // conflicting delete awaiting confirmation must keep the corrected step.
    if (personal && entry.deleted && !entry.revoked && staleRevision && saved &&
        !saved.labor_association && isVisibleLaborArrival(saved, scope)) {
      outdatedDeleteIds.add(row.id);
      continue;
    }
    // A refreshed grant or a lost edit reply cannot cancel the author's
    // deletion of their personal original. This never authorizes a write.
    const hideOriginal = personal && (entry.deleted || entry.revoked) &&
      (!saved || saved.created_by === currentUserId);
    if (hideOriginal) deletedIds.add(row.id);
    if (!personal && entry.deleted && (staleRevision || staleGrant)) outdatedDeleteIds.add(row.id);
    if (staleGrant || staleRevision) {
      if (personal && (staleGrant || hideOriginal)) pendingRecheck = true;
      continue;
    }
    if (entry.deleted || entry.revoked) {
      deletedIds.add(row.id);
      continue;
    }
    const prior = latestPendingById.get(entry.record.id);
    if (row.cache_partial && prior && !prior.record.cache_partial &&
        prior.record.revision === row.revision && isVisibleLaborArrival(prior.record, scope)) continue;
    // Generic edits omit this read-only field. Keep an earlier explicit change
    // (including null) only within the same queued revision and actor scope.
    const inherit = entry.labor_association === undefined && entry.record.labor_association === undefined &&
      prior && prior.record.revision === entry.record.revision && prior.author_id === entry.author_id &&
      prior.generation === entry.generation && prior.record.space_id === entry.record.space_id &&
      prior.record.generation === entry.record.generation && prior.record.created_by === entry.record.created_by;
    const keepComplete = row.cache_partial && prior && !prior.record.cache_partial &&
      prior.record.revision === row.revision && prior.record.space_id === row.space_id &&
      prior.record.created_by === row.created_by && prior.record.child_id === row.child_id;
    const merged = keepComplete ? { ...entry, record: {
      ...prior.record, labor_association: row.labor_association,
    } } : entry;
    latestPendingById.set(entry.record.id, inherit ? {
      ...merged,
      labor_association: prior.labor_association !== undefined ? prior.labor_association : prior.record.labor_association,
    } : merged);
  }

  // A queued change can supersede a cached arrival. Never revive a deleted
  // anchor or treat a stale local edit as newer than a committed revision.
  const arrivalsById: Record<string, BabyRecord> = Object.create(null);
  const invalidAnchors = new Set(deletedIds);
  const candidateIds = new Set([...savedById.keys(), ...latestPendingById.keys()]);
  for (const id of candidateIds) {
    if (deletedIds.has(id)) continue;
    const saved = savedById.get(id);
    const queued = latestPendingById.get(id);
    const useQueued = queued && (!saved || queued.record.revision > saved.revision || !queued.record.cache_partial);
    const row = useQueued ? queued.record : saved;
    if (!row || row.cache_partial) continue;
    if (isVisibleLaborArrival(row, scope)) {
      arrivalsById[id] = row;
    } else invalidAnchors.add(id);
  }

  const items: AuthorizedLaborProjection[] = [];

  for (const id of candidateIds) {
    if (deletedIds.has(id)) continue;
    const saved = savedById.get(id);
    const pendingEntry = latestPendingById.get(id);

    const edit = pendingEntry && (!saved || pendingEntry.record.revision >= saved.revision)
      ? pendingEntry : undefined;
    const record = edit?.record ?? saved;
    if (!record) continue;
    const isPending = !!edit;
    // Only an omitted field inherits. A null from either pending source clears
    // the link, and a saved link must belong to this author and generation.
    let rawAssociation = edit?.labor_association !== undefined ? edit.labor_association : record.labor_association;
    if (edit && saved && rawAssociation && rawAssociation.revision < linkRank(saved)) {
      rawAssociation = saved.labor_association;
    }
    if (rawAssociation === undefined && edit && saved && saved.revision === record.revision) {
      rawAssociation = validateCandidate({
        record: saved, association: saved.labor_association, scope, currentUserId, pending: false,
      });
    }
    const validAssociation = validateCandidate({
      record,
      association: rawAssociation,
      scope,
      currentUserId,
      pending: isPending,
      pendingAuthorId: edit?.author_id,
      pendingGeneration: edit?.generation,
      savedRecord: saved,
    });
    if (!validAssociation) continue;

    let visitId: string | null;
    let visitStatus: LaborVisitAnchorStatus;
    if (validAssociation.visit_id === null) {
      visitId = null;
      visitStatus = "ungrouped";
    } else if (validAssociation.visit_id === id || invalidAnchors.has(validAssociation.visit_id)) {
      visitId = null;
      visitStatus = "anchor_missing";
    } else if (Object.hasOwn(arrivalsById, validAssociation.visit_id)) {
      visitId = validAssociation.visit_id;
      visitStatus = "anchored";
    } else {
      visitId = null;
      visitStatus = "anchor_unresolved";
    }

    items.push({
      id,
      record,
      association: { ...validAssociation, visit_id: visitStatus === "anchor_missing" ? null : validAssociation.visit_id },
      visitId,
      visitStatus,
      pending: isPending,
    });
  }

  items.sort((a, b) => byInstant(a.record.occurred_at, b.record.occurred_at) || a.id.localeCompare(b.id));

  const byVisitId: Record<string, AuthorizedLaborProjection[]> = Object.create(null);
  const ungrouped: AuthorizedLaborProjection[] = [];
  for (const item of items) {
    if (item.visitId !== null) {
      (byVisitId[item.visitId] ??= []).push(item);
    } else {
      ungrouped.push(item);
    }
  }

  return { items, arrivalsById, byVisitId, ungrouped, pendingRecheck, deletedIds, outdatedDeleteIds };
}

/**
 * Pure cache-hygiene helper: strips unauthorized or stale `labor_association` projections from records while keeping
 * personal journal originals intact without family identifiers. Never mutates input records.
 */
export function stripRevokedLaborAssociations(
  records: readonly BabyRecord[],
  bootstrap: LaborAssociationBootstrap | null | undefined,
  currentUserId: string | null | undefined,
  isPaging?: (spaceId: string) => boolean,
): BabyRecord[] {
  const scopeCache = new Map<string, LaborChildScope | null>();
  const scopeFor = ({ child_id, child_space_id }: LaborAssociation) => {
    const key = JSON.stringify([child_id, child_space_id]);
    if (!scopeCache.has(key)) {
      const pendingSpace = isPaging?.(child_space_id) ? child_space_id : undefined;
      scopeCache.set(key, resolveChildScope(bootstrap, child_id, pendingSpace));
    }
    return scopeCache.get(key)!;
  };

  return records.map((row) => {
    if (row.labor_association === undefined) return row;
    if (
      nonEmpty(currentUserId) &&
      isValidLaborAssociationShape(row.labor_association)
    ) {
      const scope = scopeFor(row.labor_association);
      if (
        scope &&
        validateCandidate({
          record: row,
          association: row.labor_association,
          scope,
          currentUserId,
          pending: false,
        })
      ) {
        return row;
      }
    }
    const { labor_association: _stripped, ...clean } = row;
    return clean;
  });
}
