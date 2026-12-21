import * as Crypto from "expo-crypto";
import type { useBaby } from "./context";
import type { BabyRecord, Child, DeviceState, Kind, Mutation, RecordData, RecordWrite, SessionAction } from "./models";
import { kindName } from "./models";
import { instant, newestFirst } from "./feed-reducer";
import { addMutation, heldAsBefore, inheritedFiles, heldUntil, pendingRecords, same, undoable, withoutBirth, withoutChain, withoutEnd, withoutQueued } from "./outbox";
import { withTimerEnd } from "./contractions";
import { isCare, ozToMl } from "./care-format";
import { moreKinds } from "./trackers";
import { mutationRecordIds } from "./mutation-chain";

type Account = Pick<ReturnType<typeof useBaby>, "commit" | "queue" | "state" | "sync">;

/** The newest revision this device knows when an undo runs. A save still waiting in the
 * outbox has none yet; the sync loop advances later queued changes when it lands. */
function currentRevision(state: DeviceState, id: string, fallback = 0) {
  return state.records.find((row) => row.id === id)?.revision ?? fallback;
}

/**
 * The revision Undo of a one-tap log deletes at: the last one its own changes made (the create, then any change from its
 * saved row, `mine`), as `settled` remembers them. Never the row this phone has now: the other phone, the Lock Screen
 * widget or a feed finished elsewhere may have changed it since, and deleting at their revision would wipe their change
 * without asking. Then the API answers 409, and "Still delete?" asks her. While the create is still queued it's 0, and
 * the sync loop steps the delete through the create and every change queued after it as each lands (`advancePending`).
 */
function ownRevision(state: DeviceState, created: string, mine: ReadonlySet<string>) {
  const queued = (id: string) => state.outbox.some((m) => m.id === id);
  if (queued(created)) return 0;
  // A create always makes revision 1, even once `settled` has let it go. Then only one step at a time, as the sync loop
  // steps (`advancePending`): a change of its own that landed on top of the other phone's revision made a gap, and
  // deleting past that gap would wipe their change without asking.
  const made = [...mine].flatMap((id) => queued(id) ? [] : [state.settled?.[id]?.made]).filter((n): n is number => n !== undefined).sort((x, y) => x - y);
  return made.reduce((rev, next) => next === rev + 1 ? next : rev, state.settled?.[created]?.made ?? 1);
}

/** Queue a change built from the state at the moment it is committed, then sync. */
async function queueLatest(b: Account, build: (state: DeviceState) => Mutation, alongside = (state: DeviceState) => state) {
  await b.commit((state) => addMutation(alongside(state), build(state)));
  void b.sync();
}

/**
 * A one-tap new log Undo can still take off this phone, with whatever is queued after it on that log (a colour, a note, a
 * new time), in one write (`withoutChain`). Only while it's unsent: the sync loop marks it sent before its request begins,
 * so until then it has reached nobody. Offline nothing begins, so there it's always taken back, and nothing is left to sync.
 */
function unsentCreate(state: DeviceState, id: string) {
  const queued = state.outbox.find((m) => m.id === id);
  return queued?.type === "save" && !!queued.held_create && !queued.sent && !queued.attempts && !queued.conflict && !queued.error ? queued : undefined;
}

/** Undo of a saved log. `mine` takes the ids of changes its saved row queues on it, so its delete can follow them (`ownRevision`). */
export type SavedUndo = (() => Promise<void>) & { mine: Set<string> };

/**
 * Undo takes a one-tap save (`created`) off this phone if its request hasn't begun. Otherwise it queues an ordinary delete
 * after the save. The outbox sends them in order, so a save still on its way lands first and is then removed at the
 * revision it made: no log is left behind, and it's deleted once. It runs once: a second tap, or one while the first is
 * still being written, does nothing, so it can't queue a delete for a log already taken back, or change `alongside` twice.
 * `label` names the log in "Still delete?".
 */
