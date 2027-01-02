import * as Crypto from "expo-crypto";
import type { useBaby } from "./context";
import { reduceFeed, retimedActions, runningFeed } from "./feed-reducer";
import { prepareFeed } from "./feed-timing";
import { doctorLine, isStoolCall } from "./doctor-line";
import { repeatsBody } from "./journal-title";
import { kindName, type AskChange, type AskChangeFields, type AskChangeKept, type BabyRecord, type DeviceState, type EditorDraft, type Mutation, type RecordData, type RecordWrite } from "./models";
import { doseNear } from "./medicine-checks";
import { mutationRecordIds } from "./mutation-chain";
import { addMutation, heldUntil, inheritedFiles, pendingRecords, queueRemovedUploads, withoutQueued } from "./outbox";
import { takeable, withoutSaved } from "./quick-care";
import { checkLockScreen, noTimer } from "./running-feed";
import { choiceFor, familySpaces, fittingChild, stampedDraft } from "./spaces";
import { spitUpCall } from "./spit-up";
import { withFittingVisit, withVisitLink } from "./visits";

/**
 * Saving what Ask prepared (api/app/domains/baby/ask_changes.py). Ask never writes: her tap on Save queues each change
 * here through the outbox, exactly as if she had typed it, so it works offline, reaches the other phone and can be undone.
 * A change is saved only over the values its card showed. If the entry has moved on, nothing is saved and she's told.
 */

type Account = Pick<ReturnType<typeof useBaby>, "api" | "commit" | "owner" | "state" | "sync"> & { latest?: () => DeviceState; careStopped?: (recordId: string) => boolean | null };
/** How long after Save the card still offers Undo. After that the entry's own page changes or deletes it. */
export const undoFor = 60 * 60_000;
export const changedSince = "This entry changed since Ask read it. Nothing was saved. Ask again to use what it says now.";
export const cantUndo = "Something here changed since you saved it, so nothing was undone. Open the entry to change it.";
const cantGoThere = "That visit is kept somewhere this can’t go with it, so nothing was saved. Ask again without the visit.";
const wouldEndFeed = "A feed is running for this baby, and saving this one would end it. End that one first.";
const alreadyFeeding = "A feed is already running for this baby. Switch sides or end that one instead.";
const cantRun = "A breastfeed was logged after this one starts, so its timer can’t run. Ask again to log it whole.";
const moved = "Who would see this changed just now, so nothing was saved. Check the card again.";
const notHeld = "You can’t change that from this phone any more. Nothing was saved.";

const instant = /^\d{4}-\d{2}-\d{2}T\d/;
const empty = (value: unknown) => value === undefined || value === null || value === false || value === "" || value === "none" || (Array.isArray(value) && !value.length);
/** The same value however it's kept: an emptied field may be null, missing or none, and a time may have any offset. */
export function alike(a: unknown, b: unknown): boolean {
  if (empty(a) || empty(b)) return empty(a) && empty(b);
  if (typeof a === "string" && typeof b === "string") return a === b || (instant.test(a) && instant.test(b) && Date.parse(a) === Date.parse(b));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, at) => alike(item, b[at]));
  if (typeof a !== "object" || typeof b !== "object" || Array.isArray(a) || Array.isArray(b)) return a === b;
  const one = a as Record<string, unknown>, two = b as Record<string, unknown>;
  return [...new Set([...Object.keys(one), ...Object.keys(two)])].every((key) => alike(one[key], two[key]));
}
const tapIds = (data: RecordData) => (data.actions ?? []).map((tap) => tap.id);
/** Whether an entry stands at these values. Its other fields, a photo added since say, aren't this change's to judge. */
export function holds(row: Pick<BabyRecord, "title" | "body" | "child_id" | "occurred_at" | "data">, { data, ...own }: AskChangeFields) {
  return (Object.keys(own) as (keyof typeof own)[]).every((key) => alike(row[key], own[key])) &&
    // The API adds to each tap the revision it made, so a tap is known by its id.
    Object.entries(data).every(([key, value]) => key === "actions" ? alike(tapIds(row.data), tapIds(data)) : alike((row.data as Record<string, unknown>)[key], value));
}
/** A new entry that starts a feed's timer. */
export const startsFeed = (change: AskChange) => change.action === "add" && !!change.entry?.data?.actions?.length;
const tapIsIn = (row: BabyRecord, change: AskChange) => tapIds(row.data).includes(change.id);
/** The feed is still just as the tap's card had it, and no newer one has taken its place, which only this phone may know yet. */
const awaitsTap = (rows: readonly BabyRecord[], row: BabyRecord, change: AskChange) => row.data.state === "running" && alike(tapIds(row.data), change.taps) &&
  runningFeed(rows.includes(row) ? rows : [...rows, row], row.child_id)?.record.id === row.id;
