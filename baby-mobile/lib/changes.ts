import { isBirthStep } from "./hospital-visit";
import { isLaborArrivalStep } from "./labor-association";
import type { BabyRecord, Bootstrap, Child, DeviceState } from "./models";
import { askingAgain, replaceRecord, withoutFamily, retryVisitLinks } from "./outbox";
import { spaceOf, spacesLive } from "./spaces";
import { mergeChildToday, sharedToday, withToday } from "./child-today";

/** A row as `/changes` sends it, or just its id once it's gone. */
export type ChangeItem = { id: string; seq: number } & (
  | { removed: true; entity?: string }
  | ({ entity: "record"; removed?: undefined } & BabyRecord)
  | ({ entity: "child"; removed?: undefined } & Child)
  | { entity: "attachment" | "import" | "conversation" | "message" | "capture" | "credential"; removed?: undefined; [key: string]: unknown }
);
export interface ChangesPage {
  membership_key?: string;
  id: string;
  generation: number;
  access_version: number;
  cursor: number;
  has_more: boolean;
  reset: boolean;
  items: ChangeItem[];
}
export interface ChangesAnswer {
  spaces: ChangesPage[];
  cursor: Record<string, number>;
  has_more: boolean;
  removed_space_ids: string[];
}
/** Every page goes through here, so a first snapshot can't run a sync pass for long. The next pass carries on. */
export const changePagesPerPass = 20;
/** Whether two pulls left the sync marks the same, field by field (not as text: the order a mark was written in means nothing). */
export function sameChanges(a: DeviceState["changes"], b: DeviceState["changes"]) {
  const same = <T,>(x: Record<string, T> | undefined, y: Record<string, T> | undefined) => { const xs = Object.keys(x ?? {}), ys = Object.keys(y ?? {}); return xs.length === ys.length && xs.every((key) => x![key] === y?.[key]); };
  const list = (x: string[] | undefined) => [...(x ?? [])].sort().join("\0");
  return same(a?.memberships, b?.memberships) && same(a?.cursor, b?.cursor) && same(a?.access, b?.access) && !!a?.more === !!b?.more && list(a?.moreSpaces) === list(b?.moreSpaces) && (a?.moreSpaces === undefined) === (b?.moreSpaces === undefined) && list(a?.resync) === list(b?.resync);
}

/**
 * What a read of records depended on: each space, its role, generation and access version. Unlike `accessKey`, which
 * leaves the version out so an editor doesn't remount when a file comes off a record, this one moves when what she may
 * see changes, such as a moment taken back from caregivers (#988).
 */
export const readAccessKey = (bootstrap?: Pick<Bootstrap, "spaces"> | null) =>
  (bootstrap?.spaces ?? []).map((space) => `${space.id}:${space.role}:${space.generation}:${space.access_version}`).sort().join("|");
/**
 * Whether records read against `fresh` may still go in: the phone's spaces are as they were then, and no `/changes`
 * pass since has seen a later access version for any of them. Otherwise the read could put back what she may no
 * longer see, and the next pass, already at the later version, would never reset it away.
 */
export function readStillFits(state: Pick<DeviceState, "bootstrap" | "changes">, fresh: Pick<Bootstrap, "spaces">, key: string,
  // A list fetched after a reset already reflects the feed versions known when it started.
  // Keep checking the actual bootstrap key for membership, generation and role changes.
  accessAtStart?: Record<string, number>) {
  return readAccessKey(state.bootstrap) === key
    && (fresh.spaces ?? []).every((space) => (state.changes?.access?.[space.id] ?? 0) <= Math.max(space.access_version, accessAtStart?.[space.id] ?? 0));
}

/**
 * Records read before the first `/changes` were what each space allowed at the bootstrap's access version, so that's the
 * version the first pass asks from. If a parent changed what she may see in between (a moment taken back from
 * caregivers, #988), the API answers with a reset and those rows go, rather than staying from the earlier read.
 */
