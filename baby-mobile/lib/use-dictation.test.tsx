import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakePorts, settle, FakeRecorder, FakeServer } from "./dictation-fixtures";
import type { DictationAudioFiles, DictationFs } from "./dictation-files";

const scope = vi.hoisted(() => ({
  baby: {} as Record<string, unknown>,
  ports: null as unknown as () => unknown,
  fs: null as unknown, audio: null as unknown,
  wipe: vi.fn(async () => undefined),
  front: new Set<(status: string) => void>(),
  /** The native module, or null on a build without it. */
  module: {} as object | null,
}));
vi.mock("react-native", () => ({
  AppState: { addEventListener: (_event: string, changed: (status: string) => void) => {
    scope.front.add(changed);
    return { remove: () => { scope.front.delete(changed); } };
  } }, Linking: { openSettings: vi.fn() },
  AccessibilityInfo: { announceForAccessibility: vi.fn(), addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" },
}));
vi.mock("./context", () => ({ useBaby: () => scope.baby }));
vi.mock("./ai-consent", () => ({ ensureDictationConsent: async () => true }));
vi.mock("./dictation-native", () => ({ nativePorts: () => scope.ports(), nativeSender: () => vi.fn() }));
vi.mock("./dictation-fs", () => ({ indexFs: () => scope.fs, nativeAudio: () => scope.audio, partUri: (name: string) => `file:///${name}`, wipeDictation: scope.wipe }));
vi.mock("../modules/hafa-baby-dictation/src", () => ({ get dictationModule() { return scope.module; } }));
import { useDictation, type Dictation } from "./use-dictation";
import { forgetSession, liveSessions, saveSession, wipe } from "./dictation-files";
import { resetDictationLine, type Binding, type SavedSession } from "./dictation";

/** Session files in memory. */
function memoryFs() {
  const files = new Map<string, string>(), root = "file:///cache/";
  const fs: DictationFs = {
    root,
    read: async (uri) => files.get(uri) ?? null,
    write: async (uri, text) => { files.set(uri, text); },
    list: async (uri) => [...files.keys()].filter((key) => key.startsWith(uri)).map((key) => key.slice(uri.length)),
    remove: async (uri) => { for (const key of [...files.keys()]) if (key === uri || (uri.endsWith("/") && key.startsWith(uri))) files.delete(key); },
  };
  return { fs, files, sessions: () => [...files.values()].map((text) => JSON.parse(text) as SavedSession) };
}
let recorder: FakeRecorder, server: FakeServer, disk: ReturnType<typeof memoryFs>, renderer: ReactTestRenderer | undefined, d: Dictation;
const deliver = vi.fn();
let here = "chat:juniper";
function Harness(props: { place: string; child: string; active: boolean; resolved?: boolean }) {
  d = useDictation({ ...props, resolved: props.resolved ?? true, canDeliver: true, here: () => here, deliver });
  return null;
}
const juniper = { place: "chat:juniper", child: "juniper" }, kai = { place: "chat:kai", child: "kai" };
/** The session the module named a kept part for (parts are `part-<SESSION>-<PART>.m4a`). */
const SESSION = "5E5E5E5E-0000-4000-8000-000000000001";
async function show(props: { place: string; child: string; active: boolean; resolved?: boolean }) {
  await act(async () => { if (renderer) renderer.update(<Harness {...props} />); else renderer = create(<Harness {...props} />); });
  await act(async () => { await settle(); });
}
const binding = (child: string): Binding => ({ owner: "owner-a", generation: 1, child, place: `chat:${child}` });
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetDictationLine(); liveSessions.clear(); await wipe(null, null);
  recorder = new FakeRecorder(); server = new FakeServer(recorder.files); disk = memoryFs(); deliver.mockClear(); here = "chat:juniper";
  scope.baby = {
    owner: "owner-a", online: true, api: {}, current: () => true, keeps: () => true,
    state: { bootstrap: { ai_available: true, generation: 1, dictation: { available: true }, profile: { ai_consent: true } } },
  };
  scope.ports = () => ({ ...fakePorts(recorder, server).ports, save: (session: SavedSession) => saveSession(disk.fs, session), forget: (id: string) => forgetSession(disk.fs, id) });
  scope.fs = disk.fs;
  scope.audio = {
    sweep: async (keep) => { for (const name of [...recorder.files]) if (!keep.includes(name)) recorder.files.delete(name); },
    remove: async (names) => { names.forEach((name) => recorder.files.delete(name)); },
    wipe: async () => recorder.files.clear(),
    // What the recorder wrote, as the module lists it.
    list: async () => [...recorder.files].map((name) => ({ name, size: 40_000, modified: 0, complete: true })),
  } satisfies DictationAudioFiles;
  scope.module = {};
});
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("H1: switching child while Send now is on its way: nothing lands or sends in the other child's chat, and it waits for her", async () => {
  await show({ ...juniper, active: true });
  await act(async () => { await d.start(); });
  recorder.talk(8);
  server.hold();
  await act(async () => { d.finish(true); await settle(); });
  expect(d.state.phase).toBe("sending");
  // She goes to Today while it's turning into text; it finishes there.
  await show({ ...juniper, active: false });
  server.release();
  await act(async () => { await settle(); });
  expect(d.state.phase).toBe("ready");
  // She picks Kai on Today and comes back to Ask: in this commit the live chat is Kai's, this render still Juniper's.
  here = "chat:kai";
  await show({ ...juniper, active: true });
  expect(deliver).not.toHaveBeenCalled();
  expect(d.state).toMatchObject({ phase: "ready", sendAfter: false });
  // The next render is Kai's chat: Juniper's recording is kept for Juniper, and Kai's chat doesn't take it.
  await show({ ...kai, active: true });
  expect(deliver).not.toHaveBeenCalled();
  expect(d.state.phase).toBe("idle");
  expect(disk.sessions().map((session) => session.binding.child)).toEqual(["juniper"]);
  expect(recorder.files.size).toBe(1);
  // Back on Juniper: her words go into Juniper's box, not sent, and only then does the audio go.
  here = "chat:juniper";
  await show({ ...juniper, active: true });
  expect(deliver).toHaveBeenCalledOnce();
  expect(deliver.mock.calls[0][1]).toBe(false);
  expect(deliver.mock.calls[0][0]).toMatch(/^words of part-/);
  expect(server.requests).toHaveLength(1);
  expect(recorder.files.size).toBe(0);
  expect(disk.sessions()).toEqual([]);
});