/** A tap this version can show and send whole. */
const wholeTap = ({ tap, taps }: AskChange) => !!tap && ["switch", "pause", "resume", "finish"].includes(tap.action) && Number.isFinite(Date.parse(tap.at)) &&
  (tap.action !== "switch" || tap.side === "left" || tap.side === "right") && Array.isArray(taps);

export type ChangeStatus = "open" | "saved" | "undone" | "removed" | "changed" | "unknown";
/**
 * Where a prepared change stands. What she did on this phone is kept; on another phone, or after a reinstall, the entry
 * itself says. `unknown` is a kind this version of the app can't show, so it doesn't offer to save it.
 */
export function changeStatus(state: DeviceState, change: AskChange, rows: readonly BabyRecord[] = pendingRecords(state)): ChangeStatus {
  const kept = state.askChanges?.[change.id];
  if (kept) return kept.state;
  if (!kindName[change.kind] || !["add", "edit", "delete", "tap"].includes(change.action) || (change.action === "tap" && !wholeTap(change))) return "unknown";
  const row = rows.find((one) => one.id === change.record_id);
  if (change.action === "add") return row ? "saved" : "open";
  // One this phone doesn't hold is read when she saves.
  if (!row) return "open";
  if (change.action === "delete") return row.revision === change.revision ? "open" : "changed";
  if (change.action === "tap") return tapIsIn(row, change) ? "saved" : awaitsTap(rows, row, change) ? "open" : "changed";
  return holds(row, change.now!) ? "saved" : holds(row, change.was!) ? "open" : "changed";
}

/**
 * Whether a new entry still stands as its card had it: at its first revision, so nobody has added a photo or anything else
 * its card never had. A visit's link may have come off where it was saved (`addedDraft`).
 */
export const standsAsAdded = (row: BabyRecord, change: AskChange) => (row.revision ?? 0) <= 1 && holds(row, { title: change.title, body: change.entry!.body, occurred_at: change.occurred_at,
  data: row.data.event_id ? change.entry!.data : { ...change.entry!.data, event_id: null } });

/**
 * A new entry as the editor would hold it, in the space it goes to and on its visit only where the API lets it be: a
 * question of hers can't sit on a visit it doesn't fit. Null if this phone no longer has that place.
 */
export function addedDraft(state: DeviceState, change: AskChange, owner: string, rows: readonly BabyRecord[] = pendingRecords(state)): EditorDraft | null {
  const draft: EditorDraft = { id: change.record_id, kind: change.kind, title: change.title, body: change.entry!.body, child_id: change.child_id,
    occurred_at: change.occurred_at, data: change.entry!.data, files: [], ...(change.just_me === undefined ? {} : { shared: !change.just_me }) };
  const { bootstrap } = state, family = familySpaces(bootstrap)[0];
  // Just me is her own space, whatever her part in the family. And a list isn't asked who sees it as it's written, so sharing one is said outright.
  const listed = family && change.just_me ? { ...draft, space_id: bootstrap!.personal_space_id }
      : draft.kind === "routine" && draft.shared && family?.role === "parent" ? { ...draft, space_id: family.id } : draft,
    stamped = stampedDraft(state, undefined, listed),
    placed = stamped?.kind === "routine" && stamped.space_id ? { ...stamped, shared: stamped.space_id !== bootstrap?.personal_space_id } : stamped;
  // Kept to herself, an entry can't name a baby who's the family's. The card says so before she saves (`whoSees`).
  if (!placed || !bootstrap) return placed;
  const fits = fittingChild(bootstrap, placed), home = bootstrap.children.find((child) => child.id === fits)?.space_id;
  // A caregiver isn't asked who sees it, so that alone leaves the baby on. Only a journal entry of hers may name one kept elsewhere.
  const fitted = { ...placed, child_id: placed.kind !== "journal" && home && placed.space_id && home !== placed.space_id ? null : fits };
  return fitted.data.event_id ? withVisitLink(withFittingVisit(fitted, rows, owner), rows, bootstrap.personal_space_id, fitted.data.event_id) : fitted;
}
/** Where Edit keeps a new entry until she saves it there. */
const slotPrefix = "ask-change:";
export const editSlot = (change: AskChange) => `${slotPrefix}${change.id}`;
/**
 * A new entry as Edit opens it, just as its card has it. A question's title is left for the editor to take from its words,
 * so it follows what she writes, and one on no visit says so, or the editor would pick the next one for her.
 */
