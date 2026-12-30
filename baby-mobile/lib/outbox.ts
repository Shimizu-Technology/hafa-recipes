import { effectiveLaborBootstrap } from "./labor-link-refresh";
import { isLaborArrivalStep } from "./labor-association";
import { same } from "./same";
export { same } from "./same";
import { mutationRecordId, mutationRecordIds, queuedChain } from "./mutation-chain";
export { mutationRecordId, mutationRecordIds, queuedChain } from "./mutation-chain";
import { importFinished } from "./import-status";
import { instant, reduceFeed, withRecordAction } from "./feed-reducer";
import { endSetKnows, withSessionAction } from "./session-actions";
import { endFollowsStops, withTimerEnd } from "./contractions";
import { lockedKeychainRead, unlockDeviceMessage, birthSyncedFor, deviceVersion, careKinds, pendingChanges } from "./models";
import { trackedKinds } from "./trackers";
import { caregiverCanWrite, familySpaces, remindersOn, generationOf, goneBabyMessage, spaceForNew, spacesLive, stuckTapMessage, unavailableMessage } from "./spaces";
import { purgeFamilyContacts } from "./contacts";
import type { BabyRecord, BabySpace, BirthDetails, Bootstrap, Child, ChildDetails, DeviceState, HospitalDelta, HospitalDetails, EditorDraft, ImportJob, Kind, Mutation, PhotoLimit, RecordData, RecordWrite, SaveBase, SettledChange } from "./models";
import { withHospital } from "./birth";
import { mergeChildToday, sharedToday } from "./child-today";
import { birthAccessNotice, birthDraftHidden, sameBirthGrant, caregiverPhotoView, filterCallSheetSymptoms, filterCheckUnits } from "./family-access";
export function replaceRecord(records: BabyRecord[], record: BabyRecord) {
  return [record, ...records.filter((r) => r.id !== record.id)].sort((a, b) =>
    Date.parse(b.occurred_at) - Date.parse(a.occurred_at)
  );
}
/** Who logged what's being changed, as the API last said: `undefined` would read as her own (logged-by.ts). */
const keptAuthor = (prior?: BabyRecord) => (prior && prior.created_by !== undefined ? { created_by: prior.created_by } : {});
export function pendingRecords(state: DeviceState) {
  let rows = state.records;
  const gone = new Set<string>(), shown = caregiverPhotoView(state);
  for (const change of state.outbox) {
    // From a family this account has left. It's not an entry here any more, only something to keep or discard.
    if (change.left_space) continue;
    // An edit the API answered 404: its log was deleted, or isn't hers to see now. Neither it nor what's queued after it shows it again.
    if (change.type === "save" && change.gone) gone.add(change.record.id);
    const ids = mutationRecordIds(change);
    if (ids.some((id) => gone.has(id))) {
      ids.forEach((id) => gone.add(id));
      continue;
    }
    if (change.type === "save") {
      const prior = rows.find((r) => r.id === change.record.id);
      rows = replaceRecord(rows, shown({
        ...change.record,
        // A note can be queued behind several taps. As each syncs, its partial response mustn't
        // hide a later pause, resume or finish already applied above. Keep manual corrections.
        ...(prior?.data.actions?.length && change.record.kind === "feeding" && change.record.data.method === "breast"
          && instant(change.record.occurred_at) === instant(prior.occurred_at) && derivedOnly(change.record)
          ? { data: withServerFeed(change.record, prior).data } : {}),
        ...(prior && change.record.data.event_id && ["growth", "custom"].includes(change.record.kind) &&
          (prior.data.visit_time_edited || Date.parse(prior.occurred_at) !== Date.parse(change.record.occurred_at))
          ? { data: { ...change.record.data, visit_time_edited: true } } : {}),
        // A timed contraction's end is its actions' to give, here as on the API (`session_patch_data`): a queued save keeps
        // the end this phone has, never the one it was written with, which a refused or replaced end leaves stale. Its start
        // stays with that end, as `rebase` keeps it (sync.tsx), so a start written before the timer touched it can't show past its end.
        ...(change.record.kind === "contraction" ? { data: withTimerEnd(change.record.data, prior), ...(endFollowsStops(prior) ? { occurred_at: prior!.occurred_at } : {}) } : {}),
        revision: change.record.revision ?? 0,
        created_at: prior?.created_at ?? change.record.occurred_at,
        updated_at: change.record.occurred_at,
        // An edit keeps who logged it: only a brand-new entry is hers by being queued here.
        ...keptAuthor(prior),
        ...(change.space_id ? { space_id: change.space_id } : {}),
      }, change.space_id ?? prior?.space_id));
    } else if (change.type === "event_split") {
      for (const record of [change.series, change.event]) {
        const prior = rows.find((r) => r.id === record.id);
        rows = replaceRecord(rows, { ...record, revision: record.revision ?? 0, created_at: prior?.created_at ?? record.occurred_at, updated_at: record.occurred_at, ...keptAuthor(prior), ...(change.space_id ? { space_id: change.space_id } : {}) });
      }
    } else if (change.type === "delete" && !askingAgain(change)) rows = rows.filter((r) => r.id !== change.record.id);
    else if (change.type === "feed_action")
      rows = rows.map((r) => (r.id === change.record_id ? withRecordAction(r, change.action) : r));
    else if (change.type === "session_action")
      rows = rows.map((r) => (r.id === change.record_id ? withSessionAction(r, change.action) : r));
  }
  return rows;
}
/** Where a queued change is going. Whatever touches a row goes where that row lives, and only a new one gets to choose. */
function targetOf(state: DeviceState, m: Mutation) {
  const home = (id?: string | null) => (id ? state.records.find((r) => r.id === id)?.space_id ?? state.outbox.find((q) => q.space_id && mutationRecordIds(q).includes(id))?.space_id : undefined),
    personal = state.bootstrap?.personal_space_id;
  // A cached row can already be in the family while the list being
  // edited is still the personal version overlaid by pendingRecords.
  if (m.type === "save" && m.record.kind === "routine" && personal &&
      (m.record.space_id === personal || state.outbox.some(q => q.type === "save" &&
        q.record.id === m.record.id && q.space_id === personal))) return personal;
  if (m.type === "save") return home(m.record.id) ?? spaceForNew(state, m.record);
  if (m.type === "event_split") return home(m.series.id) ?? spaceForNew(state, m.series);
  if (m.type === "delete") return m.record.space_id ?? home(m.record.id) ?? personal;
  if (m.type === "child_birth" || m.type === "child_tracking") return state.bootstrap?.children.find((child) => child.id === m.child_id)?.space_id ?? personal;
  if (m.type === "import") return home(m.record_id) ?? spaceForNew(state, { kind: "source", child_id: m.child_id ?? null, data: {} });
  if (m.type === "reminder_prefs") return personal;
  return home(m.record_id) ?? personal;
}
export function addMutation(state: DeviceState, mutation: Mutation) {
  if (state.outbox.some((m) => m.id === mutation.id)) return state;
  const confirmed = spacesLive(state.bootstrap) || (state.bootstrap?.active === false && Array.isArray(state.bootstrap.spaces));
  const space = spacesLive(state.bootstrap) ? mutation.space_id ?? targetOf(state, mutation) : undefined;
  if (confirmed) {
    const carried = mutation.type === "event_split" ? [mutation.series, mutation.event] : "record" in mutation ? [mutation.record] : [];
    const allowed = (id?: string | null, generation?: number) => {
      if (!id || id === state.bootstrap?.personal_space_id) return true;
      const family = familySpaces(state.bootstrap).find((one) => one.id === id);
      return !!family && (generation === undefined || family.generation === generation);
    };
    if (!allowed(space ?? mutation.space_id) || !allowed(mutation.left_space) || carried.some((row) => !allowed(row.space_id, row.generation)))
      return state;
  }
  const { heldDrafts: _, ...rest } = state;
  if (space && (mutation.type === "save" || mutation.type === "delete") &&
      mutation.record.kind === "journal" && isLaborArrivalStep(mutation.record.data.birth_step)) {
    const grant = effectiveLaborBootstrap(state.bootstrap, state.changes, state.laborGrantFloor)?.spaces?.find(candidate => candidate.id === space);
    if (grant) mutation = { ...mutation, arrivalAccessVersion: grant.access_version };
  }
  const stamped = space ? { ...mutation, space_id: space, generation: generationOf(state.bootstrap, space) ?? mutation.generation } : mutation,
    unbased = stamped.type === "save" && !stamped.base;
  const queued = unbased && stamped.type === "save" ? { ...stamped, base: baseOf(state, stamped.record.id) } : stamped,
    heldDrafts = queued.type === "save" ? state.heldDrafts?.filter((held) => held.followups?.length || held.draft.space_id !== space ||
      !(["id", "kind", "title", "body", "child_id", "occurred_at", "revision"] as const).every((key) => held.draft[key] === queued.record[key]) || !same(held.draft.data, queued.record.data) || !same(held.draft.files, queued.files)) : state.heldDrafts;
  return { ...rest, ...(heldDrafts ? { heldDrafts } : {}), outbox: [...state.outbox, queued] };
}
/** The queued changes already in the copy she sees. An editor keeps this from the moment it opens. */
export function baseOf(state: DeviceState, id: string): SaveBase {
  return { after: state.outbox.filter((m) => mutationRecordIds(m).includes(id)).map((m) => m.id) };
}
/** Bounded, but what a kept draft still needs to know stays. */
export function withSettled(state: DeviceState, id: string, outcome: SettledChange): DeviceState {
  const needed = new Set(Object.values(state.drafts).flatMap((draft) => draft.base?.after ?? [])),
    rows = [...Object.entries(state.settled ?? {}), [id, outcome] as const];
  return { ...state, settled: Object.fromEntries(rows.filter(([key], at) => at >= rows.length - 50 || needed.has(key))) };
}
/** A queued change and all that's queued after it on the same record. Each was built on the one before, so they go together. */
export const laterChangesNotice = (later: number) =>
  later ? `This also removes ${later} later ${later === 1 ? "change" : "changes"} to this entry.` : "";
/**
 * Discards a queued change and its chain, and queues the release of uploads nothing left refers to. It's one write, so
 * it can't half-apply. `server` is the record as read just now, and null if it's gone. A sent tap can turn out to have
 * landed, and then that read proves the revision it made.
 */
export function withoutChain(state: DeviceState, removed: Mutation, server?: BabyRecord | null): DeviceState {
  const gone = new Set(queuedChain(state.outbox, removed).map((m) => m.id)), id = mutationRecordId(removed),
    made = server && removed.type !== "save" ? producedRevision(removed, server) : undefined,
    // A pull can take in a newer copy between that read and this write (lib/change-pull.ts), its cursor already past it: that one stays.
    newer = !!server && (state.records.find((r) => r.id === id)?.revision ?? -1) > (server.revision ?? -1);
  const noted = [...gone].reduce((next, change) => withSettled(next, change, change === removed.id && made !== undefined ? { made } : { discarded: true, ...(server === null ? { gone: true } : {}) }), state);
  return queueRemovedUploads(state, { ...noted, outbox: state.outbox.filter((m) => !gone.has(m.id)),
    ...(server && !newer ? { records: replaceRecord(state.records, server) } : server === null ? { records: state.records.filter((r) => r.id !== id) } : {}) });
}
/** A refused reread never changed the source revision. Keep edits made after it. */
export function withoutRefusedRetry(state: DeviceState, id: string): DeviceState {
  const refused = state.outbox.find((item) => item.id === id);
  if (!refused || refused.type !== "import" || !refused.error || !refused.record_id || refused.files.length) return state;
  return withSettled({ ...state, outbox: state.outbox.filter((item) => item.id !== id) }, id, { discarded: true });
}
/**
 * An open or kept draft, once changes it was built on have left the outbox. What she wrote stays as it is, and only its
 * revision moves. It goes up one step for a change it saw land, which is what proves the new revision holds nothing it
 * hasn't seen. A discarded change never reached the saved row, so it goes back to that row's revision, but never up to
 * one it hasn't seen: the API answers that with a conflict for review.
 */
