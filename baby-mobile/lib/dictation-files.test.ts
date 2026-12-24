import { beforeEach, describe, expect, it, vi } from "vitest";
import { closedM4a, forgetOwner, forgetSession, holdFile, resetDictationFiles, liveSessions, liveTakes, recover, releaseFile, saveSession, sweep, wipe, wipeCount, type DictationAudioFiles, type DictationFs, type PartFile } from "./dictation-files";
import { DictationController, HANDOVER_MS, KEEP_MS, owedSessions, resetDictationLine, type Binding, type SavedSession } from "./dictation";
import { apiError, fakePorts, gate, settle, FakeRecorder } from "./dictation-fixtures";

const root = "file:///cache/";
/** The cache directory's session files in memory: paths are files, folders are prefixes. */
/**
 * The index as the module keeps it: a missing folder lists as empty and a missing file reads as null. `locked` is a
 * phone before its first unlock: nothing reads, lists or writes, and removing still works. `unreadable` names files that
 * can't be read even then.
 */
function memoryFs(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial).map(([path, text]) => [root + path, text])), state = { locked: false, unreadable: new Set<string>() };
  const refuse = () => { throw Object.assign(new Error("unavailable"), { code: "unavailable" }); };
  const fs: DictationFs = {
    root,
    read: async (uri) => { if (state.locked || state.unreadable.has(uri.slice(root.length))) refuse(); return files.get(uri) ?? null; },
    write: async (uri, text) => { if (state.locked) refuse(); files.set(uri, text); },
    list: async (uri) => {
      if (state.locked) refuse();
      return [...files.keys()].filter((key) => key.startsWith(uri)).map((key) => key.slice(uri.length)).filter((name) => !name.includes("/"));
    },
    remove: async (uri) => { for (const key of [...files.keys()]) if (key === uri || (uri.endsWith("/") && key.startsWith(uri))) files.delete(key); },
  };
  const read = (id: string) => JSON.parse(files.get(`${root}dictation/${id}.json`) ?? "null") as SavedSession | null;
  return { fs, files, read, state, sessions: () => [...files.keys()].map((key) => key.slice(root.length)).sort() };
}
/** The module's audio folder, as names. */
function audioFolder(...names: string[]) {
  const files = new Set(names), wiped = { count: 0 }, info = new Map<string, Partial<PartFile>>(),
    // `held`: what the module's recorder holds now (its open part, and parts it closed but hasn't handed over yet).
    state = { listFails: false, sweepFails: false, held: new Set<string>() };
  const audio: DictationAudioFiles = {
    sweep: async (keep) => {
      if (state.sweepFails) throw new Error("busy");
      for (const name of [...files]) if (!keep.includes(name) && !state.held.has(name)) files.delete(name);
    },
    remove: async (names) => { names.forEach((name) => files.delete(name)); },
    wipe: async () => { wiped.count++; files.clear(); },
    list: async () => {
      if (state.listFails) throw new Error("A part's details couldn't be read.");
      return [...files].map((name) => ({ name, size: 40_000, modified: now, complete: true, ...info.get(name) }));
    },
  };
  return { audio, files, wiped, info, state };
}
/** Sessions whose ids are UUIDs, as the controller's are, so parts can be named for them. */
const CUT = "c0c0c0c0-0000-4000-8000-000000000001", OTHER = "0e0e0e0e-0000-4000-8000-000000000002";
/** A part's name as the module makes it: the session it was recorded for, then its own id. */
const part = (letter: string, of = CUT) => `part-${of.toUpperCase()}-${letter.repeat(8)}-AAAA-4AAA-8AAA-AAAAAAAAAAAA.m4a`;
const take = (letter: string, index: number) => ({ requestId: `r-${letter}`, name: part(letter), seconds: 180, index, continues: index > 0 });
const juniper: Binding = { owner: "owner-a", generation: 1, child: "juniper", place: "chat:juniper" };
const now = Date.UTC(2026, 11, 24);
const session = (id: string, takes: SavedSession["takes"], extra: Partial<SavedSession> = {}) =>
  JSON.stringify({ v: 3, id, binding: juniper, started: now - 60_000, takes, ...extra });

beforeEach(async () => {
  resetDictationFiles();
  await wipe(null, null);
  // After the wipe, so the next test starts on an empty line.
  resetDictationLine();
});

/** A screen over the real files layer: its saves go to `m`, its parts to `a`. */
function screenOn(m: ReturnType<typeof memoryFs>, a: ReturnType<typeof audioFolder>, binding = juniper) {
  const fake = fakePorts(new FakeRecorder(a.files));
  Object.assign(fake.ports, { save: (session: SavedSession) => saveSession(m.fs, session), hold: holdFile, release: releaseFile });
  const screen = new DictationController(fake.ports, binding);
  liveSessions.add(screen.id);
  return { screen, fake, close: async (mode: "keep" | "discard") => { await screen.dispose(mode); liveSessions.delete(screen.id); } };
}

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
  it("offers this chat's recording with the cut-off mark, and keeps the mark on disk until a screen takes it (h)", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("A", 0)], { lost: true }) }), a = audioFolder(part("A"));
    const found = await recover(m.fs, a.audio, juniper, now);
    expect(found.offer).toMatchObject({ id: "s1", lost: true });
    expect(found.lost).toBe(false);
    // Its screen saves it again as its own, end marked (lib/dictation.ts adopt); one that couldn't take it gets it again.
    expect(m.read("s1")?.lost).toBe(true);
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
    // Told only once its chat has shown it (h): until then it's said again.
    expect(await recover(m.fs, a.audio, juniper, now)).toEqual({ offer: null, lost: true, told: ["s1"] });
    expect(await recover(m.fs, a.audio, juniper, now)).toEqual({ offer: null, lost: true, told: ["s1"] });
    await forgetSession(m.fs, "s1");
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