export function editorDraft(state: DeviceState, change: AskChange, owner: string, rows?: readonly BabyRecord[]): EditorDraft | null {
  const draft = addedDraft(state, change, owner, rows);
  if (draft?.kind !== "question") return draft;
  return { ...draft, title: repeatsBody(draft.title, draft.body) ? "" : draft.title, data: draft.data.event_id || draft.data.own_event_id ? draft.data : { ...draft.data, event_id: null } };
}
/**
 * The doses in a card that are close to another of the same medicine: one already logged, unless the card deletes it, or
 * one saved with it (no `last`). `key` is that pair, so an answer covers only what she was asked.
 */
export function secondDoses(state: DeviceState, changes: readonly AskChange[], owner: string) {
  const leaving = new Set(changes.flatMap((change) => change.action === "delete" ? [change.record_id] : [])), together: EditorDraft[] = [],
    here = pendingRecords(state).filter((row) => !leaving.has(row.id));
  return changes.flatMap((change) => {
    const added = change.action === "add" ? editorDraft(state, change, owner) : null;
    if (!added) return [];
    const last = doseNear(here, added), twin = last ? undefined : doseNear(together, added);
    together.push(added);
    return last || twin ? [{ key: `${change.id}:${(last ?? twin)!.id}`, name: added.title, last }] : [];
  });
}
/** She changed it in the editor and left without saving. Saving the card would leave out what she wrote, so it waits for her. */
export function leftInEditor(state: DeviceState, change: AskChange, owner: string, rows?: readonly BabyRecord[]) {
  const left = state.drafts[editSlot(change)], made = left && editorDraft(state, change, owner, rows),
    says = (draft: EditorDraft) => ({ title: draft.title.trim(), body: draft.body.trim(), child_id: draft.child_id, occurred_at: draft.occurred_at, data: draft.data,
      shared: choiceFor(state.bootstrap, draft)?.shared });
  return !!made && (!!left.files.length || !alike(says(left), says(made)));
}
/** Who will see a new entry, only where she'd be asked (care logs go with their baby), and what can't go along with it. */
export function whoSees(state: DeviceState, change: AskChange, owner: string, rows?: readonly BabyRecord[]) {
  const draft = change.action === "add" ? addedDraft(state, change, owner, rows) : null, choice = draft && choiceFor(state.bootstrap, draft),
    offVisit = !!draft && offItsVisit(change, draft), unassigned = !!draft && !!change.child_id && !draft.child_id;
  return choice || offVisit || unassigned ? { seen: !choice ? null : choice.shared ? "Family" : "Just me", unassigned, offVisit } : null;
}
const offItsVisit = (change: AskChange, draft: EditorDraft) => !!change.entry!.data.event_id && !draft.data.event_id && !draft.data.own_event_id;