export function seededAccess(changes: DeviceState["changes"], bootstrap: Pick<Bootstrap, "spaces"> | undefined): DeviceState["changes"] {
  const access = { ...changes?.access };
  for (const space of bootstrap?.spaces ?? []) if (access[space.id] === undefined) access[space.id] = space.access_version;
  return { ...changes, cursor: { ...changes?.cursor }, access };
}
const removedKept = 300;
/** If the removal history rolled past the start of the read, an ID check alone is inconclusive. */
export function calendarReadOutdated(start: DeviceState, state: DeviceState) {
  return start.calendarVersion !== state.calendarVersion;
}
// The Birth record is a calendar event. Labor steps are Journal entries.
export const isBirthEntry = (row: BabyRecord) =>
  (row.kind === "event" && row.data.birth_record === true) || isBirthStep(row);
/** A successful delete can precede its /changes removal by a full sync pass. */
export function confirmedLaborRemoval(state: DeviceState, record: BabyRecord, space = record.space_id) {
  if (!space || !isBirthEntry(record)) return {};
  return {
    removed: [...(state.removed ?? []), removalKey(space, record.id)].slice(-removedKept),
    laborArrivalVersion: (state.laborArrivalVersion ?? 0) + 1,
    ...((state.removed?.length ?? 0) >= removedKept ? { removalHistoryVersion: (state.removalHistoryVersion ?? 0) + 1 } : {}),
    ...(record.kind === "event" || (state.removed?.length ?? 0) >= removedKept ? { calendarVersion: (state.calendarVersion ?? 0) + 1 } : {}),
  };
}
function mergeFeedChild(state: DeviceState, children: Child[], item: Extract<ChangeItem, { entity: "child" }>) {
  const { seq: _, entity: __, ...child } = item, prior = children.find(known => known.id === child.id);
  // Today's shared photos change independently of the child profile.
  const today = mergeChildToday(prior, child, sharedToday(state.bootstrap));
  if (prior && prior.revision > child.revision && today !== child) return children;
  return [prior && prior.revision > child.revision ? withToday(prior, today) : today, ...children.filter(known => known.id !== child.id)];
}

/** A delayed page may predate a local Journal restore or deletion. Do
 * not advance its cursor, but honor removals for unchanged records.
 * Whole Birth events cannot be restored, even when their papers can. */