export function undoSaved(b: Account, record: BabyRecord | RecordWrite, alongside?: (state: DeviceState) => DeviceState, created?: string,
  label = record.title?.trim() || kindName[record.kind]): SavedUndo {
  const id = Crypto.randomUUID(),
    generation = b.state.bootstrap!.generation,
    mine = new Set<string>();
  // Set in the write itself, so an Undo queued behind this one already knows. A write that fails leaves it as it was.
  let done = false;
  const write = async (change: (state: DeviceState) => DeviceState | null) => {
    let ours = false;
    try {
      await b.commit((state) => {
        const next = done ? null : change(state);
        if (next) done = ours = true;
        return next ?? state;
      });
    } catch (e) { if (ours) done = false; throw e; }
  };
  const undo = async () => {
    if (done) return;
    let deleting = false;
    // One write either takes the unsent create back or queues the delete, so a failed write can't leave half of each.
    await write((state) => {
      const queued = created ? unsentCreate(state, created) : undefined,
        next = (alongside ?? ((s: DeviceState) => s))(queued ? withoutChain(state, queued) : state);
      if (queued) return next;
      deleting = true;
      return addMutation(next, {
        id,
        generation,
        type: "delete",
        label,
        record: {
          created_at: "",
          updated_at: "",
          ...record,
          revision: created ? ownRevision(state, created, mine) : currentRevision(state, record.id, record.revision ?? 0),
        } as BabyRecord,
      });
    });
    if (deleting && done) void b.sync();
  };
  return Object.assign(undo, { mine });
}

export function careWrite(kind: Kind, childId: string | null, data: RecordData, occurredAt = new Date()): RecordWrite {
  return {
    id: Crypto.randomUUID(),
    kind,
    title: kindName[kind],
    body: "",
    child_id: childId,
    occurred_at: occurredAt.toISOString(),
    data,
  };
}

/** Save a care entry in one tap and return its undo. `alongside` changes device state in the
 * same write (a feeding timer), so the entry and that change land or fail together; `undone` does the same for its undo.
 * It goes at once, so the other phone has it in seconds (E2, Leon, Dec 20). `oneTap` marks it as Undo's to take back while
 * its request hasn't begun; after that Undo deletes it, so the other phone may see it briefly before it goes. */
export async function logCare(b: Account, record: RecordWrite, alongside?: (state: DeviceState) => DeviceState, undone?: (state: DeviceState) => DeviceState, oneTap?: boolean): Promise<SavedUndo> {
  const mutation: Mutation = { id: Crypto.randomUUID(), generation: b.state.bootstrap!.generation, type: "save", record, files: [],
    ...(oneTap ? { held_create: true } : {}) };
  if (alongside) await queueLatest(b, () => mutation, alongside);
  else await b.queue(mutation);
  return undoSaved(b, record, undone, oneTap ? mutation.id : undefined);
}

/** End or End both found the running sleeps changed under it, so it ended none. The toast is read out with VoiceOver on. */
export const sleepsChanged = "The running sleeps changed. Try again.";

/**
 * End running sleeps at `time`, each no earlier than it began: the same save as any change to it, with only `end_at` set,
 * so when it began never moves. Each waits on this phone as long as Undo is offered, so Undo takes it back from the queue
 * and nothing ever queues behind it. All or none, read as they are when they're queued: every one must still be running,
 * in a space still held as it was when she tapped (`before`). Otherwise nothing is queued, and the answer is null.
 */
export async function queueSleepEnds(b: Account, ids: readonly string[], time: Date, hold: number, before = b.state.bootstrap?.spaces) {
  const queued: string[] = [];
  await b.commit((state) => {
    const rows = ids.map((id) => pendingRecords(state).find((row) => row.id === id));
    if (rows.some((row) => !row || row.data.end_at || !heldAsBefore(state, row, before))) return state;
    return (rows as BabyRecord[]).reduce((next, row) => {
      const id = Crypto.randomUUID(), end_at = new Date(Math.max(time.getTime(), Date.parse(row.occurred_at))).toISOString();
      queued.push(id);
      return addMutation(next, { id, generation: state.bootstrap!.generation, type: "save", record: { ...row, data: { ...row.data, end_at } }, files: [],
        sleep_end: true, hold_until: new Date(Date.now() + hold).toISOString() });
    }, state);
  });
  if (!queued.length) return null;
  void b.sync();
  return queued;
}

/**
 * Take back held changes, all or none. The sync loop leaves a held change alone and marks it sent before its request
 * begins, so one that's still held and unsent has reached nobody. False once any has gone, been refused, or been replaced
 * by the other phone's.
 */
/**
 * Whether Undo can still take this held change back: still waiting on this phone, never sent, not refused. Every Undo on
 * screen goes by this, so none is offered that would then fail. A retry's wait isn't an Undo window: by then it has been sent once.
 */
