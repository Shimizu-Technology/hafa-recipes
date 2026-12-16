import { purgeUnheldContacts } from "./contacts";
import { stripRevokedLaborAssociations } from "./labor-association";
import { effectiveLaborBootstrap, reconcileLaborLinkRefresh } from "./labor-link-refresh";
import type { BabyRecord, Bootstrap, DeviceState, EditorDraft, HeldDraft, ImportJob, Kind, Mutation, RecordData } from "./models";
import { birthSyncedFor } from "./models";
import { mutationRecordIds } from "./mutation-chain";
import type { OrganizeRun } from "./organize-waiting";
import { medicalVisit } from "./prenatal";
import { stillHers } from "./reminder-due";
import { accessConfirmed, caregiverCanWrite, familySpaces, spacesLive } from "./spaces";
import { caregiverHiddenPhotos, isMoment, shownToCaregivers } from "./moments";

export const birthAccessNotice = "Access changed. Unsent Birth day text was removed from this phone.";

// File removals invalidate the snapshot without replacing membership. Trust a key only
// at the newest observed version. Older servers supply only the conservative version fence.
export function birthGrant(state: DeviceState, id?: string | null) {
  if (!id) return;
  const boot = state.bootstrap?.spaces?.find(space => space.id === id);
  const version = effectiveLaborBootstrap(state.bootstrap, state.changes, undefined)
    ?.spaces?.find(space => space.id === id)?.access_version;
  if (version == null) return;
  const pageKey = state.changes?.access?.[id] === version && state.changes.memberships?.[id];
  return pageKey || (boot?.access_version === version && boot.membership_key) || version;
}

// Cached snapshots can predate membership keys. Adopt the first key only at
// the exact captured version. Never replace a known key with another grant.
export function upgradeBirthGrant(state: DeviceState, id?: string | null, captured?: string | number) {
  if (!id || typeof captured !== "number") return captured;
  const version = effectiveLaborBootstrap(state.bootstrap, state.changes, undefined)
    ?.spaces?.find(space => space.id === id)?.access_version;
  return version === captured ? birthGrant(state, id) : captured;
}

export function sameBirthGrant(state: DeviceState, id?: string | null, captured?: string | number) {
  return birthGrant(state, id) === upgradeBirthGrant(state, id, captured);
}

// A link refresh reports only a version. Wait for bootstrap or changes to identify the membership.
export function waitingForBirthGrant(state: DeviceState, id?: string | null) {
  const floor = id && state.laborGrantFloor?.[id];
  if (!id || !floor) return false;
  const space = state.bootstrap?.spaces?.find(item => item.id === id);
  return space?.generation === floor.generation &&
    floor.version > Math.max(space.access_version, state.changes?.access?.[id] ?? 0);
}

export function birthDraftHidden(state: DeviceState, held: HeldDraft) {
  const recovery = held.birthRecovery, id = held.draft.space_id;
  return !!recovery && (waitingForBirthGrant(state, id) || !sameBirthGrant(state, id, recovery.grant) ||
    !state.bootstrap?.children.some(child => child.id === recovery.childId && child.space_id === id));
}

type Scoped = { space_id?: string | null; generation?: number };

export interface SanitizeOptions {
  previous?: Pick<DeviceState, "bootstrap" | "records" | "changes" | "laborLinkRefresh">;
  strict?: boolean;
  /** Viewer's stable application user ID for validating author-only `labor_association` projections (#1114). */
  currentUserId?: string | null;
}

const visitPrivateFields = new Set([
  "results",
  "result_status",
  "follow_up",
  "from_visit",
  "for_member",
  "paste_origin",
  "clinician_age",
  "due_date_snapshot",
  "doctor",
  "provider_default",
  "provider_default_at",
]);

function heldFamilies(bootstrap?: Pick<Bootstrap, "spaces">) {
  return new Map((bootstrap?.spaces ?? []).filter((space) => space.kind === "family").map((space) => [space.id, space]));
}

export { accessConfirmed } from "./spaces";

export function holdsSpace(bootstrap: Pick<Bootstrap, "personal_space_id" | "spaces"> | undefined, space?: string | null, generation?: number) {
  if (!space || space === bootstrap?.personal_space_id) return true;
  const family = heldFamilies(bootstrap).get(space);
  return !!family && (generation === undefined || family.generation === generation);
}

/**
 * Holds the access she had when she tapped Export. A check throws if her spaces, generations, access versions or role changed since.
 * Pass `shown` when the export is built from what the screen rendered, so a commit React hasn't drawn yet still counts as a change.
 */
