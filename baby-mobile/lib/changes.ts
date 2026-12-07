import type { BabyRecord, Child, DeviceState } from "./models";
import { askingAgain, withoutFamily, retryVisitLinks } from "./outbox";
import { spaceOf, spacesLive } from "./spaces";

/** A row as `/changes` sends it, or just its id once it's gone. */
export type ChangeItem = { id: string; seq: number } & (
  | { removed: true; entity?: undefined }
  | ({ entity: "record"; removed?: undefined } & BabyRecord)
  | ({ entity: "child"; removed?: undefined } & Child)
  | { entity: "attachment" | "import" | "conversation" | "message" | "capture" | "credential"; removed?: undefined; [key: string]: unknown }
);
export interface ChangesPage {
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
  const same = (x: Record<string, number> | undefined, y: Record<string, number> | undefined) => { const xs = Object.keys(x ?? {}), ys = Object.keys(y ?? {}); return xs.length === ys.length && xs.every((key) => x![key] === y?.[key]); };
  const list = (x: string[] | undefined) => [...(x ?? [])].sort().join("\0");
  return same(a?.cursor, b?.cursor) && same(a?.access, b?.access) && !!a?.more === !!b?.more && list(a?.moreSpaces) === list(b?.moreSpaces) && (a?.moreSpaces === undefined) === (b?.moreSpaces === undefined) && list(a?.resync) === list(b?.resync);
}
const removedKept = 300;
const removalKey = (space: string, id: string) => `${space}:${id}`;
/** Whether the API said this row was removed from this space. A move out of another one says nothing about this one. */
export const removedFrom = (state: Pick<DeviceState, "removed">, space: string | undefined, id: string) => !!space && !!state.removed?.includes(removalKey(space, id));

/**
 * What `/changes` said, on this phone's copy. Removals only count in the space they came from: a move shows up as gone
 * from one space and new in another, in either order. Queued changes and drafts are never touched: a removal can be a
 * move, so it settles nothing. A delete waiting on "Still delete?" is only marked for the sync loop to read the row again.
 */