export function takeable(queued: Mutation | undefined, now = Date.now()): queued is Extract<Mutation, { type: "save" | "delete" }> {
  return (queued?.type === "save" || queued?.type === "delete") && !queued.sent && !queued.attempts && !queued.conflict && !queued.error && !!heldUntil(queued, now);
}
export async function takeBack(b: Pick<Account, "commit">, ids: readonly string[]) {
  let taken = false;
  await b.commit((state) => {
    taken = ids.every((id) => takeable(state.outbox.find((m) => m.id === id)));
    if (!taken) return state;
    // An End takes back what was built on its end time too (`withoutEnd`).
    return ids.reduce((next, id) => {
      const queued = next.outbox.find((m) => m.id === id);
      return queued?.type === "save" && queued.sleep_end ? withoutEnd(next, queued) : withoutQueued(next, [id]);
    }, state);
  });
  return taken;
}

/**
 * Its Undo showed later than planned, say after a slow write: what Undo takes back waits until then too, so the Undo on
 * screen can still work. Only changes that haven't begun to send, and never sooner than they already wait.
 */
export async function holdLonger(b: Pick<Account, "commit">, ids: readonly string[], until: number) {
  await b.commit((state) => ({ ...state, outbox: state.outbox.map((m) => {
    // A hold already over (or released on leaving the app) isn't started again.
    if (!ids.includes(m.id) || m.type === "import" || !heldUntil(m) || ("sent" in m && m.sent) || ("attempts" in m && m.attempts)) return m;
    return { ...m, hold_until: new Date(Math.max(until, heldUntil(m))).toISOString() };
  }) }));
}

const ownScreenLogs: readonly Kind[] = ["contraction", "kick_session", "milestone"];
/** A feed, diaper, sleep, contraction, kick count, milestone or other log. Deleting one goes at once, with Undo, as logging it did. */
export const undoableDelete = (record: Pick<BabyRecord, "kind">) => isCare(record.kind) || moreKinds.includes(record.kind) || ownScreenLogs.includes(record.kind);

export const alreadyDeleted = "This entry was already deleted.";
/** Undo for held deletes, the same before and after a relaunch: the entries are back exactly as they were, all or none. */
export async function undoDelete(b: Pick<Account, "commit">, ids: string | readonly string[]) {
  if (!(await takeBack(b, typeof ids === "string" ? [ids] : ids))) throw Error(alreadyDeleted);
}

/**
 * Delete a log, held on this phone while Undo is offered, whether or not it has synced. Until the hold ends nothing has
 * reached the API, so Undo only takes the delete out of the queue, with anything still queued for the entry left as it was.
 * `label` names it, so a relaunch inside the window can offer Undo again. The row is read as it is when the delete is
 * queued, and only if its space is still held as it was when she tapped (`before`): a purge in between leaves nothing
 * to delete and nothing to undo, and then this queues nothing and answers null.
 */
export function removeCare(b: Account, record: BabyRecord, hold: number, label?: string, id = Crypto.randomUUID(), before = b.state.bootstrap?.spaces) {
  return removeCares(b, [record], hold, label, [id], before);
}

/**
 * A row read from the API that this phone doesn't hold (a search result), as it was read: only while nothing here says
 * otherwise. Not if it's here after all, has anything queued, or the API has since said it was removed.
 */
function asRead(state: DeviceState, record: BabyRecord) {
  const id = record.id;
  if (state.records.some((one) => one.id === id) || (state.removed ?? []).includes(id) || state.outbox.some((m) => mutationRecordIds(m).includes(id))) return undefined;
  return record;
}

/**
 * The same for logs deleted in one tap: in one write, all or none. Every row is read and checked against `before` in that
 * write, so a change to her place in their family between the tap and the write queues none, rather than some with an
 * Undo for only those. Together they carry one `batch`, so Undo after a relaunch takes them all back. A caller's own
 * check (`still`) is asked in that write too, so nothing can change between it and the deletes. `unheld`: rows read from
 * the API that this phone never held go as they were read (`asRead`), with the same space and generation checks, and its
 * revision, so a change on another phone since comes back as "Still delete?" (`withDeleteQuestion`).
 */
