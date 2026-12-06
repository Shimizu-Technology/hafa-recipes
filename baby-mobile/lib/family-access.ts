import { purgeUnheldContacts } from "./contacts";
import type { Bootstrap, DeviceState, EditorDraft, ImportJob, Kind, Mutation, RecordData } from "./models";
import { mutationRecordIds } from "./mutation-chain";
import type { OrganizeRun } from "./organize-waiting";
import { medicalVisit } from "./prenatal";
import { stillHers } from "./reminder-due";
import { caregiverCanWrite, familySpaces, spacesLive } from "./spaces";

type Scoped = { space_id?: string | null; generation?: number };

export interface SanitizeOptions {
  previous?: Pick<DeviceState, "bootstrap" | "records">;
  strict?: boolean;
}

const visitPrivateFields = new Set([
  "results",
  "result_status",
  "follow_up",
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

/**
 * Whether this bootstrap says which spaces she holds: the spaces listed, or an inactive account with its (empty or not)
 * list. Anything else is unknown, and unknown is never loss. Everything that drops data for a lost space asks this first.
 */
export function accessConfirmed(bootstrap: Pick<Bootstrap, "active" | "spaces"> | undefined) {
  return spacesLive(bootstrap) || (bootstrap?.active === false && Array.isArray(bootstrap.spaces));
}

export function holdsSpace(bootstrap: Pick<Bootstrap, "personal_space_id" | "spaces"> | undefined, space?: string | null, generation?: number) {
  if (!space || space === bootstrap?.personal_space_id) return true;
  const family = heldFamilies(bootstrap).get(space);
  return !!family && (generation === undefined || family.generation === generation);
}

/** Filter the proposed state before any caller can publish or persist it. */
export function sanitizeFamilyAccess(state: DeviceState, options?: SanitizeOptions): DeviceState {
  const { bootstrap, feedTimer, organizeRun, ...rest } = state;
  if (!options?.strict && !accessConfirmed(bootstrap)) return state;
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
  const childIds = new Set(children.map((child) => child.id));
  const scopedById = new Map([...(previous?.children ?? []), ...previousRecords, ...state.records, ...(bootstrap?.children ?? [])].map((row) => [row.id, row]));
  const previouslyHeld = heldFamilies(previous);
  const keepsChild = (id: string, generation?: number) => {
    const child = scopedById.get(id);
    const oldGeneration = child?.space_id ? previouslyHeld.get(child.space_id)?.generation : undefined;
    return childIds.has(id) && held(child?.space_id, generation ?? oldGeneration);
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

  return purgeUnheldContacts({
    ...rest,
    ...(bootstrap ? { bootstrap: { ...bootstrap, children } } : {}),
    records: state.records.filter(keeps),
    drafts: Object.fromEntries(Object.entries(state.drafts).filter(([, draft]) => keepsDraft(draft))),
    outbox,
    imports,
    ...(nextOrganizeRun ? { organizeRun: nextOrganizeRun } : {}),
    ...(state.heldDrafts ? { heldDrafts: state.heldDrafts.filter((row) => keepsDraft(row.draft) && (row.followups ?? []).every(keepsMutation)) } : {}),
    ...(state.childDrafts ? { childDrafts: Object.fromEntries(Object.entries(state.childDrafts).filter(([id, draft]) => id === "new" || keepsChild(id, draft.space_generation))) } : {}),
    ...(state.visitDefaults ? { visitDefaults: Object.fromEntries(Object.entries(state.visitDefaults).filter(([key]) => {
      const separator = key.lastIndexOf(":"), space = key.slice(0, separator);
      return space === "personal" || (separator > 0 && held(space, Number(key.slice(separator + 1))));
    })) } : {}),
    ...(state.medicineChecks ? { medicineChecks: state.medicineChecks.filter((row) => keepsChild(row.child_id)) } : {}),
    ...(state.pendingNews ? { pendingNews: state.pendingNews.filter((row) => keepsChild(row.child_id)) } : {}),
    ...(feedTimer && keepsChild(feedTimer.child_id) ? { feedTimer } : {}),
    ...(state.dueReminders ? { dueReminders: state.dueReminders.filter(keepsReminder) } : {}),
    ...(state.upcomingReminders ? { upcomingReminders: state.upcomingReminders.filter(keepsReminder) } : {}),
  });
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
  if ((!inCaregiver(space) && !inCaregiver(row.space_id)) || row.kind !== "event" || !medicalVisit(row.data)) return row;
  return { ...row, body: "", data: stripVisitData(row.data) };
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

/** Text backup fields are opt-in. Device bookkeeping and future fields stay out. */
export function backupState(state: DeviceState) {
  const clean = sanitizeFamilyAccess(state, { strict: true });
  const caregiverSpaces = new Set(familySpaces(clean.bootstrap).filter((space) => space.role === "caregiver").map((space) => space.id));
  const { bootstrap, medicineChecks, feedTimer, contactDraft, peopleDraft, selectedChild } = clean;
  let { records, drafts, heldDrafts, childDrafts, imports, outbox, visitDefaults, pendingNews, dueReminders, upcomingReminders } = clean;

  if (caregiverSpaces.size) {
    const childSpaces = new Map((bootstrap?.children ?? []).map((child) => [child.id, child.space_id]));
    const recordSpaces = new Map(records.map((row) => [row.id, row.space_id]));
    const inCaregiverSpace = (space?: string | null) => !!space && caregiverSpaces.has(space);
    const caregiverKeepsKind = (kind: Kind, space?: string | null) => !inCaregiverSpace(space) || caregiverCanWrite(kind);
    const caregiverKeepsImport = (job: ImportJob) =>
      !inCaregiverSpace(job.space_id) && !inCaregiverSpace(job.baseline?.space_id) &&
      !(job.record_id && inCaregiverSpace(recordSpaces.get(job.record_id)));
    const caregiverKeepsMutation = (m: Mutation) => {
      const space = m.space_id ?? m.left_space;
      if (m.type === "import") {
        return !inCaregiverSpace(space) && !inCaregiverSpace(m.baseline?.space_id) &&
          !(m.record_id && inCaregiverSpace(recordSpaces.get(m.record_id)));
      }
      if (m.type === "save" || m.type === "delete") {
        return caregiverKeepsKind(m.record.kind, space ?? m.record.space_id) && caregiverKeepsKind(m.record.kind, m.record.space_id);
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

    records = records
      .filter((row) => caregiverKeepsKind(row.kind, row.space_id))
      .map((row) => redactCaregiverVisit(row, caregiverSpaces));
    drafts = Object.fromEntries(
      Object.entries(drafts)
        .filter(([, draft]) => caregiverKeepsKind(draft.kind, draft.space_id ?? recordSpaces.get(draft.id)))
        .map(([slot, draft]) => [slot, redactCaregiverDraft(draft, caregiverSpaces, draft.space_id ?? recordSpaces.get(draft.id))]),
    );
    if (heldDrafts) {
      heldDrafts = heldDrafts
        .filter((held) => caregiverKeepsKind(held.draft.kind, held.draft.space_id ?? recordSpaces.get(held.draft.id)) && (held.followups ?? []).every(caregiverKeepsMutation))
        .map((held) => ({
          ...held,
          draft: redactCaregiverDraft(held.draft, caregiverSpaces, held.draft.space_id ?? recordSpaces.get(held.draft.id)),
          ...(held.followups ? { followups: held.followups.map(redactMutation) } : {}),
        }));
    }
    outbox = outbox.filter(caregiverKeepsMutation).map(redactMutation);
    imports = imports.filter(caregiverKeepsImport);
    if (visitDefaults) {
      visitDefaults = Object.fromEntries(
        Object.entries(visitDefaults).filter(([key]) => {
          const separator = key.lastIndexOf(":"), space = separator > 0 ? key.slice(0, separator) : key;
          return !inCaregiverSpace(space);
        }),
      );
    }
    if (pendingNews) {
      pendingNews = pendingNews.filter((item) => !inCaregiverSpace(childSpaces.get(item.child_id)));
    }
    if (childDrafts) {
      childDrafts = Object.fromEntries(
        Object.entries(childDrafts).filter(([id]) => id !== "new" && !inCaregiverSpace(childSpaces.get(id))),
      );
    }
    if (dueReminders) dueReminders = dueReminders.filter((item) => stillHers(bootstrap, item));
    if (upcomingReminders) upcomingReminders = upcomingReminders.filter((item) => stillHers(bootstrap, item));
  }

  const account = bootstrap && {
    profile: bootstrap.profile, children: bootstrap.children, generation: bootstrap.generation,
    personal_space_id: bootstrap.personal_space_id, contacts: bootstrap.contacts, care_contacts: bootstrap.care_contacts,
  };
  return { bootstrap: account, records, drafts, heldDrafts, childDrafts, imports, outbox, visitDefaults,
    medicineChecks, pendingNews, feedTimer, contactDraft, peopleDraft, dueReminders, upcomingReminders, selectedChild };
}