export function accessFence(readState: () => DeviceState, shown: DeviceState = readState()) {
  const access = ({ bootstrap }: DeviceState) => JSON.stringify([
    bootstrap?.active, bootstrap?.personal_space_id, bootstrap?.generation,
    bootstrap?.spaces?.map(({ id, kind, role, generation, access_version }) => [id, kind, role, generation, access_version]).sort(),
  ]);
  const before = access(shown);
  return (state = readState()) => {
    if (access(state) !== before) throw Error("Access changed, so nothing was shared. Try again.");
  };
}
/** Keep only well-formed, scoped call sheet symptom drafts that satisfy `keep`. */
export function filterCallSheetSymptoms(
  state: Pick<DeviceState, "callSheetSymptoms">,
  keep: (draft: NonNullable<DeviceState["callSheetSymptoms"]>[string]) => boolean,
): Pick<DeviceState, "callSheetSymptoms"> {
  if (!state.callSheetSymptoms) return {};
  const kept = Object.entries(state.callSheetSymptoms).filter(
    ([, draft]) => !!draft && typeof draft === "object" && typeof draft.text === "string" && !!draft.owner && !!draft.child_id && keep(draft),
  );
  return kept.length ? { callSheetSymptoms: Object.fromEntries(kept) } : {};
}