describe("Neon's re-review at 3e311237: files", () => {
  const recordingSession = (id: string, takes: SavedSession["takes"], extra: Partial<SavedSession> = {}) =>
    session(id, takes, { recording: true, ...extra });

  it("MEDIUM-4: she talks, locks the phone, iOS ends the app: a part the phone closed is offered next time, in its own chat", async () => {
    const m = memoryFs({ "dictation/s1.json": recordingSession(CUT, [take("A", 0)]) });
    // B was closed properly as the phone locked; C was still being written when the app ended, so it can't be read.
    const a = audioFolder(part("A"), part("B"), part("C"));
    a.info.set(part("B"), { modified: now - 30_000, size: 120_000 });
    a.info.set(part("C"), { modified: now - 20_000, complete: false });
    const found = await recover(m.fs, a.audio, juniper, now);
    expect(found.offer).toMatchObject({ id: CUT, lost: true, takes: [{ name: part("A"), index: 0 }, { name: part("B"), index: 1, continues: true, seconds: 30 }] });
    expect(found.offer?.takes[1].requestId).toBe(part("B").slice(42, -4).toLowerCase());
    expect([...a.files].sort()).toEqual([part("A"), part("B")]);
    // Never to another chat or account.
    const other = memoryFs({ "dictation/s1.json": recordingSession(CUT, []) }), b = audioFolder(part("B"));
    expect((await recover(other.fs, b.audio, { ...juniper, place: "chat:entry" }, now)).offer).toBeNull();
    expect(other.read("s1")?.takes.map((item) => item.name)).toEqual([part("B")]);
    expect((await recover(other.fs, b.audio, { ...juniper, owner: "owner-b" }, now)).offer).toBeNull();
    expect(b.files.size).toBe(0);
  });

  it("HIGH-1: a part goes only to the session its name says, whenever it was written, and nobody else's", async () => {
    // Two recordings cut off at once, in two chats: each gets its own part, whatever the files' times say.
    const two = memoryFs({ "dictation/s1.json": recordingSession(CUT, []), "dictation/s2.json": recordingSession(OTHER, [], { binding: { ...juniper, place: "chat:entry" } }) });
    const b = audioFolder(part("B", CUT), part("C", OTHER));
    b.info.set(part("B", CUT), { modified: now - 1000 });
    b.info.set(part("C", OTHER), { modified: now - 900_000 });
    await sweep(two.fs, b.audio, now);
    expect(two.read("s1")?.takes.map((item) => item.name)).toEqual([part("B", CUT)]);
    expect(two.read("s2")?.takes.map((item) => item.name)).toEqual([part("C", OTHER)]);
    // A part whose session isn't on the phone (its index was never written) is nobody's, even with one cut off here.
    const lone = memoryFs({ "dictation/s1.json": recordingSession(CUT, []) }), c = audioFolder(part("D", OTHER));
    await sweep(lone.fs, c.audio, now);
    expect(lone.read("s1")).toMatchObject({ lost: true, takes: [] });
    expect(c.files.size).toBe(0);
    // Empty.
    const empty = memoryFs({ "dictation/s1.json": recordingSession(CUT, []) }), d = audioFolder(part("B"));
    d.info.set(part("B"), { size: 0 });
    await sweep(empty.fs, d.audio, now);
    expect(d.files.size).toBe(0);
  });

  it("HIGH-1: a stopped session whose last save never landed gets its own part back, with no cut-off line", async () => {
    const m = memoryFs({ "dictation/s1.json": session(CUT, [take("A", 0)]) }), a = audioFolder(part("A"), part("B"));
    await sweep(m.fs, a.audio, now);
    expect(m.read("s1")).toMatchObject({ takes: [{ name: part("A") }, { name: part("B"), index: 1 }] });
    expect(m.read("s1")?.lost).toBeUndefined();
  });

  it("MEDIUM-2c: a part a screen starts holding while the sweep reads the sessions is kept", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("A", 0)]) }), a = audioFolder(part("A"), part("B"));
    const read = m.fs.read;
    m.fs.read = async (uri) => { const text = await read(uri); holdFile(part("B")); return text; };
    await sweep(m.fs, a.audio, now);
    expect([...a.files].sort()).toEqual([part("A"), part("B")]);
    releaseFile(part("B"));
  });

  it("MEDIUM-2: a save and a forget go in the order asked, so a slow save never brings back a forgotten session", async () => {
    const m = memoryFs(), write = m.fs.write;
    let open!: () => void;
    const slow = new Promise<void>((resolve) => { open = resolve; });
    m.fs.write = async (uri, text) => { await slow; await write(uri, text); };
    const saving = saveSession(m.fs, { v: 3, id: "s1", binding: juniper, started: now, takes: [take("A", 0)] });
    const forgetting = forgetSession(m.fs, "s1");
    open();
    await Promise.all([saving, forgetting]);
    expect(m.sessions()).toEqual([]);
  });

  it("AI permission off for an account: its kept recordings go, a live screen's and another account's stay", async () => {
    const m = memoryFs({
      "dictation/s1.json": session("s1", [take("A", 0)]),
      "dictation/s2.json": session("s2", [take("B", 0)], { binding: { ...juniper, place: "chat:entry", generation: 0 } }),
      "dictation/live.json": session("live", [take("C", 0)]),
      "dictation/other.json": session("other", [take("D", 0)], { binding: { ...juniper, owner: "owner-b" } }),
    });
    const a = audioFolder(part("A"), part("B"), part("C"), part("D"));
    liveSessions.add("live");
    await forgetOwner(m.fs, a.audio, "owner-a");
    expect(m.sessions()).toEqual(["dictation/live.json", "dictation/other.json"]);
    expect([...a.files].sort()).toEqual([part("C"), part("D")]);
  });

  it("tells a closed .m4a (its index written) from one the app was killed while writing", async () => {
    const box = (type: string, size: number) => [0, 0, size >> 8, size & 255, ...[...type].map((c) => c.charCodeAt(0))];
    const file = (...boxes: number[][]) => {
      const bytes = new Uint8Array(boxes.reduce((sum, item) => sum + ((item[2] << 8) + item[3] || 16), 0));
      let at = 0;
      for (const item of boxes) { bytes.set(item, at); at += (item[2] << 8) + item[3]; }
      return bytes;
    };
    const reader = (bytes: Uint8Array) => async (position: number, length: number) => bytes.slice(position, position + length);
    const closed = file(box("ftyp", 24), box("mdat", 400), box("moov", 100)), open = file(box("ftyp", 24), box("mdat", 400));
    expect(await closedM4a(reader(closed), closed.length)).toBe(true);
    expect(await closedM4a(reader(open), open.length)).toBe(false);
    // An mdat still open says size 0 (to the end of the file).
    const unsized = file(box("ftyp", 24), [0, 0, 0, 0, ...[..."mdat"].map((c) => c.charCodeAt(0)), 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(await closedM4a(reader(unsized), unsized.length)).toBe(false);
    expect(await closedM4a(async () => null, 100)).toBe(false);
    // Can't be read now (the phone locked, say): unknown, so the listing that asked rejects and nothing goes this time.
    await expect(closedM4a(async (position) => { if (position > 0) throw new Error("locked"); return closed.slice(0, 16); }, closed.length)).rejects.toThrow("locked");
  });
});

