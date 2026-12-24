/**
 * Where dictation audio lives, and when it goes. The audio is in the module's own folder, Library/Caches/HafaBabyDictation
 * (never the App Group), and every call names a part by its file name, never a path. A small JSON per session in the
 * module's index (lib/dictation-fs.ts) lists its parts and the chat they belong to (request IDs, names, lengths, order;
 * never words).
 * Nothing here is logged.
 *
 * A recording belongs to one chat (`Binding`: the account, its enrollment, the child and the chat). It is offered only
 * there, once that chat has settled, and stays on the phone until one of these, and nothing else:
 *  - its words reach that chat's question box;
 *  - she discards it (or cancels while recording);
 *  - she signs out, or her Baby data is erased (here or on another phone), or she turns AI permission off: everything goes;
 *  - it's from before her Baby data was erased and started again (an older enrollment generation);
 *  - it's more than `KEEP_DAYS` old.
 * A recording for another chat is left alone. The part still being written when the app was killed can't be read, so
 * it goes; the finished parts before it are offered with a line that the end may be missing. Every part is named for
 * its recording's session (`part-<SESSION>-<PART>.m4a`, modules/hafa-baby-dictation): one the phone closed properly
 * but the app never got to list (iOS ended it a moment later) joins the session its name says, if that session is on
 * the phone; otherwise it's nobody's, and it goes. Nothing is decided by when a file was written.
 *
 * Every read and write of the saved sessions goes through one queue, in the order asked, so a sweep never deletes a part
 * a save is about to name and a forget is never undone by a save still on its way.
 */
import { BYTES_PER_SECOND, KEEP_MS, finishedSession, forgetOwed, forgetWordsOf, openSessions, owedSessions, sameBinding, settleOwedSaves, wipeScreens, type Binding, type SavedSession } from "./dictation";

/**
 * Where the session files are (lib/dictation-fs.ts `indexFs`: the module's own folder, readable after the first unlock).
 * "Couldn't read" is never "nothing there": `read` answers null only for a file that isn't there and `list` answers []
 * only for a folder that isn't there; anything else that can't be read rejects, and so does a write that didn't happen.
 */
export interface DictationFs {
  /** Where paths start, ending in ":" or "/". */
  root: string;
  read(uri: string): Promise<string | null>;
  write(uri: string, text: string): Promise<void>;
  list(uri: string): Promise<string[]>;
  remove(uri: string): Promise<void>;
}
/** A part file in the module's folder, as the phone sees it. */
export interface PartFile {
  name: string; size: number;
  /** When it was last written (ms): only the order of a session's own parts, never whose a part is. */
  modified: number;
  /** Its index is written: the phone closed it properly, so it opens. A part that can't be read now isn't listed as
   * incomplete: the whole listing rejects instead. */
  complete: boolean;
}
/** The module's audio folder. */
export interface DictationAudioFiles {
  /** Deletes every part not named (and leaves alone whatever a recording or an upload holds right now). */
  sweep(keep: string[]): Promise<void>;
  /** The part files there now. Rejects if any of them can't be looked at now. */
  list(): Promise<PartFile[]>;
  remove(names: string[]): Promise<void>;
  wipe(): Promise<void>;
}
const sessionsDir = "dictation/";
/**
 * Sessions held in this run of the app beyond every open screen's own, which is live by itself (lib/dictation.ts
 * `openSessions`). A sweep or another screen never touches them.
 */
export const liveSessions = new Set<string>();
/** Held by a screen now, or owed to the disk by one that closed (lib/dictation.ts `owedSessions`). */
const isLive = (id: string) => liveSessions.has(id) || openSessions().has(id) || owedSessions().has(id);
/** Parts a live screen holds, which may not be in its saved session yet. */
const liveFiles = new Map<string, number>();
export const liveTakes = () => new Set(liveFiles.keys());
export function holdFile(name: string) { liveFiles.set(name, (liveFiles.get(name) ?? 0) + 1); }
export function releaseFile(name: string) {
  const count = (liveFiles.get(name) ?? 0) - 1;
  if (count > 0) liveFiles.set(name, count); else liveFiles.delete(name);
}
/** Moves on at every sign-out, erase or withdrawal, so a save already on its way then keeps nothing. */
let wipes = 0;
export const wipeCount = () => wipes;

