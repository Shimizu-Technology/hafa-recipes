import { describe, expect, it, vi } from "vitest";
import { createWorkoutsApi } from "./api";
import { dismissClassSave, recoverClassSaves, retireClassSave, saveClass } from "./class-save";
import { waitForWatchSave } from "./watch-publisher";
import { draftKey, drafts } from "./drafts";
import { nov17Class } from "./fixtures/nov17-class";

const body = '{ "acknowledge_warnings": true, "workout": {} }';
const workout = { ...nov17Class, id: "saved", revision: 1, generation: 1 };

function setup() {
  const disk = new Map<string, string>();
  const storage = {
    async getItem(key: string) { return disk.get(key) ?? null; },
    async setItem(key: string, value: string) { disk.set(key, value); },
    async removeItem(key: string) { disk.delete(key); },
    async getAllKeys() { return [...disk.keys()]; },
  };
  return { disk, scope: {
    owner: "owner", generation: 1, storage, drafts: drafts(storage),
    current: () => true, foreground: () => true, accept: vi.fn(async () => workout),
  } };
}

describe("class Save journal", () => {
  it("recovers an interruption after journaling and before network, under the original owner and generation", async () => {
    const { disk, scope } = setup();
    const background = vi.fn(async (controller: AbortController) => {
      expect(JSON.parse([...disk.values()][0])).toEqual({ owner: "owner", generation: 1, id: "import", body, notDispatched: true });
      controller.abort();
      return () => {};
    });
    await expect(saveClass(scope, "import", body, background)).rejects.toThrow("interrupted");
    await recoverClassSaves({ ...scope, owner: "other" });
    await recoverClassSaves({ ...scope, generation: 2 });
    expect(scope.accept).not.toHaveBeenCalled();
    const handoff = vi.fn();
    await recoverClassSaves(scope, handoff);
    expect(scope.accept.mock.calls[0]).toEqual(["import", body, 1, expect.any(AbortSignal), scope.foreground, expect.any(Function)]);
    expect(handoff).toHaveBeenCalledWith(expect.objectContaining({ accepted: workout }), expect.any(AbortSignal));
    expect(disk.size).toBe(1);
  });

  it("replays exact bytes after a lost committed response and retains the returned revision through handoff", async () => {
    const { disk, scope } = setup();
    const transport = vi.fn().mockRejectedValueOnce(Error("lost response")).mockImplementation(async () =>
      new Response(JSON.stringify({ id: "saved", revision: 2, generation: 1, content: { ...workout, title: "Edited" } })));
    const api = createWorkoutsApi("https://example.test", async () => "test", transport);
    const session = { ...scope, accept: api.acceptImportBody };
    await expect(saveClass(session, "import", body)).rejects.toThrow();
    await recoverClassSaves(session, async () => { throw Error("interrupted before durable handoff"); });
    expect(JSON.parse([...disk.values()][0]).accepted).toMatchObject({ id: "saved", revision: 2, title: "Edited" });
    await recoverClassSaves(session, async entry => { await retireClassSave(session, entry); });
    expect(transport.mock.calls.map(([, options]) => options.body)).toEqual([body, body]);
    expect(disk.size).toBe(0);
  });

  it("can replace a request when expiry interrupts token acquisition before transport", async () => {
    const { disk, scope } = setup();
    let tokenStarted!: () => void;
    const started = new Promise<void>(resolve => { tokenStarted = resolve; });
    const token = vi.fn<() => Promise<string>>()
      .mockImplementationOnce(() => { tokenStarted(); return new Promise(() => {}); })
      .mockResolvedValue("test");
    const transport = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({ id: "saved", revision: 1, generation: 1, content: workout })));
    const session = { ...scope, accept: createWorkoutsApi("https://example.test", token, transport).acceptImportBody };
    let expire!: () => void;
    const saving = saveClass(session, "import", body, async controller => {
      expire = () => controller.abort();
      return () => {};
    });
    await started;
    expire();
    await expect(saving).rejects.toThrow("Could not reach");
    expect(transport).not.toHaveBeenCalled();
    expect(JSON.parse([...disk.values()][0])).toMatchObject({ body, notDispatched: true });

    const edited = '{ "acknowledge_warnings": true, "workout": { "title": "Correction" } }';
    const result = await saveClass(session, "import", edited);
    await result.watch;
    expect(result.body).toBe(edited);
    expect(transport.mock.calls.map(([, options]) => options?.body)).toEqual([edited]);
  });

  it("keeps the exact request when the background assertion expires during acceptance", async () => {
    const { disk, scope } = setup();
    let expire!: () => void;
    const end = vi.fn();
    const handoff = vi.fn();
    scope.accept.mockImplementationOnce(async () => { expire(); return workout; });
    const saving = saveClass(scope, "import", body, async controller => {
      expire = () => controller.abort();
      return end;
    }, handoff);
    await expect(saving).rejects.toThrow("interrupted");
    expect(end).toHaveBeenCalledOnce();
    expect(handoff).not.toHaveBeenCalled();
    expect(JSON.parse([...disk.values()][0])).toMatchObject({ body });
  });

  it("reports pending when the background assertion expires while persisting acceptance", async () => {
    const { disk, scope } = setup();
    let expire!: () => void;
    const end = vi.fn();
    const handoff = vi.fn();
    const persist = scope.storage.setItem;
    vi.spyOn(scope.storage, "setItem")
      .mockImplementationOnce(persist)
      .mockImplementationOnce(async (key, value) => {
        expire();
        await persist(key, value);
      });
    const result = await saveClass(scope, "import", body, async controller => {
      expire = () => controller.abort();
      return end;
    }, handoff);
    expect(result.workout).toEqual(workout);
    await expect(result.watch).resolves.toBe("pending");
    expect(end).toHaveBeenCalledOnce();
    expect(handoff).not.toHaveBeenCalled();
    expect(JSON.parse([...disk.values()][0])).toMatchObject({ body, accepted: workout });
  });

  it("hands off a persisted acceptance offline without requesting a Clerk token or replaying", async () => {
    const { disk, scope } = setup();
    const first = await saveClass(scope, "import", body);
    await first.watch;
    const accept = vi.fn(async () => { throw Error("Offline"); });
    const handoff = vi.fn(async (entry: Parameters<typeof retireClassSave>[1]) => {
      await retireClassSave(scope, entry);
      return undefined;
    });
    await recoverClassSaves({ ...scope, accept }, handoff);
    expect(accept).not.toHaveBeenCalled();
    expect(handoff).toHaveBeenCalledWith(expect.objectContaining({ accepted: workout }), expect.any(AbortSignal));
    expect(disk.size).toBe(0);
  });

  it.each([404, 409, 410])("retains the frozen request and stops auto-replaying HTTP %s", async status => {
    const { disk, scope } = setup();
    scope.accept.mockRejectedValueOnce(Object.assign(Error("Terminal"), { status }));
    await expect(saveClass(scope, "import", body)).rejects.toThrow("Terminal");
    await recoverClassSaves(scope);
    expect(scope.accept).toHaveBeenCalledOnce();
    expect(JSON.parse([...disk.values()][0])).toMatchObject({ body, rejected: true, reason: `http-${status}` });
  });

  it.each([true, false])("stops replay after explicit import dismissal or cancel (%s)", async dismiss => {
    const { disk, scope } = setup();
    scope.accept.mockRejectedValueOnce(Error("Offline"));
    await expect(saveClass(scope, "import", body)).rejects.toThrow("Offline");
    await dismissClassSave(scope, "import", dismiss);
    await recoverClassSaves(scope);
    expect(scope.accept).toHaveBeenCalledOnce();
    expect(JSON.parse([...disk.values()][0])).toMatchObject({ body, rejected: true, reason: dismiss ? "dismissed" : "cancelled" });
  });

  it("shares covered acceptance and watch status when recovery and Save race past the UI wait", async () => {
    vi.useFakeTimers();
    try {
      const { disk, scope } = setup();
      disk.set(draftKey(scope.owner, "class-save:1:import"), JSON.stringify({ owner: scope.owner, generation: 1, id: "import", body }));
      let accept!: () => void, publishing!: (value: "queued") => void, started!: () => void;
      const entered = new Promise<void>(resolve => { started = resolve; });
      scope.accept.mockImplementationOnce(async () => {
        started();
        await new Promise<void>(resolve => { accept = resolve; });
        return workout;
      });
      const end = vi.fn();
      const background = vi.fn(async () => end);
      const handoff = vi.fn(() => new Promise<"queued">(resolve => { publishing = resolve; }));
      const recovering = recoverClassSaves(scope, handoff, background);
      await entered;
      const tapped = saveClass(scope, "import", body, background, handoff);
      expect(background).toHaveBeenCalledOnce();
      accept();
      const { watch } = await tapped;
      const uiWait = waitForWatchSave(watch);
      await vi.advanceTimersByTimeAsync(2000);
      await expect(uiWait).resolves.toBe("pending");
      expect(end).not.toHaveBeenCalled();
      publishing("queued");
      await expect(watch).resolves.toBe("queued");
      await recovering;
      expect(scope.accept).toHaveBeenCalledOnce();
      expect(handoff).toHaveBeenCalledOnce();
      expect(end).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it("keeps Clerk foreground-only even if the app locks after the journal write", async () => {
    const { scope } = setup();
    const token = vi.fn(async () => "test");
    const transport = vi.fn();
    const api = createWorkoutsApi("https://example.test", token, transport);
    let active = true;
    await expect(saveClass({ ...scope, foreground: () => active, accept: api.acceptImportBody }, "import", body, async () => {
      active = false;
      return () => {};
    })).rejects.toThrow("Open Håfa Workouts");
    expect(token).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });
});