export function applyChanges(state: DeviceState, answer: ChangesAnswer, uuid: () => string): { state: DeviceState; changed: boolean; more: boolean; unknown?: string[] } {
  // Never takes in a space the bootstrap doesn't list. A page for a family this phone doesn't know yet (one just made or joined, whose bootstrap is still on its way) is skipped
  // whole: its rows aren't taken in and its cursor and access don't move, so it's asked for again from the start once the bootstrap lists it, or never if it never does (nothing is read
  // that can't be). The move-out half of a baby's move into it (the baby's or its rows' removal from the space it left) is skipped too, as is the removal of any baby this
  // phone has while one is held back: the baby, its contractions and its alert stay where they were until the family is known, so sanitizing can't see the baby as lost.
  // The known spaces carry on as usual.
  const listed = spacesLive(state.bootstrap) ? new Set(state.bootstrap!.spaces!.map((space) => space.id)) : null,
    held = listed ? answer.spaces.filter((page) => !listed.has(page.id)) : [], pages = held.length ? answer.spaces.filter((page) => listed!.has(page.id)) : answer.spaces,
    arriving = new Set(held.flatMap((page) => page.items.map((item) => item.id)));
  const personal = state.bootstrap?.personal_space_id,
    cursor = { ...state.changes?.cursor }, access = { ...state.changes?.access }, removed: string[] = [], resync = new Set(state.changes?.resync), moreSpaces = new Set(state.changes?.moreSpaces);
  let next = state, changed = false, more = held.length ? pages.some((page) => page.has_more) : answer.has_more;
  for (const space of answer.removed_space_ids) {
    const left = withoutFamily(next, space, uuid);
    changed = true;
    next = left;
    delete cursor[space];
    delete access[space];
    resync.delete(space);
    moreSpaces.delete(space);
  }
  const rows = new Map(next.records.map((row) => [row.id, row]));
  let children = next.bootstrap?.children ?? [];
  for (const page of pages) {
    access[page.id] = page.access_version;
    cursor[page.id] = page.cursor;
    // A reset drops the family's babies and rows and sends them again over the pages that follow: until the last, they're on their way, not gone.
    if (page.reset) resync.add(page.id);
    else if (!page.has_more) resync.delete(page.id);
    // Which families have pages still to come, one by one: a stalled pass in one family says nothing about another's rows.
    if (page.has_more) moreSpaces.add(page.id); else moreSpaces.delete(page.id);
    if (page.reset) {
      for (const [id, row] of rows) if (spaceOf(row, personal) === page.id) rows.delete(id);
      children = children.filter((child) => spaceOf(child, personal) !== page.id);
      changed = more = true;
      continue;
    }
    for (const item of page.items) {
      if (item.removed) {
        if (held.length && (arriving.has(item.id) || children.some((child) => child.id === item.id))) continue;
        removed.push(removalKey(page.id, item.id));
        if (next.outbox.some((m) => askingAgain(m) && m.type === "delete" && m.record.id === item.id && (m.space_id ?? spaceOf(m.record, personal)) === page.id)) {
          next = { ...next, outbox: next.outbox.map((m) => (askingAgain(m) && m.type === "delete" && m.record.id === item.id ? { ...m, recheck: true } : m)) };
          changed = true;
        }
        const row = rows.get(item.id);
        if (row && spaceOf(row, personal) === page.id) { rows.delete(item.id); changed = true; }
        const child = children.find((known) => known.id === item.id);
        if (child && spaceOf(child, personal) === page.id) { children = children.filter((known) => known !== child); changed = true; }
      } else if (item.entity === "record") {
        // Routines come from their own snapshot, which also sets their reminders.
        if (item.kind === "routine") continue;
        const { seq: _, entity: __, ...row } = item, prior = rows.get(row.id);
        if (prior && prior.revision > row.revision) continue;
        rows.set(row.id, row);
        changed = true;
      } else if (item.entity === "child") {
        const { seq: _, entity: __, ...child } = item, prior = children.find((known) => known.id === child.id);
        if (prior && prior.revision > child.revision) continue;
        children = [child, ...children.filter((known) => known.id !== child.id)];
        changed = true;
      }
    }
  }
  // A baby the API said is gone takes its alert with it, once all the pages are in and it still isn't here: a baby that only moved between spaces (removed from
  // one, sent in the other, in either order or across passes) keeps it, and one merely missing from a partial snapshot has no removal on record, so keeps it too.
  // Only once nothing is coming: no pass has pages left and no family is still being sent again (another space's page finishing doesn't settle that).
  const everRemoved = [...(next.removed ?? []), ...removed], alerts = !more && resync.size === 0 && next.laborAlerts
    ? Object.fromEntries(Object.entries(next.laborAlerts).filter(([id]) => children.some((child) => child.id === id) || !everRemoved.some((key) => key.endsWith(`:${id}`)))) : undefined;
  const refreshed: DeviceState = {
      ...next,
      ...(alerts && Object.keys(alerts).length !== Object.keys(next.laborAlerts!).length ? { laborAlerts: alerts } : {}),
      // `more` is only a mark with spaces listed (`sanitizeFamilyAccess` strips it otherwise, and an answer that says more without moving on must read as unchanged).
      // The pull loop compares these field by field (`sameChanges`), so the order they're written in means nothing.
      changes: { cursor, access, ...(more && spacesLive(next.bootstrap) ? { more: true, moreSpaces: [...moreSpaces] } : {}), ...(resync.size ? { resync: [...resync] } : {}) },
      ...(removed.length ? { removed: [...(next.removed ?? []), ...removed].slice(-removedKept) } : {}),
      records: changed ? [...rows.values()].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)) : next.records,
      ...(next.bootstrap && children !== next.bootstrap.children ? { bootstrap: { ...next.bootstrap, children } } : {}),
  };
  const resumed = retryVisitLinks(refreshed, state);
  // Dropping an alert is a change to what's on screen too.
  const pruned = !!alerts && Object.keys(alerts).length !== Object.keys(next.laborAlerts!).length;
  return { changed: changed || pruned || resumed !== refreshed, more, state: resumed, ...(held.length ? { unknown: held.map((page) => page.id) } : {}) };
}
