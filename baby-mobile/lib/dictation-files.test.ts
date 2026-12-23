import { beforeEach, describe, expect, it } from "vitest";
import { holdFile, liveSessions, liveTakes, recover, saveSession, sweep, wipe, wipeCount, type DictationFs } from "./dictation-files";
import type { SavedSession } from "./dictation";

const root = "file:///cache/";
/** A cache directory in memory: paths are files, folders are prefixes. */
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
    exists: async (uri) => files.has(uri),
  };
  return { fs, files, paths: () => [...files.keys()].map((key) => key.slice(root.length)).sort() };
}
const session = (id: string, takes: SavedSession["takes"], extra: Partial<SavedSession> = {}): string =>
  JSON.stringify({ v: 1, id, owner: "owner-a", child: "juniper", takes, ...extra });
const take = (name: string, finalized = true) => ({ requestId: `r-${name}`, uri: `ExpoAudio/${name}.m4a`, seconds: 30, finalized });
beforeEach(() => { liveSessions.clear(); liveTakes().clear(); });

describe("on launch", () => {
  it("deletes a take that was still recording (it can't be read) and remembers to say so, keeps finished ones, and clears strays", async () => {
    const m = memoryFs({
      "dictation/s1.json": session("s1", [take("done"), take("cut", false)]),
      "ExpoAudio/done.m4a": "audio", "ExpoAudio/cut.m4a": "audio", "ExpoAudio/stray.m4a": "audio", "Audio/android-stray.m4a": "audio",
      "dictation/broken.json": "{not json",
    });
    await sweep(m.fs);
    expect(m.paths()).toEqual(["ExpoAudio/done.m4a", "dictation/s1.json"]);
    expect(JSON.parse(m.files.get(root + "dictation/s1.json")!)).toMatchObject({ lost: true, takes: [{ uri: "ExpoAudio/done.m4a" }] });
  });
  it("drops a session whose files the system already cleared", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("gone")]) });
    await sweep(m.fs);
    expect(m.paths()).toEqual([]);
  });
  it("never touches what a screen is recording right now", async () => {
    const m = memoryFs({ "dictation/live.json": session("live", [take("now", false)]), "ExpoAudio/now.m4a": "audio", "ExpoAudio/starting.m4a": "audio" });
    liveSessions.add("live");
    holdFile(m.fs, root + "ExpoAudio/starting.m4a");
    await sweep(m.fs);
    expect(m.paths()).toEqual(["ExpoAudio/now.m4a", "ExpoAudio/starting.m4a", "dictation/live.json"]);
  });
});