export async function removeCares(b: Account, records: readonly BabyRecord[], hold: number, label?: string, ids = records.map(() => Crypto.randomUUID()), before = b.state.bootstrap?.spaces,
  still?: (state: DeviceState) => boolean, unheld = false) {
  let queued = false;
  const batch = records.length > 1 ? ids[0] : undefined;
  await b.commit((state) => {
    const rows = records.map((record) => pendingRecords(state).find((one) => one.id === record.id) ?? (unheld ? asRead(state, record) : undefined));
    if (!rows.length || rows.some((row) => !row || !heldAsBefore(state, row, before)) || (still && !still(state))) return state;
    const hold_until = new Date(Date.now() + hold).toISOString(),
      next = (rows as BabyRecord[]).reduce((built, row, at) => addMutation(built, { id: ids[at], generation: state.bootstrap!.generation, type: "delete", record: row, hold_until,
        ...(label ? { label } : {}), ...(batch ? { batch, batch_size: rows.length } : {}) }), state);
    // A write this phone may not make is refused one by one; then none of them is.
    queued = ids.every((id) => next.outbox.some((m) => m.id === id));
    return queued ? next : state;
  });
  if (!queued) return null;
  void b.sync();
  return () => undoDelete(b, ids);
}

/** "Still delete?", answered Delete: it goes again at the revision this phone has now, which is the other phone's. */
export async function deleteAnyway(b: Pick<Account, "commit" | "sync">, id: string) {
  await b.commit((state) => ({ ...state, outbox: state.outbox.map((m) => {
    if (m.id !== id || m.type !== "delete") return m;
    const { error: _, conflict: __, changed_elsewhere: ___, attempts: ____, sent: _____, ...rest } = m;
    return { ...rest, record: state.records.find((row) => row.id === m.record.id) ?? m.record };
  }) }));
  void b.sync();
}

/** "Still delete?", answered Keep: the delete is forgotten and the other phone's version stays. */
export function keepChanged(b: Pick<Account, "commit">, id: string) {
  return b.commit((state) => withoutQueued(state, [id]));
}

/**
 * Change a saved entry's time, note or details. Built inside the write from the newest local copy, queued changes
 * included, so changes made seconds apart all land rather than each undoing the one before.
 */
export async function amendCare(b: Account, id: string, change: (record: BabyRecord) => Partial<Pick<BabyRecord, "body" | "occurred_at" | "data">>,
  /** Its id, known before it's queued, so a saved row's Undo can follow it (`SavedUndo.mine`). */
  mutation = Crypto.randomUUID()) {
  const generation = b.state.bootstrap!.generation;
  await b.commit((state) => {
    const record = pendingRecords(state).find((row) => row.id === id);
    // Files still waiting to upload go with it, so this save, now the latest, doesn't drop a photo she hasn't taken off.
    return record ? addMutation(state, { id: mutation, generation, type: "save", record: { ...record, ...change(record) }, files: inheritedFiles(state, id) }) : state;
  });
  void b.sync();
}

/**
 * "Baby's here?": today becomes the birth date, which is what turns care logs on. It's kept on this phone first, since
 * there may be no signal in a delivery room, and care turns on straight away. Only the date changes, so everything
 * logged during the pregnancy stays where it was. Returns the undo for a tap made by mistake.
 */
export async function babyArrived(b: Account, child: Child, today: string) {
  const id = Crypto.randomUUID(), back = Crypto.randomUUID(), generation = b.state.bootstrap!.generation, previous = child.birth_date ?? null;
  await b.queue({ id, generation, type: "child_birth", child_id: child.id, birth_date: today, previous });
  return async () => {
    await b.commit((state) => {
      const queued = state.outbox.find((m) => m.id === id);
      // Still on this phone, so it can simply not happen. Once its request has begun the API may have it, so it goes back the same way.
      if (queued?.type === "child_birth" && !queued.sent) return withoutBirth({ ...state, outbox: state.outbox.filter((m) => m.id !== id) }, queued);
      return addMutation(state, { id: back, generation, type: "child_birth", child_id: child.id, birth_date: previous, previous: today });
    });
    void b.sync();
  };
}

