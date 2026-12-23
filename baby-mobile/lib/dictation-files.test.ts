import { beforeEach, describe, expect, it } from "vitest";
import { holdFile, liveSessions, liveTakes, recover, releaseFile, saveSession, sweep, wipe, wipeCount, type DictationAudioFiles, type DictationFs, type PartFile } from "./dictation-files";
import { KEEP_MS, type Binding, type SavedSession } from "./dictation";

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
  const files = new Set(names), wiped = { count: 0 }, info = new Map<string, Partial<PartFile>>();
  const audio: DictationAudioFiles = {
    sweep: async (keep) => { for (const name of [...files]) if (!keep.includes(name)) files.delete(name); },
    remove: async (names) => { names.forEach((name) => files.delete(name)); },
    wipe: async () => { wiped.count++; files.clear(); },
    list: async () => [...files].map((name) => ({ name, size: 40_000, modified: now, complete: true, ...info.get(name) })),
  };
  return { audio, files, wiped, info };
}
const part = (letter: string) => `part-${letter.repeat(8)}-AAAA-4AAA-8AAA-AAAAAAAAAAAA.m4a`;
const take = (letter: string, index: number) => ({ requestId: `r-${letter}`, name: part(letter), seconds: 180, index, continues: index > 0 });
const juniper: Binding = { owner: "owner-a", generation: 1, child: "juniper", place: "chat:juniper" };
const now = Date.UTC(2026, 11, 24);
const session = (id: string, takes: SavedSession["takes"], extra: Partial<SavedSession> = {}) =>
  JSON.stringify({ v: 3, id, binding: juniper, started: now - 60_000, takes, ...extra });

beforeEach(async () => {
  liveSessions.clear();
  await wipe(null, null);
});

describe("on launch", () => {
  it("marks a session that was still recording as cut off, keeps its finished parts, and clears strays and broken files", async () => {
    const m = memoryFs({
      "dictation/s1.json": session("s1", [take("A", 0), take("B", 1)], { recording: true }),
      "dictation/broken.json": "{not json",
      // The build before this one's format: never offered, its parts swept.
      "dictation/old.json": JSON.stringify({ v: 2, id: "old", owner: "owner-a", child: "juniper", takes: [{ ...take("C", 0), sequence: 1 }] }),
    });
    const a = audioFolder(part("A"), part("B"), part("C"), part("D"));
    await sweep(m.fs, a.audio, now);
    expect(m.sessions()).toEqual(["dictation/s1.json"]);
    expect(m.read("s1")).toMatchObject({ lost: true, takes: [{ name: part("A") }, { name: part("B") }] });
    expect(m.read("s1")?.recording).toBeUndefined();
    expect([...a.files].sort()).toEqual([part("A"), part("B")]);
  });

  it(`deletes a recording nobody came back for after ${KEEP_MS / 86_400_000} days, and keeps a younger one`, async () => {
    const m = memoryFs({
      "dictation/old.json": session("old", [take("A", 0)], { started: now - KEEP_MS - 1 }),
      "dictation/young.json": session("young", [take("B", 0)], { started: now - KEEP_MS + 60_000 }),
    });
    const a = audioFolder(part("A"), part("B"));
    await sweep(m.fs, a.audio, now);
    expect(m.sessions()).toEqual(["dictation/young.json"]);
    expect([...a.files]).toEqual([part("B")]);
  });

  it("leaves a live screen's session and the parts it holds alone, and is safe to run again", async () => {
    const m = memoryFs({ "dictation/live.json": session("live", [take("A", 0)], { recording: true }) });
    const a = audioFolder(part("A"), part("B"));
    liveSessions.add("live");
    holdFile(part("B"));
    await sweep(m.fs, a.audio, now);
    await sweep(m.fs, a.audio, now);
    expect(m.read("live")?.lost).toBeUndefined();
    expect([...a.files].sort()).toEqual([part("A"), part("B")]);
    releaseFile(part("B"));
    expect(liveTakes().has(part("B"))).toBe(false);
  });

  it("keeps the mark for a stretch the phone couldn't save, and nothing else of a part", async () => {
    const m = memoryFs();
    const takes = [{ ...take("A", 0), gapAfter: true, text: "never" }, { ...take("B", 1), gapBefore: false }];
    await saveSession(m.fs, { v: 3, id: "g", binding: juniper, started: now, takes } as SavedSession);
    expect(m.read("g")?.takes).toEqual([{ ...take("A", 0), gapAfter: true }, take("B", 1)]);
  });

  it("refuses a session naming a file that isn't one of the module's parts", async () => {
    const m = memoryFs({ "dictation/bad.json": session("bad", [{ ...take("A", 0), name: "../Documents/secret.m4a" }]) });
    await sweep(m.fs, audioFolder().audio, now);
    expect(m.sessions()).toEqual([]);
  });
});

