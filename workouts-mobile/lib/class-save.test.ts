import { describe, expect, it, vi } from "vitest";
import { createWorkoutsApi } from "./api";
import { recoverClassSaves, retireClassSave, saveClass } from "./class-save";
import { drafts } from "./drafts";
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
      expect(JSON.parse([...disk.values()][0])).toEqual({ owner: "owner", generation: 1, id: "import", body });
      controller.abort();
      return () => {};
    });
    await expect(saveClass(scope, "import", body, background)).rejects.toThrow("interrupted");
    await recoverClassSaves({ ...scope, owner: "other" });
    await recoverClassSaves({ ...scope, generation: 2 });
    expect(scope.accept).not.toHaveBeenCalled();
    const handoff = vi.fn();
    await recoverClassSaves(scope, handoff);
    expect(scope.accept.mock.calls[0]).toEqual(["import", body, 1, expect.any(AbortSignal), scope.foreground]);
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
    expect(transport.mock.calls.map(([, options]) => options.body)).toEqual([body, body, body]);
    expect(disk.size).toBe(0);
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