/** A "Buttons & cards" switch. It moves at once and waits on this phone if it must; quick taps travel as one change. */
export async function setTracking(b: Account, child: Child, changes: Record<string, boolean>) {
  const previous = Object.fromEntries(Object.keys(changes).map((id) => [id, child.details?.tracking?.[id] ?? null]));
  await b.commit((state) => {
    // One already on its way can't take more: it leaves the queue when it lands.
    const waiting = state.outbox.find((m) => m.type === "child_tracking" && m.child_id === child.id && !m.sent && !m.error);
    if (waiting?.type === "child_tracking") return { ...state, outbox: state.outbox.map((m) => (m.id !== waiting.id ? m
      : { ...waiting, tracking: { ...waiting.tracking, ...changes }, previous: { ...previous, ...waiting.previous } })) };
    return addMutation(state, { id: Crypto.randomUUID(), generation: state.bootstrap!.generation, type: "child_tracking", child_id: child.id, tracking: changes, previous });
  });
  void b.sync();
}

/**
 * A stopped contraction's new end, from Edit: one action that names the end it replaces (`base`, as the draft saw it), so
 * an end the other phone set first is refused rather than overwritten (`set_end`). It goes from one end to the next in one commit,
 * never open between. Held on this phone as long as its Undo shows. Null if there's no stopped end to replace.
 */
export function setEndChange(state: DeviceState, recordId: string, at: string, base: string | null, id: string, hold: number): Mutation | null {
  const row = pendingRecords(state).find((one) => one.id === recordId);
  if (row?.kind !== "contraction" || !row.data.session_actions?.length || !row.data.end_at) return null;
  return { id, generation: state.bootstrap!.generation, type: "session_action", record_id: recordId,
    action: { id, action: "set_end", at, base }, hold_until: new Date(Date.now() + hold).toISOString() };
}
/** Whether Edit's save of a timed contraction changes anything but its end, which is its end action's to say. */
export function changesMoreThanEnd(save: Extract<Mutation, { type: "save" }>, row: BabyRecord) {
  const rest = ({ end_at: _, end_set: __, session_actions: ___, ...data }: RecordData) => JSON.parse(JSON.stringify(data)) as RecordData,
    record = save.record;
  return !!save.files.length || record.title !== row.title || record.body !== row.body || (record.child_id ?? null) !== (row.child_id ?? null)
    || instant(record.occurred_at) !== instant(row.occurred_at) || (!!save.space_id && save.space_id !== row.space_id) || !same(rest(record.data), rest(row.data));
}
/**
 * Edit's write for a timed contraction whose end she changed. The new end goes first, held while its Undo shows. If that's
 * all she changed, it goes alone: one change, once. Otherwise the save follows it, built on it so its revision follows when
 * the end lands, and queued behind it, so it can't go inside Undo's window and a refusal of it can't strand the end. Undo
 * takes both. The state as it was if this phone may no longer write there.
 */
export function withNewEnd(state: DeviceState, save: Extract<Mutation, { type: "save" }>, end: { id: string; at: string; base: string | null; hold: number }) {
  const row = pendingRecords(state).find((one) => one.id === save.record.id),
    ending = row && setEndChange(state, row.id, end.at, end.base, end.id, end.hold);
  if (!ending) return addMutation(state, save);
  const ended = addMutation(state, ending);
  if (ended === state || !changesMoreThanEnd(save, row)) return ended;
  // It carries the end as this phone has it now, so it doesn't put the old one back over the new one here.
  const now = pendingRecords(ended).find((one) => one.id === row.id);
  return addMutation(ended, { ...save, base: { after: [...(save.base?.after ?? []), end.id] }, record: { ...save.record, data: withTimerEnd(save.record.data, now) } });
}
export const endAlreadySaved = "This end was already saved. Change it again in Edit.";
const heldEnd = (m: Mutation, recordId?: string) => m.type === "session_action" && m.action.action === "set_end" && (!recordId || m.record_id === recordId) && undoable(m);
/** Undo of a new end, and of the save that came with it: taken off this phone while still held there, so the other phone never sees them. */
export async function undoSetEnd(b: Pick<Account, "commit">, id: string) {
  let taken = false;
  await b.commit((state) => {
    const queued = state.outbox.find((m) => m.id === id);
    taken = !!queued && heldEnd(queued);
    // The save that came with it was built on it and waits behind it, so it hasn't gone either.
    const along = state.outbox.filter((m) => m.type === "save" && !!m.base?.after.includes(id)).map((m) => m.id);
    return taken ? withoutQueued(state, [id, ...along]) : state;
  });
  if (!taken) throw Error(endAlreadySaved);
}
/**
 * Edit opened on a contraction whose new end is still held: it goes now, so what she edits next is built on an end the API
 * will have, never on one an Undo could still take back. True if one was held.
 */
