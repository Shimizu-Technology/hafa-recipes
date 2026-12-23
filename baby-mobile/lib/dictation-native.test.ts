import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => {
  type Listener = (event: never) => void;
  const listeners = new Map<string, Set<Listener>>(), cancelled: string[] = [];
  let finish: ((reply: unknown) => void) | null = null, fail: ((error: unknown) => void) | null = null;
  const module = {
    permission: () => "granted", requestPermission: async () => true, state: () => "idle",
    start: async () => undefined, resume: async () => undefined, pause: async () => [], stop: async () => [{ name: "part-1.m4a" }],
    discard: async () => undefined, remove: async () => undefined, sweep: async () => undefined, wipe: async () => undefined,
    upload: (..._args: unknown[]) => new Promise((resolve, reject) => { finish = resolve; fail = reject; }),
    cancelUpload: (id: string) => { cancelled.push(id); fail?.(Object.assign(new Error("cancelled"), { code: "cancelled" })); },
    addListener(event: string, listener: Listener) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener); listeners.set(event, set);
      return { remove: () => { set.delete(listener); } };
    },
  };
  return {
    module, listeners, cancelled, present: { on: true }, uuids: { n: 0 },
    emit: (event: string, body: unknown) => { for (const listener of listeners.get(event) ?? []) (listener as (body: unknown) => void)(body); },
    finish: (reply: unknown) => finish?.(reply), fail: (error: unknown) => fail?.(error),
    upload: vi.spyOn(module, "upload"),
  };
});
vi.mock("react-native", () => ({ AccessibilityInfo: { announceForAccessibility: vi.fn(), addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-haptics", () => ({}));
vi.mock("expo-crypto", () => ({ randomUUID: () => `uuid-${++native.uuids.n}` }));
vi.mock("./dictation-fs", () => ({ indexFs: () => null }));
vi.mock("../modules/hafa-baby-dictation/src", () => ({
  get dictationModule() { return native.present.on ? native.module : null; },
  dictationErrorCode: (error: { code?: string } | null) => error?.code ?? null,
}));
import { nativePorts, nativeRecorder, nativeSender } from "./dictation-native";
import { failureOf } from "./dictation";
import type { DictationModule } from "../modules/hafa-baby-dictation/src";

const module = native.module as unknown as DictationModule;
const form = { headers: { Authorization: "Bearer token" }, parameters: { request_id: "r-1" } };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
beforeEach(() => { native.upload.mockClear(); native.cancelled.length = 0; native.present.on = true; });

describe("the recorder port", () => {
  it("hands the module's events on in the controller's shape, and stops listening when asked", () => {
    const events = { rolled: vi.fn(), level: vi.fn(), stopped: vi.fn(), lost: vi.fn() }, unlisten = nativeRecorder(module).listen(events);
    const part = { name: "part-1.m4a", uri: "file:///p", sequence: 1, seconds: 180, continues: false };
    native.emit("rolled", { part });
    native.emit("level", { db: -30, seconds: 12 });
    native.emit("lost", { seconds: 40 });
    native.emit("stopped", { reason: "interrupted", parts: [part] });
    expect(events.lost).toHaveBeenCalledWith(40);
    expect(events.rolled).toHaveBeenCalledWith(part);
    expect(events.level).toHaveBeenCalledWith(-30, 12);
    expect(events.stopped).toHaveBeenCalledWith("interrupted", [part]);
    unlisten();
    native.emit("level", { db: -30, seconds: 13 });
    expect(events.level).toHaveBeenCalledOnce();
    expect([...native.listeners.values()].every((set) => set.size === 0)).toBe(true);
  });
  it("passes every call through, with the parts the module answers", async () => {
    expect(await nativeRecorder(module).stop()).toEqual([{ name: "part-1.m4a" }]);
  });
});

describe("one part's upload", () => {
  it("sends the part by name with its fields, token and timeout, and reports only its own progress", async () => {
    const progress = vi.fn(), send = nativeSender(module);
    const sending = send("https://api.example/api/v1/baby/dictation", "part-1.m4a", form, progress, new AbortController().signal, 180000);
    const [id, url, name, fields, headers, timeout] = native.upload.mock.calls[0];
    expect([url, name, fields, headers, timeout]).toEqual(["https://api.example/api/v1/baby/dictation", "part-1.m4a", { request_id: "r-1" }, { Authorization: "Bearer token" }, 180000]);
    native.emit("progress", { id: "someone-else", sent: 9, total: 10 });
    native.emit("progress", { id, sent: 5, total: 10 });
    expect(progress.mock.calls).toEqual([[5, 10]]);
    native.finish({ status: 200, body: "{\"text\":\"hi\"}", headers: {} });
    expect(await sending).toMatchObject({ status: 200 });
    expect(native.listeners.get("progress")?.size).toBe(0);
  });
  it("never starts once cancelled, and a cancel on its way really cancels the module's request", async () => {
    const send = nativeSender(module), early = new AbortController();
    early.abort();
    await expect(send("u", "part-1.m4a", form, vi.fn(), early.signal, 1000)).rejects.toThrow();
    expect(native.upload).not.toHaveBeenCalled();
    const later = new AbortController(), sending = send("u", "part-1.m4a", form, vi.fn(), later.signal, 1000);
    await tick();
    later.abort();
    await expect(sending).rejects.toMatchObject({ code: "cancelled" });
    expect(native.cancelled).toEqual([native.upload.mock.calls[0][0]]);
  });
  it("reads the module's timeout as a timeout, which the API layer reports as one", async () => {
    const sending = nativeSender(module)("u", "part-1.m4a", form, vi.fn(), new AbortController().signal, 1000);
    native.fail(Object.assign(new Error("timeout"), { code: "timeout" }));
    await expect(sending).rejects.toMatchObject({ name: "TimeoutError" });
  });
  it("a part gone from the phone is a missing part, left out with the rest still used, not a network error", async () => {
    const sending = nativeSender(module)("u", "part-1.m4a", form, vi.fn(), new AbortController().signal, 1000);
    native.fail(Object.assign(new Error("unreadable"), { code: "unreadable" }));
    const failure = await sending.catch((error: unknown) => error);
    expect(failure).toMatchObject({ status: 422, code: "dictation_unreadable" });
    expect(failureOf(failure)).toBe("unreadable");
  });
  it("an address the module won't send to is its own failure, never a network error to retry", async () => {
    const sending = nativeSender(module)("u", "part-1.m4a", form, vi.fn(), new AbortController().signal, 1000);
    native.fail(Object.assign(new Error("refused"), { code: "refused" }));
    const failure = await sending.catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "dictation_refused" });
    expect(failureOf(failure)).toBe("refused");
  });
  it("gives each upload its own id, so cancelling one leaves another alone", async () => {
    const send = nativeSender(module);
    void send("u", "a", form, vi.fn(), new AbortController().signal, 1000).catch(() => undefined);
    void send("u", "b", form, vi.fn(), new AbortController().signal, 1000).catch(() => undefined);
    const [first, second] = native.upload.mock.calls.map((call) => call[0]);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^upload-uuid-\d+$/);
  });
  it("never counts ids from a fresh start: a Fast Refresh re-runs this file, not the module, and its ids never come back", async () => {
    const before = native.upload.mock.calls.length;
    void nativeSender(module)("u", "a", form, vi.fn(), new AbortController().signal, 1000).catch(() => undefined);
    vi.resetModules();
    const again = await import("./dictation-native");
    void again.nativeSender(module)("u", "a", form, vi.fn(), new AbortController().signal, 1000).catch(() => undefined);
    const [old, fresh] = native.upload.mock.calls.slice(before).map((call) => call[0]);
    expect(fresh).not.toBe(old);
  });
});

describe("the ports", () => {
  it("exist only where the module does: anywhere else there's no mic", () => {
    const given = { transcribe: vi.fn(), online: () => true, current: () => true, consented: () => true };
    expect(nativePorts(given)).not.toBeNull();
    native.present.on = false;
    expect(nativePorts(given)).toBeNull();
  });
});
