/**
 * Where dictation audio lives, and when it goes. The audio is in the module's own folder, Library/Caches/HafaBabyDictation
 * (never the App Group), and every call names a part by its file name, never a path. A small JSON per session in the
 * cache's `dictation/` lists its parts and the chat they belong to (request IDs, names, lengths, order; never words).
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
 * it goes; the finished parts before it are offered with a line that the end may be missing. A part the phone closed
 * properly but the app never got to list (iOS ended it a moment later) is added to the one recording that was under
 * way, when there is exactly one and the part was written during it; otherwise it can't be tied to anyone, so it goes.
 *
 * Every read and write of the saved sessions goes through one queue, in the order asked, so a sweep never deletes a part
 * a save is about to name and a forget is never undone by a save still on its way.
 */
import { BYTES_PER_SECOND, KEEP_MS, forgetWords, forgetWordsOf, sameBinding, type Binding, type SavedSession } from "./dictation";

/** The cache directory's JSON, for the session files. */
export interface DictationFs {
  /** The cache directory as a `file://` URI ending in "/". */
  root: string;
  read(uri: string): Promise<string | null>;
  write(uri: string, text: string): Promise<void>;
  list(uri: string): Promise<string[]>;
  remove(uri: string): Promise<void>;
}
/** A part file in the module's folder, as the phone sees it. */
export interface PartFile {
  name: string; size: number;
  /** When it was last written (ms). */
  modified: number;
  /** Its index is written: the phone closed it properly, so it opens. */
  complete: boolean;
}
/** The module's audio folder. */
export interface DictationAudioFiles {
  /** Deletes every part not named (and leaves alone whatever a recording or an upload holds right now). */
  sweep(keep: string[]): Promise<void>;
  /** The part files there now. */
  list(): Promise<PartFile[]>;
  remove(names: string[]): Promise<void>;
  wipe(): Promise<void>;
}
const sessionsDir = "dictation/";
/** Sessions held by a screen in this run of the app. A sweep or another screen never touches them. */
export const liveSessions = new Set<string>();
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
export function resetDictationFiles() { disk = Promise.resolve(); liveFiles.clear(); liveSessions.clear(); }

/**
 * Whether an .m4a's index (`moov`) is written, walking its top-level boxes. The phone writes it as it closes a part;
 * one being written when the app was killed has none, and can't be read. `read` answers up to `length` bytes at `position`.
 */