export function settledDraft(draft: EditorDraft, state: DeviceState): EditorDraft {
  const built = draft.base?.after;
  if (!built?.length) return draft;
  const after = built.filter((id) => state.outbox.some((m) => m.id === id));
  if (after.length === built.length) return draft;
  const saved = state.records.find((r) => r.id === draft.id)?.revision;
  let revision = draft.revision ?? 0, data = draft.data;
  for (const id of built) {
    if (after.includes(id)) continue;
    const outcome = state.settled?.[id];
    // An End she undid: the draft lets go of the end time it copied from it, unless she changed that time herself.
    if (outcome?.ended && data.end_at === outcome.ended) data = withoutEndTime(data);
    const made = outcome?.made_for?.[draft.id] ?? outcome?.made;
    if (made !== undefined && revision + 1 === made) revision = made;
    else if (outcome?.discarded && saved !== undefined) revision = Math.min(revision, saved);
  }
  return { ...draft, revision: revision || draft.revision, base: { after }, ...(data !== draft.data ? { data } : {}) };
}
const withoutEndTime = (data: RecordData) => { const { end_at: _, ...rest } = data; return rest; };
/**
 * Take a held sleep End off this phone after Undo. A change queued after it was built from the ended copy, so it stops
 * carrying that end time, and a draft open on it does too when saved (`settledDraft`): the sleep runs on, as Undo said.
 * An end time she changed herself is hers, and stays.
 */
export function withoutEnd(state: DeviceState, end: Extract<Mutation, { type: "save" }>): DeviceState {
  const id = end.record.id, at = end.record.data.end_at;
  if (!at) return withoutQueued(state, [end.id]);
  // Only what was queued after it was built on it.
  const later = new Set(state.outbox.slice(state.outbox.findIndex((m) => m.id === end.id) + 1).map((m) => m.id)),
    gone = withSettled({ ...state, outbox: state.outbox.filter((m) => m.id !== end.id) }, end.id, { discarded: true, ended: at });
  return { ...gone,
    outbox: gone.outbox.map((m) => (later.has(m.id) && m.type === "save" && m.record.id === id && m.record.data.end_at === at ? { ...m, record: { ...m.record, data: withoutEndTime(m.record.data) } } : m)) };
}
/**
 * Pending work belongs to its space. A cleared personal space takes its own work and leaves a family's, and a family's
 * generation changing takes only that family's. Joining a space, moving a row, or the flag turning on changes neither.
 */
export function fencedState(state: DeviceState, next: number | Pick<Bootstrap, "generation" | "spaces">) {
  const generation = typeof next === "number" ? next : next.generation, spaces = typeof next === "number" ? undefined : next.spaces,
    families = familySpaces(state.bootstrap),
    retired = new Set([...families.filter((space) => spaces?.some((now) => now.id === space.id && now.generation !== space.generation)).map((space) => space.id),
      // A family this phone left, back now under the same id at another generation.
      ...Object.entries(state.leftFamilies ?? {}).filter(([id, was]) => spaces?.some((now) => now.id === id && now.generation !== was)).map(([id]) => id)]),
    surviving = new Set(families.filter((space) => !retired.has(space.id) && spaces?.some((now) => now.id === space.id)).map((space) => space.id));
  if (
    (state.bootstrap && state.bootstrap.generation !== generation) ||
    (state.routine_sync && state.routine_sync.generation !== generation)
  ) {
    const { routine_sync: _, feedTimer, laborAlerts, laborLinkRefresh: _laborLinkRefresh, laborGrantFloor: _floor, feedNotices: ___, settled, birthSynced: _birth, callSheetSymptoms, childDrafts, contactDraft: _contacts, peopleDraft: _people, doctorDrafts: _doctors, changes, dueReminders: ____, dismissing: _____, upcomingReminders: ______, heldDrafts: _______, organizeRun: _run, ...rest } = state,
      kept = (id?: string) => !!id && surviving.has(id),
      familyBaby = (id?: string | null) => kept(state.bootstrap?.children?.find((child) => child.id === id)?.space_id),
      outbox = state.outbox.filter((m) => kept(m.space_id)),
      drafts = Object.fromEntries(Object.entries(state.drafts).filter(([, draft]) => kept(draft.space_id))),
      heldDrafts = state.heldDrafts?.filter((held) => kept(held.draft.space_id)),
      fileIds = new Set([...Object.values(drafts).flatMap((draft) => draft.files), ...heldFiles({ ...state, heldDrafts }), ...outbox.flatMap((m) => ("files" in m ? m.files : []))].map((file) => file.id)),
      babyDrafts = Object.entries(childDrafts ?? {}).filter(([id]) => familyBaby(id)),
      // A surviving family whose snapshot is coming back has none of its babies here for a moment: its alerts wait with it, as in `sanitizeFamilyAccess`.
      midReset = (id: string) => (!!changes?.resync?.some(kept) || (!!changes?.more && surviving.size > 0)) && !state.bootstrap?.children?.some((child) => child.id === id),
      // An alert raised for a family stays only with that family at that generation (#991). An older one is placed by its baby, as before.
      keptAlert = ([id, alert]: [string, NonNullable<DeviceState["laborAlerts"]>[string]]) => alert.space_id
        ? kept(alert.space_id) && (alert.generation === undefined || spaces?.find((now) => now.id === alert.space_id)?.generation === alert.generation)
        : familyBaby(id) || midReset(id);
    return {
      ...rest,
      ...filterCheckUnits(state, (_, scope) => kept(scope.space_id ?? undefined)),
      records: state.records.filter((row) => kept(row.space_id)),
      fileUploads: Object.fromEntries(Object.entries(state.fileUploads).filter(([id]) => fileIds.has(id))),
      // Her own space's releases went with it; a family she's still in keeps its own.
      ...releasesKept(state, kept),
      drafts,
      ...(heldDrafts ? { heldDrafts } : {}),
      outbox,
      imports: state.imports.filter((job) => kept(job.space_id)),
      selectedChild: familyBaby(state.selectedChild) ? state.selectedChild : null,
      ...(feedTimer && familyBaby(feedTimer.child_id) ? { feedTimer } : {}),
      ...(state.familyParents ? { familyParents: Object.fromEntries(Object.entries(state.familyParents).filter(([key]) => kept(key.slice(0, key.lastIndexOf(":"))))) } : {}),
      ...(laborAlerts && Object.entries(laborAlerts).some(keptAlert) ? { laborAlerts: Object.fromEntries(Object.entries(laborAlerts).filter(keptAlert)) } : {}),
      ...(settled && surviving.size ? { settled } : {}),
      ...birthSyncedFor(state, familyBaby),
      ...filterCallSheetSymptoms({ callSheetSymptoms }, (draft) =>
        !!draft.space_id && kept(draft.space_id) &&
        spaces?.some((space) => space.id === draft.space_id && space.role === "parent") === true &&
        (familyBaby(draft.child_id) || (midReset(draft.child_id) && (!!changes?.more || !!changes?.resync?.includes(draft.space_id)))) &&
        (draft.generation === undefined || spaces?.find((now) => now.id === draft.space_id)?.generation === draft.generation)),
      ...(babyDrafts.length ? { childDrafts: Object.fromEntries(babyDrafts) } : {}),
      ...(changes && surviving.size ? { changes: { cursor: Object.fromEntries(Object.entries(changes.cursor).filter(([id]) => kept(id))), access: Object.fromEntries(Object.entries(changes.access).filter(([id]) => kept(id))),
        ...(changes.more ? { more: true, ...(changes.moreSpaces ? { moreSpaces: changes.moreSpaces.filter(kept) } : {}) } : {}), ...(changes.resync?.some(kept) ? { resync: changes.resync.filter(kept) } : {}) } } : {}),
    };
  }
  if (retired.size) {
    // A family erased and begun again under the same id is another family: none of its contacts stay either.
    const { heldDrafts, birthSynced: _birth, callSheetSymptoms, ...rest } = [...retired].reduce(purgeFamilyContacts, state);
    const gone = (id?: string) => !!id && retired.has(id),
      goneBaby = (id: string) => gone(state.bootstrap?.children?.find((child) => child.id === id)?.space_id);
    return {
      ...rest,
      ...(rest.laborAlerts ? { laborAlerts: Object.fromEntries(Object.entries(rest.laborAlerts).filter(([id, alert]) => alert.space_id ? !gone(alert.space_id) : !goneBaby(id))) } : {}),
      ...birthSyncedFor(state, (id) => !goneBaby(id)),
      ...filterCallSheetSymptoms({ callSheetSymptoms }, (draft) => !gone(draft.space_id) && !goneBaby(draft.child_id)),
      ...filterCheckUnits(state, (_, scope) => !gone(scope.space_id ?? undefined)),
      records: state.records.filter((row) => !gone(row.space_id)),
      ...releasesKept(state, (space) => !gone(space), true),
      ...(heldDrafts ? { heldDrafts: heldDrafts.filter((held) => !gone(held.draft.space_id)) } : {}),
      drafts: Object.fromEntries(Object.entries(state.drafts).filter(([, draft]) => !gone(draft.space_id))),
      // From what the purge left: it takes held work carrying the family's rows, whatever its own scope.
      outbox: rest.outbox.filter((m) => !gone(m.space_id)),
      ...(state.dueReminders ? { dueReminders: state.dueReminders.filter((item) => !gone(item.space_id)) } : {}),
      ...(state.upcomingReminders ? { upcomingReminders: state.upcomingReminders.filter((item) => !gone(item.space_id)) } : {}),
      ...(state.familyParents ? { familyParents: Object.fromEntries(Object.entries(state.familyParents).filter(([key]) => !gone(key.slice(0, key.lastIndexOf(":"))))) } : {}),
      ...(state.changes ? { changes: { cursor: Object.fromEntries(Object.entries(state.changes.cursor).filter(([id]) => !gone(id))), access: Object.fromEntries(Object.entries(state.changes.access).filter(([id]) => !gone(id))),
        ...(state.changes.more ? { more: true, ...(state.changes.moreSpaces ? { moreSpaces: state.changes.moreSpaces.filter((id) => !gone(id)) } : {}) } : {}), ...(state.changes.resync?.some((id) => !gone(id)) ? { resync: state.changes.resync.filter((id) => !gone(id)) } : {}) } } : {}),
    };
  }
  return state;
}
/** Once bootstrap lists a family this phone had left, whatever its generation, `fencedState` has dealt with it: it's no longer left. */
export function withoutReturned(state: DeviceState, bootstrap: Pick<Bootstrap, "spaces">): DeviceState {
  const left = state.leftFamilies, back = Object.keys(left ?? {}).filter((id) => bootstrap.spaces?.some((now) => now.id === id));
  if (!left || !back.length) return state;
  const { leftFamilies: _, ...rest } = state, still = Object.fromEntries(Object.entries(left).filter(([id]) => !back.includes(id)));
  return Object.keys(still).length ? { ...rest, leftFamilies: still } : rest;
}
/** An older build saved no spaces, and all of it was personal. The first bootstrap that lists them says so, and nothing else moves. */
export function withKnownSpaces(state: DeviceState, bootstrap: Bootstrap): DeviceState {
  const personal = bootstrap.personal_space_id;
  if (!spacesLive(bootstrap) || !personal || (state.records.every((row) => row.space_id) && state.outbox.every((m) => m.space_id))) return state;
  return { ...state,
    records: state.records.map((row) => (row.space_id ? row : { ...row, space_id: personal, generation: bootstrap.generation })),
    outbox: state.outbox.map((m) => (m.space_id ? m : { ...m, space_id: personal, generation: bootstrap.generation })) };
}
/**
 * Drafts from before there was a family stay personal, whatever a new one of that kind would do. She can still choose
 * Shared when she saves one. Pending private content is never published by a family appearing.
 */
export function draftsBeforeFamily(state: DeviceState, bootstrap: Bootstrap): DeviceState {
  const personal = bootstrap.personal_space_id;
  if (!personal || Object.values(state.drafts).every((draft) => draft.space_id)) return state;
  return { ...state, drafts: Object.fromEntries(Object.entries(state.drafts).map(([slot, draft]) => [slot, draft.space_id ? draft : { ...draft, space_id: personal, generation: bootstrap.generation }])) };
}
export const recoveredNotice = "This phone was signed out on an older version. What was saved here is back. If a photo is missing, add it again.";
/** An older build signed out around a family save. The save comes back, with anything that build has queued since, and she's told. */
export function recoveredState(saved: DeviceState, older: DeviceState | null): DeviceState {
  const known = new Set(saved.outbox.map((m) => m.id));
  return withNotice({
    ...saved,
    outbox: [...saved.outbox, ...(older?.outbox ?? []).filter((m) => !known.has(m.id))],
    drafts: { ...older?.drafts, ...saved.drafts },
  }, recoveredNotice);
}
/**
 * Spaces this phone holds work for that the API no longer lists. It reads them off the work itself, so a flag-off
 * bootstrap in between, which says nothing about spaces, can't lose track of one.
 */