/** Filter the proposed state before any caller can publish or persist it. */
export function sanitizeFamilyAccess(state: DeviceState, options?: SanitizeOptions): DeviceState {
  // Every profile save passes here, including shares and chat. Turning AI
  // back on cannot restore a grant carried over from the old profile.
  const current = state.bootstrap, prior = options?.previous?.bootstrap;
  if (current?.ask_actions?.granted && (!current.profile.ai_consent ||
      (prior && !prior.profile.ai_consent && prior.ask_actions?.state === current.ask_actions.state))) {
    state = { ...state, bootstrap: { ...current, ask_actions: { ...current.ask_actions, granted: false } } };
  }
  // A reset mark means something only with spaces listed: without them (the feature off) nothing is coming back, so it goes.
  if ((state.changes?.resync || state.changes?.more) && !spacesLive(state.bootstrap)) {
    const { resync, more, moreSpaces, ...changes } = state.changes;
    const personal = state.bootstrap?.personal_space_id ?? options?.previous?.bootstrap?.personal_space_id;
    // Keep only the fact that personal work is incomplete, never the missing grants.
    const interrupted = !personal || resync?.includes(personal) || (more && (!moreSpaces || moreSpaces.includes(personal)));
    state = { ...state, changes, ...(interrupted && state.laborLinkRefresh
      ? { laborLinkRefresh: { ...state.laborLinkRefresh, awaitingPersonalPage: true as const } } : {}) };
  }
  const { bootstrap, feedTimer, organizeRun, laborAlerts, birthSynced: _birth, callSheetSymptoms, ...rest } = state;
  if (!options?.strict && !accessConfirmed(bootstrap)) {
    if (!callSheetSymptoms || !bootstrap) return retainCheckUnits(state);
    const unbornById = new Map((bootstrap.children ?? []).filter((child) => !child.birth_date).map((child) => [child.id, child]));
    const { callSheetSymptoms: _prev, ...withoutSymptoms } = state;
    return retainCheckUnits({
      ...withoutSymptoms,
      ...filterCallSheetSymptoms({ callSheetSymptoms }, (draft) =>
        draft.space_id && draft.space_id !== bootstrap.personal_space_id ? true :
        unbornById.has(draft.child_id) &&
        (draft.generation === undefined || draft.generation === bootstrap.generation) &&
        (!draft.space_id || draft.space_id === bootstrap.personal_space_id)),
    });
  }
  const previous = options?.previous?.bootstrap;
  const previousRecords = options?.previous?.records ?? [];
  const personal = bootstrap?.personal_space_id, families = heldFamilies(bootstrap);
  const held = (space?: string | null, generation?: number) => {
    if (!space || space === personal) return true;
    const family = families.get(space);
    return !!family && (generation === undefined || family.generation === generation);
  };
  const keeps = (row: Scoped) => held(row.space_id, row.generation);
  const children = (bootstrap?.children ?? []).filter(keeps);
  const childById = new Map(children.map((child) => [child.id, child]));
  const childIds = new Set(children.map((child) => child.id));
  const scopedById = new Map([...(previous?.children ?? []), ...previousRecords, ...state.records, ...(bootstrap?.children ?? [])].map((row) => [row.id, row]));
  const previouslyHeld = heldFamilies(previous);
  const keepsChild = (id: string, generation?: number) => {
    const child = scopedById.get(id);
    const oldGeneration = child?.space_id ? previouslyHeld.get(child.space_id)?.generation : undefined;
    return childIds.has(id) && held(child?.space_id, generation ?? oldGeneration);
  };
  // A family whose snapshot is being sent again has none of its babies here for a moment: its alerts stay, as they stay for a baby that is only absent
  // (a family that's really gone is pruned by `withoutFamily`/`fencedState`). One whose baby isn't known anywhere is kept only while a reset is on.
  // The same while pages of a pass are still to come (`changes.more`): a baby moving between spaces is out of one before it's in the other, and each page is committed on its own.
  const resyncing = new Set((spacesLive(bootstrap) ? state.changes?.resync ?? [] : []).filter((id) => held(id))), more = spacesLive(bootstrap) && !!state.changes?.more, midReset = (id: string) => {
    if ((!resyncing.size && !more) || childIds.has(id)) return false;
    const child = scopedById.get(id);
    // A legacy baby with no space is the personal one (held); only a mark on a named space is about it.
    return !child ? true : held(child.space_id) && (more || (!!child.space_id && resyncing.has(child.space_id)));
  };
  const keepsDraft = (draft: Scoped & { id: string }) => keeps(draft) && (draft.space_id !== undefined || keeps(scopedById.get(draft.id) ?? {}));
  const keepsMutation = (m: Mutation) => {
    const carried = m.type === "event_split" ? [m.series, m.event] : "record" in m ? [m.record] : [];
    return held(m.left_space, m.generation) && held(m.space_id, m.generation) &&
      carried.every((row) => keeps(row) && (row.space_id !== m.space_id || held(row.space_id, m.generation))) &&
      (m.type !== "import" || !m.baseline || keeps(m.baseline)) &&
      (m.space_id === personal && !!personal || mutationRecordIds(m).every((id) => {
        const row = scopedById.get(id);
        return !row || held(row.space_id, row.space_id === m.space_id ? m.generation : row.generation);
      }));
  };
  const keepsImport = (job: ImportJob) => {
    if (!keeps(job) || (job.baseline && !keeps(job.baseline))) return false;
    if (job.space_id === personal && !!personal) return true;
    const row = job.record_id ? scopedById.get(job.record_id) : undefined;
    if (!row) return true;
    const oldGeneration = row.space_id && row.generation === undefined ? previouslyHeld.get(row.space_id)?.generation : undefined;
    return held(row.space_id, row.generation ?? oldGeneration) && (row.space_id !== job.space_id || held(row.space_id, job.generation));
  };

  const removedIds = new Set<string>(), removedRows = new Set<string>(), removedUnscoped = new Set<string>();
  const chainSpace = (m: Mutation, id: string) => m.space_id ?? m.left_space ??
    (m.type === "event_split"
      ? (id === m.event.id ? m.event.space_id : m.series.space_id) ?? m.series.space_id ?? m.event.space_id
      : "record" in m ? m.record.space_id : undefined) ?? scopedById.get(id)?.space_id;
  const chainKey = (m: Mutation, id: string) => JSON.stringify([chainSpace(m, id) ?? personal, id]);
  const outbox = state.outbox.filter((m) => {
    const ids = mutationRecordIds(m);
    if (keepsMutation(m) && !ids.some((id) => removedRows.has(chainKey(m, id)) || (!chainSpace(m, id) && removedUnscoped.has(id))) &&
        !("base" in m && m.base?.after.some((id) => removedIds.has(id)))) return true;
    removedIds.add(m.id);
    ids.forEach((id) => {
      removedRows.add(chainKey(m, id));
      removedUnscoped.add(id);
    });
    return false;
  });

  const imports = state.imports.filter(keepsImport);
  const removedImports = new Set([...removedIds, ...state.imports.filter((job) => !keepsImport(job)).map((job) => job.id)]);
  const keepsOrganizeSpace = (recordId: string, spaceId?: string) => {
    const row = scopedById.get(recordId);
    const space = spaceId ?? row?.space_id;
    const oldGeneration = space ? previouslyHeld.get(space)?.generation : undefined;
    const rowGeneration = row?.space_id === space ? row?.generation : undefined;
    return held(space, rowGeneration ?? oldGeneration) && (!row || keeps(row));
  };
  const nextOrganizeRun = organizeRun ? ((run: OrganizeRun): OrganizeRun | undefined => {
    const waiting = run.waiting.filter((item) => keepsOrganizeSpace(item.record_id, item.space_id));
    const active = run.active.filter((item) => !removedImports.has(item.import_id) && keepsOrganizeSpace(item.record_id));
    const attention = run.attention.filter((id) => keepsOrganizeSpace(id));
    const dropped = (run.waiting.length - waiting.length) + (run.active.length - active.length) + (run.attention.length - attention.length);
    if (!dropped) return run;
    const total = Math.max(run.organized + attention.length + active.length + waiting.length, run.total - dropped);
    if (!total || (!waiting.length && !active.length && !attention.length && !run.organized)) return undefined;
    return { ...run, total, waiting, active, attention };
  })(organizeRun) : undefined;
  const keepsReminder = (row: { space_id?: string }) =>
    held(row.space_id, row.space_id ? previouslyHeld.get(row.space_id)?.generation : undefined);

  // A rejoin can replace a parent grant without changing the family generation.
  // Drop unresolved text on the first confirmed change, even if the create never replies.
  let revokedText = false;
  const heldDrafts = state.heldDrafts?.filter(row => {
    if (row.birthRecovery) {
      const grant = families.get(row.draft.space_id ?? "");
      const child = childById.get(row.birthRecovery.childId);
      if (grant?.kind !== "family" || grant.role !== "parent" || grant.generation !== row.draft.generation ||
          !sameBirthGrant(state, grant.id, row.birthRecovery.grant) ||
          (child ? child.space_id !== grant.id || (child.generation ?? grant.generation) !== grant.generation :
            state.removed?.includes(`${grant.id}:${row.birthRecovery.childId}`) ||
            (!resyncing.has(grant.id) && !(more && (!state.changes?.moreSpaces || state.changes.moreSpaces.includes(grant.id)))))) {
        revokedText = true;
        return false;
      }
    }
    return keepsDraft(row.draft) && (row.followups ?? []).every(keepsMutation);
  }).map(row => {
    if (row.birthRecovery) {
      const grant = upgradeBirthGrant(state, row.draft.space_id, row.birthRecovery.grant);
      if (grant != null && grant !== row.birthRecovery.grant) row = { ...row, birthRecovery: { ...row.birthRecovery, grant } };
    }
    // An acknowledgment during the gap cannot bypass a later membership or child removal.
    const target = row.birthRecovery?.confirmedPersonal;
    if (!target || birthDraftHidden(state, row) || target.space_id !== personal ||
        !bootstrap?.spaces?.some(space => space.id === personal && space.kind === "personal" &&
          space.role === "parent" && space.generation === target.generation)) return row;
    return { id: row.id, draft: { ...row.draft, ...target } };
  });
  const notice = birthAccessNotice;

  const cleaned = purgeUnheldContacts(withoutParentOnly(previousRecords, {
    ...rest,
    ...(bootstrap ? { bootstrap: { ...bootstrap, children } } : {}),
    records: state.records.filter(keeps),
    drafts: Object.fromEntries(Object.entries(state.drafts).filter(([, draft]) => keepsDraft(draft))),
    outbox,
    imports,
    ...(nextOrganizeRun ? { organizeRun: nextOrganizeRun } : {}),
    ...(heldDrafts ? { heldDrafts } : {}),
    ...(revokedText && !state.feedNotices?.includes(notice) ? { feedNotices: [...(state.feedNotices ?? []), notice] } : {}),
    ...(state.childDrafts ? { childDrafts: Object.fromEntries(Object.entries(state.childDrafts).filter(([id, draft]) => id === "new" || keepsChild(id, draft.space_generation))) } : {}),
    ...(state.visitDefaults ? { visitDefaults: Object.fromEntries(Object.entries(state.visitDefaults).filter(([key]) => {
      const separator = key.lastIndexOf(":"), space = key.slice(0, separator);
      return space === "personal" || (separator > 0 && held(space, Number(key.slice(separator + 1))));
    })) } : {}),
    // A family's parents go with the family, or with the generation they were read in.
    ...(state.familyParents ? { familyParents: Object.fromEntries(Object.entries(state.familyParents).filter(([key]) => {
      const separator = key.lastIndexOf(":");
      return separator > 0 && held(key.slice(0, separator), Number(key.slice(separator + 1))) && families.get(key.slice(0, separator))?.role === "parent";
    })) } : {}),
    ...(state.medicineChecks ? { medicineChecks: state.medicineChecks.filter((row) => keepsChild(row.child_id)) } : {}),
    ...(state.pendingNews ? { pendingNews: state.pendingNews.filter((row) => keepsChild(row.child_id)) } : {}),
    ...(feedTimer && keepsChild(feedTimer.child_id) ? { feedTimer } : {}),
    // Her baby's "rule met" alerts go with the baby, or the family it's in. One that says which family and generation it was
    // raised for goes with that one too, whatever the snapshot holds of the baby, as `fencedState` and `withoutFamily` do (#991).
    ...(laborAlerts ? { laborAlerts: Object.fromEntries(Object.entries(laborAlerts).filter(([id, alert]) =>
      (!alert.space_id || held(alert.space_id, alert.generation)) && (keepsChild(id) || midReset(id)))) } : {}),
    // What the Birth record made for a baby goes with the baby, as its alerts do.
    ...birthSyncedFor(state, (id) => keepsChild(id) || midReset(id)),
    ...filterCallSheetSymptoms({ callSheetSymptoms }, (draft) => {
      const child = childById.get(draft.child_id);
      if (child) {
        if (child.birth_date || !keepsChild(draft.child_id, draft.generation)) return false;
      } else if (!draft.space_id || !midReset(draft.child_id) || !(more || resyncing.has(draft.space_id))) return false;
      if (spacesLive(bootstrap)) {
        const expectedSpace = child ? child.space_id ?? personal : draft.space_id;
        if (!draft.space_id || draft.space_id !== expectedSpace || !held(draft.space_id, draft.generation)) return false;
        if (draft.space_id === personal) return draft.generation === undefined || draft.generation === bootstrap?.generation;
        return families.get(draft.space_id)?.role === "parent";
      }
      return (draft.generation === undefined || draft.generation === bootstrap?.generation) &&
        (!draft.space_id || draft.space_id === personal);
    }),
    // Only for a family still held: a mark for one that isn't would pause reconciling for nothing.
    ...(state.changes?.resync || state.changes?.moreSpaces ? { changes: (({ resync: _, moreSpaces: __, ...others }) => ({ ...others,
      // The same for the families whose pages are still to come; an empty list stays a list (none), not the older mark that means every family. In the order `applyChanges` writes them.
      ...(state.changes!.moreSpaces ? { moreSpaces: state.changes!.moreSpaces.filter((id) => held(id)) } : {}), ...(resyncing.size ? { resync: [...resyncing] } : {}) }))(state.changes) } : {}),
    ...(state.dueReminders ? { dueReminders: state.dueReminders.filter(keepsReminder) } : {}),
    ...(state.upcomingReminders ? { upcomingReminders: state.upcomingReminders.filter(keepsReminder) } : {}),
  }));
  return retainCheckUnits(sanitizeLaborAssociations(cleaned, options?.currentUserId, options?.previous));
}