it("a build without the recorder: no mic, nothing recorded, nothing kept is offered or touched", async () => {
  scope.module = null;
  await saveSession(disk.fs, { v: 3, id: "kept", binding: binding("juniper"), started: Date.now(), takes: [{ requestId: "r", name: "part-x", seconds: 9, index: 0, continues: false }] });
  recorder.files.add("part-x");
  await show({ ...juniper, active: true });
  expect(d.available).toBe(false);
  await act(async () => { await d.start(); });
  expect(recorder.calls).toEqual([]);
  expect(d.state.phase).toBe("idle");
  for (const changed of [...scope.front]) await act(async () => { changed("active"); await settle(); });
  expect(disk.sessions().map((session) => session.id)).toEqual(["kept"]);
  expect(recorder.files.has("part-x")).toBe(true);
});

it("two children's recordings: each chat recovers only its own, the other stays, and a hidden or unsettled chat recovers nothing", async () => {
  const kept = (child: string, letter: string): SavedSession => {
    const name = `part-${SESSION}-${letter.repeat(8)}-AAAA-4AAA-8AAA-AAAAAAAAAAAA.m4a`;
    recorder.files.add(name);
    return { v: 3, id: `s-${child}`, binding: binding(child), started: Date.now(), takes: [{ requestId: `r-${child}`, name, seconds: 30, index: 0, continues: false }] };
  };
  await saveSession(disk.fs, kept("juniper", "A"));
  await saveSession(disk.fs, kept("kai", "B"));
  // Ask behind Today, never opened yet: nothing is touched.
  await show({ ...kai, active: false });
  expect(d.state.phase).toBe("idle");
  // An entry still finding out whose it is: nothing either.
  await show({ ...kai, active: true, resolved: false });
  expect(d.state.phase).toBe("idle");
  await show({ ...kai, active: true, resolved: true });
  expect(d.state).toMatchObject({ phase: "stopped", stopReason: "recovered", takes: [{ requestId: "r-kai" }] });
  expect(recorder.files.size).toBe(2);
  expect(disk.sessions().some((session) => session.binding.child === "juniper")).toBe(true);
  await act(async () => { d.discard(); await settle(); });
  await show({ ...juniper, active: true });
  expect(d.state).toMatchObject({ phase: "stopped", takes: [{ requestId: "r-juniper" }] });
  expect(recorder.files.size).toBe(1);
});