export function retiredSpaces(state: DeviceState, bootstrap: Pick<Bootstrap, "spaces" | "personal_space_id">) {
  if (!spacesLive(bootstrap)) return [];
  const listed = new Set(bootstrap.spaces!.map((space) => space.id));
  return [...new Set([
    ...familySpaces(state.bootstrap).map((space) => space.id),
    ...state.records.map((row) => row.space_id),
    ...state.outbox.filter((m) => !m.left_space).map((m) => m.space_id),
    ...Object.values(state.drafts).map((draft) => draft.space_id),
    ...state.imports.map((job) => job.space_id),
    ...(state.bootstrap?.children ?? []).map((child) => child.space_id),
  ])].filter((id): id is string => !!id && !listed.has(id) && id !== bootstrap.personal_space_id && id !== state.bootstrap?.personal_space_id);
}
const heldFiles = (state: DeviceState) => (state.heldDrafts ?? []).flatMap((held) => [...held.draft.files, ...(held.followups ?? []).flatMap((m) => "files" in m ? m.files : [])]);
/** Files on this phone that pending work still needs. */
export const localFiles = (state: DeviceState) => [...Object.values(state.drafts).flatMap((draft) => draft.files),
  ...heldFiles(state), ...state.outbox.flatMap((m) => "files" in m ? m.files : [])];
export const localFileUris = (state: DeviceState) => new Set(localFiles(state).map((file) => file.uri));
/** Sends again what was refused only because its row or baby couldn't be seen, as now it might: the API can say where it moved. */
export function retryUnavailable(state: DeviceState): DeviceState {
  const gone = new Set([unavailableMessage, goneBabyMessage, stuckTapMessage]);
  return state.outbox.some((m) => m.error && gone.has(m.error)) ? { ...state, outbox: state.outbox.map((m) => (m.error && gone.has(m.error) && !m.localOnly ? retryMutation(m) : m)) } : state;
}
const privateBabyPrefix = "This baby is no longer available.";
export const privateBabyMessage = `${privateBabyPrefix} Keep your note privately in Journal without the baby link.`;
/**
 * What each change stopped with its entry says (#1001). Only a journal entry's save has a Journal copy to offer; a post's,
 * event's or question's save goes on by Retry, for her alone, without the baby. A delete queued after it finishes by Retry.
 */
const privateBabyWords = (kind: Kind, type: Mutation["type"]) => {
  const what = kind === "routine" ? "checklist" : kind === "source" ? "saved post" : kind === "event" ? "event" : kind === "journal" ? "entry" : "question";
  if (type === "delete") return `${privateBabyPrefix} Tap Retry to finish deleting this ${what}.`;
  if (type !== "save") return `${privateBabyPrefix} Tap Retry to send this change without the baby link.`;
  return kind === "journal" ? privateBabyMessage : `${privateBabyPrefix} Tap Retry to keep this ${what} just for you, without the baby link.`;
};
export const visitLinkMessage = "This note can’t be attached across personal and family spaces. Save it privately in Journal, without the visit link, or discard it.";
export const measureLinkMessage = "These measurements can’t be attached to a visit in another space. Keep them in Growth without the visit link, or discard them.";
export const shotLinkMessage = "This shot can’t be attached to a visit in another space. Keep it in Well visits & shots without the visit link, or discard it.";
/** The kinds a visit link can stop, and what each says: measurements stay in Growth and shots in Well visits, never turned into a Journal entry. */
export const visitLinked = ["journal", "question", "growth", "custom"];
export const visitLinkWords = (kind: string) => (kind === "growth" ? measureLinkMessage : kind === "custom" ? shotLinkMessage : visitLinkMessage);
const visitLinkStop = (error?: string) => error === visitLinkMessage || error === measureLinkMessage || error === shotLinkMessage;
/** A stop Sync asks her to review: a baby or visit link that can't follow. Retrying alone never clears it. */
export const reviewStop = (error?: string) => visitLinkStop(error) || !!error?.startsWith(privateBabyPrefix);
/** A new diaper or spit-up save whose details can go on without its photos. */
const newCareWithPhotos = (m: Mutation): m is Extract<Mutation, { type: "save" }> =>
  m.type === "save" && (m.record.kind === "diaper" || m.record.kind === "spit_up") && !m.record.revision && !m.gone && !m.left_space &&
    !m.conflict && !m.localOnly && !m.draft_only && !!(m.files.length || m.record.data.attachment_ids?.length);
/** A parent's offline diaper or spit-up may still be waiting when they become a caregiver.
 * Never remove the photos or send a different payload without an explicit choice. */
export function blockedDiaperPhotos(state: DeviceState, m: Mutation): boolean {
  return newCareWithPhotos(m) && !!m.space_id && familySpaces(state.bootstrap).some(space => space.id === m.space_id &&
      space.role === "caregiver" && space.generation === m.generation);
}
/** What a care photo upload stopped with when the family's storage or today's uploads are used up. */
export const photoLimitWords: Record<PhotoLimit, string> = {
  baby_storage_full: "Baby file storage is full. Free up space and retry, or send the details without photos.",
  baby_daily_files: "Today’s photo limit is reached. You can retry tomorrow or send the details without photos.",
};
/** The upload limit that stopped a new care log eligible to go without photos. */
export const diaperPhotoLimit = (m: Mutation, status: number, code?: string): PhotoLimit | undefined =>
  status === 429 && (code === "baby_storage_full" || code === "baby_daily_files") && newCareWithPhotos(m) ? code : undefined;
/** Sync may offer to send a stopped care log without its photos, once she confirms. */
export const diaperPhotosStopped = (state: DeviceState, m: Mutation) =>
  newCareWithPhotos(m) && !!m.error && (!!m.photo_limit || blockedDiaperPhotos(state, m));

export function diaperWithoutPhotos(state: DeviceState, reviewed: Mutation): DeviceState {
  const m = state.outbox.find(row => row.id === reviewed.id);
  const personal = state.bootstrap?.personal_space_id;
  if (m?.type !== "save" || !same(m, reviewed) || !diaperPhotosStopped(state, m) ||
      !state.bootstrap?.children.some(child => child.id === m.record.child_id && (child.space_id ?? personal) === (m.space_id ?? personal)) ||
      state.records.some(row => row.id === m.record.id))
    throw Error("This entry or your access changed. Check Sync again.");
  const { attachment_ids: _, ...data } = m.record.data;
  const details = { ...retryMutation(m), files: [], record: { ...m.record, data } };
  return queueRemovedUploads(state, { ...state, outbox: state.outbox.map(row => row === m ? details : row) });
}

/** Measurements or a shot stopped by their visit link go on without it, and every queued change to them with them. */
export function measuresWithoutVisit(state: DeviceState, change: Mutation): DeviceState {
  // Only while it's still stopped by its link: a link that resolved, or a family she left, is decided elsewhere.
  if (change.type !== "save" || change.left_space || change.gone || (change.record.kind !== "growth" && change.record.kind !== "custom")
    || change.error !== visitLinkWords(change.record.kind)) return state;
  // A held shot that went out and was refused is sent again too: the API refused it, so it never took it.
  return { ...state, outbox: state.outbox.map((m) => m.type === "save" && m.record.id === change.record.id && (!m.sent || m.error === change.error)
    ? { ...retryMutation(m), sent: false, record: { ...m.record, data: { ...m.record.data, event_id: null } } } : m) };
}
/** Old visit captures and moved links need a decision, never an automatic publication. */
export function visitWriteProblem(state: DeviceState, change: Mutation) {
  if (change.type !== "save" || !visitLinked.includes(change.record.kind) || !change.record.data.event_id) return false;
  const personal = state.bootstrap?.personal_space_id, target = change.space_id ?? personal,
    event = state.records.find((row) => row.id === change.record.data.event_id),
    child = state.bootstrap?.children.find((one) => one.id === change.record.child_id);
  return !!(event?.space_id && event.space_id !== target || change.record.kind === "question" && child?.space_id && child.space_id !== target);
}
/** Resume a real saved write only when a refreshed event now proves its link is in the same space. */
export function retryVisitLinks(state: DeviceState, before: DeviceState): DeviceState {
  let changed = false;
  const outbox = state.outbox.map((m) => {
    if (!visitLinkStop(m.error) || m.localOnly || m.left_space || m.type !== "save") return m;
    const event = state.records.find((row) => row.id === m.record.data.event_id), target = m.space_id ?? state.bootstrap?.personal_space_id;
    if (!event?.space_id || event.space_id !== target || !visitWriteProblem(before, m) || visitWriteProblem(state, m)) return m;
    changed = true; return retryMutation(m);
  });
  return changed ? { ...state, outbox } : state;
}
/**
 * A record without her own link to a family visit (`own_event_id`). The key goes, not just its value: a family write
 * never carries one, and an API from before it refuses the key even as null.
 */
export function withoutOwnVisit<T extends { data: RecordData }>(record: T): T {
  if (!("own_event_id" in record.data)) return record;
  const { own_event_id: _, ...data } = record.data;
  return { ...record, data };
}
/**
 * A follow-up without the visit it came from, for when that visit is gone or now in another space. It stays a medical
 * item, as D0's `let_go_of_visit` keeps it, so a caregiver never sees it as an ordinary reminder.
 */
export function withoutFollowedVisit<T extends { data: RecordData }>(record: T): T {
  if (!("from_visit" in record.data)) return record;
  const { from_visit: _, ...data } = record.data;
  return { ...record, data: { ...data, medical_visit: true } };
}
/**
 * A leftover feed without the bottle it came from, for when that bottle is gone (deleted on the other phone, undone, or
 * moved) before it synced. What she drank stays; the feed keeps no countdown of its own. An edit says so: left out, the
 * API would keep the bottle it was linked to before.
 */
export function withoutBottle<T extends { data: RecordData; revision?: number }>(record: T): T {
  if (!("from_bottle" in record.data)) return record;
  const { from_bottle: _, ...data } = record.data;
  return { ...record, data: record.revision ? { ...data, from_bottle: null } : data };
}
/**
 * What to do with a feed's link once the API refuses its bottle: a bottle since found to be the rest of an earlier one
 * hands it on to that one, and otherwise it goes. Only then, so a feed the API may already have is sent again unchanged.
 */
export function afterBottle(feed: { id: string; data: RecordData }, records: readonly BabyRecord[]) {
  const row = (id?: string | null) => (id ? records.find((one) => one.id === id) : undefined), first = row(row(feed.data.from_bottle)?.data.from_bottle);
  if (!first || first.id === feed.id || first.data.from_bottle) return withoutBottle;
  return <T extends { data: RecordData; revision?: number }>(record: T): T => ({ ...record, data: { ...record.data, from_bottle: first.id } });
}
/** The spit-up, including any red flags, still saves when its feed is gone. */
export function withoutFeed<T extends { data: RecordData }>(record: T): T {
  if (!("feed_id" in record.data)) return record;
  const { feed_id: _, ...data } = record.data;
  return { ...record, data };
}
/** Only personal-space writes can be recovered as private copies. */
export function personalRecovery(state: DeviceState, change: Mutation) {
  const personal = (space?: string) => !space || space === state.bootstrap?.personal_space_id;
  const carried = change.type === "event_split" ? [change.series, change.event] : "record" in change ? [change.record] : [];
  return !change.left_space && personal(change.space_id) && carried.every((row) => personal(row.space_id));
}
/** An explicit Save from personal recovery replaces the stopped chain with one private journal. */
export function keepVisitInPersonal(state: DeviceState, change: Mutation, uuid: () => string) {
  if (change.type !== "save" || !state.outbox.some((m) => m.id === change.id) || !personalRecovery(state, change)) return state;
  const first = state.outbox.find((m) => mutationRecordIds(m).includes(change.record.id))!;
  const chain = queuedChain(state.outbox, first);
  if (chain.some((m) => !personalRecovery(state, m))) return state;
  const ids = new Set(chain.map((m) => m.id));
  const last = [...state.outbox].reverse().find((m): m is Extract<Mutation, { type: "save" }> => ids.has(m.id) && m.type === "save"), attachments = new Set(last?.record.data.attachment_ids ?? []),
    earlier = state.outbox.flatMap((m) => ids.has(m.id) && m.type === "save" ? m.files : []).filter((file) => attachments.has(file.uploaded_id ?? state.fileUploads[file.id]));
  return keepInPersonal({ ...state, outbox: state.outbox.map((m) => ids.has(m.id) && m.type === "save" ? { ...m,
    record: { ...m.record, kind: "journal" },
    ...(m === last ? { files: [...new Map([...earlier, ...m.files].map((file) => [file.id, file])).values()] } : {}) } : m) }, first, uuid);
}
/** Where the API says a row went: `409 {code: "moved"}`. For new care it's the baby that moved, and `record` is the baby. */
export interface Moved {
  space_id: string;
  generation: number;
  revision: number | null;
  record: Partial<BabyRecord> & { id: string };
}
/** Just me is the one thing a move itself changes. A file, category or link that differs could be someone's edit. */
const moveData = ({ just_me: _, ...data }: BabyRecord["data"] = {}) => data;
/** Exactly one step, and it reads as this phone last saw it, so the move is all that happened to it. Anything else goes to review. */
const onlyMoved = (seen: BabyRecord, row: Moved["record"], revision: number) => revision === seen.revision + 1 && (["title", "body", "child_id"] as const).every((key) => seen[key] === row[key]) &&
  // The same moment can be written two ways: the API writes `Z` in a response and `+00:00` in this one.
  !!row.occurred_at && instant(seen.occurred_at) === instant(row.occurred_at) && same(moveData(seen.data), moveData(row.data));