function omitLaborAssociation<T extends object>(row: T): T {
  if (!("labor_association" in row)) return row;
  const { labor_association: _stripped, ...clean } = row as T & { labor_association?: unknown };
  return clean as T;
}

/**
 * Strip unauthorized top-level `labor_association` projections across cached records and embedded record snapshots
 * without deleting personal originals, never allow generic writes or drafts to carry `labor_association`, and
 * durably track personal record IDs needing visit-link revalidation after confirmed family grant changes (#1114).
 */
function sanitizeLaborAssociations(
  state: DeviceState,
  currentUserId: string | null | undefined,
  previous?: SanitizeOptions["previous"],
): DeviceState {
  const { resync, more, moreSpaces } = state.changes ?? {};
  const isPaging = (space: string) => !!resync?.includes(space) || (!!more && (!moreSpaces || moreSpaces.includes(space)));
  const effectiveBootstrap = effectiveLaborBootstrap(state.bootstrap, state.changes, state.laborGrantFloor);
  const recordsBeforeStrip = state.records;
  const records = stripRevokedLaborAssociations(recordsBeforeStrip, effectiveBootstrap, currentUserId, isPaging);
  const sanitizeRecord = (row: BabyRecord) =>
    row.labor_association === undefined ? row : stripRevokedLaborAssociations([row], effectiveBootstrap, currentUserId, isPaging)[0];
  const sanitizeMutation = (m: Mutation): Mutation => {
    if (m.type === "delete") {
      const record = sanitizeRecord(m.record);
      return record === m.record ? m : { ...m, record };
    }
    if (m.type === "import") {
      if (!m.baseline) return m;
      const baseline = sanitizeRecord(m.baseline);
      return baseline === m.baseline ? m : { ...m, baseline };
    }
    if (m.type === "save") {
      const record = omitLaborAssociation(m.record);
      return record === m.record ? m : { ...m, record };
    }
    if (m.type === "event_split") {
      const series = omitLaborAssociation(m.series);
      const event = omitLaborAssociation(m.event);
      return series === m.series && event === m.event ? m : { ...m, series, event };
    }
    return m;
  };

  let outboxChanged = false;
  const outbox = state.outbox.map((m) => {
    const next = sanitizeMutation(m);
    if (next !== m) outboxChanged = true;
    return next;
  });

  let importsChanged = false;
  const imports = state.imports.map((job) => {
    if (!job.baseline) return job;
    const baseline = sanitizeRecord(job.baseline);
    if (baseline === job.baseline) return job;
    importsChanged = true;
    return { ...job, baseline };
  });

  let draftsChanged = false;
  const draftsEntries = Object.entries(state.drafts).map(([slot, draft]) => {
    const clean = omitLaborAssociation(draft);
    if (clean !== draft) draftsChanged = true;
    return [slot, clean] as const;
  });

  let heldChanged = false;
  const heldDrafts = state.heldDrafts?.map((held) => {
    const draft = omitLaborAssociation(held.draft);
    let followupsChanged = false;
    const followups = held.followups?.map((m) => {
      const next = sanitizeMutation(m);
      if (next !== m) followupsChanged = true;
      return next;
    });
    if (draft === held.draft && !followupsChanged) return held;
    heldChanged = true;
    return { ...held, draft, ...(followups ? { followups } : {}) };
  });

  const sanitized: DeviceState =
    records.every((row, index) => row === state.records[index]) &&
    !outboxChanged &&
    !importsChanged &&
    !draftsChanged &&
    !heldChanged
      ? state
      : {
          ...state,
          records,
          ...(outboxChanged ? { outbox } : {}),
          ...(importsChanged ? { imports } : {}),
          ...(draftsChanged ? { drafts: Object.fromEntries(draftsEntries) } : {}),
          ...(heldChanged && heldDrafts ? { heldDrafts } : {}),
        };

  return reconcileLaborLinkRefresh(sanitized, {
    previous,
    recordsBeforeStrip,
    currentUserId,
  });
}