describe("Neon's review at e3ad11774: owed saves, owed wipes, a new enrollment", () => {
  /** She records, the phone locks so the save can't be written, and she goes to another chat. */
  async function owedRecording() {
    const m = memoryFs(), a = audioFolder(), { screen, fake, close } = screenOn(m, a);
    await screen.start(); fake.recorder.talk(30); await settle();
    const write = m.fs.write;
    // Only her save with its part is refused, so a sweep's own write of that session would still land.
    m.fs.write = async (uri, text) => { if (uri.includes(screen.id) && (JSON.parse(text) as SavedSession).takes.length) throw new Error("locked"); return write(uri, text); };
    await close("keep"); await settle();
    const name = screen.state.takes[0].name;
    expect(owedSessions()).toEqual(new Set([screen.id]));
    expect(JSON.parse(m.files.get(`${root}dictation/${screen.id}.json`)!)).toMatchObject({ recording: true, takes: [] });
    return { m, a, screen, name, unlock: () => { m.fs.write = write; } };
  }
  it("HIGH-3: a sweep that can read but can't write it yet never marks the owed recording cut off, or takes its part", async () => {
    const { m, a, screen, name } = await owedRecording();
    await sweep(m.fs, a.audio, now);
    expect(JSON.parse(m.files.get(`${root}dictation/${screen.id}.json`)!)).toMatchObject({ recording: true, takes: [] });
    expect(a.files.has(name)).toBe(true);
  });
  it("HIGH-3: the sweep the app runs when it's in front (no Ask screen open) writes the owed save first: no false cut-off", async () => {
    const { m, a, screen, name, unlock } = await owedRecording();
    unlock();
    await sweep(m.fs, a.audio, now);
    const saved = JSON.parse(m.files.get(`${root}dictation/${screen.id}.json`)!) as SavedSession;
    expect(saved.takes.map((take) => take.name)).toEqual([name]);
    expect(saved.lost).toBeUndefined();
    expect(saved.recording).toBeUndefined();
    expect(owedSessions().size).toBe(0);
    expect((await recover(m.fs, a.audio, juniper, now)).offer?.takes.map((take) => take.name)).toEqual([name]);
  });

  it("MEDIUM-5: an owed wipe takes everything from before it, never what she records after it", async () => {
    const m = memoryFs({ "dictation/before.json": session("before", [take("A", 0)]) }), a = audioFolder(part("A"), part("B"));
    const remove = m.fs.remove;
    m.fs.remove = async () => { throw new Error("busy"); };
    a.state.sweepFails = true;
    const audioWipe = a.audio.wipe;
    a.audio.wipe = async () => { throw new Error("busy"); };
    await wipe(m.fs, a.audio);
    m.fs.remove = remove; a.audio.wipe = audioWipe; a.state.sweepFails = false;
    // Signed in again, she records: one saved, one still under way and held.
    await saveSession(m.fs, { v: 3, id: "after", binding: juniper, started: now, takes: [take("C", 0)] });
    a.files.add(part("C")); a.files.add(part("D"));
    holdFile(part("D"));
    await sweep(m.fs, a.audio, now);
    expect(m.sessions()).toEqual(["dictation/after.json"]);
    expect([...a.files].sort()).toEqual([part("C"), part("D")]);
    releaseFile(part("D"));
  });

  it("B2: a second wipe refused while the first is being settled stays owed, and is done", async () => {
    const m = memoryFs({ "dictation/before.json": session("before", [take("A", 0)]) }), a = audioFolder(part("A"));
    const refuse = async () => { const remove = m.fs.remove, audioWipe = a.audio.wipe;
      m.fs.remove = async () => { throw new Error("busy"); }; a.audio.wipe = async () => { throw new Error("busy"); };
      await wipe(m.fs, a.audio); m.fs.remove = remove; a.audio.wipe = audioWipe; };
    await refuse();
    // Signed in as Kai's parent, a recording saved after the first wipe: spared by it.
    const kai: Binding = { owner: "owner-b", generation: 1, child: "kai", place: "chat:kai" };
    a.files.add(part("B", OTHER));
    await saveSession(m.fs, { v: 3, id: OTHER, binding: kai, started: now, takes: [{ ...take("B", 0), name: part("B", OTHER) }] });
    // The pass settling the first wipe waits on the audio; she signs out meanwhile, and that wipe is refused too.
    const pass = gate(), sweepAudio = a.audio.sweep;
    a.audio.sweep = async (keep) => { await pass.promise; return sweepAudio(keep); };
    const first = sweep(m.fs, a.audio, now);
    await settle(4);
    await refuse();
    a.audio.sweep = sweepAudio; pass.open();
    await first;
    await sweep(m.fs, a.audio, now);
    expect(m.sessions()).toEqual([]);
    expect([...a.files]).toEqual([]);
    expect((await recover(m.fs, a.audio, kai, now)).offer).toBeNull();
  });

  it("MEDIUM-6: a recording from an older enrollment goes with its words in memory", async () => {
    // Words came back for it in this run of the app, so a screen adopting it would put them straight in the box.
    const m = memoryFs(), a = audioFolder(), { screen, fake, close } = screenOn(m, a);
    await screen.start(); fake.recorder.talk(30); await settle();
    void screen.finish(false); await settle(20);
    expect(screen.state.phase).toBe("ready");
    const kept = screen.saved();
    await close("keep"); await settle();
    // Erased and started again on another phone: this enrollment's recovery drops the old one.
    expect((await recover(m.fs, a.audio, { ...juniper, generation: 2 }, now)).offer).toBeNull();
    expect(m.sessions()).toEqual([]);
    const again = screenOn(m, a).screen;
    again.adopt(kept, (name) => `file:///${name}`);
    expect(again.state.phase).toBe("stopped");
  });

  it("the model's refused delete: a recording she let go of whose index the phone wouldn't delete is never offered again, and goes next pass", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("A", 0)]) }), a = audioFolder(part("A"));
    const remove = m.fs.remove;
    m.fs.remove = async () => { throw new Error("busy"); };
    // Discarded, or its words delivered: the screen forgets it (its part's own remove was refused too).
    await forgetSession(m.fs, "s1");
    m.fs.remove = remove;
    expect((await recover(m.fs, a.audio, juniper, now)).offer).toBeNull();
    expect(m.sessions()).toEqual([]);
    expect([...a.files]).toEqual([]);
  });
  it("the model's refused delete, then iOS ends the app: a stopped recording none of whose parts is left is never offered, and goes", async () => {
    // The run that knew it was let go of is over; all the next one finds is its index, naming parts long gone.
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("A", 0), take("B", 1)]) }), a = audioFolder();
    expect((await recover(m.fs, a.audio, juniper, now)).offer).toBeNull();
    expect(m.sessions()).toEqual([]);
    // One part still there is still hers: offered, and the missing one shown as missing when it's sent.
    const kept = memoryFs({ "dictation/s1.json": session("s1", [take("A", 0), take("B", 1)]) });
    expect((await recover(kept.fs, audioFolder(part("B")).audio, juniper, now)).offer?.takes.map((one) => one.name)).toEqual([part("A"), part("B")]);
  });
});

