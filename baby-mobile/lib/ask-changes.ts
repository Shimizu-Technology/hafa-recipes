import * as Crypto from "expo-crypto";
import type { useBaby } from "./context";
import { reduceFeed, retimedActions, runningFeed } from "./feed-reducer";
import { prepareFeed } from "./feed-timing";
import { feverCall } from "./fever-call";
import { repeatsBody } from "./journal-title";
import { kindName, type AskChange, type AskChangeFields, type AskChangeKept, type BabyRecord, type DeviceState, type EditorDraft, type Mutation, type RecordData, type RecordWrite } from "./models";
import { mutationRecordIds } from "./mutation-chain";
import { addMutation, inheritedFiles, pendingRecords, withoutQueued } from "./outbox";
import { takeable, withoutSaved } from "./quick-care";
import { choiceFor, fittingChild, stampedDraft } from "./spaces";
import { spitUpCall } from "./spit-up";
import { withFittingVisit, withVisitLink } from "./visits";

/**
 * Saving what Ask prepared (api/app/domains/baby/ask_changes.py). Ask never writes: her tap on Save queues each change
 * here through the outbox, exactly as if she had typed it, so it works offline, reaches the other phone and can be undone.
 * A change is saved only over the values its card showed. If the entry has moved on, nothing is saved and she's told.
 */

type Account = Pick<ReturnType<typeof useBaby>, "api" | "commit" | "owner" | "state" | "sync"> & { latest?: () => DeviceState };
/** How long after Save the card still offers Undo. After that the entry's own page changes or deletes it. */
export const undoFor = 60 * 60_000;
export const changedSince = "This entry changed since Ask read it. Nothing was saved. Ask again to use what it says now.";
export const cantUndo = "Something here changed since you saved it, so nothing was undone. Open the entry to change it.";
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
/** Whether an entry stands at these values. Its other fields, a photo added since say, aren't this change's to judge. */
export function holds(row: Pick<BabyRecord, "title" | "body" | "child_id" | "occurred_at" | "data">, { data, ...own }: AskChangeFields) {
  return (Object.keys(own) as (keyof typeof own)[]).every((key) => alike(row[key], own[key])) &&
    Object.entries(data).every(([key, value]) => alike((row.data as Record<string, unknown>)[key], value));
}

export type ChangeStatus = "open" | "saved" | "undone" | "removed" | "changed" | "unknown";
/**
 * Where a prepared change stands. What she did on this phone is kept; on another phone, or after a reinstall, the entry
 * itself says. `unknown` is a kind this version of the app can't show, so it doesn't offer to save it.
 */
export function changeStatus(state: DeviceState, change: AskChange, rows: readonly BabyRecord[] = pendingRecords(state)): ChangeStatus {
  const kept = state.askChanges?.[change.id];
  if (kept) return kept.state;
  if (!kindName[change.kind] || !["add", "edit", "delete"].includes(change.action)) return "unknown";
  const row = rows.find((one) => one.id === change.record_id);
  if (change.action === "add") return row ? "saved" : "open";
  // One this phone doesn't hold is read when she saves.
  if (!row) return "open";
  if (change.action === "delete") return row.revision === change.revision ? "open" : "changed";
  return holds(row, change.now!) ? "saved" : holds(row, change.was!) ? "open" : "changed";
}

/** Whether a new entry still stands as its card had it. A visit's link may have come off where it was saved (`addedDraft`). */
export const standsAsAdded = (row: BabyRecord, change: AskChange) => holds(row, { title: change.title, body: change.entry!.body, occurred_at: change.occurred_at,
  data: row.data.event_id ? change.entry!.data : { ...change.entry!.data, event_id: null } });

/**
 * A new entry as the editor would hold it, in the space it goes to and on its visit only where the API lets it be: a
 * question of hers can't sit on a visit it doesn't fit. Null if this phone no longer has that place.
 */
export function addedDraft(state: DeviceState, change: AskChange, owner: string, rows: readonly BabyRecord[] = pendingRecords(state)): EditorDraft | null {
  const draft: EditorDraft = { id: change.record_id, kind: change.kind, title: change.title, body: change.entry!.body, child_id: change.child_id,
    occurred_at: change.occurred_at, data: change.entry!.data, files: [], ...(change.just_me === undefined ? {} : { shared: !change.just_me }) };
  const placed = stampedDraft(state, undefined, draft);
  // Kept to herself, an entry can't name a baby who's the family's. The card says so before she saves (`whoSees`).
  if (!placed || !state.bootstrap) return placed;
  const fitted = { ...placed, child_id: fittingChild(state.bootstrap, placed) };
  return fitted.data.event_id ? withVisitLink(withFittingVisit(fitted, rows, owner), rows, state.bootstrap.personal_space_id, fitted.data.event_id) : fitted;
}
/** Where Edit keeps a new entry until she saves it there. */
export const editSlot = (change: AskChange) => `ask-change:${change.id}`;
/**
 * A new entry as Edit opens it, just as its card has it. A question's title is left for the editor to take from its words,
 * so it follows what she writes, and one on no visit says so, or the editor would pick the next one for her.
 */