/** How far ahead of this phone the other one's clock may be, as the API allows. */
const clockSlack = 60_000;
/** The feed as it is with these values, sent the way the editor sends one: a start keeps the timer's end, and a length given replaces the timer. */
function timedFeed(row: BabyRecord, next: RecordWrite, keepsTimer: boolean, now: Date): RecordWrite {
  const { actions, state, end_at, ...data } = next.data;
  if (next.data.method !== "breast") return { ...next, data };
  const same = alike(row.occurred_at, next.occurred_at) && (["side", "duration_minutes"] as const).every((key) => alike(row.data[key], data[key]));
  if (same || (!actions?.length && !end_at)) return next;
  const timing = alike(row.occurred_at, next.occurred_at) && alike(row.data.duration_minutes, data.duration_minutes);
  // Only its side: with no taps left to follow, its end and length stay just as they are.
  if (timing && !actions?.length) return next;
  if (state !== "finished" && actions?.length && !end_at) // Its end was never tapped, and the API won't take one with it.
    return keepsTimer && alike(row.data.side, data.side) ? { ...next, data: { ...next.data, actions: retimedActions(actions, next.occurred_at) } }
      : { ...next, data: { ...data, state: "finished" } };
  const ended = keepsTimer || timing ? reduceFeed(actions)?.end_at : undefined,
    { files: _, ...timed } = prepareFeed({ ...next, files: [], ...(ended ? { data: { ...next.data, end_at: ended } } : {}),
      feed_timing: { start: next.occurred_at, ...(ended ? { end: ended } : { minutes: data.duration_minutes ?? undefined }) } } as EditorDraft, new Date(now.getTime() + clockSlack));
  return timed as RecordWrite;
}
/** An entry with a change's values over it, and everything else as it is. */
export function amended(row: BabyRecord, { data, ...own }: AskChangeFields, keepsTimer: boolean, now = new Date()): RecordWrite {
  const next: RecordWrite = { ...row, ...own, data: { ...row.data, ...data } as RecordData };
  return row.kind === "feeding" ? timedFeed(row, next, keepsTimer, now) : next;
}

const queued = (state: DeviceState, mutation: Mutation) => {
  const next = addMutation(state, mutation);
  if (next === state) throw Error(notHeld);
  return next;
};
const noted = (state: DeviceState, ids: readonly string[], to: Omit<AskChangeKept, "at">, now: Date): DeviceState["askChanges"] =>
  Object.fromEntries([...Object.entries(state.askChanges ?? {}).filter(([id]) => !ids.includes(id)), ...ids.map((id) => [id, { ...to, at: now.toISOString() }] as const)].slice(-200));
/** What she did with these, and nothing left of them in the editor. */
const kept = (state: DeviceState, changes: readonly AskChange[], to: AskChangeKept["state"], now: Date): DeviceState => queueRemovedUploads(state, { ...state,
  drafts: Object.fromEntries(Object.entries(state.drafts).filter(([slot]) => !changes.some((change) => editSlot(change) === slot))),
  askChanges: noted(state, changes.map((change) => change.id), { state: to }, now) });
/** Saved from Edit, in the same write: its card must never offer it again, even once she's deleted it, nor undo what she wrote there. */
export const savedInEditor = (state: DeviceState, slot: string, mutation: string, now = new Date()): Partial<DeviceState> =>
  slot.startsWith(slotPrefix) ? { askChanges: noted(state, [slot.slice(slotPrefix.length)], { state: "saved", mutation }, now) } : {};

function added(state: DeviceState, change: AskChange, owner: string, rows: readonly BabyRecord[], offVisit: boolean, visit?: BabyRecord): Mutation {
  const draft = addedDraft(state, change, owner, visit ? [...rows, visit] : rows);
  if (!draft) throw Error(notHeld);
  // Its card didn't say so: this phone only met the visit, or saw it move, as she saved.
  if (offItsVisit(change, draft) && !offVisit) throw Error(cantGoThere);
  const { files: _, shared: __, space_id, generation, ...record } = draft, at = Date.parse(record.occurred_at);
  const write: RecordWrite = { ...record, kind: change.kind };
  if (change.kind === "feeding" && record.data.method === "breast") {
    const feed = runningFeed(rows, record.child_id);
    if (startsFeed(change)) {
      noTimer(state, record.child_id);
      if (feed) throw Error(alreadyFeeding);
      // One the API hasn't accepted yet will still take the timer's place there.
      if (runningFeed([...rows, write as BabyRecord].map((row) => ({ ...row, preserve_running_feed: undefined })), record.child_id)?.record.id !== record.id) throw Error(cantRun);
    } else if (feed && at >= Math.min(Date.parse(feed.started_at), Date.parse(feed.record.occurred_at)))
      throw Error(wouldEndFeed);
    else write.preserve_running_feed = true;
  }
  if (change.kind === "sleep" && !record.data.end_at && rows.some((row) => row.kind === "sleep" && row.child_id === record.child_id && !row.data.end_at))
    throw Error("A sleep is already running for this baby. End that one first.");
  return { id: change.id, generation: generation ?? state.bootstrap!.generation, type: "save", ...(space_id ? { space_id } : {}), record: write, files: [], held_create: true };
}

