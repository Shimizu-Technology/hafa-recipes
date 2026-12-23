import { beforeEach, describe, expect, it } from "vitest";
import { holdFile, liveSessions, liveTakes, recover, releaseFile, saveSession, sweep, wipe, wipeCount, type DictationAudioFiles, type DictationFs } from "./dictation-files";
import type { SavedSession } from "./dictation";

const root = "file:///cache/";
/** The cache directory's session files in memory: paths are files, folders are prefixes. */
function memoryFs(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial).map(([path, text]) => [root + path, text]));
  const fs: DictationFs = {
    root,
    read: async (uri) => files.get(uri) ?? null,
    write: async (uri, text) => { files.set(uri, text); },
    list: async (uri) => {
      const names = [...files.keys()].filter((key) => key.startsWith(uri)).map((key) => key.slice(uri.length)).filter((name) => !name.includes("/"));
      if (!names.length) throw new Error("missing");
      return names;
    },
    remove: async (uri) => { for (const key of [...files.keys()]) if (key === uri || (uri.endsWith("/") && key.startsWith(uri))) files.delete(key); },
  };
  const read = (id: string) => JSON.parse(files.get(`${root}dictation/${id}.json`) ?? "null") as SavedSession | null;
  return { fs, files, read, sessions: () => [...files.keys()].map((key) => key.slice(root.length)).sort() };
}
/** The module's audio folder, as names. */
function audioFolder(...names: string[]) {
  const files = new Set(names), wiped = { count: 0 };
  const audio: DictationAudioFiles = {
    sweep: async (keep) => { for (const name of [...files]) if (!keep.includes(name)) files.delete(name); },
    remove: async (names) => { names.forEach((name) => files.delete(name)); },
    wipe: async () => { wiped.count++; files.clear(); },
  };
  return { audio, files, wiped };
}
const part = (letter: string) => `part-${letter.repeat(8)}-AAAA-4AAA-8AAA-AAAAAAAAAAAA.m4a`;
const take = (letter: string, sequence: number) => ({ requestId: `r-${letter}`, name: part(letter), seconds: 180, sequence, continues: sequence > 1 });
const session = (id: string, takes: SavedSession["takes"], extra: Partial<SavedSession> = {}) =>
  JSON.stringify({ v: 2, id, owner: "owner-a", child: "juniper", takes, ...extra });

beforeEach(async () => {
  liveSessions.clear();
  await wipe(null, null);
});

describe("on launch", () => {
  it("marks a session that was still recording as cut off, keeps its finished parts, and clears strays and broken files", async () => {
    const m = memoryFs({
      "dictation/s1.json": session("s1", [take("A", 1), take("B", 2)], { recording: true }),
      "dictation/broken.json": "{not json",
      "dictation/old.json": JSON.stringify({ v: 1, id: "old", owner: "owner-a", child: "juniper", takes: [{ uri: "ExpoAudio/x.m4a" }] }),
    });
    const a = audioFolder(part("A"), part("B"), part("C"), part("D"));
    await sweep(m.fs, a.audio);
    expect(m.sessions()).toEqual(["dictation/s1.json"]);
    expect(m.read("s1")).toMatchObject({ lost: true, takes: [{ name: part("A") }, { name: part("B") }] });
    expect(m.read("s1")?.recording).toBeUndefined();
    expect([...a.files].sort()).toEqual([part("A"), part("B")]);
  });

  it("leaves a live screen's session and the parts it holds alone, and is safe to run again", async () => {
    const m = memoryFs({ "dictation/live.json": session("live", [take("A", 1)], { recording: true }) });
    const a = audioFolder(part("A"), part("B"));
    liveSessions.add("live");
    holdFile(part("B"));
    await sweep(m.fs, a.audio);
    await sweep(m.fs, a.audio);
    expect(m.read("live")?.lost).toBeUndefined();
    expect([...a.files].sort()).toEqual([part("A"), part("B")]);
    releaseFile(part("B"));
    expect(liveTakes().has(part("B"))).toBe(false);
  });

  it("refuses a session naming a file that isn't one of the module's parts", async () => {
    const m = memoryFs({ "dictation/bad.json": session("bad", [{ ...take("A", 1), name: "../Documents/secret.m4a" }]) });
    await sweep(m.fs, audioFolder().audio);
    expect(m.sessions()).toEqual([]);
  });
});

describe("offering it again", () => {
  it("offers the same account and child's recording once, with the cut-off mark, and clears the mark on disk", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("A", 1)], { lost: true }) }), a = audioFolder(part("A"));
    const found = await recover(m.fs, a.audio, "owner-a", "juniper");
    expect(found.offer).toMatchObject({ id: "s1", lost: true });
    expect(found.lost).toBe(false);
    expect(m.read("s1")?.lost).toBeUndefined();
    expect(a.files.has(part("A"))).toBe(true);
  });

  it("deletes another account's or another child's recording and never offers it", async () => {
    const m = memoryFs({
      "dictation/other.json": session("other", [take("A", 1)], { owner: "owner-b" }),
      "dictation/sibling.json": session("sibling", [take("B", 1)], { child: "another-child" }),
    });
    const a = audioFolder(part("A"), part("B"));
    const found = await recover(m.fs, a.audio, "owner-a", "juniper");
    expect(found.offer).toBeNull();
    expect(m.sessions()).toEqual([]);
    expect(a.files.size).toBe(0);
  });

  it("says once that a recording was cut off before any of it was kept", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [], { recording: true }) }), a = audioFolder();
    await sweep(m.fs, a.audio);
    expect(await recover(m.fs, a.audio, "owner-a", "juniper")).toEqual({ offer: null, lost: true });
    expect(await recover(m.fs, a.audio, "owner-a", "juniper")).toEqual({ offer: null, lost: false });
  });
});

describe("saving", () => {
  const live = (extra: Partial<SavedSession> = {}): SavedSession => ({ v: 2, id: "s1", owner: "owner-a", child: "juniper", takes: [take("A", 1)], ...extra });

  it("keeps named fields only, never words", async () => {
    const m = memoryFs();
    await saveSession(m.fs, { ...live({ recording: true }), takes: [{ ...take("A", 1), text: "what she said" } as SavedSession["takes"][number]] }, wipeCount());
    const text = m.files.get(`${root}dictation/s1.json`)!;
    expect(text).not.toMatch(/what she said/);
    expect(JSON.parse(text)).toEqual({ v: 2, id: "s1", owner: "owner-a", child: "juniper", recording: true, takes: [take("A", 1)] });
  });

  it("saves nothing once she has signed out, even a save already on its way", async () => {
    const m = memoryFs(), started = wipeCount();
    await wipe(m.fs, null);
    await saveSession(m.fs, live(), started);
    expect(m.sessions()).toEqual([]);
    const slow = memoryFs(), before = wipeCount(), write = slow.fs.write;
    slow.fs.write = async (uri, text) => { await write(uri, text); await wipe(null, null); };
    await saveSession(slow.fs, live(), before);
    expect(slow.sessions()).toEqual([]);
  });

  it("signing out deletes every recording and session, whoever's, and lets go of every held part", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("A", 1)]), "dictation/s2.json": session("s2", [take("B", 1)], { owner: "owner-b" }) });
    const a = audioFolder(part("A"), part("B"));
    holdFile(part("A"));
    await wipe(m.fs, a.audio);
    expect(m.sessions()).toEqual([]);
    expect(a.wiped.count).toBe(1);
    expect(liveTakes().size).toBe(0);
  });
});
