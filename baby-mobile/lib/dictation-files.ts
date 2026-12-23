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
 * it goes; the finished parts before it are offered with a line that the end may be missing.
 */
import { KEEP_MS, forgetWords, sameBinding, type Binding, type SavedSession } from "./dictation";

/** The cache directory's JSON, for the session files. */
export interface DictationFs {
  /** The cache directory as a `file://` URI ending in "/". */
  root: string;
  read(uri: string): Promise<string | null>;
  write(uri: string, text: string): Promise<void>;
  list(uri: string): Promise<string[]>;
  remove(uri: string): Promise<void>;
}
/** The module's audio folder. */
export interface DictationAudioFiles {
  /** Deletes every part not named (and leaves alone whatever a recording or an upload holds right now). */
  sweep(keep: string[]): Promise<void>;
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
export async function saveSession(fs: DictationFs, session: SavedSession, startedWipes = wipes) {
  if (startedWipes !== wipes) return;
  const { owner, generation, child, place } = session.binding;
  // Named fields only: never a part's words.
  const takes = session.takes.map(({ requestId, name, seconds, index, continues, gapBefore, gapAfter }) =>
    ({ requestId, name, seconds, index, continues: !!continues, ...(gapBefore === true ? { gapBefore } : {}), ...(gapAfter === true ? { gapAfter } : {}) }));
  await fs.write(at(fs, `${sessionsDir}${session.id}.json`), JSON.stringify({
    v: 3, id: session.id, binding: { owner, generation, child, place }, started: session.started, takes, ...(session.recording ? { recording: true } : {}),
  }));
  // Signed out while that write was on its way: take it back.
  if (startedWipes !== wipes) await forgetSession(fs, session.id);
}
export async function forgetSession(fs: DictationFs, id: string) {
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
export async function sweep(fs: DictationFs, audio: DictationAudioFiles, now = Date.now()) {
  const keep = new Set<string>(liveTakes());
  for (const { name, session } of await sessions(fs)) {
    const live = !!session && liveSessions.has(session.id);
    if (!session || (!live && now - session.started > KEEP_MS)) { await fs.remove(at(fs, sessionsDir + name)).catch(() => undefined); continue; }
    session.takes.forEach((take) => keep.add(take.name));
    if (live || !session.recording) continue;
    const { recording: _recording, ...rest } = session;
    await fs.write(at(fs, sessionsDir + name), JSON.stringify({ ...rest, lost: true })).catch(() => undefined);
  }
  await audio.sweep([...keep]).catch(() => undefined);
}

/**
 * What a settled chat may offer: its own kept recording (`lost` set if its end was cut off), and whether one of its
 * recordings was cut off with nothing kept. Another chat's or child's recording is left on disk for when she's there.
 * Another account's (a sign-out that couldn't finish) and an older enrollment's go.
 */
export async function recover(fs: DictationFs, audio: DictationAudioFiles, binding: Binding, now = Date.now()) {
  await sweep(fs, audio, now);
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
    if (session.lost) await fs.write(at(fs, sessionsDir + name), JSON.stringify({ ...session, lost: undefined })).catch(() => undefined);
  }
  return { offer, lost };
}
/** Sign-out, erase and AI permission withdrawn: every recording, every saved session and every word in memory, whoever's. */
export async function wipe(fs: DictationFs | null, audio: DictationAudioFiles | null) {
  wipes++;
  liveFiles.clear();
  forgetWords();
  if (fs) await fs.remove(at(fs, sessionsDir)).catch(() => undefined);
  await audio?.wipe().catch(() => undefined);
}
