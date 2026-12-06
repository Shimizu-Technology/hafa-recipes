import { purgeUnheldContacts } from "./contacts";
import type { Bootstrap, DeviceState, Mutation } from "./models";
import { mutationRecordIds } from "./mutation-chain";

type Scoped = { space_id?: string | null; generation?: number };

function heldFamilies(bootstrap?: Bootstrap) {
  return new Map((bootstrap?.spaces ?? []).filter((space) => space.kind === "family").map((space) => [space.id, space]));
}

export function holdsSpace(bootstrap: Bootstrap | undefined, space?: string | null, generation?: number) {
  if (!space || space === bootstrap?.personal_space_id) return true;
  const family = heldFamilies(bootstrap).get(space);
  return !!family && (generation === undefined || family.generation === generation);
}

/** Filter the proposed state before any caller can publish or persist it. */
export function sanitizeFamilyAccess(state: DeviceState, previous?: Bootstrap): DeviceState {
  const { bootstrap, feedTimer, ...rest } = state;
  const personal = bootstrap?.personal_space_id, families = heldFamilies(bootstrap);
  const held = (space?: string | null, generation?: number) => {
    if (!space || space === personal) return true;
    const family = families.get(space);
    return !!family && (generation === undefined || family.generation === generation);
  };
  const keeps = (row: Scoped) => held(row.space_id, row.generation);
  const children = (bootstrap?.children ?? []).filter(keeps);
  const childIds = new Set(children.map((child) => child.id));
  const scopedById = new Map([...(previous?.children ?? []), ...state.records, ...(bootstrap?.children ?? [])].map((row) => [row.id, row]));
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
      carried.every((row) => keeps(row) && held(row.space_id, m.generation)) &&
      (m.type !== "import" || !m.baseline || keeps(m.baseline)) &&
      (m.space_id === personal && !!personal || mutationRecordIds(m).every((id) => {
        const row = scopedById.get(id);
        return !row || held(row.space_id, m.generation);
      }));
  };

  const removedIds = new Set<string>(), removedRows = new Set<string>(), removedUnscoped = new Set<string>();
  const chainSpace = (m: Mutation, id: string) => m.space_id ?? m.left_space ??
    ("record" in m ? m.record.space_id : undefined) ?? scopedById.get(id)?.space_id;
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

  return purgeUnheldContacts({
    ...rest,
    ...(bootstrap ? { bootstrap: { ...bootstrap, children } } : {}),
    records: state.records.filter(keeps),
    drafts: Object.fromEntries(Object.entries(state.drafts).filter(([, draft]) => keepsDraft(draft))),
    outbox,
    imports: state.imports.filter((job) => keeps(job) && (!job.baseline || keeps(job.baseline))),
    ...(state.heldDrafts ? { heldDrafts: state.heldDrafts.filter((row) => keepsDraft(row.draft) && (row.followups ?? []).every(keepsMutation)) } : {}),
    ...(state.childDrafts ? { childDrafts: Object.fromEntries(Object.entries(state.childDrafts).filter(([id, draft]) => id === "new" || keepsChild(id, draft.space_generation))) } : {}),
    ...(state.visitDefaults ? { visitDefaults: Object.fromEntries(Object.entries(state.visitDefaults).filter(([key]) => {
      const separator = key.lastIndexOf(":"), space = key.slice(0, separator);
      return space === "personal" || (separator > 0 && held(space, Number(key.slice(separator + 1))));
    })) } : {}),
    ...(state.medicineChecks ? { medicineChecks: state.medicineChecks.filter((row) => keepsChild(row.child_id)) } : {}),
    ...(state.pendingNews ? { pendingNews: state.pendingNews.filter((row) => keepsChild(row.child_id)) } : {}),
    ...(feedTimer && keepsChild(feedTimer.child_id, feedTimer.generation) ? { feedTimer } : {}),
    ...(state.dueReminders ? { dueReminders: state.dueReminders.filter((row) => held(row.space_id)) } : {}),
    ...(state.upcomingReminders ? { upcomingReminders: state.upcomingReminders.filter((row) => held(row.space_id)) } : {}),
  });
}

/** Text backup fields are opt-in. Device bookkeeping and future fields stay out. */
export function backupState(state: DeviceState) {
  const { bootstrap, records, drafts, heldDrafts, childDrafts, imports, outbox, visitDefaults,
    medicineChecks, pendingNews, feedTimer, contactDraft, peopleDraft, dueReminders, upcomingReminders, selectedChild } = sanitizeFamilyAccess(state);
  const account = bootstrap && {
    profile: bootstrap.profile, children: bootstrap.children, generation: bootstrap.generation,
    personal_space_id: bootstrap.personal_space_id, contacts: bootstrap.contacts, care_contacts: bootstrap.care_contacts,
  };
  return { bootstrap: account, records, drafts, heldDrafts, childDrafts, imports, outbox, visitDefaults,
    medicineChecks, pendingNews, feedTimer, contactDraft, peopleDraft, dueReminders, upcomingReminders, selectedChild };
}