/** During a reset, keep the scope alongside the unit so access loss still wins over pagination. */
export function filterCheckUnits(state: DeviceState, keep: (id: string, scope: Scoped) => boolean) {
  if (!state.checkDisplayUnits) return {};
  const entries = Object.entries(state.checkDisplayUnits).filter(([id, scope]) => keep(id, scope));
  return { checkDisplayUnits: entries.length ? Object.fromEntries(entries) : undefined };
}

function retainCheckUnits(state: DeviceState): DeviceState {
  if (!state.checkDisplayUnits) return state;
  const visible = new Set(state.records.filter(row => row.data.birth_step === "check").map(row => row.id));
  const lost = new Set<string>();
  for (const change of state.outbox) {
    if (change.type !== "save" && change.type !== "delete") continue;
    const id = change.record.id;
    if (change.left_space || (change.type === "save" && change.gone)) lost.add(id);
    else if (change.type === "delete" && !change.hold_until && !change.conflict) lost.add(id);
    else if (change.record.data.birth_step === "check") visible.add(id);
  }
  const { bootstrap, changes } = state;
  return { ...state, ...filterCheckUnits(state, (id, scope) => {
    if (lost.has(id)) return false;
    if (visible.has(id)) return true;
    if (!scope.space_id || !spacesLive(bootstrap)) return false;
    const held = bootstrap?.spaces?.some(space => space.id === scope.space_id && space.role === "parent" &&
      (scope.generation === undefined || space.generation === scope.generation));
    return !!held && (!!changes?.more || !!changes?.resync?.includes(scope.space_id));
  }) };
}