export function editorDraft(state: DeviceState, change: AskChange, owner: string, rows?: readonly BabyRecord[]): EditorDraft | null {
  const draft = addedDraft(state, change, owner, rows);
  if (draft?.kind !== "question") return draft;
  return { ...draft, title: repeatsBody(draft.title, draft.body) ? "" : draft.title, data: draft.data.event_id || draft.data.own_event_id ? draft.data : { ...draft.data, event_id: null } };
}
/** She changed it in the editor and left without saving. Saving the card would leave out what she wrote, so it waits for her. */
export function leftInEditor(state: DeviceState, change: AskChange, owner: string, rows?: readonly BabyRecord[]) {
  const left = state.drafts[editSlot(change)], made = left && editorDraft(state, change, owner, rows),
    says = (draft: EditorDraft) => ({ title: draft.title.trim(), body: draft.body.trim(), child_id: draft.child_id, occurred_at: draft.occurred_at, data: draft.data,
      shared: choiceFor(state.bootstrap, draft)?.shared });
  return !!made && (!!left.files.length || !alike(says(left), says(made)));
}
/** Who will see a new entry, only where she'd be asked: care logs go with their baby. */
export function whoSees(state: DeviceState, change: AskChange, owner: string, rows?: readonly BabyRecord[]) {
  const draft = change.action === "add" ? addedDraft(state, change, owner, rows) : null, choice = draft && choiceFor(state.bootstrap, draft);
  return choice ? { seen: choice.shared ? "Family" : "Just me", unassigned: !!change.child_id && !draft!.child_id,
    offVisit: !!change.entry!.data.event_id && !draft!.data.event_id && !draft!.data.own_event_id } : null;
}