export function keepBirthRemovals(start: DeviceState, state: DeviceState, answer: ChangesAnswer, kept?: Set<string>) {
  const removed = new Map<string, ChangesPage>(), deletedRecords = new Set<string>();
  let children = state.bootstrap?.children ?? [];
  for (const page of answer.spaces) {
    if (page.reset || !state.bootstrap?.spaces?.some(space => space.id === page.id && space.generation === page.generation)) continue;
    for (const item of page.items) {
      const key = removalKey(page.id, item.id);
      // Child changes cannot conflict with a Journal restore. Apply both
      // sides of a move, even when holding back the record cursor.
      if (item.removed) {
        removed.set(key, page);
        if (item.entity === "record") deletedRecords.add(key);
        if (children.some(child => child.id === item.id && spaceOf(child, state.bootstrap?.personal_space_id) === page.id))
          children = children.filter(child => child.id !== item.id);
      } else {
        removed.delete(key);
        deletedRecords.delete(key);
        if (item.entity === "child") children = mergeFeedChild(state, children, item);
      }
    }
  }
  if (state.bootstrap && children !== state.bootstrap.children) state = { ...state, bootstrap: { ...state.bootstrap, children } };
  // A Journal restore cannot undo a child removal. Keep the explicit removal
  // for a recovered note even when the child was already absent during reset.
  const before = new Map(start.records.map(row => [row.id, row]));
  const terminal = new Set<string>();
  for (const held of state.heldDrafts ?? []) {
    if (!held.birthRecovery || !held.draft.space_id) continue;
    const key = removalKey(held.draft.space_id, held.birthRecovery.childId);
    if (removed.get(key)?.generation === held.draft.generation) terminal.add(key);
  }
  const records = state.records.filter(row => {
    const space = spaceOf(row, state.bootstrap?.personal_space_id);
    if (!space) return true;
    const key = removalKey(space, row.id), page = removed.get(key);
    if (!page) return true;
    if (row.kind === "event" && row.data.birth_record === true) terminal.add(key);
    const prior = before.get(row.id);
    const unchanged = (!page.has_more || deletedRecords.has(key)) && prior &&
      prior.space_id === row.space_id && prior.generation === row.generation &&
      prior.revision === row.revision;
    if ((unchanged || terminal.has(key)) &&
        (row.generation === undefined || page.generation === row.generation)) return false;
    removed.delete(key);
    return true;
  });
  if (!removed.size) return state;
  // Invalidate older reads without blocking a fresh GET on an
  // ambiguous move. The next ordered pull still owns the cursor.
  let ambiguous = false;
  for (const [key, page] of removed) {
    if (page.has_more && !terminal.has(key) && !deletedRecords.has(key)) {
      removed.delete(key);
      ambiguous = true;
    }
  }
  for (const key of removed.keys()) kept?.add(key);
  const retained = [...(state.removed ?? []).filter(key => !removed.has(key)), ...removed.keys()];
  return { ...state, records, removed: retained.slice(-removedKept),
    laborArrivalVersion: (state.laborArrivalVersion ?? 0) + 1,
    calendarVersion: (state.calendarVersion ?? 0) + 1,
    ...(ambiguous || retained.length > removedKept ? { removalHistoryVersion: (state.removalHistoryVersion ?? 0) + 1 } : {}),
  };
}
const removalKey = (space: string, id: string) => `${space}:${id}`;
// A direct editor read can outlive the bounded removal history. Notify open
// editors only after a page commits, scoped to this account session.
type RemovalListener = (page: ChangesPage, kept?: ReadonlySet<string>) => void;
const listeners = new WeakMap<object, Set<RemovalListener>>();
export function observeRemovals(api: object, id: string, invalidate: (space: string) => void) {
  const active = listeners.get(api) ?? new Set<RemovalListener>();
  // A move out can be followed by a move back on the next page of a reset.
  // Only the last event in the completed pass settles this record's absence.
  const pending = new Set<string>();
  const listener: RemovalListener = (page, kept) => {
    if (page.reset) {
      pending.delete(page.id);
      return;
    }
    if (kept) {
      if (kept.has(removalKey(page.id, id))) invalidate(page.id);
      return;
    }
    for (const item of page.items) {
      if (item.id !== id) continue;
      if (item.removed && item.entity === "record") {
        // A deleted record is definitive even when the next page never arrives.
        pending.delete(page.id);
        invalidate(page.id);
      } else if (item.removed && !item.entity) pending.add(page.id);
      else if (!item.removed && item.entity === "record") pending.delete(page.id);
    }
    if (!page.has_more && pending.delete(page.id)) invalidate(page.id);
  };
  listeners.set(api, active);
  active.add(listener);
  return () => { active.delete(listener); };
}
export function reportRemovals(api: object, answer: ChangesAnswer, kept?: ReadonlySet<string>) {
  const active = listeners.get(api);
  if (!active?.size) return;
  for (const page of answer.spaces) for (const listener of active) listener(page, kept);
}

/** Whether the API said this row was removed from this space. A move out of another one says nothing about this one. */
export const removedFrom = (state: Pick<DeviceState, "removed">, space: string | undefined, id: string) => !!space && !!state.removed?.includes(removalKey(space, id));

function withoutStaleVisit(row: BabyRecord, children: ReadonlyMap<string, number>) {
  const link = row.labor_association;
  if (link?.visit_id !== null ||
      children.get(removalKey(link.child_space_id, link.child_id)) !== link.child_generation) return row;
  const { labor_association: _, ...original } = row;
  return original;
}