const bounces = 4;
/**
 * A queued change follows its row to another space, with what's queued after it. A move adds a revision of its own, so
 * the change moves up that one step if the move is all that's happened. Anything else keeps its revision, and the API
 * sends it to review. A file goes up again in the new space, because a record's files must be in its own.
 */
export function retargeted(state: DeviceState, change: Mutation, moved: Moved, uuid: () => string): DeviceState {
  const chain = new Set(queuedChain(state.outbox, change).map((m) => m.id)), id = mutationRecordId(change),
    isRow = moved.record.id === id && "kind" in moved.record,
    seen = isRow ? state.records.find((row) => row.id === id) : undefined,
    from = seen && moved.revision && onlyMoved(seen, moved.record, moved.revision) ? seen.revision : undefined,
    follow = <T extends { revision?: number }>(row: T): T => (from !== undefined && moved.revision && row.revision === from ? { ...row, revision: moved.revision } : row),
    fileUploads = { ...state.fileUploads };
  // A personal checklist may contain offline lines nobody saw in the family move preview.
  const personalList = change.type === "save" && change.record.kind === "routine" &&
    (seen?.data.routine_type === "checklist" || state.outbox.some(m => chain.has(m.id) && m.type === "save" && m.record.data.routine_type === "checklist")) &&
    change.space_id === state.bootstrap?.personal_space_id && moved.space_id !== change.space_id;
  if (personalList && isRow) {
    // The destination family may not be in this phone's bootstrap yet. Keep
    // unsent text under a fresh personal id so a refresh cannot drop it.
    const edits = state.outbox.filter(m => chain.has(m.id));
    const last = edits[edits.length - 1];
    if (last.type === "delete") {
      // Only the deletion is still wanted. Never send the superseded text.
      return retargeted({ ...state, outbox: state.outbox.filter(m => !chain.has(m.id) || m.id === last.id) }, last, moved, uuid);
    }
    const copy = keepInPersonal(state, change, uuid);
    if (copy !== state) {
      const kept = copy.outbox[copy.outbox.length - 1];
      return { ...copy, records: copy.records.filter(row => row.id !== id),
        outbox: copy.outbox.map((m): Mutation => m === kept && m.type === "save" ? {
          ...m, record: { ...m.record, child_id: null },
          error: "This checklist moved to a family. Tap Retry to save your edits as a separate personal list without a baby link.",
        } : m) };
    }
  }
  if (personalList) {
    return { ...state, outbox: state.outbox.map((m): Mutation => {
      if (!chain.has(m.id)) return m;
      const stopped = { ...m, error: privateBabyWords("routine", m.type), conflict: false };
      return stopped.type === "save" ? { ...stopped, record: { ...stopped.record, child_id: null } } : stopped;
    }) };
  }
  // Private writing whose baby moved to a family stops for her to review in Sync, without the baby, rather than follow it
  // there: a journal entry, or a post, event or question she kept Just me while in a family (#989).
  const keptPrivate = change.type === "save" && change.space_id === state.bootstrap?.personal_space_id &&
    (change.record.data.completed_test || change.record.kind === "journal" || (["source", "event", "question"].includes(change.record.kind) && familySpaces(state.bootstrap)[0]?.role === "parent"));
  if (!isRow && change.type === "save" && (keptPrivate || visitLinked.includes(change.record.kind) && change.record.data.event_id))
    return { ...state, outbox: state.outbox.map((m): Mutation => {
      if (!chain.has(m.id)) return m;
      const stopped = { ...m, error: change.record.data.event_id ? visitLinkWords(change.record.kind) : privateBabyWords(change.record.kind, m.type), conflict: false };
      return stopped.type === "save" && !change.record.data.event_id && stopped.record.child_id === moved.record.id
        ? { ...stopped, record: { ...stopped.record, child_id: null,
          ...(stopped.record.data.completed_test ? { data: { ...stopped.record.data, just_me: true } } : {}) } } : stopped;
    }) };
  // One new id per waiting file, whichever save in the chain holds it, so it uploads once into the new space.
  const renamed = new Map<string, string>();
  const outbox = state.outbox.map((m): Mutation => {
    if (!chain.has(m.id)) return m;
    const retargets = (m.retargets ?? 0) + 1,
      restamp = <T extends { space_id?: string; generation?: number }>(row: T): T => ({ ...row, space_id: moved.space_id, generation: moved.generation }),
      next: Mutation = { ...m, space_id: moved.space_id, generation: moved.generation, retargets, ...(retargets > bounces ? { error: unavailableMessage } : {}) };
    if (next.type === "delete") return { ...next, record: restamp(follow(next.record)) };
    if (next.type === "event_split") return { ...next, series: restamp(follow(next.series)), event: restamp(next.event) };
    if (next.type !== "save" && next.type !== "import") return next;
    for (const file of next.files) delete fileUploads[file.id];
    const files = m.space_id === moved.space_id ? next.files : next.files.map(({ uploaded_id: _, ...file }) => {
      if (!renamed.has(file.id)) renamed.set(file.id, uuid());
      return { ...file, id: renamed.get(file.id)! };
    });
    // An import's files are the moved source's now. An id from the old space is one the new space would refuse.
    if (next.type === "import") return { ...next, files, ...(m.space_id !== moved.space_id ? { attachment_ids: isRow ? (moved.record.data?.attachment_ids ?? []) : [] } : {}) };
    // A personal space has no caregivers: what was shown to the family's isn't sent there (#988).
    const restamped = restamp(follow(next.record)), personal = moved.space_id === state.bootstrap?.personal_space_id,
      // A family never holds her own visit link: the API refuses one there.
      record = personal ? restamped : withoutOwnVisit(restamped);
    return { ...next, record: personal && record.data.caregivers ? { ...record, data: { ...record.data, caregivers: false } } : record, files };
  });
  return { ...state, outbox, fileUploads: outbox.some((m) => chain.has(m.id) && (m.type === "save" || m.type === "import") && m.files.length) ? fileUploads : state.fileUploads,
    drafts: from === undefined ? state.drafts : Object.fromEntries(Object.entries(state.drafts).map(([slot, draft]) => [slot, draft.id === id ? follow(draft) : draft])),
    records: isRow ? replaceRecord(state.records, moved.record as BabyRecord) : state.records };
}
/** What a notice is about. Most are a tap, and these aren't. */
export const noticeTitle = (notice: string) => (notice === birthAccessNotice ? "Unsent changes removed" : notice === heldUpgradeNotice ? "Drafts kept on this phone" : notice === recoveredNotice ? "Back on this phone" : notice === leftFamilyNotice ? "Your family" : notice.startsWith("Saved to your own space") ? "Kept in your space"
  : [changedEndNotice, removedEndNotice, refusedEndNotice].includes(notice) ? "Contraction end not changed" : isParentsVisitLine(notice) ? "Visit not changed" : "A tap wasn’t added");
/** The line a caregiver is shown when a change to a parent's own visit was refused (`parentsVisitLine`). */
export const isParentsVisitLine = (notice: string) => notice.startsWith("Only ") && notice.endsWith(" can change their own visits.");
export const heldUpgradeNotice = "This phone kept some older changes for you. Open Sync & recovery to choose what to send or keep.";
export const notSentMessage = "Not sent: you’re no longer in this family.";
/** Still in the family, but without the access this needs, such as a caregiver with a saved post. */
export const noFamilyAccessMessage = "Not sent: you can’t add saved items to this family now.";
export const leftFamilyNotice = "No longer in this family. Its entries and drafts were removed.";
/**
 * Leaving or removal. The family's rows go from this phone at once. What's queued for it stops, and says why, to be kept
 * or discarded: nothing is lost and nothing is sent. Editor content is held separately from saved changes and cannot be retried.
 */
export function withoutFamily(state: DeviceState, space: string, uuid: () => string): DeviceState {
  state = quarantineEditorSaves(state);
  const lost = new Set(state.bootstrap?.children.filter((child) => child.space_id === space).map((child) => child.id)),
    heldDrafts = [...(state.heldDrafts ?? [])], drafts: DeviceState["drafts"] = {};
  for (const [slot, draft] of Object.entries(state.drafts)) {
    if (draft.space_id === space) {
      heldDrafts.push({ id: uuid(), slot, draft: { ...draft, generation: generationOf(state.bootstrap, space) ?? draft.generation } });
    } else drafts[slot] = draft.child_id && lost.has(draft.child_id) ? { ...draft, child_id: null } : draft;
  }
  const { [space]: _, ...cursor } = state.changes?.cursor ?? {}, { [space]: __, ...access } = state.changes?.access ?? {}, resync = state.changes?.resync?.filter((id) => id !== space);
  // The family's contacts, and every draft for them, aren't hers to keep once she's left. Nor is her place there, which a
  // late write would otherwise be checked against (mayHold) until the next bootstrap says so; its generation is kept
  // (`leftFamilies`), so if it comes back as another generation, what's queued for this one still retires.
  const was = generationOf(state.bootstrap, space);
  state = { ...purgeFamilyContacts(state, space), ...(was !== undefined ? { leftFamilies: { ...state.leftFamilies, [space]: was } } : {}) };
  const { birthSynced: _birth, callSheetSymptoms: _symptoms, laborLinkRefresh, ...kept } = state;
  if (kept.laborGrantFloor) {
    const { [space]: _removed, ...other } = kept.laborGrantFloor;
    kept.laborGrantFloor = other;
  }
  const keepsRefresh = !!laborLinkRefresh && familySpaces(state.bootstrap).some((one) => one.id !== space && one.role === "parent");
  return withNotice({ ...kept, ...(keepsRefresh ? { laborLinkRefresh } : {}), ...birthSyncedFor(state, (id) => !lost.has(id)), ...filterCallSheetSymptoms(state, (draft) => draft.space_id !== space && !lost.has(draft.child_id)), version: deviceVersion, drafts, heldDrafts,
    ...(state.bootstrap ? { bootstrap: { ...state.bootstrap, children: state.bootstrap.children.filter((child) => child.space_id !== space),
      ...(state.bootstrap.spaces ? { spaces: state.bootstrap.spaces.filter((one) => one.id !== space) } : {}) } } : {}),
    ...filterCheckUnits(state, (_, scope) => scope.space_id !== space),
    selectedChild: state.selectedChild && lost.has(state.selectedChild) ? null : state.selectedChild,
    records: state.records.filter((row) => row.space_id !== space),
    imports: state.imports.filter((job) => job.space_id !== space),
    ...(state.laborAlerts ? { laborAlerts: Object.fromEntries(Object.entries(state.laborAlerts).filter(([id, alert]) => alert.space_id ? alert.space_id !== space : !lost.has(id))) } : {}),
    ...(state.dueReminders ? { dueReminders: state.dueReminders.filter((item) => item.space_id !== space) } : {}),
    ...(state.familyParents ? { familyParents: Object.fromEntries(Object.entries(state.familyParents).filter(([key]) => !key.startsWith(`${space}:`))) } : {}),
    ...(state.upcomingReminders ? { upcomingReminders: state.upcomingReminders.filter((item) => item.space_id !== space) } : {}),
    outbox: state.outbox.map((m) => m.space_id === space ? { ...m, error: notSentMessage, conflict: false, left_space: space } : m.type === "save" && m.record.kind === "journal" && m.record.child_id && lost.has(m.record.child_id) ? { ...m, record: { ...m.record, child_id: null } } : m),
    ...(state.changes ? { changes: { cursor, access, ...(state.changes.more ? { more: true, ...(state.changes.moreSpaces ? { moreSpaces: state.changes.moreSpaces.filter((id) => id !== space) } : {}) } : {}), ...(resync?.length ? { resync } : {}) } } : {}),
  }, leftFamilyNotice);
}
/** Back in a family this phone had stopped writing to: what was waiting for it goes again, if she can write it there now. */
export function rejoined(state: DeviceState, bootstrap: Pick<Bootstrap, "spaces">, returned = true): DeviceState {
  const back = (m: Mutation) => !!m.left_space && bootstrap.spaces?.some((space) => space.id === m.left_space &&
    (space.role === "parent" || m.type === "save" && caregiverCanWrite(m.record.kind))),
    // "You're no longer in this family" isn't true any more, in this family or a new one. A new role in a family she never left says nothing about that.
    notices = returned ? state.feedNotices?.filter((notice) => notice !== leftFamilyNotice) : undefined;
  return { ...state, ...(notices ? { feedNotices: notices } : {}), outbox: state.outbox.map((m) => (back(m) ? m.localOnly ? { ...m, left_space: undefined, error: undefined } : retryMutation(m) : m)) };
}
/** A family she was already in where she's now a parent: what was held for want of access can go. */
export const promotedInFamily = (before: Pick<Bootstrap, "spaces"> | undefined, after: Pick<Bootstrap, "spaces">) =>
  !!after.spaces?.some((space) => space.kind === "family" && space.role === "parent" &&
    before?.spaces?.some((known) => known.id === space.id && known.role !== "parent"));