describe("a phone that can't read its index (launched in the background before its first unlock)", () => {
  const kept = () => memoryFs({
    "dictation/s1.json": session("s1", [take("A", 0)]),
    "dictation/s2.json": session("s2", [take("B", 0)], { binding: { ...juniper, place: "chat:entry" } }),
  });

  it("files it can list but not read: nothing is deleted, the index or the audio, and a later pass does the work", async () => {
    const m = kept(), a = audioFolder(part("A"), part("B"), part("C"));
    m.state.unreadable = new Set(["dictation/s1.json", "dictation/s2.json"]);
    await sweep(m.fs, a.audio, now);
    expect(m.sessions()).toEqual(["dictation/s1.json", "dictation/s2.json"]);
    expect([...a.files].sort()).toEqual([part("A"), part("B"), part("C")]);
    m.state.unreadable.clear();
    await sweep(m.fs, a.audio, now);
    expect([...a.files].sort()).toEqual([part("A"), part("B")]);
  });

  it("a folder it can't list: nothing is deleted, nothing is offered, and recovery says it couldn't read", async () => {
    const m = kept(), a = audioFolder(part("A"), part("B"), part("C"));
    m.state.locked = true;
    await sweep(m.fs, a.audio, now);
    expect(await recover(m.fs, a.audio, juniper, now)).toEqual({ offer: null, lost: false, unreadable: true });
    expect(m.sessions()).toHaveLength(2);
    expect(a.files.size).toBe(3);
    m.state.locked = false;
    expect((await recover(m.fs, a.audio, juniper, now)).offer?.id).toBe("s1");
  });

  it("no index at all is no sessions: the stray parts go", async () => {
    const m = memoryFs(), a = audioFolder(part("A"));
    await sweep(m.fs, a.audio, now);
    expect(a.files.size).toBe(0);
  });

  it("one unreadable among several: not even the broken or expired ones go until every one can be read", async () => {
    const m = memoryFs({
      "dictation/s1.json": session("s1", [take("A", 0)]),
      "dictation/broken.json": "{not json",
      "dictation/old.json": session("old", [take("B", 0)], { started: now - KEEP_MS - 1 }),
      "dictation/cut.json": session(CUT, [take("C", 0)], { recording: true }),
    }), a = audioFolder(part("A"), part("B"), part("C"), part("D"));
    m.state.unreadable = new Set(["dictation/s1.json"]);
    await sweep(m.fs, a.audio, now);
    expect(m.sessions()).toEqual(["dictation/broken.json", "dictation/cut.json", "dictation/old.json", "dictation/s1.json"]);
    expect(m.read("cut")?.recording).toBe(true);
    expect(a.files.size).toBe(4);
    m.state.unreadable.clear();
    await sweep(m.fs, a.audio, now);
    expect(m.sessions()).toEqual(["dictation/cut.json", "dictation/s1.json"]);
    // The expired session's part is its own, never an orphan for the cut one; D is the only part no session named.
    expect(m.read("cut")).toMatchObject({ lost: true, takes: [{ name: part("C") }, { name: part("D") }] });
    expect([...a.files].sort()).toEqual([part("A"), part("C"), part("D")]);
  });

  it("parts whose details can't be read now: the recording stays under way, and nothing goes", async () => {
    const m = memoryFs({ "dictation/s1.json": session(CUT, [take("A", 0)], { recording: true }) }), a = audioFolder(part("A"), part("B"));
    a.state.listFails = true;
    await sweep(m.fs, a.audio, now);
    expect(m.read("s1")).toMatchObject({ recording: true });
    expect(a.files.size).toBe(2);
    a.state.listFails = false;
    expect((await recover(m.fs, a.audio, juniper, now)).offer?.takes.map((item) => item.name)).toEqual([part("A"), part("B")]);
  });

  it("HIGH-1: a part the microphone just closed for the recording under way now is never given to the one cut off before", async () => {
    // Back in front (from Control Center, say) while she records in another chat: B is that recording's, closed a moment
    // ago and not yet handed to the app, and the module still holds it. Its name says whose it is.
    const m = memoryFs({ "dictation/old.json": session(CUT, [take("A", 0)], { recording: true }) }), a = audioFolder(part("A"), part("B", OTHER));
    a.state.held.add(part("B", OTHER));
    await sweep(m.fs, a.audio, now);
    expect(m.read("old")).toMatchObject({ lost: true, takes: [{ name: part("A") }] });
    expect(m.read("old")?.takes).toHaveLength(1);
    expect(a.files.has(part("B", OTHER))).toBe(true);
  });

  it("she talked with the phone locked and the index couldn't be written: after unlock, every part is still hers", async () => {
    // The session was written as she started; the parts closed under lock never reached it, and the app was ended.
    const m = memoryFs({ [`dictation/${CUT}.json`]: session(CUT, [take("A", 0)], { recording: true }) });
    const a = audioFolder(part("A"), part("B"), part("C"));
    a.info.set(part("B"), { modified: now - 60_000 });
    a.info.set(part("C"), { modified: now - 30_000 });
    m.state.locked = true;
    await expect(saveSession(m.fs, { v: 3, id: CUT, binding: juniper, started: now, takes: [take("A", 0), take("B", 1)], recording: true })).rejects.toThrow();
    await sweep(m.fs, a.audio, now);
    expect(a.files.size).toBe(3);
    m.state.locked = false;
    const found = await recover(m.fs, a.audio, juniper, now);
    expect(found.offer?.takes.map((item) => item.name)).toEqual([part("A"), part("B"), part("C")]);
    expect(a.files.size).toBe(3);
  });

  it("sign-out or erase on a locked phone wipes without reading anything", async () => {
    const m = kept(), a = audioFolder(part("A"), part("B"));
    m.state.locked = true;
    await wipe(m.fs, a.audio);
    expect(m.sessions()).toEqual([]);
    expect(a.wiped.count).toBe(1);
  });

  it("AI permission off while locked: nothing goes then, and her recordings go on the first pass that can read", async () => {
    const m = memoryFs({
      "dictation/s1.json": session("s1", [take("A", 0)]),
      "dictation/other.json": session("other", [take("B", 0)], { binding: { ...juniper, owner: "owner-b" } }),
    }), a = audioFolder(part("A"), part("B"));
    m.state.locked = true;
    await forgetOwner(m.fs, a.audio, "owner-a");
    expect(m.sessions()).toHaveLength(2);
    expect(a.files.size).toBe(2);
    m.state.locked = false;
    await sweep(m.fs, a.audio, now);
    expect(m.sessions()).toEqual(["dictation/other.json"]);
    expect([...a.files]).toEqual([part("B")]);
  });

  it("seed 273: a forget owed from while it was locked never takes what she recorded after saying yes again", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("A", 0)]) }), a = audioFolder(part("A"), part("C"));
    m.state.locked = true;
    await forgetOwner(m.fs, a.audio, "owner-a");
    // Unlocked, she turns AI permission back on and records in another chat; that save comes before the next pass.
    m.state.locked = false;
    await saveSession(m.fs, { v: 3, id: "s2", binding: { ...juniper, place: "chat:entry" }, started: now, takes: [take("C", 0)] });
    await sweep(m.fs, a.audio, now);
    expect(m.sessions()).toEqual(["dictation/s2.json"]);
    expect([...a.files]).toEqual([part("C")]);
    // Turned off again while it can't be read: what was written since the first time is withdrawn too.
    m.state.locked = true;
    await forgetOwner(m.fs, a.audio, "owner-a");
    m.state.locked = false;
    await sweep(m.fs, a.audio, now);
    expect(m.sessions()).toEqual([]);
    expect(a.files.size).toBe(0);
  });

  it("e: a wipe the phone answered without deleting a part is still owed: the next pass takes that part first, so it joins nothing", async () => {
    const m = memoryFs(), a = audioFolder(part("A"));
    // The module's delete failed and said nothing (Swift's `try?`).
    a.audio.wipe = async () => { a.wiped.count++; };
    await wipe(m.fs, a.audio);
    await saveSession(m.fs, { v: 3, id: CUT, binding: juniper, started: now, takes: [take("C", 0)] });
    a.files.add(part("C"));
    await sweep(m.fs, a.audio, now);
    expect([...a.files]).toEqual([part("C")]);
    expect(m.read(CUT)?.takes.map((one) => one.name)).toEqual([part("C")]);
  });
  it("a wipe whose remove was refused is owed: the next pass does it first, and offers nothing", async () => {
    const m = kept(), a = audioFolder(part("A"), part("B")), remove = m.fs.remove;
    m.fs.remove = async () => { throw new Error("busy"); };
    await wipe(m.fs, a.audio);
    m.fs.remove = remove;
    expect((await recover(m.fs, a.audio, juniper, now)).offer).toBeNull();
    expect(m.sessions()).toEqual([]);
  });
});