const visitOf = (change: AskChange) => (change.action === "add" && (change.entry!.data.event_id as string | null | undefined)) || "";
/** An edit over the entry as this phone has it now, unless its feed is on the timer, or would end one that is. */
function edited(state: DeviceState, change: AskChange, row: BabyRecord, rows: readonly BabyRecord[], generation: number, now: Date): Mutation {
  const record = amended(row, change.now!, !!change.keeps_timer, now);
  if (row.kind === "feeding") {
    if (runningFeed(rows, row.child_id)?.record.id === row.id) throw Error("This feed’s timer is running. End it on Today first.");
    const feed = record.data.method === "breast" && (row.data.method !== "breast" || !alike(row.occurred_at, record.occurred_at) || row.child_id !== record.child_id)
      ? runningFeed(rows, record.child_id) : undefined;
    if (feed && Date.parse(record.occurred_at) >= Date.parse(feed.record.occurred_at)) throw Error(wouldEndFeed);
  }
  return { id: change.id, generation, type: "save", ...(row.space_id ? { space_id: row.space_id } : {}), record, files: inheritedFiles(state, row.id), marks_sent: true };
}
/** How long a tap waits to hear how its feed stands before it's saved without. */
const askFor = 4000;
/**
 * The other phone may have tapped since, and this one not know: a tap from an old card, an end above all, would take what
 * came after it off the feed. Offline, or too slow to say, it's saved as a tap on Today would be.
 */
async function tappedElsewhere(b: Account, change: AskChange) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), askFor); });
  const asked = async () => { try { return await b.api.record(change.record_id); } catch { return undefined; } };
  const row = await Promise.race([asked(), slow]);
  clearTimeout(timer);
  return !!row && !tapIsIn(row, change) && (row.data.state !== "running" || tapIds(row.data).some((id) => !change.taps?.includes(id)));
}
/** Off the phone or changed first, so what's new meets what is left: a sleep can start once the one before it has ended. */
const turn = { delete: 0, tap: 1, edit: 1, add: 2 } as const;

/**
 * Save these changes in one write: all of them, or none and why. Each is queued under its own id, so a second tap or a
 * retry can't save it twice. Deletes and a timer's taps wait on this phone for `hold`, as they always do, so Undo can
 * take them back. `shown` is the phone as it was when she tapped Save, whose card she agreed to.
 */
export async function saveAskChanges(b: Account, changes: readonly AskChange[], hold: number, now = new Date(), shown = b.latest?.() ?? b.state) {
  const began = Date.now(), here = pendingRecords(shown), read = new Map<string, BabyRecord>(),
    place = (state: DeviceState, change: AskChange) => { const draft = addedDraft(state, change, b.owner, here); return [draft?.space_id, draft?.child_id]; };
  for (const change of changes)
    if (change.action !== "add" && !here.some((row) => row.id === change.record_id)) read.set(change.record_id, await b.api.record(change.record_id));
  // Where a visit is decides where a question or note can go, once a family has a place of its own.
  if (familySpaces(shown.bootstrap).length) for (const change of changes) {
    const visit = visitOf(change);
    if (visit && !here.some((row) => row.id === visit) && !read.has(visit)) read.set(visit, await b.api.record(visit));
  }
  for (const change of changes) if (change.action === "tap" && !shown.askChanges?.[change.id] && !read.has(change.record_id) && await tappedElsewhere(b, change)) {
    void b.sync(); // Brings this phone the feed as it is, and the card says so.
    throw Error(changedSince);
  }
  // Undo's time starts once everything is read.
  const deletes = changes.filter((change) => change.action === "delete"), hold_until = new Date(now.getTime() + Date.now() - began + hold).toISOString();
  for (const change of changes) if (change.action === "tap") checkLockScreen(b, change.record_id);
  await b.commit((state) => {
    const open = changes.filter((change) => !state.askChanges?.[change.id]).sort((one, two) => turn[one.action] - turn[two.action]);
    // A family can change while an entry is read. What her card said about who sees it is what she agreed to.
    if (open.some((change) => change.action === "add" && !alike(place(state, change), place(shown, change)))) throw Error(moved);
    return kept(open.reduce((next, change) => {
      const rows = pendingRecords(next);
      if (change.action === "add") return rows.some((row) => row.id === change.record_id) ? next : queued(next, added(next, change, b.owner, rows, !!whoSees(shown, change, b.owner, here)?.offVisit, rows.some((row) => row.id === visitOf(change)) ? undefined : read.get(visitOf(change))));
      const row = rows.find((one) => one.id === change.record_id) ?? read.get(change.record_id), generation = row?.generation ?? next.bootstrap!.generation;
      if (!row) throw Error("That entry isn’t on this phone any more. Nothing was saved.");
      if (change.action === "delete") {
        // What the card showed is what goes: not an entry someone has changed since, here or on the other phone.
        if (row.revision !== change.revision || next.outbox.some((m) => mutationRecordIds(m).includes(row.id))) throw Error(changedSince);
        return queued(next, { id: change.id, generation, type: "delete", record: row, hold_until,
          ...(deletes.length > 1 ? { batch: deletes[0].id, batch_size: deletes.length } : {}) });
      }
      if (change.action === "tap") {
        if (tapIsIn(row, change)) return next;
        if (!awaitsTap(rows, row, change)) throw Error(changedSince);
        return queued(next, { id: change.id, generation, type: "feed_action", record_id: row.id, ...(row.space_id ? { space_id: row.space_id } : {}), action: { ...change.tap!, id: change.id }, hold_until });
      }
      if (holds(row, change.now!)) return next;
      if (!holds(row, change.was!)) throw Error(changedSince);
      return queued(next, edited(next, change, row, rows, generation, now));
    }, state), open, "saved", now);
  });
  void b.sync();
}

