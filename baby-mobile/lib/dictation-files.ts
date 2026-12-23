/**
 * Where dictation audio lives, and when it goes. Everything is in this app's own cache directory, never the App Group:
 * the recorder writes `ExpoAudio/recording-*.m4a` (iOS) or `Audio/recording-*.m4a` (Android), and a small JSON per
 * session in `dictation/` names its takes (request IDs, files, lengths; never words). Nothing here is logged.
 *
 * - A take that was finalised and never sent is offered again, once, to the same account and the same child, the next
 *   time an Ask screen opens. Any other account or child: deleted.
 * - A take that was still recording when the app was killed has no index at the end of its file (m4a writes it on stop),
 *   so it can't be played or sent. It's deleted. The app finalises at every lock, call, trip out of the app and screen
 *   change, so this only happens on a crash or a dead battery; and on iOS a long talk rolls into a new finished part
 *   every few minutes, so what's lost is the last few minutes at most. The parts before it are offered, in order, with
 *   a plain line that the end may be missing. With no finished part, that account is told once that it was cut off.
 * - Signing out or erasing deletes all of it.
 */
import type { SavedSession } from "./dictation";

export interface DictationFs {
  /** The cache directory as a `file://` URI ending in "/". */
  root: string;
  read(uri: string): Promise<string | null>;
  write(uri: string, text: string): Promise<void>;
  list(uri: string): Promise<string[]>;
  remove(uri: string): Promise<void>;
  exists(uri: string): Promise<boolean>;
}
const sessionsDir = "dictation/";
/** The recorder's own folders, by platform. Only dictation records, so anything in them is ours. */
export const recorderDirs = ["ExpoAudio/", "Audio/"];
/** Sessions held by a screen in this run of the app. A sweep or another screen never touches them. */
export const liveSessions = new Set<string>();
/** Moves on at every sign-out or erase, so a screen finishing its save afterwards keeps nothing. */
let wipes = 0;
export const wipeCount = () => wipes;

/** Stored relative to the cache directory: the app's container path can change between updates. */
export function relative(fs: DictationFs, uri: string) {
  return uri.startsWith(fs.root) ? uri.slice(fs.root.length) : null;
}
const absolute = (fs: DictationFs, path: string) => fs.root + path;

function parse(text: string | null): SavedSession | null {
  try {
    const value = JSON.parse(text ?? "") as SavedSession;
    if (value?.v !== 1 || typeof value.id !== "string" || typeof value.owner !== "string" || !Array.isArray(value.takes)) return null;
    if (value.takes.some((take) => typeof take?.uri !== "string" || typeof take.requestId !== "string" || typeof take.seconds !== "number")) return null;
    return value;
  } catch { return null; }
}
async function sessions(fs: DictationFs) {
  const names = await fs.list(absolute(fs, sessionsDir)).catch(() => [] as string[]), found: { name: string; session: SavedSession | null }[] = [];
  for (const name of names.filter((item) => item.endsWith(".json")))
    found.push({ name, session: parse(await fs.read(absolute(fs, sessionsDir + name)).catch(() => null)) });
  return found;
}

/** Takes are stored with relative paths; this answers with full URIs for the controller. */
export async function saveSession(fs: DictationFs, session: SavedSession, startedWipes: number) {
  if (startedWipes !== wipes) return;
  const takes = session.takes.flatMap((take) => {
    const path = relative(fs, take.uri);
    // Named fields only: never a take's words.
    return path ? [{ requestId: take.requestId, uri: path, seconds: take.seconds, finalized: take.finalized, ...(take.continues ? { continues: true } : {}) }] : [];
  });
  await fs.write(absolute(fs, `${sessionsDir}${session.id}.json`), JSON.stringify({ v: 1, id: session.id, owner: session.owner, child: session.child, takes }));
  // Signed out while that write was on its way: take it back.
  if (startedWipes !== wipes) await forgetSession(fs, session.id);
}
export async function forgetSession(fs: DictationFs, id: string) {
  await fs.remove(absolute(fs, `${sessionsDir}${id}.json`)).catch(() => undefined);
}