/** One phone: its recorder, its folder (whose wipe also stops the recorder, as the module's does) and its index. */
function phone() {
  const m = memoryFs(), a = audioFolder(), recorder = new FakeRecorder(a.files), discard = recorder.discard.bind(recorder);
  // The module's own discard, never a screen's port call a test holds up.
  a.audio.wipe = async () => { await discard(); a.files.clear(); };
  const screen = (binding = juniper) => {
    const fake = fakePorts(recorder);
    Object.assign(fake.ports, { save: (one: SavedSession) => saveSession(m.fs, one), forget: (id: string) => forgetSession(m.fs, id), hold: holdFile, release: releaseFile });
    return { screen: new DictationController(fake.ports, binding), fake };
  };
  return { m, a, recorder, screen };
}
const kai: Binding = { owner: "owner-b", generation: 1, child: "kai", place: "chat:kai" };
/** A recording really under way: the screen says so, and the phone is recording for that screen's session. */
const reallyRecording = (p: ReturnType<typeof phone>, screen: DictationController) => {
  expect(screen.state.phase).toBe("recording");
  expect(p.recorder.state()).toBe("recording");
  expect(p.recorder.session).toBe(screen.id);
};

describe("Neon's re-check at 47f14e72a: a wipe and a new recording never overlap, and no screen's session outlives a wipe", () => {
  it("2: the screen's own discard on the wipe lands before any new recording starts, however late it answers", async () => {
    const p = phone(), { screen: a, fake } = p.screen();
    await a.start(); p.recorder.talk(20);
    const late = gate(), discard = fake.ports.recorder.discard.bind(fake.ports.recorder);
    let first = true;
    fake.ports.recorder.discard = async () => { if (first) { first = false; await late.promise; } return discard(); };
    await wipe(p.m.fs, p.a.audio);
    await a.dispose("discard");
    const { screen: b } = p.screen(kai);
    const starting = b.start();
    await settle(10);
    expect(b.state.phase).toBe("starting");
    late.open();
    await starting; await settle(10);
    p.recorder.talk(30);
    reallyRecording(p, b);
    await b.stop("left");
    expect(b.state.takes).toHaveLength(1);
    expect(p.a.files.has(b.state.takes[0].name)).toBe(true);
  });
  it("4: a start still on its way when the wipe comes discards only what it started, and the next screen's recording is its own", async () => {
    const p = phone(), { screen: a } = p.screen();
    const held = p.recorder.hold("start");
    const startingA = a.start();
    await settle(5);
    expect(a.state.phase).toBe("starting");
    // The wipe waits on that start too (the module's queue does), so it isn't waited on here.
    const wiping = wipe(p.m.fs, p.a.audio);
    expect(a.state.phase).toBe("idle");
    const { screen: b } = p.screen(kai);
    const startingB = b.start();
    await settle(5);
    expect(b.state.phase).toBe("starting");
    held.open();
    await wiping; await startingA; await startingB; await settle(10);
    p.recorder.talk(40);
    reallyRecording(p, b);
    expect(a.state.phase).toBe("idle");
  });
  it("3: a recording started while the wipe's deletes are still on their way waits for them, and isn't deleted by them", async () => {
    const p = phone(), { screen: a } = p.screen();
    await a.start(); p.recorder.talk(20); p.recorder.roll(); await settle(10);
    const slow = gate(), remove = p.m.fs.remove;
    p.m.fs.remove = async (uri) => { await slow.promise; return remove(uri); };
    const wiping = wipe(p.m.fs, p.a.audio);
    await settle(5);
    expect(a.state).toMatchObject({ phase: "idle", takes: [] });
    // She taps the mic again at once: it waits for the wipe.
    const starting = a.start();
    await settle(10);
    expect(a.state.phase).toBe("starting");
    expect(p.recorder.state()).toBe("idle");
    slow.open();
    await wiping; await starting; await settle(10);
    p.recorder.talk(30); p.recorder.roll(); await settle(10);
    reallyRecording(p, a);
    const after = a.state.takes.map((one) => one.name);
    expect(after).toHaveLength(1);
    expect(p.a.files.has(after[0])).toBe(true);
  });
  it("3: a phone that never answers the wipe fails the start with the usual words after a while, and never hangs", async () => {
    vi.useFakeTimers();
    try {
      const p = phone(), { screen: a } = p.screen();
      p.m.fs.remove = () => new Promise(() => {});
      void wipe(p.m.fs, p.a.audio);
      const starting = a.start();
      await vi.advanceTimersByTimeAsync(HANDOVER_MS - 100);
      expect(a.state.phase).toBe("starting");
      await vi.advanceTimersByTimeAsync(200);
      await starting;
      expect(a.state).toMatchObject({ phase: "idle", notice: "start_failed" });
      expect(p.recorder.state()).toBe("idle");
    } finally { vi.useRealTimers(); }
  });
  it("follow-up: a screen whose subscriber throws as it closes is still closed, and a wipe still empties every other screen and reaches the files", async () => {
    const p = phone(), { screen: one } = p.screen();
    let unlistened = 0;
    const listen = p.recorder.listen.bind(p.recorder);
    p.recorder.listen = (events) => { const off = listen(events); return () => { unlistened++; off(); }; };
    const { screen: closing } = p.screen();
    await closing.start(); p.recorder.talk(10);
    closing.subscribe(() => { throw new Error("boom"); });
    await expect(closing.dispose("keep")).rejects.toThrow("boom");
    // Closed all the same: it hears nothing more, and the phone is free for the next screen.
    expect(unlistened).toBe(1);
    // Another screen open with a throwing subscriber doesn't stop the rest.
    one.subscribe(() => { throw new Error("boom"); });
    const { screen: two } = p.screen(kai);
    await two.start(); p.recorder.talk(25);
    p.a.files.add(part("Z"));
    await wipe(p.m.fs, p.a.audio);
    expect(two.state).toMatchObject({ phase: "idle", takes: [] });
    expect([...p.a.files]).toEqual([]);
  });
  it("1: a screen that outlives a refused wipe records again as a new session: after iOS ends the app, a part from before joins nothing", async () => {
    const p = phone(), { screen: a } = p.screen(), was = a.id;
    // A part of hers from before, named for this screen's session, that the app never got to list.
    const before = part("O", was);
    p.a.files.add(before);
    // The index goes; the audio is refused.
    const audioWipe = p.a.audio.wipe;
    p.a.audio.wipe = async () => { throw new Error("busy"); };
    await wipe(p.m.fs, p.a.audio);
    p.a.audio.wipe = audioWipe;
    expect(p.a.files.has(before)).toBe(true);
    expect(a.id).not.toBe(was);
    await a.start(); p.recorder.talk(30); p.recorder.systemStop("interrupted"); await settle(10);
    const after = a.state.takes.map((one) => one.name);
    expect(after).toHaveLength(1);
    expect(p.m.sessions()).toEqual([`dictation/${a.id}.json`]);
    // iOS ends the app before any pass: nothing in memory says what the wipe owed.
    resetDictationFiles(); resetDictationLine();
    const found = await recover(p.m.fs, p.a.audio, juniper, now);
    expect(found.offer?.takes.map((one) => one.name)).toEqual(after);
    expect(p.a.files.has(before)).toBe(false);
  });
});