describe("offering it again", () => {
  it("offers this chat's recording once, with the cut-off mark, and clears the mark on disk", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("A", 0)], { lost: true }) }), a = audioFolder(part("A"));
    const found = await recover(m.fs, a.audio, juniper, now);
    expect(found.offer).toMatchObject({ id: "s1", lost: true });
    expect(found.lost).toBe(false);
    expect(m.read("s1")?.lost).toBeUndefined();
    expect(a.files.has(part("A"))).toBe(true);
  });

  it("two children: each chat takes only its own, and the other's waits on the phone untouched", async () => {
    const kai: Binding = { ...juniper, child: "kai", place: "chat:kai" };
    const m = memoryFs({
      "dictation/j.json": session("j", [take("A", 0)]),
      "dictation/k.json": session("k", [take("B", 0)], { binding: kai }),
    });
    const a = audioFolder(part("A"), part("B"));
    expect((await recover(m.fs, a.audio, kai, now)).offer?.id).toBe("k");
    expect(m.sessions()).toEqual(["dictation/j.json", "dictation/k.json"]);
    expect(a.files.size).toBe(2);
    expect((await recover(m.fs, a.audio, juniper, now)).offer?.id).toBe("j");
    // Another entry of the same child, too, is left for that entry.
    expect((await recover(m.fs, a.audio, { ...juniper, place: "chat:entry" }, now)).offer).toBeNull();
    expect(a.files.size).toBe(2);
  });

  it("deletes another account's recording (a sign-out that didn't finish) and one from before an erase", async () => {
    const m = memoryFs({
      "dictation/other.json": session("other", [take("A", 0)], { binding: { ...juniper, owner: "owner-b" } }),
      "dictation/erased.json": session("erased", [take("B", 0)], { binding: { ...juniper, generation: 0 } }),
    });
    const a = audioFolder(part("A"), part("B"));
    const found = await recover(m.fs, a.audio, juniper, now);
    expect(found.offer).toBeNull();
    expect(m.sessions()).toEqual([]);
    expect(a.files.size).toBe(0);
  });

  it("says once, in its own chat, that a recording was cut off before any of it was kept", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [], { recording: true }) }), a = audioFolder();
    await sweep(m.fs, a.audio, now);
    expect(await recover(m.fs, a.audio, { ...juniper, place: "chat:entry" }, now)).toEqual({ offer: null, lost: false });
    expect(await recover(m.fs, a.audio, juniper, now)).toEqual({ offer: null, lost: true });
    expect(await recover(m.fs, a.audio, juniper, now)).toEqual({ offer: null, lost: false });
  });
});

describe("saving", () => {
  const live = (extra: Partial<SavedSession> = {}): SavedSession => ({ v: 3, id: "s1", binding: juniper, started: now, takes: [take("A", 0)], ...extra });

  it("keeps named fields only, never words", async () => {
    const m = memoryFs();
    await saveSession(m.fs, { ...live({ recording: true }), takes: [{ ...take("A", 0), text: "what she said" } as SavedSession["takes"][number]] }, wipeCount());
    const text = m.files.get(`${root}dictation/s1.json`)!;
    expect(text).not.toMatch(/what she said/);
    expect(JSON.parse(text)).toEqual({ v: 3, id: "s1", binding: juniper, started: now, recording: true, takes: [take("A", 0)] });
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

  it("signing out, erasing or withdrawing deletes every recording and session, whoever's, and lets go of every held part", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("A", 0)]), "dictation/s2.json": session("s2", [take("B", 0)], { binding: { ...juniper, owner: "owner-b" } }) });
    const a = audioFolder(part("A"), part("B"));
    holdFile(part("A"));
    await wipe(m.fs, a.audio);
    expect(m.sessions()).toEqual([]);
    expect(a.wiped.count).toBe(1);
    expect(liveTakes().size).toBe(0);
  });
});
