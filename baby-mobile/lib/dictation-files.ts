/**
 * Where dictation audio lives, and when it goes. The audio is in the module's own folder, Library/Caches/HafaBabyDictation
 * (never the App Group), and every call names a part by its file name, never a path. A small JSON per session in the
 * cache's `dictation/` lists its parts (request IDs, names, lengths, order; never words). Nothing here is logged.
 *
 * - Finished parts that weren't sent are offered again, once, to the same account and the same child, the next time an
 *   Ask screen for them opens. Any other account or child: deleted.
 * - The part still being written when the app was killed can't be read (its index is written on close), so it's
 *   deleted. Parts roll every few minutes and close at every pause, lock, call and screen change, so at most the last
 *   few minutes go: the parts before are offered with a plain line that the end may be missing. With no finished part,
 *   that account is told once that a recording was cut off.
 * - Signing out or erasing deletes all of it.
 */
import type { SavedSession } from "./dictation";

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
/** Moves on at every sign-out or erase, so a screen finishing its save afterwards keeps nothing. */
let wipes = 0;
export const wipeCount = () => wipes;

const at = (fs: DictationFs, path: string) => fs.root + path;
const partName = /^part-[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\.m4a$/;

function parse(text: string | null): SavedSession | null {
  try {
    const value = JSON.parse(text ?? "") as SavedSession;
    if (value?.v !== 2 || typeof value.id !== "string" || typeof value.owner !== "string" || !Array.isArray(value.takes)) return null;
    if (value.takes.some((take) => typeof take?.name !== "string" || !partName.test(take.name) || typeof take.requestId !== "string"
      || typeof take.seconds !== "number" || typeof take.sequence !== "number")) return null;
    return value;
  } catch { return null; }
}
async function sessions(fs: DictationFs) {
  const names = await fs.list(at(fs, sessionsDir)).catch(() => [] as string[]), found: { name: string; session: SavedSession | null }[] = [];
  for (const name of names.filter((item) => item.endsWith(".json")))
    found.push({ name, session: parse(await fs.read(at(fs, sessionsDir + name)).catch(() => null)) });
  return found;
}

export async function saveSession(fs: DictationFs, session: SavedSession, startedWipes: number) {
  if (startedWipes !== wipes) return;
  // Named fields only: never a part's words.
  const takes = session.takes.map(({ requestId, name, seconds, sequence, continues }) => ({ requestId, name, seconds, sequence, continues: !!continues }));
  await fs.write(at(fs, `${sessionsDir}${session.id}.json`), JSON.stringify({
    v: 2, id: session.id, owner: session.owner, child: session.child, takes, ...(session.recording ? { recording: true } : {}),
  }));
  // Signed out while that write was on its way: take it back.
  if (startedWipes !== wipes) await forgetSession(fs, session.id);
}
export async function forgetSession(fs: DictationFs, id: string) {
  await fs.remove(at(fs, `${sessionsDir}${id}.json`)).catch(() => undefined);
}

/**
 * On launch, before anyone is known: a session that was still recording is marked cut off, a broken one is dropped, and
 * every part no session names goes. Safe to run any number of times.
 */
export async function sweep(fs: DictationFs, audio: DictationAudioFiles) {
  const keep = new Set<string>(liveTakes());
  for (const { name, session } of await sessions(fs)) {
    if (!session) { await fs.remove(at(fs, sessionsDir + name)).catch(() => undefined); continue; }
    session.takes.forEach((take) => keep.add(take.name));
    if (liveSessions.has(session.id) || !session.recording) continue;
    const { recording: _recording, ...rest } = session;
    await fs.write(at(fs, sessionsDir + name), JSON.stringify({ ...rest, lost: true })).catch(() => undefined);
  }
  await audio.sweep([...keep]).catch(() => undefined);
}

/**
 * What an Ask screen for this account and child may offer. Another account's or child's recording is deleted, as is
 * the "cut off" mark once said. Answers the first kept session (`lost` set if its end was cut off) and whether a
 * recording was lost with nothing kept.
 */
export async function recover(fs: DictationFs, audio: DictationAudioFiles, owner: string, child: string | null) {
  await sweep(fs, audio);
  let offer: SavedSession | null = null, lost = false;
  for (const { name, session } of await sessions(fs)) {
    if (!session || liveSessions.has(session.id)) continue;
    if (session.owner !== owner || (session.child ?? null) !== child) {
      await audio.remove(session.takes.map((take) => take.name)).catch(() => undefined);
      await fs.remove(at(fs, sessionsDir + name)).catch(() => undefined);
      continue;
    }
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
/** Sign-out and erase: every recording and every saved session, whoever's. */
export async function wipe(fs: DictationFs | null, audio: DictationAudioFiles | null) {
  wipes++;
  liveFiles.clear();
  if (fs) await fs.remove(at(fs, sessionsDir)).catch(() => undefined);
  await audio?.wipe().catch(() => undefined);
}