function stripVisitData(data: RecordData): RecordData {
  return Object.fromEntries(Object.entries(data).filter(([key]) => !visitPrivateFields.has(key)));
}

function redactCaregiverVisit<T extends { kind: Kind; body: string; data: RecordData; space_id?: string }>(
  row: T,
  caregiverSpaces: ReadonlySet<string>,
  space?: string | null,
): T {
  const inCaregiver = (id?: string | null) => !!id && caregiverSpaces.has(id);
  if (!inCaregiver(space) && !inCaregiver(row.space_id)) return row;
  // Whose visit it is, on any event, as the API hides it from her (`CAREGIVER_HIDDEN_LINKS`), so no save of hers sends it.
  const { for_member: _, ...data } = row.data, unnamed = "for_member" in row.data ? { ...row, data } : row;
  if (row.kind !== "event" || !medicalVisit(row.data)) return unnamed;
  return { ...unnamed, body: "", data: stripVisitData(unnamed.data) };
}

/**
 * The parents' photos come off what a caregiver is shown (#988): a diaper's, a visit's papers, and a milestone's no parent
 * has shown. Only records, which are what the app shows, and only when the whole list can't stay: the list then leaves
 * the record altogether, even her own in a mixed list, since an edit copies what's shown and a part list would take the
 * rest off (#996). Her drafts and queued saves keep the lists she made, since an id alone opens nothing (the API
 * refuses a caregiver the bytes) and a save must send its whole list so no photo is taken off by mistake.
 */
function redactCaregiverPhotos<T extends { kind: Kind; data: RecordData; space_id?: string }>(
  row: T,
  caregiverSpaces: ReadonlySet<string>,
  own: ReadonlySet<string>,
  space?: string | null,
): T {
  const inCaregiver = (id?: string | null) => !!id && caregiverSpaces.has(id);
  if ((!inCaregiver(space) && !inCaregiver(row.space_id)) || !caregiverHiddenPhotos(row) || !row.data.attachment_ids?.length) return row;
  if (row.data.attachment_ids.every((id) => own.has(id))) return row;
  const { attachment_ids: _hidden, ...data } = row.data;
  return { ...row, data };
}

/**
 * A queued save shown in place of the row it changes (`pendingRecords`), with the photos a caregiver is shown, as the row
 * has them. One saved before she stopped being a parent otherwise shows photos she can't open until sync replaces it (#996).
 */