/**
 * Copies what a former family's queue held into the personal space, under a new id, and takes its chain out. The last
 * edit is the one she meant. Links into the family go, and so do uploads there: those were retired, and using one again
 * would be refused. A file still on this phone goes up again, and one that isn't she's asked for.
 */
export function keepInPersonal(state: DeviceState, change: Mutation, uuid: () => string): DeviceState {
  const chain = queuedChain(state.outbox, change), last = [...chain].reverse().find((m): m is Extract<Mutation, { type: "save" }> => m.type === "save"), bootstrap = state.bootstrap;
  if (!last || !bootstrap || !personalRecovery(state, change) || chain.some((m) => !personalRecovery(state, m))) return state;
  // Her own visit link goes too: the copy is new, and an API from before it would refuse the field.
  const { attachment_ids, event_id: _, own_event_id: _own, record_ids: __, suggested_category: ___, just_me: ____, ...data } = last.record.data,
    held = new Set(last.files.map((file) => file.uploaded_id ?? state.fileUploads[file.id])),
    missing = (attachment_ids ?? []).filter((id) => !held.has(id)).length,
    fileUploads = { ...state.fileUploads },
    child = bootstrap.children.some((known) => known.id === last.record.child_id && known.space_id !== last.left_space && (last.record.kind === "journal" || known.space_id === bootstrap.personal_space_id)) ? last.record.child_id : null;
  for (const file of last.files) delete fileUploads[file.id];
  const gone = new Set(chain.map((m) => m.id)), kept: Mutation = { id: uuid(), generation: bootstrap.generation, space_id: bootstrap.personal_space_id, type: "save", base: { after: [] },
    files: last.files.map(({ uploaded_id: _, ...file }) => ({ ...file, id: uuid() })),
    record: { id: uuid(), kind: last.record.kind, title: last.record.title, body: last.record.body, child_id: child, occurred_at: last.record.occurred_at,
      data: { ...data, ...(data.completed_test ? { just_me: true } : {}), ...(last.record.kind === "routine" ? { enabled: false } : {}), ...(last.record.kind === "source" ? { status: "saved" } : {}) } } };
  const next: DeviceState = [...gone].reduce((now, id) => withSettled(now, id, { discarded: true, copied: kept.id }), { ...state, fileUploads, outbox: [...state.outbox.filter((m) => !gone.has(m.id)), kept] });
  return missing ? withNotice(next, `Saved to your own space. Add its ${missing === 1 ? "file" : `${missing} files`} again.`) : next;
}
export { backupState } from "./family-access";
export { deviceVersion } from "./models";
/** Shipped builds omit base on fresh saves, but old Retry always adds localOnly, even false.
 * Only stopped/retried unbased family writes are ambiguous. Never quarantine a fresh saved create. */
function quarantineEditorSaves(saved: DeviceState): DeviceState {
  const heldDrafts = [...(saved.heldDrafts ?? [])], outbox: Mutation[] = [], personal = saved.bootstrap?.personal_space_id,
    ancestors = new Map<string, { at: number; space?: string; records: string[] }>(), latest = new Map<string, number>(),
    key = (space: string | undefined, id: string) => JSON.stringify([space, id]);
  let changed = false;
  const remember = (m: Mutation, at: number, space?: string) => {
    const records = mutationRecordIds(m); ancestors.set(m.id, { at, space, records });
    records.forEach((id) => latest.set(key(space, id), at));
  };
  for (const m of saved.outbox) {
    const space = m.space_id ?? m.left_space, records = mutationRecordIds(m), base = "base" in m ? m.base : undefined,
      uncertain = m.type === "save" && !base && (m.draft_only || !!personal && !!space && space !== personal && (m.left_space || "localOnly" in m)),
      based = base?.after.map((id) => ancestors.get(id)).reverse().find((one) => one && one.space === space && one.records.some((id) => records.includes(id))),
      implicit = ["feed_action", "session_action", "delete", "event_split", "import"].includes(m.type),
      prior = base ? based?.at : implicit ? records.map((id) => latest.get(key(space, id))).find((at) => at !== undefined) : undefined;
    if (uncertain && m.type === "save") {
      const known = heldDrafts.findIndex((held) => held.id === m.id);
      if (known < 0) heldDrafts.push({ id: m.id, uncertain: !m.draft_only, draft: { ...m.record, files: m.files, space_id: space, generation: m.generation, existing: !!m.record.revision } });
      remember(m, known < 0 ? heldDrafts.length - 1 : known, space); changed = true;
    } else if (prior !== undefined) {
      const held = heldDrafts[prior]; heldDrafts[prior] = { ...held, followups: held.followups?.some((one) => one.id === m.id) ? held.followups : [...(held.followups ?? []), m] };
      remember(m, prior, space); changed = true;
    } else {
      if (m.type === "save" && !base && !m.left_space && !("localOnly" in m)) { outbox.push({ ...m, base: { after: outbox.filter((earlier) => mutationRecordIds(earlier).includes(m.record.id)).map((earlier) => earlier.id) } }); changed = true; }
      else if (m.draft_only && base) { const { draft_only: _, ...proven } = m; outbox.push(proven as Mutation); changed = true; }
      else outbox.push(m);
      if (["save", "event_split", "import"].includes(m.type)) records.forEach((id) => latest.delete(key(space, id)));
    }
  }
  const next = changed ? { ...saved, outbox, heldDrafts } : saved;
  return heldDrafts.length > (saved.heldDrafts?.length ?? 0) ? withNotice(next, heldUpgradeNotice) : next;
}
/** Recheck provenance even on the current version: an older reader may have erased departure flags. */
export function upgradedState(saved: DeviceState): DeviceState {
  const checked = quarantineEditorSaves(saved);
  // Older builds persisted the native exception as a permanent failure. Keep the
  // original IDs and sent flags, and never lift a conflict or a sharing restriction.
  const locked = (m: Mutation) => !!m.error && lockedKeychainRead(m.error);
  const next = !checked.outbox.some(locked) ? checked : {
    ...checked,
    outbox: checked.outbox.map(m => {
      if (!locked(m)) return m;
      const retryFeed = !m.localOnly && !m.left_space && !m.conflict && !m.draft_only &&
        (m.type === "feed_action" || (m.type === "save" && m.record.kind === "feeding" && !m.gone && !m.record.revision));
      return { ...m, error: retryFeed ? undefined : unlockDeviceMessage };
    }),
  };
  return (saved.version ?? 1) >= deviceVersion ? next : { ...retryUnavailable(next), version: deviceVersion };
}
/** A late editor cleanup can arrive after its family was removed. It is recovery content too. */
export function holdEditor(state: DeviceState, slot: string, draft: EditorDraft, uuid: () => string): DeviceState {
  const drafts = { ...state.drafts }; delete drafts[slot];
  const held = state.heldDrafts ?? [], at = held.findIndex((one) => one.editor && one.slot === slot);
  return queueRemovedUploads(state, { ...state, drafts, heldDrafts: at < 0 ? [...held, { id: uuid(), slot, editor: true, draft }] : held.map((one, index) => index === at ? { ...one, draft } : one) });
}
/** Remember the destination even when the first draft write failed and there is nothing held yet. */
export function settledRecord(state: DeviceState, sent: Mutation, result: BabyRecord): SettledChange {
  const made = producedRevision(sent, result);
  if (sent.type !== "save" || sent.record.revision || sent.record.kind !== "journal" || !sent.record.data?.birth_step ||
      sent.record.id !== result.id || result.kind !== "journal" || result.child_id != null ||
      !sent.space_id || sent.space_id === result.space_id || !result.space_id || !result.generation ||
      result.space_id !== state.bootstrap?.personal_space_id) return { made };
  return { made, personalBirth: { space_id: result.space_id, generation: result.generation } };
}

/** A reset can recover text before the create returns, even if Birth day has since closed. */
export function acknowledgedBirthDrafts(state: DeviceState, sent: Mutation, result: BabyRecord): Partial<DeviceState> {
  if (sent.type !== "save" || sent.record.revision || sent.record.kind !== "journal" ||
      sent.record.id !== result.id || result.kind !== "journal" || result.child_id != null ||
      !state.heldDrafts?.some(held => held.birthRecovery?.mutationId === sent.id)) return {};
  const boot = effectiveLaborBootstrap(state.bootstrap, state.changes, state.laborGrantFloor);
  const family = boot?.spaces?.find(space => space.id === sent.space_id);
  const personal = boot?.spaces?.find(space => space.id === boot.personal_space_id);
  if (!boot || boot.active === false || family?.kind !== "family" || family.role !== "parent" ||
      family.generation !== sent.generation || personal?.kind !== "personal" || personal.role !== "parent" ||
      result.space_id !== personal.id || result.generation !== personal.generation) return {};
  return { heldDrafts: state.heldDrafts.map(held => {
    const { birthRecovery, draft } = held;
    if (birthRecovery?.mutationId !== sent.id || !sameBirthGrant(state, family.id, birthRecovery.grant) || birthRecovery.childId !== sent.record.child_id ||
        draft.id !== result.id || draft.space_id !== family.id || draft.generation !== family.generation ||
        draft.files.length || draft.child_id != null || held.uncertain || held.followups?.length) return held;
    const confirmedPersonal = { space_id: personal.id, generation: personal.generation };
    if (birthDraftHidden(state, held)) return { ...held, birthRecovery: { ...birthRecovery, confirmedPersonal } };
    return { id: held.id, draft: { ...draft, ...confirmedPersonal } };
  }) };
}