const at = (fs: DictationFs, path: string) => fs.root + path;

/** The saved sessions' one queue. Work in it calls the unqueued helpers below, never another queued one. */
let disk: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>) {
  const run = disk.then(work, work);
  disk = run.catch(() => undefined);
  return run;
}
/** For tests: an empty queue. */
export function resetDictationFiles() { disk = Promise.resolve(); liveFiles.clear(); liveSessions.clear(); pendingWipe = null; pendingForget.clear(); unforgotten.clear(); }

/**
 * Whether an .m4a's index (`moov`) is written, walking its top-level boxes. The phone writes it as it closes a part;
 * one being written when the app was killed has none, and can't be read. `read` answers up to `length` bytes at `position`
 * (null if the file is gone). A read that fails rejects: a part that can't be looked at now is unknown, never unfinished.
 */
export async function closedM4a(read: (position: number, length: number) => Promise<Uint8Array | null>, size: number) {
  let position = 0;
  for (let boxes = 0; boxes < 64 && position + 8 <= size; boxes++) {
    const head = await read(position, 16);
    if (!head || head.length < 8) return false;
    const type = String.fromCharCode(head[4], head[5], head[6], head[7]);
    if (type === "moov") return true;
    const word = (from: number) => ((head[from] << 24) >>> 0) + (head[from + 1] << 16) + (head[from + 2] << 8) + head[from + 3];
    let length = word(0);
    // One means a 64-bit length follows.
    if (length === 1) length = head.length < 16 ? 0 : word(8) * 2 ** 32 + word(12);
    // Zero runs to the end of the file: nothing after it.
    if (length < 8) return false;
    position += length;
  }
  return false;
}
const uuid = "[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}";
/** `part-<SESSION>-<PART>.m4a`, as the module names them. */
const partName = new RegExp(`^part-${uuid}-${uuid}\\.m4a$`);
/** The session a part's name says it's for, as the controller's id is written (lower case). */
export const sessionOfPart = (name: string) => name.slice(5, 41).toLowerCase();

function parse(text: string | null): SavedSession | null {
  try {
    const value = JSON.parse(text ?? "") as SavedSession, binding = value?.binding;
    if (value?.v !== 3 || typeof value.id !== "string" || typeof value.started !== "number" || !Array.isArray(value.takes)) return null;
    if (typeof binding?.owner !== "string" || typeof binding.place !== "string" || !(typeof binding.generation === "number" || binding.generation === null)
      || !(typeof binding.child === "string" || binding.child === null)) return null;
    if (value.takes.some((take) => typeof take?.name !== "string" || !partName.test(take.name) || typeof take.requestId !== "string"
      || typeof take.seconds !== "number" || typeof take.index !== "number")) return null;
    return value;
  } catch { return null; }
}
/**
 * Every session file, or null if any of them, or the folder, can't be read now (before the phone's first unlock, say).
 * Null means nothing may be deleted, marked or offered on what was read: the next pass tries again. A file that was
 * read but isn't a session (`session` null) is broken, and may go.
 */
async function sessions(fs: DictationFs): Promise<{ name: string; session: SavedSession | null }[] | null> {
  let names: string[];
  try { names = await fs.list(at(fs, sessionsDir)); } catch { return null; }
  const found: { name: string; session: SavedSession | null }[] = [];
  for (const name of names.filter((item) => item.endsWith(".json"))) {
    let text: string | null;
    try { text = await fs.read(at(fs, sessionsDir + name)); } catch { return null; }
    // Gone since the folder was listed: not there.
    if (text === null) continue;
    found.push({ name, session: parse(text) });
  }
  return found;
}
/**
 * A wipe that couldn't finish (a remove refused), done first by the next pass, before anything is read or offered.
 * `spared` are the sessions written since, which are hers under the account signed in now: everything else goes.
 */
let pendingWipe: { fs: DictationFs | null; audio: DictationAudioFiles | null; spared: Set<string> } | null = null;
/**
 * Accounts the server said have AI permission off while their sessions couldn't be read: forgotten when they can be.
 * Each one carries the sessions written since it was asked, which are spared: she said yes again and recorded those.
 */
const pendingForget = new Map<string, Set<string>>();