/** The queued change that carries it: its own id, the one Edit saved it under, or the private copy Sync made of it. */
function carrier(state: DeviceState, change: AskChange) {
  const held = state.askChanges?.[change.id]?.mutation ?? change.id;
  return state.settled?.[held]?.copied ?? held;
}
/** Its save or delete while it's still on this phone, from its card or from Edit. */
export const waitingChange = (state: DeviceState, change: AskChange) => state.outbox.find((m) => m.id === carrier(state, change));
const outcome = (state: DeviceState, change: AskChange) => state.settled?.[carrier(state, change)];
/** Kept as a private entry of its own, which this card can't open. Until that's gone through, `waitingChange` is the copy. */
export const keptAsCopy = (state: DeviceState, change: AskChange) => state.askChanges?.[change.id]?.state === "saved" && !!state.settled?.[state.askChanges[change.id].mutation ?? change.id]?.copied;
/** She saved it, but it never happened: refused, and then discarded in Sync. An entry still here was never deleted, or is back. */
export function fellThrough(state: DeviceState, change: AskChange, row?: BabyRecord) {
  if (state.askChanges?.[change.id]?.state !== "saved" || waitingChange(state, change)) return false;
  const { discarded, gone } = outcome(state, change) ?? {};
  if (change.action === "tap") return !!discarded && !(row && tapIsIn(row, change));
  return change.action === "delete" ? !!row || (!!discarded && !gone) : !!discarded && !(row && (change.action === "add" || holds(row, change.now!)));
}
/** It came back refused, or can't go until she decides: Sync has it, with why, and Retry and Discard. */
export const stuckChange = (state: DeviceState, change: AskChange) => {
  const m = waitingChange(state, change);
  return !!m && (!!m.error || !!("conflict" in m && m.conflict) || !!m.localOnly || !!m.left_space);
};
/** Whether an entry this phone doesn't hold is known to be gone. Not being here proves nothing: an old one leaves the phone's copy. */
export const knownGone = (state: DeviceState, change: AskChange) => !!outcome(state, change)?.discarded || !!state.removed?.some((key) => key.endsWith(`:${change.record_id}`)) ||
  state.outbox.some((m) => m.type === "delete" && m.record.id === change.record_id);
const others = (state: DeviceState, change: AskChange) => state.outbox.some((m) => m.id !== change.id && mutationRecordIds(m).includes(change.record_id));
/** Her edit, if its request hasn't begun and nothing follows it: taken off the phone, the entry is just what it was, its timer too. */
const unsentEdit = (state: DeviceState, change: AskChange) => state.outbox.some((m) => m.id === change.id && m.type === "save" && !!m.marks_sent && !m.sent && !m.attempts) &&
  !stuckChange(state, change) && !others(state, change);