export async function closedM4a(read: (position: number, length: number) => Promise<Uint8Array | null>, size: number) {
  let position = 0;
  for (let boxes = 0; boxes < 64 && position + 8 <= size; boxes++) {
    const head = await read(position, 16).catch(() => null);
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
const partName = /^part-[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\.m4a$/;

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
async function sessions(fs: DictationFs) {
  const names = await fs.list(at(fs, sessionsDir)).catch(() => [] as string[]), found: { name: string; session: SavedSession | null }[] = [];
  for (const name of names.filter((item) => item.endsWith(".json")))
    found.push({ name, session: parse(await fs.read(at(fs, sessionsDir + name)).catch(() => null)) });
  return found;
}

/** Writes a session, unless a wipe happened since `startedWipes` (then it's taken back). */
export function saveSession(fs: DictationFs, session: SavedSession, startedWipes = wipes) {
  return serial(() => save(fs, session, startedWipes));
}
async function save(fs: DictationFs, session: SavedSession, startedWipes: number) {
  if (startedWipes !== wipes) return;
  const { owner, generation, child, place } = session.binding;
  // Named fields only: never a part's words.
  const takes = session.takes.map(({ requestId, name, seconds, index, continues, gapBefore, gapAfter }) =>
    ({ requestId, name, seconds, index, continues: !!continues, ...(gapBefore === true ? { gapBefore } : {}), ...(gapAfter === true ? { gapAfter } : {}) }));
  await fs.write(at(fs, `${sessionsDir}${session.id}.json`), JSON.stringify({
    v: 3, id: session.id, binding: { owner, generation, child, place }, started: session.started, takes,
    ...(session.recording ? { recording: true, ...(typeof session.since === "number" ? { since: session.since } : {}) } : {}),
  }));
  // Signed out while that write was on its way: take it back.
  if (startedWipes !== wipes) await forget(fs, session.id);
}
export function forgetSession(fs: DictationFs, id: string) { return serial(() => forget(fs, id)); }
async function forget(fs: DictationFs, id: string) {
  await fs.remove(at(fs, `${sessionsDir}${id}.json`)).catch(() => undefined);
}
async function drop(fs: DictationFs, audio: DictationAudioFiles, name: string, session: SavedSession | null) {
  if (session?.takes.length) await audio.remove(session.takes.map((take) => take.name)).catch(() => undefined);
  await fs.remove(at(fs, sessionsDir + name)).catch(() => undefined);
}

/**
 * On launch, before anyone is known, and before each offer: a session that was still recording is marked cut off, a
 * broken one or one past `KEEP_DAYS` goes, and every part no session names goes. Safe to run any number of times.
 */
export function sweep(fs: DictationFs, audio: DictationAudioFiles, now = Date.now()) { return serial(() => sweepNow(fs, audio, now)); }
/** A part closed this long before the recording's own clock still counts as written during it (clocks and rounding). */
const SINCE_SLACK_MS = 1000;
async function sweepNow(fs: DictationFs, audio: DictationAudioFiles, now: number) {
  const startedWipes = wipes, found = await sessions(fs), named = new Set<string>(), cut: { name: string; session: SavedSession }[] = [];
  for (const { name, session } of found) {
    const live = !!session && liveSessions.has(session.id);
    if (!session || (!live && now - session.started > KEEP_MS)) { await fs.remove(at(fs, sessionsDir + name)).catch(() => undefined); continue; }
    session.takes.forEach((take) => named.add(take.name));
    if (!live && session.recording) cut.push({ name, session });
  }
  // The one recording that was under way when the app ended gets the parts the phone closed for it but the app never
  // listed. Two of them, or none, and no part can be tied to anyone: it goes.
  const files = cut.length === 1 && typeof cut[0].session.since === "number" ? await audio.list().catch(() => [] as PartFile[]) : [];
  for (const { name, session } of cut) {
    if (startedWipes !== wipes) return;
    const { recording: _recording, since, ...rest } = session, held = liveTakes();
    const orphans = typeof since === "number" ? files.filter((file) => partName.test(file.name) && !named.has(file.name) && !held.has(file.name)
      && file.complete && file.size > 0 && file.modified >= since - SINCE_SLACK_MS).sort((a, b) => a.modified - b.modified) : [];
    const next = rest.takes.reduce((most, take) => Math.max(most, take.index + 1), 0);
    const takes = [...rest.takes, ...orphans.map((file, index) => ({
      requestId: file.name.slice(5, -4).toLowerCase(), name: file.name, seconds: Math.max(1, Math.round(file.size / BYTES_PER_SECOND)), index: next + index, continues: true,
    }))];
    orphans.forEach((file) => named.add(file.name));
    await fs.write(at(fs, sessionsDir + name), JSON.stringify({ ...rest, takes, lost: true })).catch(() => undefined);
  }
  // Read again just before anything goes: a screen may have started holding a part, or saved a session, meanwhile.
  if (startedWipes !== wipes) return;
  const keep = new Set<string>([...named, ...liveTakes()]);
  for (const id of liveSessions) for (const { session } of found) if (session?.id === id) session.takes.forEach((take) => keep.add(take.name));
  await audio.sweep([...keep]).catch(() => undefined);
}

/**
 * What a settled chat may offer: its own kept recording (`lost` set if its end was cut off), and whether one of its
 * recordings was cut off with nothing kept. Another chat's or child's recording is left on disk for when she's there.
 * Another account's (a sign-out that couldn't finish) and an older enrollment's go.
 */
export function recover(fs: DictationFs, audio: DictationAudioFiles, binding: Binding, now = Date.now()) {
  return serial(() => recoverNow(fs, audio, binding, now));
}
async function recoverNow(fs: DictationFs, audio: DictationAudioFiles, binding: Binding, now: number) {
  const startedWipes = wipes;
  await sweepNow(fs, audio, now);
  if (startedWipes !== wipes) return { offer: null, lost: false };
  let offer: SavedSession | null = null, lost = false;
  for (const { name, session } of await sessions(fs)) {
    if (!session || liveSessions.has(session.id)) continue;
    if (session.binding.owner !== binding.owner || session.binding.generation !== binding.generation) {
      await drop(fs, audio, name, session);
      continue;
    }
    if (!sameBinding(binding, session.binding)) continue;
    if (!session.takes.length) {
      if (session.lost) lost = true;
      await fs.remove(at(fs, sessionsDir + name)).catch(() => undefined);
      continue;
    }
    if (offer) continue;
    offer = session;
    if (session.lost && startedWipes === wipes) await fs.write(at(fs, sessionsDir + name), JSON.stringify({ ...session, lost: undefined })).catch(() => undefined);
  }
  // Signed out while it looked: nothing is offered.
  return startedWipes === wipes ? { offer, lost } : { offer: null, lost: false };
}
/** Sign-out, erase and AI permission withdrawn: every recording, every saved session and every word in memory, whoever's. */
export async function wipe(fs: DictationFs | null, audio: DictationAudioFiles | null) {
  // Not in the queue, so sign-out never waits on a slow write: every write in it looks at `wipes` and keeps nothing.
  wipes++;
  liveFiles.clear();
  forgetWords();
  if (fs) await fs.remove(at(fs, sessionsDir)).catch(() => undefined);
  await audio?.wipe().catch(() => undefined);
}
/**
 * The server says AI permission is off for this account: every recording it kept on this phone goes, with its words in
 * memory, whichever chat or enrollment it was for. A screen holding one now lets go of its own (lib/use-dictation.ts).
 */
export function forgetOwner(fs: DictationFs | null, audio: DictationAudioFiles | null, owner: string) {
  if (!fs || !owner) return Promise.resolve();
  return serial(async () => {
    for (const { name, session } of await sessions(fs)) {
      if (!session || session.binding.owner !== owner || liveSessions.has(session.id)) continue;
      forgetWordsOf(session.takes.map((take) => take.requestId));
      if (audio) await drop(fs, audio, name, session);
      else await fs.remove(at(fs, sessionsDir + name)).catch(() => undefined);
    }
  });
}