export function caregiverPhotoView(state: DeviceState) {
  const caregiverSpaces = new Set(familySpaces(state.bootstrap).filter((space) => space.role === "caregiver").map((space) => space.id));
  let own: Set<string> | undefined;
  return <T extends { kind: Kind; data: RecordData; space_id?: string }>(row: T, space?: string | null): T =>
    caregiverSpaces.size ? redactCaregiverPhotos(row, caregiverSpaces, own ??= ownUploads(state), space) : row;
}

function redactCaregiverDraft(draft: EditorDraft, caregiverSpaces: ReadonlySet<string>, space?: string | null): EditorDraft {
  const inCaregiver = (id?: string | null) => !!id && caregiverSpaces.has(id);
  const redacted = redactCaregiverVisit(draft, caregiverSpaces, space);
  if ((inCaregiver(space) || inCaregiver(redacted.space_id)) && redacted.event_edit?.series && medicalVisit(redacted.event_edit.series.data)) {
    return {
      ...redacted,
      event_edit: {
        ...redacted.event_edit,
        series: { ...redacted.event_edit.series, body: "", data: stripVisitData(redacted.event_edit.series.data) },
      },
    };
  }
  return redacted;
}

/** A caregiver's own uploads: ones this phone made, and ones the API says are hers, which is how her other phone knows them. */
export function ownUploads(state: Pick<DeviceState, "fileUploads" | "outbox" | "records">, previousRecords: DeviceState["records"] = []) {
  return new Set([...Object.values(state.fileUploads ?? {}), ...state.outbox.flatMap((m) => ("files" in m ? m.files : []).map((file) => file.uploaded_id).filter((id): id is string => !!id)),
    ...[...previousRecords, ...state.records].flatMap((row) => row.own_attachment_ids ?? [])]);
}

/**
 * A caregiver's view of each family she's a caregiver in: care kinds only, visits without their private fields, and none of
 * a parent's visit defaults, news, baby drafts or reminders. Only a listed role decides it, so an unknown one keeps everything.
 */