/** Keep exactly the row shown, never a later draft of that entry. Other drafts remain separately recoverable. */
export function keepHeldDraft(state: DeviceState, id: string, uuid: () => string, latest = false): DeviceState {
  const held = state.heldDrafts?.find((one) => one.id === id);
  if (!held || !state.bootstrap) return state;
  const saved = latest ? latestHeldSave(held) : undefined, draft = saved ? { ...saved.record, files: saved.files } : held.draft;
  const { kind, title, body, child_id, occurred_at, data } = draft,
    personal = state.bootstrap.personal_space_id,
    ownChild = state.bootstrap.children.some((child) => child.id === child_id && child.space_id === personal) ? child_id : null,
    change: Mutation = { id, type: "save", generation: held.draft.generation ?? state.bootstrap?.generation ?? 1, space_id: held.draft.space_id,
      files: draft.files, record: { id: draft.id, kind, title, body, child_id: ownChild, occurred_at, data } },
    copySource = { ...state, outbox: [change] };
  if (!personalRecovery(state, change) || held.followups?.some((m) => !personalRecovery(state, m))) return state;
  const copied = keepInPersonal(copySource, change, uuid);
  return queueRemovedUploads(state, { ...copied, heldDrafts: state.heldDrafts!.filter((one) => one.id !== id), outbox: [...state.outbox, ...copied.outbox] });
}
/** The later saved words stay separately reviewable, without guessing which snapshot she wants. */
export const latestHeldSave = (held: NonNullable<DeviceState["heldDrafts"]>[number]) => [...(held.followups ?? [])].reverse().find((m): m is Extract<Mutation, { type: "save" }> => m.type === "save");
export const withoutHeldDraft = (state: DeviceState, id: string) => state.heldDrafts ? queueRemovedUploads(state, { ...state, heldDrafts: state.heldDrafts.filter((one) => one.id !== id) }) : state;
/** A caregiver may recover care, but not a question, journal, source or import they cannot share. */
export function canSendHeldToFamily(state: DeviceState, held: NonNullable<DeviceState["heldDrafts"]>[number]) {
  const family = state.bootstrap?.spaces?.find((one) => one.id === held.draft.space_id && one.kind === "family");
  return state.bootstrap?.active !== false && !!held.uncertain && !!family && family.generation === held.draft.generation && (family.role === "parent" ||
    family.role === "caregiver" && !held.draft.data.completed_test && caregiverCanWrite(held.draft.kind) && (held.followups ?? []).every((m) =>
      m.type === "save" || m.type === "delete" ? !m.record.data.completed_test && caregiverCanWrite(m.record.kind) : ["feed_action", "session_action", "delete", "event_split"].includes(m.type)));
}
/** An explicit Save decision for ambiguous old work. Original delivery IDs preserve idempotency. */
export function sendHeldToFamily(state: DeviceState, id: string): DeviceState {
  const held = state.heldDrafts?.find((one) => one.id === id), space = held?.draft.space_id;
  if (!held || !canSendHeldToFamily(state, held)) return state;
  const { kind, title, body, child_id, occurred_at, data, revision } = held.draft;
  const save: Mutation = { id: held.id, type: "save", base: { after: [] }, space_id: space, generation: held.draft.generation!,
    record: withoutOwnVisit({ id: held.draft.id, kind, title, body, child_id, occurred_at, data, ...(revision ? { revision } : {}) }), files: held.draft.files };
  return { ...state, heldDrafts: state.heldDrafts!.filter((one) => one.id !== id), outbox: [...state.outbox, save,
    ...(held.followups ?? []).map((m) => retryMutation(m.type === "save" ? { ...m, record: withoutOwnVisit(m.record) } : m))] };
}
export const deviceWorkCount = (state: Pick<DeviceState, "outbox" | "heldDrafts">) => state.outbox.length + (state.heldDrafts?.length ?? 0);
/** "2 widget taps", "couldn't check widget taps" (the queue couldn't be read), or nothing, for the recovery summaries. */
export const widgetTapSummary = (count: number | null) => (count === null ? "couldn't check widget taps" : count ? `${count} widget ${count === 1 ? "tap" : "taps"}` : "");
export const recoverySummary = (state: Pick<DeviceState, "outbox" | "heldDrafts">) => [state.outbox.length || !state.heldDrafts?.length ? pendingChanges(state.outbox.length) : "", state.heldDrafts?.length ? `${state.heldDrafts.length} unfinished draft${state.heldDrafts.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
export const heldDraftWarning = (count = 0) => count ? `This also removes ${count} later saved ${count === 1 ? "change" : "changes"} that depended on this draft. Export a text backup first if you need them.` : "Other drafts stay here.";
export function shouldRetry(status: number) {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}
/** Release only uploads removed from local work. The server independently keeps
 * files referenced by saved records or live imports, including other devices. */
export function uploadedReferences(state: DeviceState) {
  return new Set(
    [
      ...Object.values(state.drafts).flatMap((draft) => draft.files),
      ...heldFiles(state),
      ...state.outbox.flatMap((mutation) => ("files" in mutation ? mutation.files : [])),
    ]
      .map((file) => file.uploaded_id ?? state.fileUploads?.[file.id] ?? file.video_upload_id)
      .filter((id): id is string => !!id)
  );
}
/** The pending releases a reset leaves: a family's where `keep` keeps its space, and her own only when `own` says so. */
function releasesKept(state: DeviceState, keep: (space?: string) => boolean, own = false) {
  const fences = state.fileReleaseFences ?? {},
    fileReleases = (state.fileReleases ?? []).filter((id) => fences[id] ? keep(fences[id].space_id) : own),
    kept = Object.fromEntries(Object.entries(fences).filter(([id]) => fileReleases.includes(id)));
  return { fileReleases, fileReleaseFences: Object.keys(kept).length ? kept : undefined };
}
export function queueRemovedUploads(before: DeviceState, after: DeviceState): DeviceState {
  const remaining = uploadedReferences(after), removed = [...uploadedReferences(before)].filter((id) => !remaining.has(id));
  // A family's upload is let go in that family: asked of her own space, the API says it moved and it would never go.
  const fences = { ...after.fileReleaseFences };
  const holders = [
    ...before.outbox.map((m) => ({ space_id: m.space_id, generation: m.generation, files: "files" in m ? m.files : [] })),
    ...[...Object.values(before.drafts), ...(before.heldDrafts ?? []).map((held) => held.draft)].map((draft) =>
      ({ space_id: draft.space_id, generation: draft.generation ?? generationOf(before.bootstrap, draft.space_id), files: draft.files })),
    ...(before.heldDrafts ?? []).flatMap((held) => held.followups ?? []).map((m) => ({ space_id: m.space_id, generation: m.generation, files: "files" in m ? m.files : [] })),
  ];
  for (const { space_id, generation, files } of holders)
    if (space_id && space_id !== before.bootstrap?.personal_space_id && generation !== undefined)
      for (const file of files) {
        const id = file.uploaded_id ?? before.fileUploads?.[file.id] ?? file.video_upload_id;
        if (id && removed.includes(id)) fences[id] = { generation, space_id };
      }
  return {
    ...after,
    fileReleases: [...new Set([...(after.fileReleases ?? []), ...removed])],
    ...(Object.keys(fences).length ? { fileReleaseFences: fences } : {}),
  };
}
export function searchLocal(record: BabyRecord, query: string) {
  const corpus = [
    record.title,
    record.body,
    record.data.source_text,
    record.data.summary,
    ...(record.data.topics ?? []),
  ]
    .join(" ")
    .toLocaleLowerCase();
  return query
    .toLocaleLowerCase()
    .split(/\s+/)
    .every((word) => corpus.includes(word));
}

export function inheritedFiles(state: Pick<DeviceState, "outbox" | "fileUploads">, id: string) {
  // The latest queued save says what the entry keeps: each one carries forward the files it didn't take off. A photo an
  // earlier save added and a later one removed stays in that earlier save, which still delivers it, but isn't the entry's.
  const last = [...state.outbox].reverse().find((m) => m.type === "save" && m.record.id === id),
    files = last?.type === "save" ? last.files : [];
  return [
    ...new Map(files.map((f) => [f.id, { ...f, uploaded_id: f.uploaded_id ?? state.fileUploads?.[f.id] }])).values(),
  ];
}
/** Side and duration still as the feed's own actions say, so a parent hasn't corrected them by hand. */
function derivedOnly({ data }: RecordWrite) {
  const reduced = reduceFeed(data.actions);
  return !!reduced && data.side === (reduced.side ?? reduced.start_side) && (data.duration_minutes ?? undefined) === reduced.duration_minutes;
}
/**
 * What an edit to a feed sends. Anything that only follows from its taps isn't hers to change, even if one of those taps
 * was since discarded. Left out, the API keeps its own. A side it didn't expect would finish the feed as corrected by hand.
 */
export function feedEdit<T extends RecordWrite>(record: T): T {
  if (!record.revision || record.kind !== "feeding" || !derivedOnly(record)) return record;
  const { actions: _, state: __, side: ___, duration_minutes: ____, end_at: _____, ...data } = record.data;
  return { ...record, data };
}
/** A queued edit takes what the API worked out from the taps. Otherwise an unchanged duration would look like a correction. */
function withServerFeed(record: RecordWrite, result: BabyRecord): RecordWrite {
  const { actions, state, side, duration_minutes, end_at, ...rest } = record.data,
    { actions: a, state: st, side: si, duration_minutes: du, end_at: en } = result.data;
  return { ...record, data: { ...rest, actions: a, state: st, side: si, duration_minutes: du, ...(en ? { end_at: en } : {}) } };
}
/**
 * The revision a finished request is proven to have made. A save's follows from the one it sent: a create is always 1,
 * and a PATCH only lands on its own revision. A tap needs no revision and can be a replay, so only the API can say,
 * on the action it stored. The row's own revision proves nothing: another phone may have written since.
 */
export function producedRevision(done: Mutation, row: BabyRecord) {
  if (done.type === "save") return done.record.revision ? done.record.revision + 1 : 1;
  if (done.type === "event_split") return row.id === done.event.id ? 1 : (done.series.revision ?? 0) + 1;
  if (done.type === "feed_action") return row.data.actions?.find((known) => known.id === done.action.id)?.revision;
  if (done.type === "session_action" && done.action.action === "set_end") return row.data.end_set?.id === done.action.id ? row.data.end_set.revision : undefined;
  if (done.type === "session_action") return row.data.session_actions?.find((known) => known.id === done.action.id)?.revision;
  return undefined;
}
/** An interrupted diaper edit can be acknowledged from the next revision if it has the entire intended save. */
export function matchesDiaperEdit(change: Extract<Mutation, { type: "save" }>, row: BabyRecord) {
  const record = change.record;
  // The widget's mark (`source`) isn't the app's to keep: the API drops it from every app edit. An edit says "no photos"
  // with an empty list, which the API stores as none at all.
  const details = (data: BabyRecord["data"]) => Object.fromEntries(Object.entries(data).filter(([key, value]) =>
    value != null && key !== "source" && !(key === "attachment_ids" && Array.isArray(value) && !value.length)));
  return row.id === record.id && row.kind === "diaper" && row.revision === producedRevision(change, row) &&
    (!change.space_id || row.space_id === change.space_id) && row.child_id === record.child_id &&
    row.title === record.title && row.body === record.body && instant(row.occurred_at) === instant(record.occurred_at) &&
    same(details(row.data), details(record.data));
}
/**
 * A change built just before this request follows it, and only that one step. Anything else keeps its revision, and the
 * API answers it with a conflict for review. That fence is what stops it overwriting an edit it never saw, or deleting
 * a record it never saw.
 */
export function advancePending(m: Mutation, done: Mutation, result: BabyRecord): Mutation {
  if (m.type === "event_split") {
    if (m.series.id !== result.id || (m.base && !m.base.after.includes(done.id))) return m;
    const made = producedRevision(done, result);
    if (made === undefined || (m.series.revision ?? 0) + 1 !== made) return m;
    return { ...m, series: { ...m.series, revision: made }, ...(m.base ? { base: { ...m.base, after: m.base.after.filter((id) => id !== done.id) } } : {}) };
  }
  if ((m.type !== "save" && m.type !== "delete") || m.record.id !== result.id) return m;
  // A save that never saw this request has nothing of it in, so this revision isn't its to follow.
  if (m.type === "save" && m.base && !m.base.after.includes(done.id)) return m;
  const made = producedRevision(done, result);
  if (made === undefined || (m.record.revision ?? 0) + 1 !== made) return m;
  if (m.type === "delete") return { ...m, record: { ...m.record, revision: made } };
  // Later writes aren't this one's to take: the API refuses the edit anyway, and she compares them in review.
  const record = done.type === "feed_action" && result.revision === made && m.record.kind === "feeding" && derivedOnly(m.record) ? withServerFeed(m.record, result) : m.record;
  return { ...m, record: { ...record, revision: made }, ...(m.base ? { base: { ...m.base, after: m.base.after.filter((id) => id !== done.id) } } : {}) };
}
/** What a landed split made of each event, for an editor that was open on either. */
export const settledSplit = (done: Extract<Mutation, { type: "event_split" }>): SettledChange => ({
  made_for: { [done.series.id]: (done.series.revision ?? 0) + 1, [done.event.id]: 1 },
});
/**
 * What a 404 or 409 on a tap means, once the record has been read again. Only a record known to be gone or untimed loses it.
 * A contraction's new end that isn't in was chosen from an end that's since changed: the row read stands (`plain`).
 */
export function rejectedAction(row: BabyRecord | null, action: { id: string; action?: string }): "removed" | "plain" | "applied" | "unresolved" {
  if (!row) return "removed";
  if (action.action === "set_end") return endSetKnows(row.data, action.id) ? "applied" : "plain";
  if ([...(row.data.actions ?? []), ...(row.data.session_actions ?? [])].some((known) => known.id === action.id)) return "applied";
  return row.data.actions?.length || row.data.session_actions?.length || row.data.state === "running" || row.data.state === "unknown_end" ? "unresolved" : "plain";
}
/** Added once each, oldest first, so one can't hide another. */
export function withNotice(state: DeviceState, notice: string): DeviceState {
  return state.feedNotices?.includes(notice) ? state : { ...state, feedNotices: [...(state.feedNotices ?? []), notice] };
}
export const removedFeedNotice = "This feed was removed.";
export const removedSessionNotice = "This entry was removed, so the tap wasn’t added.";
export const removedEndNotice = "This contraction was removed, so its new end wasn’t saved.";
export const changedEndNotice = "This contraction’s end was changed on the other phone, so theirs stands.";
export const refusedEndNotice = "This contraction’s new end couldn’t be saved, so it keeps the end it had.";
/**
 * What she's told when a tap, a stop or a new end didn't go in, once its record has been read again. A new end the API
 * refused outright (`refused`: a 422, say from an API that no longer takes `set_end`) keeps the end it had.
 */
export function rejectedNotice(change: Extract<Mutation, { type: "feed_action" | "session_action" }>, outcome: "removed" | "plain", refused = false) {
  if (change.type === "session_action" && change.action.action === "set_end") return outcome === "removed" ? removedEndNotice : refused ? refusedEndNotice : changedEndNotice;
  return outcome === "plain" ? plainFeedNotice : change.type === "feed_action" ? removedFeedNotice : removedSessionNotice;
}
export const plainFeedNotice = "This feed was changed, and the saved one stands.";
export const finishedFeedNotice = "This feed had already finished.";
/** A timer control that landed after the feed's finish does nothing, so she hears about it rather than seeing nothing change. */
export function feedTapTooLate(action: { action: string; at: string }, result: BabyRecord) {
  return ["switch", "pause", "resume"].includes(action.action) && !!result.data.end_at && instant(result.data.end_at) < instant(action.at);
}
/** Tries a tap again with the same id, further apart each time, so a bad minute on the server doesn't lose or suspend it. */
export function retryLater<T extends Extract<Mutation, { type: "reminder_prefs" | "feed_action" | "session_action" | "child_birth" | "child_tracking" | "save" | "event_split" | "delete" }>>(change: T, now = Date.now()): T {
  const attempts = (change.attempts ?? 0) + 1;
  return { ...change, attempts, hold_until: new Date(now + Math.min(5000 * 2 ** (attempts - 1), 5 * 60_000)).toISOString() };
}
/** Kinds the API can refuse for now with a 503 until its flag is on, so a build shipped first keeps them queued. */
const retriedKinds: readonly Kind[] = trackedKinds.filter((kind) => !careKinds.includes(kind));
export function retriedSave(change: Mutation): change is Extract<Mutation, { type: "save" }> {
  return change.type === "save" && (retriedKinds.includes(change.record.kind) || !!change.record.data.paste_origin);
}
/** How many rejected reads of a timed feed to try before asking her. */
export const unresolvedAttempts = 5;

/** All operations on a record share one durable order, including source imports.
 * An unresolved ancestor holds only its own record, never the entire outbox. */
/** A log's delete the other phone got to first: it shows again until she says whether to still delete it. */
export const askingAgain = (change: Mutation) => change.type === "delete" && !!change.changed_elsewhere && !!change.conflict;
export const changedElsewhereMessage = "Changed on the other phone. Still delete?";
/** A delete refused because the log changed since: the other phone's version shows again, and the delete waits for her answer. */
export function withDeleteQuestion(state: DeviceState, change: Extract<Mutation, { type: "delete" }>, server: BabyRecord): DeviceState {
  const space = server.space_id ?? undefined;
  return { ...state, records: replaceRecord(state.records, server),
    outbox: state.outbox.map((m) => {
      if (m.id !== change.id || m.type !== "delete") return m;
      const { recheck: _, ...rest } = m;
      // A row the other phone moved is asked about, and deleted, where it lives now.
      return { ...rest, ...(space && space !== m.space_id ? { space_id: space, generation: generationOf(state.bootstrap, space) ?? m.generation } : {}),
        sent: false, hold_until: undefined, conflict: true, changed_elsewhere: true, error: changedElsewhereMessage };
    }) };
}
/**
 * Whether a row read back from the API may come onto this phone: her own space, or a family this phone already held when
 * the read began (`before`) and still holds now, at the same generation and access version, and at the row's own
 * generation. #908's fence: a purge while the read was out can't be undone by its answer, and a family that arrived
 * while it was out comes in with a fresh bootstrap, never through an answer.
 */
export function heldAsBefore(state: DeviceState, row: Pick<BabyRecord, "space_id" | "generation">, before?: readonly BabySpace[]) {
  const space = row.space_id;
  if (!space || space === state.bootstrap?.personal_space_id) return true;
  const was = before?.find((one) => one.id === space), now = state.bootstrap?.spaces?.find((one) => one.id === space);
  return state.bootstrap?.active === true && !!was && now?.kind === "family" && (row.generation === undefined || row.generation === now.generation)
    && was.generation === now.generation && was.access_version === now.access_version;
}
/**
 * Whether a reread's answer may be committed for a queued tap or save: the change still queued and not held as Not sent,
 * and the row it read held as before (`heldAsBefore`). Otherwise the answer is dropped, and the change waits for the next
 * pass, which reads again under whatever this phone holds then. A purge has already taken what it doesn't.
 */
export function rereadHeld(state: DeviceState, id: string, row: BabyRecord | null | undefined, before?: readonly BabySpace[]) {
  const still = state.outbox.find((m) => m.id === id);
  return !!still && !still.left_space && heldAsBefore(state, row ?? still, before);
}
/**
 * A delete's reread row, installed only if the delete is still queued and the row may come onto this phone
 * (`heldAsBefore`). Otherwise the answer is dropped, and so is the delete, with the copy here: there's nothing to delete
 * in a space this phone no longer holds.
 */
export function withRereadRow(state: DeviceState, id: string, server: BabyRecord | null, before?: readonly BabySpace[]): DeviceState {
  const still = state.outbox.find((m) => m.id === id);
  if (still?.type !== "delete") return state;
  const done = { ...withoutQueued(state, [id], !server), records: state.records.filter((row) => row.id !== still.record.id) };
  return server && heldAsBefore(state, server, before) ? withDeleteQuestion(state, still, server) : done;
}
/**
 * An End's reread after a 409, fenced the same way: only for an End still queued for a family this phone writes to, and
 * a row that may come onto this phone and still lives in the space the End is for. Otherwise the answer is dropped, and
 * so is the End, with the copy here. Unread (`undefined`), it tries again later rather than waiting in Sync.
 */
export function withEndReread(state: DeviceState, id: string, server: BabyRecord | null | undefined, before?: readonly BabySpace[]): DeviceState {
  const still = state.outbox.find((m) => m.id === id);
  if (still?.type !== "save" || !still.sleep_end) return state;
  if (server === undefined) return { ...state, outbox: state.outbox.map((m) => (m.id === id && m.type === "save" ? { ...retryLater(m), sent: false } : m)) };
  // A sleep that's moved to another space isn't this End's to finish: it would carry that space's row under this one's scope.
  const personal = state.bootstrap?.personal_space_id, moved = !!server && (server.space_id ?? personal) !== (still.space_id ?? personal);
  return !still.left_space && !moved && (!server || heldAsBefore(state, server, before)) ? sleepEndRefused(state, still, server)
    : { ...withoutQueued(state, [id]), records: state.records.filter((row) => row.id !== still.record.id) };
}
/**
 * A sleep's End refused because the row changed since. Gone: nothing to end. Ended on the other phone: theirs stands, and
 * this End is dropped with nothing left to undo. Changed some other way: the End goes again on that version, so only
 * `end_at` changes and when it began stays theirs. Straight away the first time; after that it backs off like any retry,
 * so a row that keeps changing can't keep it asking.
 */
export function sleepEndRefused(state: DeviceState, change: Extract<Mutation, { type: "save" }>, server: BabyRecord | null): DeviceState {
  if (!server) return withSettled({ ...state, records: state.records.filter((row) => row.id !== change.record.id), outbox: state.outbox.filter((m) => m.id !== change.id) }, change.id, { discarded: true });
  if (server.data.end_at) return withSettled({ ...state, records: replaceRecord(state.records, server), outbox: state.outbox.filter((m) => m.id !== change.id) }, change.id, { discarded: true });
  const end_at = new Date(Math.max(Date.parse(change.record.data.end_at!), Date.parse(server.occurred_at))).toISOString();
  return { ...state, records: replaceRecord(state.records, server),
    outbox: state.outbox.map((m) => {
      if (m.id !== change.id || m.type !== "save") return m;
      const again = { ...m, sent: false, rebased: (m.rebased ?? 0) + 1, record: { ...server, data: { ...server.data, end_at } } };
      return again.rebased > 1 ? retryLater(again) : again;
    }) };
}
/** Take queued changes off this phone, all together, with nothing after them. Undo and Keep use it, so they can't take her later changes too. */
export function withoutQueued(state: DeviceState, ids: readonly string[], gone = false): DeviceState {
  return ids.reduce((next, id) => withSettled(next, id, { discarded: true, ...(gone ? { gone } : {}) }), { ...state, outbox: state.outbox.filter((m) => !ids.includes(m.id)) });
}
/**
 * She left the app: what waits only for an Undo she can no longer see goes now, so a phone locked inside the window
 * doesn't keep the other phone waiting. A retry's wait, and anything already on its way, stay as they are.
 */
export function withHeldReleased(state: DeviceState, now = Date.now()): DeviceState {
  let released = false;
  const outbox = state.outbox.map((m) => {
    // One that can't go anyway (refused, waiting on a choice, or for a family she left) keeps its hold, and its Undo.
    if (m.type === "import" || !heldUntil(m, now) || ("attempts" in m && m.attempts) || ("sent" in m && m.sent) || m.error || m.conflict || m.left_space || m.localOnly) return m;
    const reservation = photoWindows.get(m.id);
    if (reservation?.undo && reservation.stamp === m.hold_until && reservation.until === Infinity) return m;
    released = true;
    return { ...m, hold_until: new Date(now).toISOString() };
  });
  return released ? { ...state, outbox } : state;
}
/** Whether a held tap's change can still be taken back: on this phone, inside its window, never sent or refused. */
export const undoable = (m: Mutation | undefined, now = Date.now()) =>
  !!m && m.type !== "import" && !!heldUntil(m, now) && !("sent" in m && m.sent) && !("attempts" in m && m.attempts) && !m.error && !m.conflict;
/** Still inside its Undo window; the sync loop comes back for it. */
// Keep new parts off the wire while the vault write finishes, even when cleanup
// takes longer than Undo. On restart the toast is gone and the stored hold applies.
const photoWindows = new Map<string, { stamp: string; until: number; undo: boolean }>();
export function holdPhotoBatch(ids: Set<string>, stamp: string, undo = false) {
  const window = { stamp, until: Infinity, undo };
  for (const id of ids) photoWindows.set(id, window);
  const clear = () => {
    for (const id of ids) if (photoWindows.get(id) === window) photoWindows.delete(id);
  };
  return (until: number) => {
    window.until = until;
    if (!until) clear();
    else setTimeout(clear, Math.max(0, until - Date.now()) + 1);
  };
}

export function heldUntil(change: Mutation, now = Date.now()) {
  if (change.type === "import" || !change.hold_until) return 0;
  const batch = change.type === "save" && change.held_create && !change.sent && !change.attempts ? photoWindows.get(change.id) : undefined;
  const until = batch?.stamp === change.hold_until ? batch.until : new Date(change.hold_until).getTime();
  return until > now ? until : 0;
}
/**
 * A save waits on earlier changes to the same record and on the save of a feed it links to. A linked feed's Undo or
 * retries keep the wait open. If its save stops or is discarded, the dependent entry continues and can save without the link.
 * A bottle found to be the rest of an earlier one waits for the feeds already linked to it: the API then moves them along.
 */
export function waitingForEarlier(outbox: Mutation[], change: Mutation) {
  const ids = mutationRecordIds(change), stops = (m: Mutation) => !!m.error || !!m.conflict || !!m.localOnly || !!m.left_space, feed = change.type === "save" ? change.record.data.from_bottle ?? (change.record.kind === "spit_up" ? change.record.data.feed_id : undefined) : undefined,
    earlier = outbox.slice(0, outbox.findIndex((m) => m.id === change.id));
  // Any edits behind the linked feed's first stopped change are stuck behind it too.
  const stopped = feed ? earlier.findIndex((m) => mutationRecordIds(m).includes(feed) && stops(m)) : -1,
    live = feed ? (stopped < 0 ? earlier : earlier.slice(0, stopped)) : [];
  return earlier.some((m) => mutationRecordIds(m).some((id) => ids.includes(id))) ||
    // One that stopped, or is stuck behind a stopped change to its own feed, would hold this for good, so it doesn't.
    change.type === "save" && !!change.record.data.from_bottle && earlier.some((m, i) => m.type === "save" && m.record.data.from_bottle === change.record.id &&
      !earlier.slice(0, i + 1).some((one) => stops(one) && mutationRecordIds(one).includes(m.record.id))) ||
    live.some((m) => m.type === "save" && m.record.id === feed);
}
/**
 * A feed, sleep or diaper log, or a tap on a running one, without attached files: small, about one record only, and
 * what the other phone is waiting to see. A photo backlog queued ahead of it never keeps it off the API (Build 86).
 */
export function quickCare(change: Mutation) {
  if (change.type === "feed_action" || change.type === "session_action") return true;
  if (change.type === "delete") return careKinds.includes(change.record.kind);
  return change.type === "save" && careKinds.includes(change.record.kind) && !change.files.length;
}
/**
 * The order one sync pass tries the queue in: quick care first, then everything in the order it was made. A change still
 * waits for the ones before it on the same record (`waitingForEarlier`), so only care on other records goes ahead.
 */
export const careFirst = (outbox: Mutation[]) => [...outbox.filter(quickCare), ...outbox];
export function retryMutation<T extends Mutation>(change: T): T {
  return change.draft_only ? change : { ...change, error: undefined, conflict: false, localOnly: false, left_space: undefined, photo_limit: undefined };
}

/** A pending birth date shows everywhere as soon as it's tapped, and stays through every refresh until it lands. */
export function withPendingBirths(state: DeviceState): DeviceState {
  if (!state.bootstrap || !state.outbox.some((m) => m.type === "child_birth")) return state;
  const children = state.outbox.reduce<Child[]>((rows, m) => m.type !== "child_birth" ? rows
    : rows.map((child) => (child.id !== m.child_id || ((child.birth_date ?? null) === m.birth_date && !birthExtrasPending(child, m)) ? child
      : { ...child, birth_date: m.birth_date, ...(m.name ? { name: m.name } : {}), ...(m.details ? { details: withBirthDetails(child.details, m.details) } : {}) })), state.bootstrap.children);
  return children === state.bootstrap.children ? state : { ...state, bootstrap: { ...state.bootstrap, children } };
}
/** A birth change's answers on a baby's, as the API puts them: the hospital's field by field (#986), the others whole. */
export function withBirthDetails(details: ChildDetails | null | undefined, change: BirthDetails): ChildDetails {
  const { hospital, ...rest } = change, next: ChildDetails = { ...details, ...rest };
  return hospital === undefined ? next : { ...next, hospital: withHospital(details?.hospital, hospital) };
}
/** One answer, or the hospital's set of them, read the same whatever order its keys came in. Missing is null. */
const sameAnswer = (a: unknown, b: unknown) => {
  const plain = (value: unknown) => JSON.stringify(value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => x < y ? -1 : 1)) : value ?? null);
  return plain(a) === plain(b);
};
/** The birth flow's name, time or weight that the API's copy doesn't have yet. */
export function birthExtrasPending(server: Pick<Child, "name" | "details">, m: Extract<Mutation, { type: "child_birth" }>) {
  return (!!m.name && m.name !== server.name) ||
    Object.entries(m.details ?? {}).some(([key, value]) => key === "hospital"
      // Only the hospital fields it changes: the API's copy may hold others it doesn't know about, which aren't its to wait for.
      ? value === null ? !!server.details?.hospital : Object.entries(value as HospitalDelta).some(([field, answer]) => !sameAnswer(server.details?.hospital?.[field as keyof HospitalDetails], answer))
      : !sameAnswer(server.details?.[key as keyof NonNullable<typeof m.details>], value));
}
/**
 * A Discard's read of a baby that's older than the copy this phone took in since (a pull, lib/change-pull.ts, its cursor
 * already past it). What that newer revision changed can't be told from this phone's copy, which shows every queued
 * change on top, so the read can't stand in for it, nor can the copy: Discard reads again (app/sync.tsx).
 */
/** How many times Discard reads a baby before it gives up and says to try again: another phone that busy is rare. */
export const staleChildReads = 3;
export class StaleChildRead extends Error {
  constructor() {
    super("This baby changed on another phone while discarding. Try again.");
    this.name = "StaleChildRead";
  }
}
/**
 * The API's copy of a baby, read for a Discard, as this phone keeps it: whole, as at least as new as this phone's (or
 * `StaleChildRead`). Every commit lays the changes still queued back on top. Today's photos are kept as a change from
 * the feed keeps them (`mergeFeedChild`): none when the read has none (she isn't its parent now, or Today isn't
 * shared), never across a space or generation, and this phone's list only when it's newer.
 */
function discardedChild(shared: boolean, held: Child, read: Child): Child {
  if ((held.revision ?? -1) > (read.revision ?? -1)) throw new StaleChildRead();
  return mergeChildToday(held, read, shared);
}
/** What a removed birth change leaves behind: what the API said, or else what it saw before. */
export function withoutBirth(state: DeviceState, m: Extract<Mutation, { type: "child_birth" }>, server?: Child): DeviceState {
  if (!state.bootstrap) return state;
  const shared = sharedToday(state.bootstrap);
  return { ...state, bootstrap: { ...state.bootstrap,
    children: state.bootstrap.children.map((child) => (child.id !== m.child_id ? child : server ? discardedChild(shared, child, server) : { ...child, birth_date: m.previous,
      // The birth flow's name and answers go back with it, as they were before.
      ...(m.name && m.previous_name !== undefined ? { name: m.previous_name } : {}),
      ...(m.previous_details ? { details: Object.fromEntries(Object.entries(withBirthDetails(child.details, m.previous_details)).filter(([, value]) => value !== null)) } : {}) })) } };
}
/**
 * What to do with a birth change, from the API's copy. Its revision is only how a write gets in: the question is the
 * date. Already there is a replay or the other phone. Still what it saw means send it, at whatever revision the row is
 * on now, so a conflict on another field can't lose it. A different date is someone's decision, and she reviews it.
 */
export function birthStep(server: Child | undefined, m: Extract<Mutation, { type: "child_birth" }>): "gone" | "done" | "send" | "different" {
  if (!server) return "gone";
  const saved = server.birth_date ?? null;
  return saved === m.birth_date ? "done" : saved === m.previous ? "send" : "different";
}

/** What's on its way. Reminder settings kept while the API's flag is off aren't: they're not going anywhere until it's back. */
export const waitingToSend = (state: Pick<DeviceState, "outbox" | "bootstrap">) =>
  state.outbox.filter((m) => m.type !== "reminder_prefs" || remindersOn(state.bootstrap));

/** A switch shows everywhere as soon as it's tapped, and stays through every refresh until it lands. */
export function withPendingTracking(state: DeviceState): DeviceState {
  if (!state.bootstrap || !state.outbox.some((m) => m.type === "child_tracking")) return state;
  let changed = false;
  const children = state.bootstrap.children.map((child) => {
    const chosen = Object.assign({}, ...state.outbox.map((m) => (m.type === "child_tracking" && m.child_id === child.id ? m.tracking : {}))) as Record<string, boolean>;
    if (Object.entries(chosen).every(([key, on]) => child.details?.tracking?.[key] === on)) return child;
    changed = true;
    return { ...child, details: { ...child.details, tracking: { ...child.details?.tracking, ...chosen } } };
  });
  return changed ? { ...state, bootstrap: { ...state.bootstrap, children } } : state;
}
/** What a removed switch leaves behind: what the API said, or else what it saw before. */
export function withoutTracking(state: DeviceState, m: Extract<Mutation, { type: "child_tracking" }>, server?: Child): DeviceState {
  if (!state.bootstrap) return state;
  return { ...state, bootstrap: { ...state.bootstrap, children: state.bootstrap.children.map((child) => {
    if (child.id !== m.child_id) return child;
    if (server) return discardedChild(sharedToday(state.bootstrap), child, server);
    const tracking = { ...child.details?.tracking };
    for (const [key, was] of Object.entries(m.previous)) { if (was === null) delete tracking[key]; else tracking[key] = was; }
    return { ...child, details: { ...child.details, tracking } };
  }) } };
}
/** What to do with a switch, from the API's copy. It merges key by key, so whichever phone's tap came last stands. */
export function trackingStep(server: Child | undefined, m: Extract<Mutation, { type: "child_tracking" }>): "gone" | "done" | "send" {
  if (!server) return "gone";
  return Object.entries(m.tracking).every(([key, on]) => server.details?.tracking?.[key] === on) ? "done" : "send";
}

/** Admission is not completion: an import may still replace source fields. */
export function waitingForImport(imports: ImportJob[], change: Mutation) {
  return change.type === "save" && imports.some(job => job.record_id === change.record.id && job.status !== "deferred" &&
    (!importFinished(job.status) || !job.reconciled));
}

const processingFields = new Set([
  "url", "source_text", "topics", "attachment_ids", "summary", "key_points", "steps", "evidence",
  "creator", "platform", "thumbnail_url", "coverage_notes", "status",
]);
/** Admission increments once; the worker increments once only when its baseline
 * still matches. A later remote
 * write increments again; a write during processing makes the job incomplete with
 * an error. Never turn either case (or an old job without a baseline) into a save. */
export function advanceAfterImport(change: Mutation, result: BabyRecord, job?: ImportJob): Mutation {
  if (change.type !== "save" || change.record.id !== result.id) return change;
  const before = job?.baseline, local = change.record;
  const onlyOwned = before && ["id", "kind", "body", "child_id", "occurred_at"].every(key =>
    same(before[key as keyof BabyRecord], result[key as keyof BabyRecord])) &&
    (before.title === result.title || before.title === "Saved source" || job.automatic) &&
    [...new Set([...Object.keys(before.data), ...Object.keys(result.data)])].every(key =>
      processingFields.has(key) || same(before.data[key], result.data[key]));
  const completedWrite = before && result.revision === before.revision + 2 && !job?.error &&
    (job?.status === "ready" || job?.status === "incomplete");
  const noWrite = before && result.revision === before.revision + 1 && job?.status !== "ready" && !job?.error &&
    same({ ...before.data, status: undefined }, { ...result.data, status: undefined }) && before.title === result.title;
  if (!before || before.cache_partial || local.revision !== before.revision || !onlyOwned || !(completedWrite || noWrite))
    return { ...change, conflict: true, error: "This source changed while it processed. Your local version is safe. Compare the saved version before retrying." };
  const data = { ...local.data };
  for (const key of new Set([...Object.keys(before.data), ...Object.keys(result.data)])) {
    if (key === "attachment_ids") {
      const original = before.data.attachment_ids ?? [], selected = local.data.attachment_ids ?? [];
      const removed = new Set(original.filter(id => !selected.includes(id)));
      data.attachment_ids = [...new Set([...(result.data.attachment_ids ?? []).filter(id => !removed.has(id)),
        ...selected.filter(id => !original.includes(id))])];
      continue;
    }
    // Keep deliberate edits, but acquire new originals/metadata when that field
    // was untouched locally. Processing-only fields always belong to the result.
    const editable = ["url", "source_text", "topics", "attachment_ids"].includes(key);
    if (!editable || same(local.data[key], before.data[key])) {
      if (key in result.data) data[key] = result.data[key];
      else delete data[key];
    }
  }
  return { ...change, record: { ...local, revision: result.revision, data,
    title: local.title === before.title ? result.title : local.title } };
}