export async function releaseEnd(b: Pick<Account, "commit" | "state" | "sync"> & { latest?: () => DeviceState }, recordId: string) {
  if (!(b.latest?.() ?? b.state).outbox.some((m) => heldEnd(m, recordId))) return false;
  await b.commit((state) => ({ ...state, outbox: state.outbox.map((m) => (heldEnd(m, recordId) ? { ...m, hold_until: new Date().toISOString() } : m)) }));
  void b.sync();
  return true;
}

/** One tap, take-back or stop, kept on this phone and replayed by its own id until the API has it. Returns its id. */
export function queueSessionAction(b: Pick<Account, "queue" | "state">, recordId: string, action: Omit<SessionAction, "id">) {
  const id = Crypto.randomUUID();
  return b.queue({ id, generation: b.state.bootstrap!.generation, type: "session_action", record_id: recordId, action: { ...action, id } }).then(() => id);
}

const bottleStep = { oz: 0.5, ml: 5 } as const;
/** Where a first bottle starts, before there is a last time to copy. */
const firstAmount = { oz: 3, ml: 90 } as const;

export interface BottleChoice { amount: number; unit: "oz" | "ml"; contents?: NonNullable<RecordData["contents"]>; fromLast: boolean }

/** The unit she last measured anything in, on any baby, for what has no history of its own. */
export function lastAmountUnit(rows: readonly BabyRecord[]): "oz" | "ml" | undefined {
  return rows.filter((row) => (row.kind === "pumping" || (row.kind === "feeding" && row.data.method === "bottle")) && row.data.unit).sort(newestFirst)[0]?.data.unit as "oz" | "ml" | undefined;
}

/** A bottle starts from the last one: same amount, same unit, same milk. Ounces until she uses something else. */
export function bottleStart(rows: BabyRecord[], childId: string | null, usual: "oz" | "ml" = "oz"): BottleChoice {
  const last = rows.filter((row) => row.kind === "feeding" && row.child_id === childId && row.data.method === "bottle").sort(newestFirst)[0];
  const unit = last?.data.unit ?? usual, amount = last?.data.amount;
  return typeof amount === "number" && amount > 0
    ? { amount, unit, contents: last!.data.contents ?? undefined, fromLast: true }
    : { amount: firstAmount[unit], unit, contents: last?.data.contents ?? undefined, fromLast: false };
}

/** The same for pumping: what came out last time, in the same unit. */
export function pumpStart(rows: BabyRecord[], childId: string | null, usual: "oz" | "ml" = "oz"): BottleChoice {
  const last = rows.filter((row) => row.kind === "pumping" && row.child_id === childId).sort(newestFirst)[0],
    unit = last?.data.unit ?? usual, amount = last?.data.amount;
  return typeof amount === "number" && amount > 0 ? { amount, unit, fromLast: true } : { amount: firstAmount[unit], unit, fromLast: false };
}

/** Pumping can be a small amount, especially early on. */
export const pumpStep = { oz: 0.25, ml: 5 } as const;

export function stepAmount(choice: Pick<BottleChoice, "amount" | "unit">, direction: 1 | -1, steps: Record<"oz" | "ml", number> = bottleStep) {
  const step = steps[choice.unit];
  if (steps === bottleStep) {
    // Keep a typed amount between steps. Less must never increase a tiny bottle.
    const next = Number((choice.amount + direction * step).toFixed(8));
    return next > 0 ? next : choice.amount;
  }
  return Math.max(step, Math.round((choice.amount + direction * step) / step) * step);
}

/** An amount on screen. `before` is what it was in the other unit before a switch, so switching back loses nothing. */
export type AmountChoice = Pick<BottleChoice, "amount" | "unit"> & { before?: number };
/** The same bottle in the other unit, on the nearest step, or exactly what it was if she's switching back. Only a step or typing changes that. */
export function changeUnit(choice: AmountChoice, steps: Record<"oz" | "ml", number> = bottleStep): AmountChoice {
  const unit = choice.unit === "oz" ? "ml" : "oz", step = steps[unit];
  if (choice.before) return { unit, amount: choice.before };
  const converted = choice.unit === "oz" ? choice.amount * ozToMl : choice.amount / ozToMl;
  return { unit, amount: Math.max(step, Math.round(converted / step) * step), ...(choice.amount > 0 ? { before: choice.amount } : {}) };
}