/**
 * On launch, before anyone is known: drops what can't be kept (unfinished takes, missing files, stray recordings) and
 * keeps finished ones for their own account to decide. Safe to run any number of times.
 */
export async function sweep(fs: DictationFs) {
  const keep = new Set<string>();
  for (const { name, session } of await sessions(fs)) {
    if (session && liveSessions.has(session.id)) { session.takes.forEach((take) => keep.add(take.uri)); continue; }
    if (!session) { await fs.remove(absolute(fs, sessionsDir + name)).catch(() => undefined); continue; }
    const takes: SavedSession["takes"] = [];
    let lost = !!session.lost;
    for (const take of session.takes) {
      if (take.finalized && await fs.exists(absolute(fs, take.uri)).catch(() => false)) { takes.push(take); keep.add(take.uri); continue; }
      if (!take.finalized) lost = true;
      await fs.remove(absolute(fs, take.uri)).catch(() => undefined);
    }
    if (!takes.length && !lost) await fs.remove(absolute(fs, sessionsDir + name)).catch(() => undefined);
    else if (takes.length !== session.takes.length || lost !== !!session.lost)
      await fs.write(absolute(fs, sessionsDir + name), JSON.stringify({ ...session, takes, ...(lost ? { lost } : {}) })).catch(() => undefined);
  }
  for (const dir of recorderDirs) {
    for (const name of await fs.list(absolute(fs, dir)).catch(() => [] as string[]))
      if (!keep.has(dir + name) && !liveTakes().has(dir + name)) await fs.remove(absolute(fs, dir + name)).catch(() => undefined);
  }
}
/** Files a live screen is recording right now, which may not be in its saved session yet. */
const liveFiles = new Set<string>();
export const liveTakes = () => liveFiles;
export function holdFile(fs: DictationFs, uri: string) { const path = relative(fs, uri); if (path) liveFiles.add(path); }
export function releaseFile(fs: DictationFs, uri: string) { const path = relative(fs, uri); if (path) liveFiles.delete(path); }

/**
 * What an Ask screen for this account and child may offer. Another account's or child's recording is deleted, as is
 * the "cut off" mark once said. Answers the first kept session (full URIs, `lost` set if its end was cut off) and
 * whether a recording was lost with nothing kept.
 */
export async function recover(fs: DictationFs, owner: string, child: string | null) {
  await sweep(fs);
  let offer: SavedSession | null = null, lost = false;
  for (const { name, session } of await sessions(fs)) {
    if (!session || liveSessions.has(session.id)) continue;
    if (session.owner !== owner || (session.child ?? null) !== child) { await drop(fs, name, session); continue; }
    if (!session.takes.length) {
      if (session.lost) lost = true;
      await fs.remove(absolute(fs, sessionsDir + name)).catch(() => undefined);
      continue;
    }
    if (offer) continue;
    offer = { ...session, takes: session.takes.map((take) => ({ ...take, uri: absolute(fs, take.uri) })) };
    if (session.lost) await fs.write(absolute(fs, sessionsDir + name), JSON.stringify({ ...session, lost: undefined })).catch(() => undefined);
  }
  return { offer, lost };
}
async function drop(fs: DictationFs, name: string, session: SavedSession) {
  for (const take of session.takes) await fs.remove(absolute(fs, take.uri)).catch(() => undefined);
  await fs.remove(absolute(fs, sessionsDir + name)).catch(() => undefined);
}
/** Sign-out and erase: every recording and every saved session, whoever's. */
export async function wipe(fs: DictationFs) {
  wipes++;
  for (const dir of [sessionsDir, ...recorderDirs]) await fs.remove(absolute(fs, dir)).catch(() => undefined);
}