/** The feed as it is with these values, sent the way the editor sends one: a start keeps the timer's end, and a length given replaces the timer. */
function timedFeed(row: BabyRecord, next: RecordWrite, keepsTimer: boolean, now: Date): RecordWrite {
  const { actions, state, end_at, ...data } = next.data;
  if (next.data.method !== "breast") return { ...next, data };
  const same = alike(row.occurred_at, next.occurred_at) && (["side", "duration_minutes"] as const).every((key) => alike(row.data[key], data[key]));
  if (same || (!actions?.length && !end_at)) return next;
  if (state !== "finished" && actions?.length && !end_at) // Its end was never tapped, and the API won't take one with it.
    return keepsTimer && alike(row.data.side, data.side) ? { ...next, data: { ...next.data, actions: retimedActions(actions, next.occurred_at) } }
      : { ...next, data: { ...data, state: "finished" } };
  const ended = keepsTimer ? reduceFeed(actions)?.end_at : undefined,
    { files: _, ...timed } = prepareFeed({ ...next, files: [], ...(ended ? { data: { ...next.data, end_at: ended } } : {}),
      feed_timing: { start: next.occurred_at, ...(ended ? { end: ended } : { minutes: data.duration_minutes ?? undefined }) } } as EditorDraft, now);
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
/** What she did with these, and nothing left of them in the editor. */
const kept = (state: DeviceState, changes: readonly AskChange[], to: AskChangeKept["state"], now: Date): DeviceState => ({ ...state,
  drafts: Object.fromEntries(Object.entries(state.drafts).filter(([slot]) => !changes.some((change) => editSlot(change) === slot))),
  askChanges: Object.fromEntries([...Object.entries(state.askChanges ?? {}).filter(([id]) => !changes.some((change) => change.id === id)),
    ...changes.map((change) => [change.id, { state: to, at: now.toISOString() }] as const)].slice(-200)) });

function added(state: DeviceState, change: AskChange, owner: string, rows: readonly BabyRecord[]): Mutation {
  const draft = addedDraft(state, change, owner, rows);
  if (!draft) throw Error(notHeld);
  const { files: _, shared: __, space_id, generation, ...record } = draft, at = Date.parse(record.occurred_at);
  const write: RecordWrite = { ...record, kind: change.kind };
  if (change.kind === "feeding" && record.data.method === "breast") {
    const feed = runningFeed(rows, record.child_id);
    if (feed && at >= Math.min(Date.parse(feed.started_at), Date.parse(feed.record.occurred_at)))
      throw Error("A feed is running for this baby, and saving this one would end it. End that one first.");
    write.preserve_running_feed = true;
  }
  if (change.kind === "sleep" && !record.data.end_at && rows.some((row) => row.kind === "sleep" && row.child_id === record.child_id && !row.data.end_at))
    throw Error("A sleep is already running for this baby. End that one first.");
  return { id: change.id, generation: generation ?? state.bootstrap!.generation, type: "save", ...(space_id ? { space_id } : {}), record: write, files: [], held_create: true };
}

/**
 * Save these changes in one write: all of them, or none and why. Each is queued under its own id, so a second tap or a
 * retry can't save it twice. Deletes wait on this phone for `hold`, as every delete does, so Undo can take them back.
 */
export async function saveAskChanges(b: Account, changes: readonly AskChange[], hold: number, now = new Date()) {
  const here = pendingRecords(b.latest?.() ?? b.state), read = new Map<string, BabyRecord>();
  for (const change of changes)
    if (change.action !== "add" && !here.some((row) => row.id === change.record_id)) read.set(change.record_id, await b.api.record(change.record_id));
  const deletes = changes.filter((change) => change.action === "delete");
  await b.commit((state) => {
    const open = changes.filter((change) => !state.askChanges?.[change.id]);
    return kept(open.reduce((next, change) => {
      const rows = pendingRecords(next);
      if (change.action === "add") return rows.some((row) => row.id === change.record_id) ? next : queued(next, added(next, change, b.owner, rows));
      const row = rows.find((one) => one.id === change.record_id) ?? read.get(change.record_id), generation = row?.generation ?? next.bootstrap!.generation;
      if (!row) throw Error("That entry isn’t on this phone any more. Nothing was saved.");
      if (change.action === "delete") {
        // What the card showed is what goes: not an entry someone has changed since, here or on the other phone.
        if (row.revision !== change.revision || next.outbox.some((m) => mutationRecordIds(m).includes(row.id))) throw Error(changedSince);
        return queued(next, { id: change.id, generation, type: "delete", record: row, hold_until: new Date(now.getTime() + hold).toISOString(),
          ...(deletes.length > 1 ? { batch: deletes[0].id, batch_size: deletes.length } : {}) });
      }
      if (holds(row, change.now!)) return next;
      if (!holds(row, change.was!)) throw Error(changedSince);
      return queued(next, { id: change.id, generation, type: "save", ...(row.space_id ? { space_id: row.space_id } : {}),
        record: amended(row, change.now!, !!change.keeps_timer, now), files: inheritedFiles(next, row.id) });
    }, state), open, "saved", now);
  });
  void b.sync();
}

/** Its save or delete came back refused, or can't go until she decides: Sync has it, with why, and Retry and Discard. */
export const stuckChange = (state: DeviceState, change: AskChange) => state.outbox.some((m) => m.id === change.id && (!!m.error || !!("conflict" in m && m.conflict) || !!m.localOnly || !!m.left_space));
/** Whether every one of these can still be put back exactly: saved here lately, and nothing about it changed since. */
export function undoableChanges(state: DeviceState, changes: readonly AskChange[], now = Date.now(), rows: readonly BabyRecord[] = pendingRecords(state)) {
  return changes.length > 0 && changes.every((change) => {
    const mine = state.askChanges?.[change.id], row = rows.find((one) => one.id === change.record_id);
    if (mine?.state !== "saved" || stuckChange(state, change) || now - Date.parse(mine.at) > undoFor) return false;
    if (change.action === "delete") return takeable(state.outbox.find((m) => m.id === change.id), now);
    if (!row) return false;
    return change.action === "edit" ? holds(row, change.now!) : standsAsAdded(row, change);
  });
}
/** Put these back as they were, in one write: all of them, or none. */
export async function undoAskChanges(b: Account, changes: readonly AskChange[], now = new Date()) {
  await b.commit((state) => {
    if (!undoableChanges(state, changes, now.getTime())) throw Error(cantUndo);
    return kept([...changes].reverse().reduce((next, change) => {
      if (change.action === "delete") return withoutQueued(next, [change.id]);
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
    spitUp: saved.some(({ row, change }) => row.kind === "spit_up" && spitUpCall(row, rows) &&
      !(change.was && spitUpCall({ ...row, ...change.was, data: { ...row.data, ...change.was.data } }, rows) && !change.now?.data.blood && !change.now?.data.bile)),
    fever: saved.find(({ row }) => row.kind === "temperature" && feverCall(row.data, state.bootstrap?.children.find((child) => child.id === row.child_id)?.birth_date,
      new Date(row.occurred_at), state.bootstrap?.profile.timezone))?.row.child_id ?? null,
  };
}