/** Writes a session, unless a wipe happened since `startedWipes` (then it's taken back). */
export function saveSession(fs: DictationFs, session: SavedSession, startedWipes = wipes) {
  return serial(() => save(fs, session, startedWipes));
}
async function save(fs: DictationFs, session: SavedSession, startedWipes: number) {
  if (startedWipes !== wipes || finishedSession(session.id)) return;
  const { owner, generation, child, place } = session.binding;
  // Named fields only: never a part's words.
  const takes = session.takes.map(({ requestId, name, seconds, index, continues, gapBefore, gapAfter }) =>
    ({ requestId, name, seconds, index, continues: !!continues, ...(gapBefore === true ? { gapBefore } : {}), ...(gapAfter === true ? { gapAfter } : {}) }));
  await fs.write(at(fs, `${sessionsDir}${session.id}.json`), JSON.stringify({
    v: 3, id: session.id, binding: { owner, generation, child, place }, started: session.started, takes,
    ...(session.recording ? { recording: true } : {}),
  }));
  // Signed out, or the recording let go of, while that write was on its way: take it back.
  if (startedWipes !== wipes || finishedSession(session.id)) return forget(fs, session.id);
  unforgotten.delete(session.id);
  // Written after a forget or a wipe that's still owed: what's in it now came after it.
  pendingForget.get(owner)?.add(session.id);
  pendingWipe?.spared.add(session.id);
}
/** A session goes: taken as gone from now (never offered or told again), whenever the phone answers the delete. */
export function forgetSession(fs: DictationFs, id: string) { unforgotten.add(id); return serial(() => forget(fs, id)); }
/** Sessions let go of whose index isn't deleted yet, or that the phone wouldn't delete: every pass takes them as gone. */
const unforgotten = new Set<string>();
async function forget(fs: DictationFs, id: string) {
  await fs.remove(at(fs, `${sessionsDir}${id}.json`)).then(() => { unforgotten.delete(id); }, () => { unforgotten.add(id); });
}
/** A session, its parts and their words in memory. True once its index is gone (its parts may already be). */
async function drop(fs: DictationFs, audio: DictationAudioFiles | null, name: string, session: SavedSession | null) {
  forgetWordsOf(session?.takes.map((take) => take.requestId) ?? []);
  if (session?.takes.length) await audio?.remove(session.takes.map((take) => take.name)).catch(() => undefined);
  return fs.remove(at(fs, sessionsDir + name)).then(() => true, () => false);
}
/**
 * A wipe still owed: false if it still can't be done, and then nothing else may happen this pass. Everything from
 * before it goes; sessions written since and parts held since (a recording under way now) stay.
 */
async function settleWipe() {
  const owed = pendingWipe;
  if (!owed) return true;
  const { fs, audio, spared } = owed;
  if (fs) {
    let names: string[];
    try { names = await fs.list(at(fs, sessionsDir)); } catch { return false; }
    for (const name of names) {
      if (spared.has(name.replace(/\.json$/, ""))) continue;
      try { await fs.remove(at(fs, sessionsDir + name)); } catch { return false; }
    }
  }
  const after = fs ? await sessions(fs) : [];
  if (!after) return false;
  const keep = new Set([...liveTakes(), ...after.flatMap(({ session }) => session?.takes.map((take) => take.name) ?? [])]);
  try { await audio?.sweep([...keep]); } catch { return false; }
  // A newer wipe refused meanwhile is still owed, and this pass isn't settled while it is.
  if (pendingWipe === owed) pendingWipe = null;
  return !pendingWipe;
}
/** An account's kept sessions go, live ones and those in `spared` aside. False if any is still there. */
function forgotten(session: SavedSession | null, owner: string, spared: ReadonlySet<string>): session is SavedSession {
  return !!session && session.binding.owner === owner && !isLive(session.id) && !spared.has(session.id);
}
async function forgetFound(fs: DictationFs, audio: DictationAudioFiles | null, owner: string, found: { name: string; session: SavedSession | null }[],
  spared: ReadonlySet<string> = new Set()) {
  let done = true;
  for (const { name, session } of found) {
    if (!forgotten(session, owner, spared)) continue;
    if (!(await drop(fs, audio, name, session))) done = false;
  }
  return done;
}

/**
 * On launch, each time the app is in front, and before each offer: a session that was still recording is marked cut
 * off, a broken one or one past `KEEP_DAYS` goes, and every part no session names goes. Safe to run any number of times.
 * Every caller comes through here or `recover`, and both write the saves closed screens still owe first.
 */