/** The restore POST itself confirms this entry is back. Only reads started
 * afterwards may use that confirmation, and a newer removal always wins. */
export function confirmedBirthRestore(start: DeviceState, state: DeviceState, row: BabyRecord) {
  if (!isBirthEntry(row) || row.cache_partial || !row.space_id || row.generation === undefined ||
      start.laborArrivalVersion !== state.laborArrivalVersion ||
      !state.bootstrap?.spaces?.some(space => space.id === row.space_id && space.generation === row.generation) ||
      !readStillFits(state, start.bootstrap ?? {}, readAccessKey(start.bootstrap), start.changes?.access)) return state;
  // Confirmation can invalidate a feed page already in flight. Persist the
  // confirmed copy now so it is available offline even if sync cannot retry.
  const prior = state.records.find(item => item.id === row.id);
  if (prior && (prior.space_id !== row.space_id || prior.generation !== row.generation)) return state;
  const key = removalKey(row.space_id, row.id);
  const restored = prior && (prior.revision > row.revision || (prior.revision === row.revision && !prior.cache_partial))
    ? prior : row;
  let records = restored === prior ? state.records : replaceRecord(state.records, restored);
  if (restored.kind === "journal" && restored.child_id && isLaborArrivalStep(restored.data.birth_step)) {
    const children = new Map([[removalKey(row.space_id, restored.child_id), row.generation]]);
    records = records.map(item => item === restored ? item : withoutStaleVisit(item, children));
  }
  return {
    ...state, removed: state.removed?.filter(item => item !== key),
    records,
    // Restoring a paper updates a live event. Keep the feed running
    // so a concurrent whole-event deletion wins. Only clearing a removal
    // or restoring a Journal step invalidates older arrival reads.
    ...(row.kind === "journal" || state.removed?.includes(key) ? {
      laborArrivalVersion: (state.laborArrivalVersion ?? 0) + 1,
    } : {}),
    ...(row.kind === "event" ? { calendarVersion: (state.calendarVersion ?? 0) + 1 } : {}),
  };
}

/** Journal, visit and recent lists can finish after the ordered feed.
 * A removed entry needs confirmation from the feed or a successful restore. */
export function currentListRows(state: DeviceState, items: readonly BabyRecord[], arrivalVersion: number | undefined) {
  const cached = new Map(state.records.map((row) => [row.id, row]));
  return items.filter((row) =>
    !isBirthEntry(row) ||
    (arrivalVersion === state.laborArrivalVersion &&
      !removedFrom(state, spaceOf(row, state.bootstrap?.personal_space_id), row.id))
  ).map((row) => {
    const prior = cached.get(row.id);
    return prior && prior.space_id === row.space_id && prior.generation === row.generation &&
      prior.revision > row.revision ? prior : row;
  });
}

/** The families an answer has a page for that this phone's bootstrap doesn't list (none when no spaces are listed at all). */
export function unlistedSpaces(state: Pick<DeviceState, "bootstrap">, answer: Pick<ChangesAnswer, "spaces">) {
  if (!spacesLive(state.bootstrap)) return [];
  const listed = new Set(state.bootstrap!.spaces!.map((space) => space.id));
  return answer.spaces.filter((page) => !listed.has(page.id)).map((page) => page.id);
}
/**
 * What `/changes` said, on this phone's copy. Removals only count in the space they came from: a move shows up as gone
 * from one space and new in another, in either order. Queued changes and drafts are never touched: a removal can be a
 * move, so it settles nothing. A delete waiting on "Still delete?" is only marked for the sync loop to read the row again.
 */