function withoutParentOnly(previousRecords: DeviceState["records"], state: DeviceState): DeviceState {
  const caregiverSpaces = new Set(familySpaces(state.bootstrap).filter((space) => space.role === "caregiver").map((space) => space.id));
  if (!caregiverSpaces.size) return state;
  const { bootstrap, heldDrafts, visitDefaults, pendingNews, childDrafts, dueReminders, upcomingReminders, callSheetSymptoms, ...restState } = state;
  const childSpaces = new Map((bootstrap?.children ?? []).map((child) => [child.id, child.space_id]));
  // Earlier records too, so a commit that demotes her and clears records still finds each import's family.
  const recordSpaces = new Map([...previousRecords, ...state.records].map((row) => [row.id, row.space_id]));
  const inCaregiverSpace = (space?: string | null) => !!space && caregiverSpaces.has(space);
  const caregiverKeepsKind = (kind: Kind, space?: string | null) => !inCaregiverSpace(space) || caregiverCanWrite(kind);
  // Her own uploads stay with her whatever their record is.
  const own = ownUploads(state, previousRecords);
  const hide = <T extends { kind: Kind; body: string; data: RecordData; space_id?: string }>(row: T, space?: string | null) =>
    redactCaregiverPhotos(redactCaregiverVisit(row, caregiverSpaces, space), caregiverSpaces, own, space);
  const caregiverKeepsImport = (job: ImportJob) =>
    !inCaregiverSpace(job.space_id) && !inCaregiverSpace(job.baseline?.space_id) &&
    !(job.record_id && inCaregiverSpace(recordSpaces.get(job.record_id)));
  const keepsDraft = (draft: DeviceState["drafts"][string]) => {
    const space = draft.space_id ?? recordSpaces.get(draft.id);
    return caregiverKeepsKind(draft.kind, space) && !(draft.data.completed_test && inCaregiverSpace(space));
  };
  const caregiverKeepsMutation = (m: Mutation) => {
    const space = m.space_id ?? m.left_space;
    if (m.type === "import") {
      return !inCaregiverSpace(space) && !inCaregiverSpace(m.baseline?.space_id) &&
        !(m.record_id && inCaregiverSpace(recordSpaces.get(m.record_id)));
    }
    if (m.type === "save" || m.type === "delete") {
      if (m.type === "save" && m.assignment && inCaregiverSpace(space ?? m.record.space_id)) return false;
      if (m.record.data.completed_test && inCaregiverSpace(space ?? m.record.space_id)) return false;
      return caregiverKeepsKind(m.record.kind, space ?? m.record.space_id) && caregiverKeepsKind(m.record.kind, m.record.space_id) &&
        caregiverKeepsKind(m.record.kind, m.left_space);
    }
    return true;
  };
  const redactMutation = (m: Mutation): Mutation => {
    const space = m.space_id ?? m.left_space;
    if (m.type === "save") return { ...m, record: redactCaregiverVisit(m.record, caregiverSpaces, space ?? m.record.space_id) };
    if (m.type === "delete") return { ...m, record: redactCaregiverVisit(m.record, caregiverSpaces, space ?? m.record.space_id) };
    if (m.type === "event_split") {
      return {
        ...m,
        series: redactCaregiverVisit(m.series, caregiverSpaces, space ?? m.series.space_id),
        event: redactCaregiverVisit(m.event, caregiverSpaces, space ?? m.event.space_id),
      };
    }
    return m;
  };
  // A change queued after one that goes, goes with it.
  const dropped = new Set<string>();
  const outbox = state.outbox.filter((m) => {
    if (caregiverKeepsMutation(m) && !("base" in m && m.base?.after.some((id) => dropped.has(id)))) return true;
    dropped.add(m.id);
    return false;
  });
  const caregiverHearsReminder = (item: { kind: string; space_id?: string }) => !inCaregiverSpace(item.space_id) || stillHers(bootstrap, item);

  return {
    ...restState,
    bootstrap,
    // A moment a parent shows her is hers to read, though she can't write one, so only records keep it (#988).
    records: state.records
      .filter((row) => caregiverKeepsKind(row.kind, row.space_id) || (isMoment(row) && shownToCaregivers(row)))
      .map((row) => hide(row)),
    drafts: Object.fromEntries(
      Object.entries(state.drafts)
        .filter(([, draft]) => keepsDraft(draft))
        .map(([slot, draft]) => [slot, redactCaregiverDraft(draft, caregiverSpaces, draft.space_id ?? recordSpaces.get(draft.id))]),
    ),
    ...(heldDrafts ? { heldDrafts: heldDrafts
      .filter((held) => keepsDraft(held.draft) && (held.followups ?? []).every(caregiverKeepsMutation))
      .map((held) => ({
        ...held,
        draft: redactCaregiverDraft(held.draft, caregiverSpaces, held.draft.space_id ?? recordSpaces.get(held.draft.id)),
        ...(held.followups ? { followups: held.followups.map(redactMutation) } : {}),
      })) } : {}),
    outbox: outbox.map(redactMutation),
    imports: state.imports.filter(caregiverKeepsImport),
    ...(visitDefaults ? { visitDefaults: Object.fromEntries(Object.entries(visitDefaults).filter(([key]) => {
      const separator = key.lastIndexOf(":"), space = separator > 0 ? key.slice(0, separator) : key;
      return !inCaregiverSpace(space);
    })) } : {}),
    ...(pendingNews ? { pendingNews: pendingNews.filter((item) => !inCaregiverSpace(childSpaces.get(item.child_id))) } : {}),
    ...(childDrafts ? { childDrafts: Object.fromEntries(Object.entries(childDrafts).filter(([id]) => !inCaregiverSpace(childSpaces.get(id)))) } : {}),
    ...(dueReminders ? { dueReminders: dueReminders.filter(caregiverHearsReminder) } : {}),
    ...(upcomingReminders ? { upcomingReminders: upcomingReminders.filter(caregiverHearsReminder) } : {}),
    ...filterCallSheetSymptoms({ callSheetSymptoms }, (draft) => !inCaregiverSpace(draft.space_id) && !inCaregiverSpace(childSpaces.get(draft.child_id))),
  };
}

/** Text backup fields are opt-in. Device bookkeeping, future fields, and top-level `labor_association` identifiers stay out even for an authorized reader (#1114). */
export function backupState(state: DeviceState) {
  const clean = sanitizeFamilyAccess(state, { strict: true, currentUserId: null });
  const { bootstrap, records, drafts, heldDrafts, imports, outbox, visitDefaults, medicineChecks, pendingNews, feedTimer, contactDraft, peopleDraft,
    dueReminders, upcomingReminders, selectedChild } = clean;
  // A baby not made yet names no space, so a caregiver's backup leaves it out.
  const caregiver = familySpaces(bootstrap).some((space) => space.role === "caregiver");
  const childDrafts = caregiver && clean.childDrafts ? Object.fromEntries(Object.entries(clean.childDrafts).filter(([id]) => id !== "new")) : clean.childDrafts;
  const account = bootstrap && {
    profile: bootstrap.profile, children: bootstrap.children, generation: bootstrap.generation,
    personal_space_id: bootstrap.personal_space_id, contacts: bootstrap.contacts, care_contacts: bootstrap.care_contacts,
  };
  return { bootstrap: account, records, drafts, childDrafts,
    heldDrafts: heldDrafts?.filter(held => !birthDraftHidden(state, held)).map(({ birthRecovery: _, ...held }) => held), imports, outbox, visitDefaults,
    medicineChecks, pendingNews, feedTimer, contactDraft, peopleDraft, dueReminders, upcomingReminders, selectedChild };
}