export async function sweep(fs: DictationFs, audio: DictationAudioFiles, now = Date.now()) {
  await settleOwedSaves().catch(() => undefined);
  return serial(() => sweepNow(fs, audio, now));
}
/**
 * True once the pass is done. False when the index (or a part's details) couldn't be read, or a write it needed didn't
 * happen: then nothing at all was deleted, and the next pass tries again.
 */
async function sweepNow(fs: DictationFs, audio: DictationAudioFiles, now: number): Promise<boolean> {
  if (!(await settleWipe())) return false;
  const startedWipes = wipes;
  let found = await sessions(fs);
  if (!found) return false;
  for (const [owner, spared] of [...pendingForget]) {
    if (await forgetFound(fs, audio, owner, found, spared)) pendingForget.delete(owner);
    found = found.filter(({ session }) => !forgotten(session, owner, spared));
  }
  const named = new Set<string>(), kept: { name: string; session: SavedSession }[] = [], gone: string[] = [];
  // A part any session names is that session's, even one going now: never an orphan for another.
  const indexed = new Set(found.flatMap(({ session }) => session?.takes.map((take) => take.name) ?? []));
  for (const { name, session } of found) {
    const live = !!session && isLive(session.id);
    // Read, and not a session, or nobody came back for it in time: it goes. One that couldn't be read never got here.
    if (!session || finishedSession(session.id) || (!live && (unforgotten.has(session.id) || now - session.started > KEEP_MS))) { gone.push(name); continue; }
    session.takes.forEach((take) => named.add(take.name));
    if (!live) kept.push({ name, session });
  }
  // A part the app never got to list joins the session its name says, when that session is here and nobody holds it
  // now. Parts that can't be looked at now stop the pass, before anything is marked.
  let files: PartFile[] = [];
  if (kept.length) {
    try { files = await audio.list(); } catch { return false; }
  }
  const held = liveTakes(), listed = new Set(files.map((file) => file.name));
  for (const { name, session } of kept) {
    if (startedWipes !== wipes) return false;
    const id = session.id.toLowerCase();
    const orphans = files.filter((file) => partName.test(file.name) && sessionOfPart(file.name) === id && !indexed.has(file.name) && !held.has(file.name)
      && file.complete && file.size > 0).sort((a, b) => a.modified - b.modified);
    // Stopped, and not one of its parts is left (let go of in a run that ended before its index could go): nothing to offer.
    if (!session.recording && !orphans.length && session.takes.length && !session.takes.some((take) => listed.has(take.name))) { gone.push(name); continue; }
    if (!orphans.length && !session.recording) continue;
    const { recording, ...rest } = session, next = rest.takes.reduce((most, take) => Math.max(most, take.index + 1), 0);
    const takes = [...rest.takes, ...orphans.map((file, index) => ({
      requestId: file.name.slice(42, -4).toLowerCase(), name: file.name, seconds: Math.max(1, Math.round(file.size / BYTES_PER_SECOND)), index: next + index, continues: true,
    }))];
    orphans.forEach((file) => named.add(file.name));
    // Not written, and its parts would look like nobody's: nothing goes this time.
    try { await fs.write(at(fs, sessionsDir + name), JSON.stringify({ ...rest, takes, ...(recording ? { lost: true } : {}) })); } catch { return false; }
    // Signed out or erased while that write was on its way (a wipe doesn't wait on the queue): taken back, as a save is,
    // and a delete the phone refuses is remembered.
    if (startedWipes !== wipes) { await forget(fs, session.id); return false; }
  }
  // Everything this pass needed is written: only now does anything go.
  for (const name of gone) await fs.remove(at(fs, sessionsDir + name)).then(() => { unforgotten.delete(name.replace(/\.json$/, "")); }, () => undefined);
  // Read again just before any part goes: a screen may have started holding one, or saved a session, meanwhile.
  if (startedWipes !== wipes) return false;
  const again = await sessions(fs);
  if (!again) return false;
  const keep = new Set<string>([...named, ...liveTakes()]);
  for (const { session } of again) session?.takes.forEach((take) => keep.add(take.name));
  await audio.sweep([...keep]).catch(() => undefined);
  return true;
}