it("AI permission withdrawn: what's held goes, and every recording on the phone is wiped", async () => {
  await show({ ...juniper, active: true });
  await act(async () => { await d.start(); });
  recorder.talk(5);
  (scope.baby.state as { bootstrap: { profile: { ai_consent: boolean } } }).bootstrap.profile.ai_consent = false;
  scope.baby = { ...scope.baby };
  await show({ ...juniper, active: true });
  expect(d.state.phase).toBe("idle");
  expect(recorder.files.size).toBe(0);
  expect(scope.wipe).toHaveBeenCalled();
});

it("HIGH-1: with AI permission off when the chat opens, nothing kept is offered; once it's on, it is", async () => {
  scope.wipe.mockClear();
  const name = `part-${SESSION}-AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA.m4a`;
  recorder.files.add(name);
  await saveSession(disk.fs, { v: 3, id: "s-juniper", binding: binding("juniper"), started: Date.now(), takes: [{ requestId: "r-juniper", name, seconds: 30, index: 0, continues: false }] });
  const profile = (scope.baby.state as { bootstrap: { profile: { ai_consent: boolean } } }).bootstrap.profile;
  profile.ai_consent = false;
  scope.baby = { ...scope.baby };
  await show({ ...juniper, active: true });
  expect(d.state).toMatchObject({ phase: "idle", takes: [] });
  // The hook never wipes on a value it only read at mount (a cached bootstrap may say so): the server's answer does that.
  expect(scope.wipe).not.toHaveBeenCalled();
  profile.ai_consent = true;
  scope.baby = { ...scope.baby };
  await show({ ...juniper, active: true });
  expect(d.state).toMatchObject({ phase: "stopped", stopReason: "recovered", takes: [{ requestId: "r-juniper" }] });
});

it("LOW: she leaves Ask while Send now is still working: back in the same chat, the words wait in the box, not sent", async () => {
  await show({ ...juniper, active: true });
  await act(async () => { await d.start(); });
  recorder.talk(8);
  server.hold();
  await act(async () => { d.finish(true); await settle(); });
  expect(d.state.phase).toBe("sending");
  await show({ ...juniper, active: false });
  server.release();
  await act(async () => { await settle(); });
  await show({ ...juniper, active: true });
  expect(deliver).toHaveBeenCalledOnce();
  expect(deliver.mock.calls[0][1]).toBe(false);
});

it("a launch that couldn't read the phone's index offers nothing and deletes nothing, then offers it once the app is in front", async () => {
  const name = `part-${SESSION}-AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA.m4a`;
  recorder.files.add(name);
  await saveSession(disk.fs, { v: 3, id: "s-juniper", binding: binding("juniper"), started: Date.now(), takes: [{ requestId: "r-juniper", name, seconds: 30, index: 0, continues: false }] });
  const list = disk.fs.list;
  disk.fs.list = async () => { throw new Error("unavailable"); };
  await show({ ...juniper, active: true });
  expect(d.state).toMatchObject({ phase: "idle", takes: [] });
  expect(recorder.files.has(name)).toBe(true);
  expect(disk.sessions()).toHaveLength(1);
  disk.fs.list = list;
  await act(async () => { for (const listener of [...scope.front]) listener("active"); await settle(); });
  await act(async () => { await settle(); });
  expect(d.state).toMatchObject({ phase: "stopped", stopReason: "recovered", takes: [{ requestId: "r-juniper" }] });
});