export function applyChanges(state: DeviceState, answer: ChangesAnswer, uuid: () => string): { state: DeviceState; changed: boolean; more: boolean; unknown?: string[] } {
  // An answer that names a family the bootstrap doesn't list (one just made or joined, whose bootstrap is still on its way) is held back WHOLE: nothing of it is taken in (no rows, no
  // cursor, access, removal, `more` or reset mark), because half an answer is never a real state of the family (a baby's move out of one space and into that one would be seen
  // half way, and the baby, its contractions or its alert lost or doubled). The pull reads the bootstrap again and asks again from the same place.
  const unknown = unlistedSpaces(state, answer);
  if (unknown.length) return { state, changed: false, more: false, unknown };
  const personal = state.bootstrap?.personal_space_id,
    memberships = { ...state.changes?.memberships }, cursor = { ...state.changes?.cursor }, access = { ...state.changes?.access }, removed: string[] = [], resync = new Set(state.changes?.resync), moreSpaces = new Set(state.changes?.moreSpaces);
  let next = state, changed = false, more = answer.has_more;
  for (const space of answer.removed_space_ids) {
    const left = withoutFamily(next, space, uuid);
    changed = true;
    next = left;
    delete cursor[space];
    delete access[space];
    delete memberships[space];
    resync.delete(space);
    moreSpaces.delete(space);
  }
  const restored = new Set<string>();
  const arrivalChildren = new Map<string, number>();
  let arrivalChanged = false, calendarChanged = false;
  const rows = new Map(next.records.map((row) => [row.id, row]));
  let children = next.bootstrap?.children ?? [];
  for (const page of answer.spaces) {
    if (page.membership_key) memberships[page.id] = page.membership_key;
    else delete memberships[page.id];
    access[page.id] = page.access_version;
    cursor[page.id] = page.cursor;
    // A reset drops the family's babies and rows and sends them again over the pages that follow: until the last, they're on their way, not gone.
    if (page.reset) resync.add(page.id);
    else if (!page.has_more) resync.delete(page.id);
    // Which families have pages still to come, one by one: a stalled pass in one family says nothing about another's rows.
    if (page.has_more) moreSpaces.add(page.id); else moreSpaces.delete(page.id);
    if (page.reset) {
      // A reset evicts records without individual removal markers.
      arrivalChanged = calendarChanged = true;
      for (const [id, row] of rows) if (spaceOf(row, personal) === page.id) rows.delete(id);
      children = children.filter((child) => spaceOf(child, personal) !== page.id);
      changed = more = true;
      continue;
    }
    if (page.id === personal && !page.has_more && next.laborLinkRefresh?.awaitingPersonalPage) {
      const { awaitingPersonalPage: _, ...laborLinkRefresh } = next.laborLinkRefresh;
      next = { ...next, laborLinkRefresh };
      changed = true;
    }
    for (const item of page.items) {
      if (item.removed) {
        const key = removalKey(page.id, item.id);
        restored.delete(key);
        removed.push(key);
        if (next.outbox.some((m) => askingAgain(m) && m.type === "delete" && m.record.id === item.id && (m.space_id ?? spaceOf(m.record, personal)) === page.id)) {
          next = { ...next, outbox: next.outbox.map((m) => (askingAgain(m) && m.type === "delete" && m.record.id === item.id ? { ...m, recheck: true } : m)) };
          changed = true;
        }
        const row = rows.get(item.id);
        if (row?.kind === "event") calendarChanged = true;
        if (row && spaceOf(row, personal) === page.id) { rows.delete(item.id); changed = true; }
        const child = children.find((known) => known.id === item.id);
        if (child && spaceOf(child, personal) === page.id) { children = children.filter((known) => known !== child); changed = true; }
      } else if (item.entity === "record") {
        // Routines come from their own snapshot, which also sets their reminders.
        if (item.kind === "routine") continue;
        const { seq: _, entity: __, ...row } = item, prior = rows.get(row.id);
        // A delete and restore between pulls appear as just the current row.
        // Even a cached copy at this revision may have come from a later read.
        if (row.kind === "event" || prior?.kind === "event") calendarChanged = true;
        if (isBirthEntry(row) || (prior && isBirthEntry(prior))) arrivalChanged = true;
        // A paginated record read may predate the delete. Only the ordered
        // change feed can confirm that a previously removed birth entry is back.
        if (isBirthEntry(row) && !row.cache_partial &&
            row.space_id === page.id && row.generation === page.generation) {
          restored.add(removalKey(page.id, row.id));
          // A child can arrive later in this snapshot. This only invalidates
          // a cached result. Applying a new link still requires the live child.
          if (row.kind === "journal" && row.child_id && isLaborArrivalStep(row.data.birth_step)) {
            arrivalChildren.set(removalKey(page.id, row.child_id), page.generation);
          }
        }
        if (prior && prior.revision > row.revision) continue;
        rows.set(row.id, row);
        changed = true;
      } else if (item.entity === "child") {
        const updated = mergeFeedChild(state, children, item);
        if (updated === children) continue;
        children = updated;
        changed = true;
      }
    }
  }
  // A restored arrival can make a previously null visit resolvable again.
  // Drop only the old projection so reconciliation requests fresh authorization.
  if (arrivalChildren.size) {
    const cached = new Set(state.records);
    for (const [id, row] of rows) {
      if (!cached.has(row)) continue;
      const original = withoutStaleVisit(row, arrivalChildren);
      if (original === row) continue;
      rows.set(id, original);
      changed = true;
    }
  }
  // A baby the API said is gone takes its alert with it, once all the pages are in and it still isn't here: a baby that only moved between spaces (removed from
  // one, sent in the other, in either order or across passes) keeps it, and one merely missing from a partial snapshot has no removal on record, so keeps it too.
  // Only once nothing is coming: no pass has pages left and no family is still being sent again (another space's page finishing doesn't settle that).
  const everRemoved = [...(next.removed ?? []), ...removed], alerts = !more && resync.size === 0 && next.laborAlerts
    ? Object.fromEntries(Object.entries(next.laborAlerts).filter(([id]) => children.some((child) => child.id === id) || !everRemoved.some((key) => key.endsWith(`:${id}`)))) : undefined;
  // Once a key is evicted, a later restore can shrink the history again.
  // Advance the read clock at eviction, while the loss is observable.
  const retained = everRemoved.filter(key => !restored.has(key));
  const refreshed: DeviceState = {
      ...next,
      ...(alerts && Object.keys(alerts).length !== Object.keys(next.laborAlerts!).length ? { laborAlerts: alerts } : {}),
      // `more` is only a mark with spaces listed (`sanitizeFamilyAccess` strips it otherwise, and an answer that says more without moving on must read as unchanged).
      // The pull loop compares these field by field (`sameChanges`), so the order they're written in means nothing.
      changes: { cursor, access, ...(Object.keys(memberships).length ? { memberships } : {}), ...(more && spacesLive(next.bootstrap) ? { more: true, moreSpaces: [...moreSpaces] } : {}), ...(resync.size ? { resync: [...resync] } : {}) },
      // A move out and back can share one page. The last event in that space wins.
      ...(removed.length || (restored.size && next.removed?.length) ? {
        removed: retained.slice(-removedKept),
      } : {}),
      ...(answer.spaces.some(page => page.reset) || retained.length > removedKept
        ? { removalHistoryVersion: (next.removalHistoryVersion ?? 0) + 1 } : {}),
      ...(calendarChanged || retained.length > removedKept ? { calendarVersion: (next.calendarVersion ?? 0) + 1 } : {}),
      ...(removed.length || arrivalChanged ? { laborArrivalVersion: (next.laborArrivalVersion ?? 0) + 1 } : {}),
      records: changed ? [...rows.values()].sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at)) : next.records,
      ...(next.bootstrap && children !== next.bootstrap.children ? { bootstrap: { ...next.bootstrap, children } } : {}),
  };
  const resumed = retryVisitLinks(refreshed, state);
  // Dropping an alert is a change to what's on screen too.
  const pruned = !!alerts && Object.keys(alerts).length !== Object.keys(next.laborAlerts!).length;
  return { changed: changed || pruned || resumed !== refreshed, more, state: resumed };
}
