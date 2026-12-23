/**
 * The bridge between lib/dictation-files.ts and the phone: the module's index, its part files' details, and the sweep
 * that runs at launch and each time the app is in front. A part that can't be looked at now is unknown, never
 * unfinished, so the pass that met it deletes nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({
  folder: true,
  names: [] as string[],
  info: new Map<string, { exists: boolean; isDirectory?: boolean; size?: number; modificationTime?: number } | Error>(),
  bytes: new Map<string, Uint8Array | Error>(),
}));
const native = vi.hoisted(() => ({
  present: true,
  index: new Map<string, string>(),
  sweep: vi.fn(async (_keep: string[]) => undefined),
  state: vi.fn(() => "idle"),
  writeFails: false,
}));
const dir = "file:///cache/HafaBabyDictation/";
vi.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: { Base64: "base64" },
  getInfoAsync: async (uri: string) => {
    if (uri === dir) return { exists: disk.folder, isDirectory: true };
    const info = disk.info.get(uri);
    if (info instanceof Error) throw info;
    return info ?? { exists: false };
  },
  readDirectoryAsync: async () => disk.names,
  readAsStringAsync: async (uri: string, { position, length }: { position: number; length: number }) => {
    const bytes = disk.bytes.get(uri);
    if (!bytes || bytes instanceof Error) throw bytes ?? new Error("gone");
    return btoa(String.fromCharCode(...bytes.slice(position, position + length)));
  },
  deleteAsync: vi.fn(async () => undefined),
}));
vi.mock("../modules/hafa-baby-dictation/src", () => ({
  get dictationModule() {
    if (!native.present) return null;
    return {
      state: native.state, sweep: native.sweep, remove: vi.fn(async () => undefined), wipe: vi.fn(async () => undefined),
      indexList: async () => [...native.index.keys()],
      indexRead: async (name: string) => native.index.get(name) ?? null,
      indexWrite: async (name: string, text: string) => { if (native.writeFails) throw new Error("unavailable"); native.index.set(name, text); },
      indexRemove: async (name: string) => { native.index.delete(name); },
      indexClear: async () => { native.index.clear(); },
    };
  },
}));
import { indexFs, nativeAudio, sweepDictation } from "./dictation-fs";
import { holdFile, liveSessions, releaseFile, resetDictationFiles, saveSession } from "./dictation-files";
import { DictationController, resetDictationLine, type SavedSession } from "./dictation";
import { fakePorts, settle, FakeRecorder } from "./dictation-fixtures";

/** The recording cut off below, and its parts' names, as the module makes them. */
const CUT = "c0c0c0c0-0000-4000-8000-000000000001", OTHER = "0e0e0e0e-0000-4000-8000-000000000002";
const name = (letter: string, of = CUT) => `part-${of.toUpperCase()}-${letter.repeat(8)}-AAAA-4AAA-8AAA-AAAAAAAAAAAA.m4a`;
const box = (type: string, size: number) => [0, 0, size >> 8, size & 255, ...[...type].map((c) => c.charCodeAt(0))];
/** A part the phone closed properly: its index (`moov`) is written after the audio. */
const closed = new Uint8Array([...box("ftyp", 16), 0, 0, 0, 0, 0, 0, 0, 0, ...box("moov", 8)]);
function part(letter: string, bytes: Uint8Array | Error = closed, of = CUT) {
  const uri = dir + name(letter, of);
  disk.names.push(name(letter, of));
  disk.info.set(uri, { exists: true, size: closed.length, modificationTime: 1000 });
  disk.bytes.set(uri, bytes);
}

beforeEach(() => {
  resetDictationFiles(); resetDictationLine(); native.writeFails = false;
  disk.folder = true; disk.names = []; disk.info.clear(); disk.bytes.clear();
  native.present = true; native.index.clear(); native.sweep.mockClear(); native.state.mockReturnValue("idle");
});