describe("Neon's re-check at 0c4a5d5b9: every native call that can end a recording is on the line, and nothing after one reads what changed", () => {
  type Call = "start" | "stop" | "pause" | "resume" | "discard";
  /**
   * A screen's next `call` reaches the phone only once the gate opens, behind calls made after it, as Expo's tasks can
   * (`answer`: it reaches the phone at once, and only its answer comes late).
   */
  const late = (fake: ReturnType<typeof fakePorts>, call: Call, answer = false) => {
    const held = gate(), port = fake.ports.recorder as unknown as Record<Call, (...args: unknown[]) => Promise<unknown>>, real = port[call].bind(port);
    let first = true;
    port[call] = async (...args) => {
      if (!first) return real(...args);
      first = false;
      if (answer) { const value = await real(...args); await held.promise; return value; }
      await held.promise;
      return real(...args);
    };
    return held;
  };

  it.each([false, true])("1: Cancel, then the mic at once: the discard (answer only late %s) never lands on the new recording", async (answer) => {
    const p = phone(), { screen: a, fake } = p.screen(), was = a.id;
    await a.start(); p.recorder.talk(20); p.recorder.roll(); await settle(10);
    const held = late(fake, "discard", answer);
    const cancelling = a.cancel();
    const starting = a.start();
    await settle(10);
    expect(a.state.phase).toBe("starting");
    held.open();
    await cancelling; await starting; await settle(10);
    p.recorder.talk(30); p.recorder.roll(); await settle(10);
    reallyRecording(p, a);
    // A new recording is a new session (CodeRabbit d): only it is saved, and nothing of the discarded one is named for it.
    expect(a.id).not.toBe(was);
    expect(p.m.sessions()).toEqual([`dictation/${a.id}.json`]);
    expect([...p.a.files].some((name) => name.includes(was.toUpperCase()))).toBe(false);
    expect(a.state.takes).toHaveLength(1);
    expect(p.a.files.has(a.state.takes[0].name)).toBe(true);
    expect(p.m.read(a.id)?.takes.map((one) => one.name)).toEqual([a.state.takes[0].name]);
  });
  it.each([false, true])("1: Cancel, then a wipe, then the mic: the discard (answer only late %s) neither ends the new recording nor forgets its session", async (answer) => {
    const p = phone(), { screen: a, fake } = p.screen(), was = a.id;
    await a.start(); p.recorder.talk(20); p.recorder.roll(); await settle(10);
    const held = late(fake, "discard", answer);
    const cancelling = a.cancel();
    await wipe(p.m.fs, p.a.audio);
    expect(a.id).not.toBe(was);
    const starting = a.start();
    await settle(10);
    expect(a.state.phase).toBe("starting");
    held.open();
    await cancelling; await starting; await settle(10);
    p.recorder.talk(30); p.recorder.roll(); await settle(10);
    reallyRecording(p, a);
    const after = a.state.takes.map((one) => one.name);
    expect(after).toHaveLength(1);
    expect(p.a.files.has(after[0])).toBe(true);
    expect(p.m.sessions()).toEqual([`dictation/${a.id}.json`]);
  });
  it.each([
    ["a start answered without starting", false],
    ["a start that did start", true],
  ])("2: %s, after the next start gave up waiting on it, still holds up the one after that: its discard lands on nothing", async (_, started) => {
    vi.useFakeTimers();
    try {
      const p = phone(), { screen: a, fake } = p.screen();
      const held = gate(), port = fake.ports.recorder, real = port.start.bind(port);
      let first = true;
      port.start = async (session) => { if (!first) return real(session); first = false; await held.promise; if (started) await real(session); };
      const one = a.start();
      await vi.advanceTimersByTimeAsync(10);
      a.leave();
      const two = a.start();
      await vi.advanceTimersByTimeAsync(HANDOVER_MS);
      await two;
      expect(a.state).toMatchObject({ phase: "idle", notice: "start_failed" });
      const three = a.start();
      await vi.advanceTimersByTimeAsync(10);
      expect(a.state.phase).toBe("starting");
      expect(p.recorder.state()).toBe("idle");
      held.open();
      await vi.advanceTimersByTimeAsync(10); await one; await three;
      p.recorder.talk(30);
      reallyRecording(p, a);
    } finally { vi.useRealTimers(); }
  });
  it("2: a start called off on its way (she left Ask) is on the line until it has let go: the mic in another chat waits, then records", async () => {
    const p = phone(), { screen: a } = p.screen();
    const held = p.recorder.hold("start");
    const one = a.start();
    await settle(5);
    a.leave();
    const { screen: b } = p.screen(kai);
    const two = b.start();
    await settle(10);
    expect(b.state.phase).toBe("starting");
    held.open();
    await one; await two; await settle(10);
    p.recorder.talk(30);
    reallyRecording(p, b);
    expect(a.state.phase).toBe("idle");
  });
  it("2: what joins the line while a start waits on it is waited for too: a screen that pauses late, then closes", async () => {
    const p = phone(), { screen: c, fake } = p.screen(kai), { screen: a } = p.screen();
    await c.start(); p.recorder.talk(20);
    const pausing = late(fake, "pause");
    void c.pause();
    const starting = a.start();
    await settle(5);
    const stopping = late(fake, "stop");
    const closing = c.dispose("keep");
    pausing.open();
    await settle(10);
    expect(a.state.phase).toBe("starting");
    stopping.open();
    await closing; await starting; await settle(10);
    p.recorder.talk(30);
    reallyRecording(p, a);
  });
  it("2: what joins the line while she answers the microphone question is waited for too", async () => {
    const p = phone(), { screen: c, fake } = p.screen(kai), { screen: a } = p.screen();
    await c.start(); p.recorder.talk(20);
    const asked = gate();
    p.recorder.permissionValue = "undetermined";
    p.recorder.requestPermission = async () => { await asked.promise; p.recorder.permissionValue = "granted"; return true; };
    const starting = a.start();
    await settle(5);
    const stopping = late(fake, "stop");
    const closing = c.dispose("keep");
    asked.open();
    await settle(10);
    expect(a.state.phase).toBe("starting");
    stopping.open();
    await closing; await starting; await settle(10);
    p.recorder.talk(30);
    reallyRecording(p, a);
  });
  it("1: Cancel while the start hasn't reached the phone: the recording before it, kept for another chat, is untouched (walk seed 688)", async () => {
    const p = phone(), { screen: x } = p.screen(kai);
    await x.start(); p.recorder.talk(20); await x.stop("left");
    const before = x.state.takes.map((one) => one.name);
    await x.dispose("keep");
    const { screen: a, fake } = p.screen();
    const held = late(fake, "start");
    const starting = a.start();
    await settle(5);
    expect(a.state.phase).toBe("starting");
    const cancelling = a.cancel();
    await settle(5);
    held.open();
    await cancelling; await starting; await settle(10);
    expect(a.state.phase).toBe("idle");
    expect(p.recorder.state()).toBe("idle");
    expect(before.every((name) => p.a.files.has(name))).toBe(true);
    expect(p.m.read(x.id)?.takes.map((one) => one.name)).toEqual(before);
  });
  it("1: a roll of the recording she cancelled, heard only as the next one starts, never joins it (walk seed 688)", async () => {
    const p = phone(), { screen: a, fake } = p.screen();
    await a.start(); p.recorder.talk(20);
    const held = late(fake, "discard");
    const cancelling = a.cancel();
    const starting = a.start();
    await settle(5);
    // The cancelled recording rolls on the phone before its discard gets there; she hears of it after.
    p.recorder.roll();
    held.open();
    await cancelling; await starting; await settle(10);
    p.recorder.talk(30); await a.stop("left"); await settle(10);
    const kept = a.state.takes.map((one) => one.name);
    expect(kept).toHaveLength(1);
    expect(kept.every((name) => p.a.files.has(name))).toBe(true);
    expect(p.m.read(a.id)?.takes.map((one) => one.name)).toEqual(kept);
  });
  it.each(["a wipe", "the screen closing"])("2: %s while a start waits on the line: neither waits on that start's own wait, and the next start records at once", async (what) => {
    const p = phone(), { screen: c, fake } = p.screen(kai), { screen: a } = p.screen();
    await c.start(); p.recorder.talk(20);
    const stopping = late(fake, "stop");
    const closing = c.dispose("keep");
    const waiting = a.start();
    await settle(5);
    expect(a.state.phase).toBe("starting");
    let next = a;
    if (what === "a wipe") await wipe(p.m.fs, p.a.audio);
    else { void a.dispose("keep"); next = p.screen().screen; }
    stopping.open();
    await closing; await waiting; await settle(10);
    const starting = next.start();
    await settle(20);
    await starting;
    p.recorder.talk(30);
    reallyRecording(p, next);
  });
  it.each([["rolls", false], ["stops it", true]])("1: a start that answers late, while the phone %s, then called off as she leaves the chat: nothing kept names a part it took (walk seed 587)", async (_, stops) => {
    const p = phone(), { screen: a, fake } = p.screen();
    const held = late(fake, "start", true);
    const starting = a.start();
    await settle(5);
    expect(a.state.phase).toBe("starting");
    p.recorder.talk(20);
    if (stops) p.recorder.systemStop("interrupted"); else p.recorder.roll();
    await settle(10);
    const closing = a.dispose("keep");
    held.open();
    await starting; await closing; await settle(10);
    for (const one of p.m.sessions()) for (const take of p.m.read(one.slice(10, -5))?.takes ?? []) expect(p.a.files.has(take.name)).toBe(true);
    expect(p.recorder.state()).toBe("idle");
  });
  it("3: a save from before a wipe that lands after it never forgets what a recording adopted since replaced", async () => {
    const p = phone(), { screen: a } = p.screen(), write = p.m.fs.write;
    const slow = gate();
    let writes = 0;
    p.m.fs.write = async (uri, text) => { writes++; if (writes === 1) await slow.promise; if (writes === 2) throw new Error("busy"); return write(uri, text); };
    await a.start(); await settle(5);
    await wipe(p.m.fs, p.a.audio);
    // Recorded since, on another run of this screen's chat, and kept on the phone under its own session.
    const id = "c3c3c3c3-0000-4000-8000-000000000003", name = part("C", id);
    const since: SavedSession = { v: 3, id, binding: juniper, started: now, takes: [{ requestId: "r-C", name, seconds: 15, index: 0, continues: false }] };
    p.a.files.add(name);
    await write(`${root}dictation/${id}.json`, JSON.stringify(since));
    expect(a.adopt(since, (one) => `file:///${one}`)).toBe(true);
    // The save from before the wipe answers; the adopted one's own save was refused.
    slow.open();
    await settle(20);
    expect(p.m.read(id)).not.toBeNull();
  });
  it.each([
    ["Done", (a: DictationController) => a.finish(false), "stop"],
    ["leaving", (a: DictationController) => a.stop("left"), "stop"],
    ["Pause", (a: DictationController) => a.pause(), "pause"],
  ] as const)("4: %s on its way when the wipe comes: its late call never lands on the next screen's recording", async (_, act, call) => {
    const p = phone(), { screen: a, fake } = p.screen();
    await a.start(); p.recorder.talk(20);
    const held = late(fake, call);
    const acting = act(a);
    await settle(5);
    await wipe(p.m.fs, p.a.audio);
    const { screen: b } = p.screen(kai);
    const starting = b.start();
    await settle(10);
    expect(b.state.phase).toBe("starting");
    held.open();
    await acting; await starting; await settle(10);
    p.recorder.talk(30);
    reallyRecording(p, b);
    expect(a.state).toMatchObject({ phase: "idle", takes: [] });
  });
  it("4: Resume on its way as the screen closes: the next screen's recording waits for it", async () => {
    const p = phone(), { screen: a, fake } = p.screen();
    await a.start(); p.recorder.talk(20); await a.pause(); await settle(5);
    const held = late(fake, "resume");
    const resuming = a.resume();
    await a.dispose("discard");
    const { screen: b } = p.screen(kai);
    const starting = b.start();
    await settle(10);
    expect(b.state.phase).toBe("starting");
    held.open();
    await resuming; await starting; await settle(10);
    p.recorder.talk(30);
    reallyRecording(p, b);
  });
});