/**
 * What a settled chat may offer: its own kept recording (`lost` set if its end was cut off), and whether one of its
 * recordings was cut off with nothing kept. Another chat's or child's recording is left on disk for when she's there.
 * Another account's (a sign-out that couldn't finish) and an older enrollment's go.
 */
export async function recover(fs: DictationFs, audio: DictationAudioFiles, binding: Binding, now = Date.now()): Promise<{ offer: SavedSession | null; lost: boolean; told?: string[]; unreadable?: boolean }> {
  await settleOwedSaves().catch(() => undefined);
  return serial(() => recoverNow(fs, audio, binding, now));
}
async function recoverNow(fs: DictationFs, audio: DictationAudioFiles, binding: Binding, now: number) {
  const startedWipes = wipes, none = (unreadable = false) => ({ offer: null, lost: false, ...(unreadable ? { unreadable } : {}) });
  // Nothing is offered on a pass that couldn't read: the chat asks again when the app is next in front.
  if (!(await sweepNow(fs, audio, now))) return none(true);
  if (startedWipes !== wipes) return none();
  const found = await sessions(fs);
  if (!found) return none(true);
  // Nothing is used up here: the chat may have changed by the time this answers. A kept recording keeps its `lost` (its
  // screen saves it again as its own, its end marked); a cut-off warning goes only once its chat has shown it (`told`).
  let offer: SavedSession | null = null, lost = false;
  const told: string[] = [];
  for (const { name, session } of found) {
    if (!session || isLive(session.id) || unforgotten.has(session.id) || finishedSession(session.id)) continue;
    if (session.binding.owner !== binding.owner || session.binding.generation !== binding.generation) {
      await drop(fs, audio, name, session);
      continue;
    }
    if (!sameBinding(binding, session.binding)) continue;
    if (!session.takes.length) {
      if (session.lost) { lost = true; told.push(session.id); }
      else await fs.remove(at(fs, sessionsDir + name)).catch(() => undefined);
      continue;
    }
    if (!offer) offer = session;
  }
  // Signed out while it looked: nothing is offered.
  return startedWipes === wipes ? { offer, lost, ...(told.length ? { told } : {}) } : none();
}
/** Sign-out, erase and AI permission withdrawn: every recording, every saved session and every word in memory, whoever's. */
export async function wipe(fs: DictationFs | null, audio: DictationAudioFiles | null) {
  // Not in the queue, so sign-out never waits on a slow write: every write in it looks at `wipes` and keeps nothing.
  // Nothing is read, so it works on a locked phone; one that's refused anyway is owed, and done before anything else.
  wipes++;
  liveFiles.clear();
  pendingForget.clear();
  // Owed from the start, so a save that lands while this runs is spared; let go of only if it all went.
  const owed = pendingWipe = { fs, audio, spared: new Set<string>() };
  // Every screen's recording from before now, its words and what's owed go first; no screen records again until the
  // deletes below have answered.
  await wipeScreens(async () => {
    let done = true;
    if (fs) await fs.remove(at(fs, sessionsDir)).catch(() => { done = false; });
    await audio?.wipe().catch(() => { done = false; });
    // The module's delete doesn't say when it fails: done only once no part is left to list (none can start meanwhile).
    if (done && audio) done = await audio.list().then((left) => !left.length, () => false);
    if (done && pendingWipe === owed) pendingWipe = null;
  });
}
/**
 * The server says AI permission is off for this account: every recording it kept on this phone goes, with its words in
 * memory, whichever chat or enrollment it was for. A screen holding one is emptied by the hook's wipe on the same change
 * (lib/use-dictation.ts).
 */
export function forgetOwner(fs: DictationFs | null, audio: DictationAudioFiles | null, owner: string) {
  if (!owner) return Promise.resolve();
  // Recordings a closed screen still owes the disk are hers too: they go now, unread.
  forgetOwed(owner);
  if (!fs) return Promise.resolve();
  return serial(async () => {
    // Which ones are hers can't be told without reading: until they can be read, every pass tries again first (the
    // app's next sweep, at the latest when it's next in front), and nothing is offered meanwhile without permission.
    const found = await sessions(fs);
    // Asked again: what was written since the last time is withdrawn too.
    if (!found || !(await forgetFound(fs, audio, owner, found))) pendingForget.set(owner, new Set());
    else pendingForget.delete(owner);
  });
}