describe("offered again", () => {
  it("to the same account and child, with full file paths", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("a")]), "ExpoAudio/a.m4a": "audio" });
    const found = await recover(m.fs, "owner-a", "juniper");
    expect(found.lost).toBe(false);
    expect(found.offer).toMatchObject({ id: "s1", takes: [{ requestId: "r-a", uri: root + "ExpoAudio/a.m4a", finalized: true }] });
  });
  it.each([["another account", "owner-b", "juniper"], ["another child", "owner-a", "other-child"], ["no child chosen", "owner-a", null]] as const)(
    "never to %s: it's deleted", async (_name, owner, child) => {
      const m = memoryFs({ "dictation/s1.json": session("s1", [take("a")]), "ExpoAudio/a.m4a": "audio" });
      const found = await recover(m.fs, owner, child);
      expect(found.offer).toBeNull();
      expect(m.paths()).toEqual([]);
    });
  it("says a cut-off recording was lost once, to its own account only", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("cut", false)]), "ExpoAudio/cut.m4a": "audio" });
    expect(await recover(m.fs, "owner-a", "juniper")).toEqual({ offer: null, lost: true });
    expect(await recover(m.fs, "owner-a", "juniper")).toEqual({ offer: null, lost: false });
    expect(m.paths()).toEqual([]);
  });
  it("killed after three rolled parts: the finished parts are offered in order, marked that the end may be missing", async () => {
    const part = (name: string, finalized = true) => ({ ...take(name, finalized), continues: name !== "p1" });
    const m = memoryFs({
      "dictation/s1.json": session("s1", [{ ...take("p1") }, part("p2"), part("p3"), part("p4", false)]),
      "ExpoAudio/p1.m4a": "audio", "ExpoAudio/p2.m4a": "audio", "ExpoAudio/p3.m4a": "audio", "ExpoAudio/p4.m4a": "half-written",
    });
    const found = await recover(m.fs, "owner-a", "juniper");
    // Not the "couldn't be kept" notice: something was kept, and the offer itself says the end may be missing.
    expect(found.lost).toBe(false);
    expect(found.offer?.lost).toBe(true);
    expect(found.offer?.takes.map((item) => [item.requestId, item.continues ?? false])).toEqual([["r-p1", false], ["r-p2", true], ["r-p3", true]]);
    expect(m.paths()).not.toContain("ExpoAudio/p4.m4a");
    // Said once: the next screen gets the same parts without the mark.
    expect((await recover(m.fs, "owner-a", "juniper")).offer?.lost).toBeUndefined();
  });
  it("keeps the rolled-on mark, and nothing else new, when saving", async () => {
    const m = memoryFs();
    await saveSession(m.fs, { v: 1, id: "s1", owner: "owner-a", child: null, takes: [
      { requestId: "r1", uri: root + "ExpoAudio/a.m4a", seconds: 180, finalized: true },
      { requestId: "r2", uri: root + "ExpoAudio/b.m4a", seconds: 4, finalized: false, continues: true }] }, wipeCount());
    expect(JSON.parse(m.files.get(root + "dictation/s1.json")!).takes).toEqual([
      { requestId: "r1", uri: "ExpoAudio/a.m4a", seconds: 180, finalized: true },
      { requestId: "r2", uri: "ExpoAudio/b.m4a", seconds: 4, finalized: false, continues: true }]);
  });
  it("leaves a session held by a live screen alone", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("a")]), "ExpoAudio/a.m4a": "audio" });
    liveSessions.add("s1");
    expect((await recover(m.fs, "owner-b", "juniper")).offer).toBeNull();
    expect(m.paths()).toContain("ExpoAudio/a.m4a");
  });
});

describe("saving and signing out", () => {
  it("stores paths relative to the cache, since the app's folder can move between updates", async () => {
    const m = memoryFs();
    await saveSession(m.fs, { v: 1, id: "s1", owner: "owner-a", child: null, takes: [{ requestId: "r", uri: root + "ExpoAudio/a.m4a", seconds: 3, finalized: true }] }, wipeCount());
    expect(JSON.parse(m.files.get(root + "dictation/s1.json")!).takes[0].uri).toBe("ExpoAudio/a.m4a");
  });
  it("sign-out deletes every recording and session, and a screen saving afterwards keeps nothing", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("a")]), "ExpoAudio/a.m4a": "audio", "Audio/b.m4a": "audio" });
    const before = wipeCount();
    await wipe(m.fs);
    expect(m.paths()).toEqual([]);
    await saveSession(m.fs, { v: 1, id: "late", owner: "owner-a", child: null, takes: [{ requestId: "r", uri: root + "ExpoAudio/c.m4a", seconds: 3, finalized: true }] }, before);
    expect(m.paths()).toEqual([]);
  });
  it("holds no words: only request IDs, files and lengths", async () => {
    const m = memoryFs();
    await saveSession(m.fs, { v: 1, id: "s1", owner: "owner-a", child: "juniper", takes: [{ requestId: "r", uri: root + "ExpoAudio/a.m4a", seconds: 3, finalized: true, text: "private words" } as never] }, wipeCount());
    expect(m.files.get(root + "dictation/s1.json")).not.toContain("private words");
  });
});