/** A tap can be taken back only while it waits on this phone, with nothing after it: what the API has of a timer stands. */
function tapHeld(state: DeviceState, change: AskChange, now: number) {
  const last = state.outbox.filter((m) => mutationRecordIds(m).includes(change.record_id)).at(-1);
  return last?.id === change.id && last.type === "feed_action" && !last.sent && !last.attempts && !!heldUntil(last, now);
}
/** Whether every one of these can still be put back exactly: saved here lately, and nothing about it changed since. */
export function undoableChanges(state: DeviceState, changes: readonly AskChange[], now = Date.now(), rows: readonly BabyRecord[] = pendingRecords(state)) {
  return changes.length > 0 && changes.every((change) => {
    const mine = state.askChanges?.[change.id], row = rows.find((one) => one.id === change.record_id);
    if (mine?.state !== "saved" || mine.mutation || stuckChange(state, change) || now - Date.parse(mine.at) > undoFor) return false;
    if (change.action === "delete") return takeable(state.outbox.find((m) => m.id === change.id), now);
    if (change.action === "tap") return tapHeld(state, change, now);
    if (!row) return false;
    // A later edit still on its way would go with a new entry, so it isn't offered then.
    return change.action === "edit" ? holds(row, change.now!) : standsAsAdded(row, change) && !others(state, change);
  });
}
/** Put these back as they were, in one write: all of them, or none. */
export async function undoAskChanges(b: Account, changes: readonly AskChange[], now = new Date()) {
  await b.commit((state) => {
    if (!undoableChanges(state, changes, now.getTime())) throw Error(cantUndo);
    return kept([...changes].reverse().reduce((next, change) => {
      if (change.action === "delete" || change.action === "tap" || (change.action === "edit" && unsentEdit(next, change))) return withoutQueued(next, [change.id]);
      const row = pendingRecords(next).find((one) => one.id === change.record_id)!, id = Crypto.randomUUID(), generation = row.generation ?? next.bootstrap!.generation;
      if (change.action === "add") {
        const { next: without } = withoutSaved(next, row, change.id, { id, generation, label: change.title.trim() || kindName[change.kind] });
        if (without === next) throw Error(notHeld);
        return without;
      }
      return queued(next, { id, generation, type: "save", ...(row.space_id ? { space_id: row.space_id } : {}),
        record: amended(row, change.was!, !!change.keeps_timer, now), files: inheritedFiles(next, row.id) });
    }, state), changes, "undone", now);
  });
  void b.sync();
}
/** She doesn't want this one. Only its card changes. */
export const removeAskChange = (b: Pick<Account, "commit">, change: AskChange, now = new Date()) => b.commit((state) => kept(state, [change], "removed", now));

/** The same call lines the app's own forms show after a worrying entry, for what was just saved. */
export function callFor(state: DeviceState, changes: readonly AskChange[]) {
  const rows = pendingRecords(state), saved = changes.flatMap((change) => {
    const row = change.action === "delete" ? undefined : rows.find((one) => one.id === change.record_id);
    return row ? [{ row, change }] : [];
  });
  return {
    // One that wasn't already said before this change, for its alert: green or yellow first, since only it says where to go. Today has them all.
    spitUp: saved.flatMap(({ row, change }) => {
      const call = row.kind === "spit_up" ? spitUpCall(row, rows) : null;
      return call && !(change.was && spitUpCall({ ...row, ...change.was, data: { ...row.data, ...change.was.data } }, rows) && !change.now?.data.blood && !change.now?.data.bile) ? [{ child: row.child_id ?? null, call }] : [];
    }).sort((a, b) => Number(b.call === "bile") - Number(a.call === "bile"))[0] ?? null,
    fever: saved.find(({ row }) => doctorLine(row, state.bootstrap, rows) === "fever")?.row.child_id ?? null,
    // Each baby it was saved for, by child id, once for each colour. One saved with no baby on it (null) still has the line, with Help in place of a doctor.
    stool: saved.flatMap(({ row }) => {
      const line = doctorLine(row, state.bootstrap, rows);
      return isStoolCall(line) ? [{ child: row.child_id ?? null, line }] : [];
    }).filter((one, at, all) => all.findIndex((other) => other.child === one.child && other.line === one.line) === at),
  };
}
