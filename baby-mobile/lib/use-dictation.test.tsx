import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakePorts, gate, settle, FakeRecorder, FakeServer } from "./dictation-fixtures";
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
import { forgetSession, holdFile, liveSessions, liveTakes, recover, releaseFile, saveSession, sweep, wipe } from "./dictation-files";
import { noticeCopy, noticeLine, resetDictationLine, type Binding, type SavedSession } from "./dictation";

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
type Props = { place: string; child: string; active: boolean; resolved?: boolean; canDeliver?: boolean };
function Harness(props: Props) {
  d = useDictation({ ...props, resolved: props.resolved ?? true, canDeliver: props.canDeliver ?? true, here: () => here, deliver });
  return null;
}
const juniper = { place: "chat:juniper", child: "juniper" }, kai = { place: "chat:kai", child: "kai" };
/** The session the module named a kept part for (parts are `part-<SESSION>-<PART>.m4a`). */
const SESSION = "5E5E5E5E-0000-4000-8000-000000000001";
async function show(props: Props) {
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
  // lib/dictation-fs.ts's own: the wipe, which empties every screen too (the hook no longer discards beside it).
  scope.wipe.mockImplementationOnce(async () => { await wipe(disk.fs, scope.audio as DictationAudioFiles); });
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

it("Greptile: two kept recordings in one chat: once she's used the one offered the other is offered, each once, the cut-off warning once", async () => {
  for (const [id, requestId, session] of [["s-one", "r-one", SESSION], ["s-two", "r-two", "5E5E5E5E-0000-4000-8000-000000000002"]]) {
    const name = `part-${session}-AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA.m4a`;
    recorder.files.add(name);
    await saveSession(disk.fs, { v: 3, id, binding: binding("juniper"), started: Date.now(), takes: [{ requestId, name, seconds: 20, index: 0, continues: false }] });
  }
  disk.files.set(`${disk.fs.root}dictation/s-cut.json`, JSON.stringify({ v: 3, id: "s-cut", binding: binding("juniper"), started: Date.now(), lost: true, takes: [] }));
  let passes = 0;
  const list = disk.fs.list;
  disk.fs.list = (uri) => { if (uri.endsWith("dictation/")) passes++; return list(uri); };
  await show({ ...juniper, active: true });
  expect(d.state).toMatchObject({ phase: "stopped", stopReason: "recovered", notice: "lost" });
  const first = d.state.takes[0].requestId;
  await act(async () => { d.dismiss(); await settle(); });
  // She uses it: its words go into the box, and the other one is offered, the warning not told again.
  await act(async () => { d.finish(false); await settle(); });
  await act(async () => { await settle(); });
  expect(deliver).toHaveBeenCalledOnce();
  expect(d.state).toMatchObject({ phase: "stopped", stopReason: "recovered" });
  expect(d.state.notice).toBeUndefined();
  expect(d.state.takes[0].requestId).not.toBe(first);
  // She discards that one: nothing more is offered, nothing asks again by itself, and neither comes back in this chat.
  await act(async () => { d.discard(); await settle(); });
  await act(async () => { await settle(); });
  expect(d.state).toMatchObject({ phase: "idle", takes: [] });
  const settled = passes;
  await act(async () => { await settle(); });
  expect(passes).toBe(settled);
  await show({ ...kai, active: true });
  await show({ ...juniper, active: true });
  expect(d.state).toMatchObject({ phase: "idle", takes: [] });
  expect(d.state.notice).toBeUndefined();
  expect(deliver).toHaveBeenCalledOnce();
});

it("two kept recordings in one chat: what she was told about the one she used stays beside the next, marked as about that one", async () => {
  for (const [id, requestId, session] of [["s-one", "r-one", SESSION], ["s-two", "r-two", "5E5E5E5E-0000-4000-8000-000000000002"]]) {
    const name = `part-${session}-AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA.m4a`;
    recorder.files.add(name);
    await saveSession(disk.fs, { v: 3, id, binding: binding("juniper"), started: Date.now(), takes: [{ requestId, name, seconds: 20, index: 0, continues: false }] });
  }
  await show({ ...juniper, active: true });
  const first = d.state.takes[0];
  // No words come back for the first: she's told so, and the second is offered at once.
  server.answer(first.name, "");
  await act(async () => { d.finish(false); await settle(); });
  await act(async () => { await settle(); });
  expect(deliver).not.toHaveBeenCalled();
  expect(d.state).toMatchObject({ phase: "stopped", stopReason: "recovered", notice: "no_speech", earlier: {} });
  expect(d.state.takes[0].requestId).not.toBe(first.requestId);
  expect(noticeLine(d.state)).toBe(`Your last recording: ${noticeCopy.no_speech}`);
  // Anything that happens to this one is about this one.
  await act(async () => { d.dismiss(); await settle(); });
  expect(d.state.notice).toBeUndefined();
  expect(d.state.earlier).toBeUndefined();
});

it("an owed recording taken over once she's free still lets the chat's next kept one be offered after it", async () => {
  // Parts held in the files layer, as the native ports hold them, so a pass's sweep spares what's owed.
  scope.ports = () => ({ ...fakePorts(recorder, server).ports, save: (session: SavedSession) => saveSession(disk.fs, session),
    forget: (id: string) => forgetSession(disk.fs, id), hold: holdFile, release: releaseFile });
  // Juniper's recording, kept as she leaves while the phone refuses every write: owed, held in memory only.
  await show({ ...juniper, active: true });
  await act(async () => { await d.start(); });
  recorder.talk(30);
  await act(async () => { await settle(); });
  disk.fs.write = async () => { throw new Error("locked"); };
  // Back in her chat she starts another before the kept one could be offered, and leaves with it: owed too.
  await show({ ...kai, active: true });
  await act(async () => { await d.start(); });
  recorder.talk(10);
  let stopping = recorder.hold("stop");
  await show({ ...juniper, active: true });
  await act(async () => { void d.start(); await settle(); });
  stopping.open();
  await act(async () => { await settle(); });
  await act(async () => { await settle(); });
  expect(d.state.phase).toBe("recording");
  recorder.talk(20);
  await act(async () => { await settle(); });
  await show({ ...kai, active: true });
  // Once more she starts one at once, and lets it go before the phone has read its index: one owed one is taken over.
  await act(async () => { await d.start(); });
  recorder.talk(5);
  stopping = recorder.hold("stop");
  const held = gate(), list = disk.fs.list;
  disk.fs.list = async (uri) => { await held.promise; return list(uri); };
  await show({ ...juniper, active: true });
  await act(async () => { void d.start(); await settle(); });
  stopping.open();
  await act(async () => { await settle(); });
  await act(async () => { d.discard(); await settle(); });
  disk.fs.list = list; held.open();
  await act(async () => { await settle(); });
  await act(async () => { await settle(); });
  expect(d.state).toMatchObject({ phase: "stopped", takes: [{ seconds: 30 }] });
  // She uses it; the other owed one is offered next.
  await act(async () => { d.finish(false); await settle(); });
  await act(async () => { await settle(); });
  expect(deliver).toHaveBeenCalledOnce();
  expect(d.state).toMatchObject({ phase: "stopped", takes: [{ seconds: 20 }] });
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

it("g, h: a kept recording found while she'd started a new one is offered once that one is done, its cut-off end still marked", async () => {
  const name = `part-${SESSION}-AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA.m4a`;
  recorder.files.add(name);
  // As a sweep leaves it once the app was cut off (saveSession itself never writes `lost`).
  disk.files.set(`${disk.fs.root}dictation/s-juniper.json`, JSON.stringify({ v: 3, id: "s-juniper", binding: binding("juniper"), started: Date.now(), lost: true, takes: [{ requestId: "r-juniper", name, seconds: 30, index: 0, continues: false }] }));
  // The phone is slow to read its index: she taps the mic before the answer.
  const held = gate(), list = disk.fs.list;
  disk.fs.list = async (uri) => { await held.promise; return list(uri); };
  await show({ ...juniper, active: true });
  await act(async () => { void d.start(); await settle(); });
  recorder.talk(10);
  disk.fs.list = list; held.open();
  await act(async () => { await settle(); });
  expect(d.state.phase).toBe("recording");
  // She lets her new one go: the kept one is offered now, its end still a known gap.
  await act(async () => { d.discard(); await settle(); });
  await act(async () => { await settle(); });
  expect(d.state).toMatchObject({ phase: "stopped", stopReason: "recovered", cut: true, takes: [{ requestId: "r-juniper", gapAfter: true }] });
});
it("M3: a cut-off warning found while she's recording isn't used up where it can't show: it's shown once she's done", async () => {
  const file = `${disk.fs.root}dictation/s-juniper.json`;
  disk.files.set(file, JSON.stringify({ v: 3, id: "s-juniper", binding: binding("juniper"), started: Date.now(), lost: true, takes: [] }));
  const held = gate(), list = disk.fs.list;
  disk.fs.list = async (uri) => { await held.promise; return list(uri); };
  await show({ ...juniper, active: true });
  await act(async () => { void d.start(); await settle(); });
  disk.fs.list = list; held.open();
  await act(async () => { await settle(); });
  expect(d.state.phase).toBe("recording");
  expect(d.state.notice).toBeUndefined();
  expect(disk.files.has(file)).toBe(true);
  await act(async () => { d.discard(); await settle(); });
  await act(async () => { await settle(); });
  expect(d.state.notice).toBe("lost");
});
it("model seed 3118: a pass she was too busy for at the start isn't asked again until it answers, so a cut-off warning is told once", async () => {
  const file = `${disk.fs.root}dictation/s-juniper.json`;
  disk.files.set(file, JSON.stringify({ v: 3, id: "s-juniper", binding: binding("juniper"), started: Date.now(), lost: true, takes: [] }));
  // She records in Kai's chat; the phone is slow to stop it as she goes back, and she taps the mic at once.
  await show({ ...kai, active: true });
  await act(async () => { await d.start(); });
  recorder.talk(10);
  const stopping = recorder.hold("stop"), held = gate(), list = disk.fs.list;
  let passes = 0;
  disk.fs.list = async (uri) => { if (uri.endsWith("dictation/")) passes++; await held.promise; return list(uri); };
  await show({ ...juniper, active: true });
  await act(async () => { void d.start(); await settle(); });
  stopping.open();
  await act(async () => { await settle(); });
  expect(["starting", "recording"]).toContain(d.state.phase);
  // She lets that one go while the phone is still reading its index: the pass under way is the only one.
  await act(async () => { d.discard(); await settle(); });
  await act(async () => { await settle(); });
  expect(passes).toBe(1);
  held.open();
  await act(async () => { await settle(); });
  await act(async () => { await settle(); });
  expect(d.state.notice).toBe("lost");
  // One pass reads the index three times (its sweep twice, then what it offers); a second pass would make it six.
  expect(passes).toBe(3);
  expect(disk.files.has(file)).toBe(false);
});
it("model seed 3118: a recording owed while she was busy is still taken over when she's idle by the time the pass answers", async () => {
  await show({ ...juniper, active: true });
  await act(async () => { await d.start(); });
  recorder.talk(30);
  await act(async () => { await settle(); });
  disk.fs.write = async () => { throw new Error("locked"); };
  await show({ ...kai, active: true });
  await act(async () => { await d.start(); });
  recorder.talk(10);
  const stopping = recorder.hold("stop"), held = gate(), list = disk.fs.list;
  disk.fs.list = async (uri) => { await held.promise; return list(uri); };
  await show({ ...juniper, active: true });
  await act(async () => { void d.start(); await settle(); });
  stopping.open();
  await act(async () => { await settle(); });
  // She lets her new one go before the phone has read its index; the owed one is offered once it has.
  await act(async () => { d.discard(); await settle(); });
  await act(async () => { await settle(); });
  disk.fs.list = list; held.open();
  await act(async () => { await settle(); });
  await act(async () => { await settle(); });
  expect(d.state).toMatchObject({ phase: "stopped", takes: [{ seconds: 30 }] });
});
it("L4: a recording owed by the chat's last screen, found while she'd started a new one, is offered once that one is done", async () => {
  // Juniper's recording, kept as she leaves while the phone refuses every write: owed, held in memory only.
  await show({ ...juniper, active: true });
  await act(async () => { await d.start(); });
  recorder.talk(30);
  await act(async () => { await settle(); });
  disk.fs.write = async () => { throw new Error("locked"); };
  await show({ ...kai, active: true });
  // In Kai's chat she records; the phone is slow to stop it as she goes back, and she taps the mic at once.
  await act(async () => { await d.start(); });
  recorder.talk(10);
  const stopping = recorder.hold("stop");
  await show({ ...juniper, active: true });
  await act(async () => { void d.start(); await settle(); });
  stopping.open();
  await act(async () => { await settle(); });
  await act(async () => { await settle(); });
  expect(["starting", "recording"]).toContain(d.state.phase);
  await act(async () => { d.discard(); await settle(); });
  await act(async () => { await settle(); });
  expect(d.state).toMatchObject({ phase: "stopped", takes: [{ seconds: 30 }] });
});
it("h: a cut-off warning found as she changes chat waits for her in the chat it's about", async () => {
  disk.files.set(`${disk.fs.root}dictation/s-juniper.json`, JSON.stringify({ v: 3, id: "s-juniper", binding: binding("juniper"), started: Date.now(), lost: true, takes: [] }));
  const held = gate(), list = disk.fs.list;
  disk.fs.list = async (uri) => { await held.promise; return list(uri); };
  await show({ ...juniper, active: true });
  await show({ ...kai, active: true });
  disk.fs.list = list; held.open();
  await act(async () => { await settle(); });
  expect(d.state.notice).toBeUndefined();
  await show({ ...juniper, active: true });
  expect(d.state.notice).toBe("lost");
  // Told once: not again on the next visit.
  await show({ ...kai, active: true });
  await show({ ...juniper, active: true });
  expect(d.state.notice).toBeUndefined();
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

describe("B1: erased, or erased and started again, on another phone while Ask is open here with a recording", () => {
  /** The real ports' order: the index is saved as the native ports save it, and parts are held in the files layer. */
  function realHolds() {
    scope.ports = () => ({ ...fakePorts(recorder, server).ports, save: (session: SavedSession) => saveSession(disk.fs, session),
      forget: (id: string) => forgetSession(disk.fs, id), hold: holdFile, release: releaseFile });
  }
  /** She's recording, paused, or stopped by the phone (then with the first part's words already back). */
  async function recordingIn(state: "recording" | "paused" | "stopped") {
    realHolds();
    await show({ ...juniper, active: true });
    await act(async () => { await d.start(); });
    recorder.talk(30); recorder.roll(); recorder.talk(20);
    await act(async () => { await settle(20); });
    if (state === "paused") await act(async () => { d.pause(); await settle(); });
    if (state === "stopped") await act(async () => { recorder.systemStop("interrupted"); await settle(); });
    expect(d.state.phase).toBe(state);
    if (state !== "recording") expect(d.state.takes.some((take) => take.text !== undefined)).toBe(true);
    expect(disk.sessions().length).toBe(1);
  }
  /** lib/context.tsx's wipe, first: refused by the phone (the index and the audio) when `refused`. */
  async function wipeHere(refused: boolean) {
    const { fs } = disk, audio = scope.audio as DictationAudioFiles, remove = fs.remove, audioWipe = audio.wipe;
    if (refused) { fs.remove = async () => { throw new Error("busy"); }; audio.wipe = async () => { throw new Error("busy"); }; }
    await act(async () => { await wipe(fs, audio); await settle(); });
    fs.remove = remove; audio.wipe = audioWipe;
  }
  /** Nothing of it is left, or offered, once the next pass has run. */
  async function nothingLeft() {
    await act(async () => { await sweep(disk.fs, scope.audio as DictationAudioFiles); await settle(); });
    expect(disk.sessions()).toEqual([]);
    expect([...recorder.files]).toEqual([]);
    expect(liveTakes().size).toBe(0);
    for (const generation of [1, 2]) expect((await recover(disk.fs, scope.audio as DictationAudioFiles, { ...binding("juniper"), generation })).offer).toBeNull();
    expect(deliver).not.toHaveBeenCalled();
  }
  const cases = (["recording", "paused", "stopped"] as const).flatMap((state) => [false, true].map((refused) => [state, refused] as const));

  it.each(cases)("a new enrollment (generation 1 to 2): %s, wipe refused %s, nothing of it is written back, owed or spared", async (state, refused) => {
    await recordingIn(state);
    await wipeHere(refused);
    // The wipe came first; then the new generation re-keys the hook, and its cleanup keeps (keeps() doesn't look at it).
    (scope.baby.state as { bootstrap: { generation: number } }).bootstrap.generation = 2;
    await show({ ...juniper, active: true });
    expect(d.state).toMatchObject({ phase: "idle", takes: [] });
    await nothingLeft();
  });
  it.each(cases)("erased on another phone (Ask unmounts, bootstrap still active): %s, wipe refused %s, nothing of it stays", async (state, refused) => {
    await recordingIn(state);
    await wipeHere(refused);
    await act(async () => { renderer!.unmount(); await settle(); });
    renderer = undefined;
    await nothingLeft();
  });
  it("the same screen outliving a wipe drops what it held at once, and what she records after it is saved and spared", async () => {
    await recordingIn("stopped");
    await wipeHere(true);
    // No word of it stays on screen, to be put in the box.
    expect(d.state).toMatchObject({ phase: "idle", takes: [] });
    expect(JSON.stringify(d.state)).not.toMatch(/words of/);
    await act(async () => { await d.start(); });
    recorder.talk(30);
    await act(async () => { recorder.systemStop("interrupted"); await settle(); });
    const after = d.state.takes.map((take) => take.name);
    expect(after).toHaveLength(1);
    // The pass that settles the owed wipe keeps it: saved after the wipe, and held now.
    await act(async () => { await sweep(disk.fs, scope.audio as DictationAudioFiles); await settle(); });
    expect(disk.sessions().map((session) => session.takes.map((take) => take.name))).toEqual([after]);
    expect([...recorder.files]).toEqual(after);
  });
});

it("Delete answers only the screen and recording it asked about: once the chat under it has changed, it does nothing", async () => {
  await show({ ...juniper, active: true });
  await act(async () => { await d.start(); });
  recorder.talk(40);
  await act(async () => { await settle(); });
  const remove = d.discardThis();
  // The chat changes under the open question (another child here): Juniper's recording is kept for her.
  await show({ ...kai, active: true });
  await act(async () => { remove(); await settle(); });
  expect(disk.sessions().map((session) => session.binding.child)).toEqual(["juniper"]);
  expect(recorder.files.size).toBe(1);
  // Back on Juniper's chat, a question asked there now and answered Delete takes that recording.
  await show({ ...juniper, active: true });
  expect(d.state).toMatchObject({ phase: "stopped" });
  const now = d.discardThis();
  await act(async () => { now(); await settle(); });
  expect(disk.sessions()).toEqual([]);
  expect(recorder.files.size).toBe(0);
  // Asked with nothing on screen: nothing to bind, nothing happens.
  await act(async () => { d.discardThis()(); await settle(); });
  expect(d.state.phase).toBe("idle");
});

it("a: words ready in Juniper's chat never land in Kai's, even when Kai's controller comes in the same commit that lets delivery run", async () => {
  // Juniper's chat is busy (it can't take words yet) when her recording turns ready.
  await show({ ...juniper, active: true, canDeliver: false });
  await act(async () => { await d.start(); });
  recorder.talk(8);
  await act(async () => { d.finish(false); await settle(); });
  expect(d.state.phase).toBe("ready");
  expect(deliver).not.toHaveBeenCalled();
  // One commit: the screen is Kai's chat now, and it can take words.
  here = "chat:kai";
  await show({ ...kai, active: true, canDeliver: true });
  expect(deliver).not.toHaveBeenCalled();
  // Juniper's words wait for Juniper, and go into her box when she's back.
  expect(disk.sessions().map((session) => session.binding.child)).toEqual(["juniper"]);
  here = "chat:juniper";
  await show({ ...juniper, active: true, canDeliver: true });
  expect(deliver).toHaveBeenCalledOnce();
  expect(deliver.mock.calls[0][0]).toMatch(/^words of part-/);
});