describe("the module's part files", () => {
  it("lists none when the folder isn't there yet, and each part's details when it is", async () => {
    disk.folder = false;
    await expect(nativeAudio()!.list()).resolves.toEqual([]);
    disk.folder = true;
    part("A");
    part("B", new Uint8Array([...box("ftyp", 16), 0, 0, 0, 0, 0, 0, 0, 0]));
    await expect(nativeAudio()!.list()).resolves.toEqual([
      { name: name("A"), size: closed.length, modified: 1_000_000, complete: true },
      { name: name("B"), size: closed.length, modified: 1_000_000, complete: false },
    ]);
  });
  it("skips a part gone since the folder was listed", async () => {
    part("A");
    disk.names.push(name("B"));
    await expect(nativeAudio()!.list()).resolves.toHaveLength(1);
  });
  it.each([
    ["details", () => { part("A"); disk.info.set(dir + name("A"), new Error("locked")); }],
    ["bytes", () => part("A", new Error("locked"))],
  ])("rejects the whole listing when a part's %s can't be read now, so it never looks unfinished", async (_what, setUp) => {
    part("B");
    setUp();
    await expect(nativeAudio()!.list()).rejects.toThrow("locked");
  });
});

describe("the launch and in-front sweep", () => {
  /** One recording under way when the app ended, so the sweep has to look at the parts. */
  const cutOff = () => native.index.set("cut.json", JSON.stringify({
    v: 3, id: CUT, binding: { owner: "owner-a", generation: 1, child: "juniper", place: "chat:juniper" },
    started: Date.now() - 60_000, takes: [], recording: true,
  }));
  it("deletes nothing when a part can't be looked at, and decides on a later pass", async () => {
    cutOff();
    part("A", new Error("locked"));
    await sweepDictation();
    expect(native.sweep).not.toHaveBeenCalled();
    expect(JSON.parse(native.index.get("cut.json")!)).toMatchObject({ recording: true });
    disk.bytes.set(dir + name("A"), closed);
    await sweepDictation();
    expect(JSON.parse(native.index.get("cut.json")!)).toMatchObject({ lost: true, takes: [{ name: name("A") }] });
    expect(native.sweep).toHaveBeenCalledWith([name("A")]);
  });
  it("gives the recording cut off only the parts named for it, whatever the microphone is doing", async () => {
    cutOff();
    part("A");
    part("B", closed, OTHER);
    native.state.mockReturnValue("recording");
    await sweepDictation();
    expect(JSON.parse(native.index.get("cut.json")!)).toMatchObject({ lost: true, takes: [{ name: name("A") }] });
    expect(JSON.parse(native.index.get("cut.json")!).takes).toHaveLength(1);
  });
  it("HIGH-3: back in front with no Ask screen open, a save a closed screen owes is written before the sweep looks", async () => {
    const fake = fakePorts(new FakeRecorder());
    Object.assign(fake.ports, { save: (session: SavedSession) => saveSession(indexFs()!, session), hold: holdFile, release: releaseFile });
    const screen = new DictationController(fake.ports, { owner: "owner-a", generation: 1, child: "juniper", place: "chat:juniper" });
    liveSessions.add(screen.id);
    await screen.start(); fake.recorder.talk(30); await settle();
    native.writeFails = true;
    await screen.dispose("keep"); await settle();
    liveSessions.delete(screen.id);
    const taken = screen.state.takes.map((take) => take.name);
    // Its part on the phone, closed, as the module leaves it.
    for (const one of taken) { disk.names.push(one); disk.info.set(dir + one, { exists: true, size: closed.length, modificationTime: 1000 }); disk.bytes.set(dir + one, closed); }
    expect(JSON.parse(native.index.get(`${screen.id}.json`)!)).toMatchObject({ recording: true, takes: [] });
    // Unlocked, and the app comes to the front: app/_layout.tsx runs this, and nothing else.
    native.writeFails = false;
    await sweepDictation();
    const saved = JSON.parse(native.index.get(`${screen.id}.json`)!) as SavedSession;
    expect(saved.takes.map((take) => take.name)).toEqual(taken);
    expect(saved.lost).toBeUndefined();
    expect(native.sweep.mock.calls.at(-1)?.[0]).toEqual(taken);
  });
});

describe("the index", () => {
  it("is the module's, and only its own files", async () => {
    const fs = indexFs()!;
    await fs.write(`${fs.root}dictation/s1.json`, "{}");
    expect([...native.index.keys()]).toEqual(["s1.json"]);
    await expect(fs.list(`${fs.root}dictation/`)).resolves.toEqual(["s1.json"]);
    await expect(fs.read(`${fs.root}elsewhere/s1.json`)).rejects.toThrow();
    await expect(fs.list("file:///cache/dictation/")).rejects.toThrow();
  });
  it("isn't there without a module that keeps it", () => {
    native.present = false;
    expect(indexFs()).toBeNull();
    expect(nativeAudio()).toBeNull();
  });
});