describe("Neon's re-check at 960c53281: a recording let go of is finished, its session with it", () => {
  it("H1: a kept recording offered after she discarded one whose part the phone kept never takes that part in", async () => {
    const p = phone(), { screen: a, fake } = p.screen(), old = part("E", OTHER);
    await saveSession(p.m.fs, { v: 3, id: OTHER, binding: juniper, started: now, takes: [{ requestId: "r-old", name: old, seconds: 30, index: 0, continues: false }] });
    p.a.files.add(old);
    await a.start(); p.recorder.talk(20); p.recorder.roll(); await settle(10);
    const left = a.state.takes[0].name;
    // An early upload holds the part: the phone's deletes and sweeps leave it till that ends.
    let reserved = true;
    const remove = fake.ports.recorder.remove.bind(fake.ports.recorder), sweepAudio = p.a.audio.sweep;
    fake.ports.recorder.remove = async (names) => remove(names.filter((name) => !reserved || name !== left));
    p.a.audio.sweep = async (keep) => sweepAudio(reserved ? [...keep, left] : keep);
    const discard = fake.ports.recorder.discard.bind(fake.ports.recorder);
    fake.ports.recorder.discard = async () => { await discard(); if (reserved) p.a.files.add(left); };
    await a.discard();
    // Idle again: the kept one is offered and taken.
    const found = await recover(p.m.fs, p.a.audio, juniper, now);
    expect(found.offer?.id).toBe(OTHER);
    expect(a.adopt(found.offer!, (name) => name)).toBe(true);
    await settle(10);
    reserved = false;
    await a.dispose("keep");
    // iOS ends the app; the next run sweeps and offers.
    resetDictationFiles(); resetDictationLine();
    await sweep(p.m.fs, p.a.audio, now);
    expect((await recover(p.m.fs, p.a.audio, juniper, now)).offer?.takes.map((one) => one.name)).toEqual([old]);
    expect(p.a.files.has(left)).toBe(false);
  });
  it("model seed 186: a sweep's cut-off mark written while a wipe happens is taken back, as a save is", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("A", 0)], { recording: true }) }), a = audioFolder(part("A"));
    const held = gate(), write = m.fs.write;
    m.fs.write = async (uri, text) => { await held.promise; return write(uri, text); };
    const sweeping = sweep(m.fs, a.audio, now);
    await settle(4);
    // Erased on another phone while the phone writes the mark: the wipe doesn't wait on the queue.
    const wiping = wipe(m.fs, a.audio);
    held.open(); m.fs.write = write;
    await sweeping; await wiping;
    expect(m.sessions()).toEqual([]);
  });
  it("model seed 186: that take-back refused by the phone is remembered: nothing from before the wipe is offered or told", async () => {
    const m = memoryFs({ "dictation/s1.json": session("s1", [take("A", 0)], { recording: true }) }), a = audioFolder(part("A"));
    const held = gate(), write = m.fs.write, remove = m.fs.remove;
    m.fs.write = async (uri, text) => { await held.promise; return write(uri, text); };
    const sweeping = sweep(m.fs, a.audio, now);
    await settle(4);
    const wiping = wipe(m.fs, a.audio);
    await wiping;
    // The wipe is done; the mark lands after it, and the phone won't delete one file.
    m.fs.remove = async (uri) => { if (!uri.endsWith("/")) throw new Error("refused"); return remove(uri); };
    held.open(); m.fs.write = write;
    await sweeping;
    const found = await recover(m.fs, a.audio, juniper, now);
    expect(found).toMatchObject({ offer: null, lost: false });
  });
  it("model seed 1518: a recording stopped before anything was kept leaves no session behind once the next one starts", async () => {
    const p = phone(), { screen: a } = p.screen();
    // Its start's save is slow to reach the index; the phone stops it before anything is kept.
    const held = gate(), write = p.m.fs.write;
    p.m.fs.write = async (uri, text) => { await held.promise; return write(uri, text); };
    await a.start(); await settle(4);
    const first = a.id;
    p.recorder.systemStop("interrupted"); await settle(10);
    expect(a.state).toMatchObject({ phase: "stopped", takes: [] });
    await a.start(); await settle(4);
    expect(a.id).not.toBe(first);
    held.open(); p.m.fs.write = write; await settle(10);
    // A pass now never takes the first for a recording cut off.
    await sweep(p.m.fs, p.a.audio, now);
    expect(p.m.sessions()).toEqual([`dictation/${a.id}.json`]);
  });
  it("model seed 176: no words from the server: the screen is done at once, even while the index is slow to forget it", async () => {
    const p = phone(), { screen: a, fake } = p.screen();
    fake.server.fallback = apiError(422, "dictation_no_speech");
    await a.start(); p.recorder.talk(20); await settle(10);
    const held = gate(), remove = p.m.fs.remove;
    p.m.fs.remove = async (uri) => { await held.promise; return remove(uri); };
    void a.finish(false); await settle(20);
    expect(a.state).toMatchObject({ phase: "idle", takes: [], notice: "no_speech" });
    held.open(); p.m.fs.remove = remove; await settle(10);
    expect(p.m.sessions()).toEqual([]);
  });
  it("H2: a recording she used is never offered again while its last save is still on its way, after a new start fails", async () => {
    const p = phone(), { screen: a, fake } = p.screen();
    await a.start(); p.recorder.talk(20); p.recorder.roll(); await settle(10);
    const used = a.id, held = gate(), save = fake.ports.save;
    // The next save reaches the index, but its answer reaches the screen only later: its forget can't be asked yet.
    fake.ports.save = async (one) => { fake.ports.save = save; const kept = await save(one); await held.promise; return kept; };
    p.recorder.talk(10); p.recorder.roll(); await settle(10);
    void a.finish(false); await settle(20);
    expect(a.state.phase).toBe("ready");
    void a.delivered(); await settle(4);
    p.recorder.failures.start = "start_failed";
    await a.start();
    expect(a.state.phase).toBe("idle");
    expect((await recover(p.m.fs, p.a.audio, juniper, now)).offer).toBeNull();
    held.open();
    await settle(10);
    expect(p.m.sessions()).not.toContain(`dictation/${used}.json`);
  });
});
