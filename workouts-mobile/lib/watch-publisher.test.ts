import { expect, it, vi } from "vitest";
import { createWatchPublisher, waitForWatchSave } from "./watch-publisher";
import { recoverClassSaves, retireClassSave, saveClass, type ClassSaveScope } from "./class-save";
import { draftKey, drafts } from "./drafts";
import type { WatchBridge } from "./watch-native";
import type { Workout } from "./models";
import { nov17Class } from "./fixtures/nov17-class";

const workout = { ...nov17Class, id: "saved", generation: 1, revision: 1 };
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(finish => { resolve = finish; });
  return { promise, resolve };
}

function setup(library: Workout[] = []) {
  const disk = new Map<string, string>();
  const storage = {
    async getItem(key: string) { return disk.get(key) ?? null; },
    async setItem(key: string, value: string) { disk.set(key, value); },
    async removeItem(key: string) { disk.delete(key); },
    async getAllKeys() { return [...disk.keys()]; },
  };
  const store = drafts(storage);
  const publisher = createWatchPublisher("owner", 1, store);
  const scope: ClassSaveScope = { owner: "owner", generation: 1, drafts: store, storage,
    current: () => true, foreground: () => true, accept: vi.fn(async () => workout) };
  let sequence = 20, highWater = 20, epoch = 1, latest = "", paired = true, installed = true;
  const setPlans = vi.fn<WatchBridge["setPlans"]>(async (json, owner, generation, leaseEpoch, seq) => {
    expect(owner).toBe("owner");
    expect(generation).toBe(1);
    if (leaseEpoch !== epoch || seq <= highWater) return { cached: false, transportAccepted: false };
    latest = json;
    highWater = seq;
    return { cached: true, transportAccepted: paired && installed };
  });
  const bridge = { setPlans, reservePlans: async () => ({ epoch, sequence: ++sequence }) };
  const options = {
    bridge, current: () => true,
    read: () => ({ account: "owner:1", units: "metric", today: "2026-11-17", programs: [], library, leadIn: 3 }),
  };
  return { scope, publisher, options, setPlans, disk, latest: () => JSON.parse(latest), setLibrary: (rows: Workout[]) => { library = rows; },
    clear: () => { epoch++; latest = '{"v":1,"plans":[]}'; },
    watchState: (isPaired: boolean, isInstalled: boolean) => { paired = isPaired; installed = isInstalled; } };
}

it("holds a delayed refresh to its original sequence after the Save overlay retires", async () => {
  const original = { ...workout, title: "Original" }, saved = { ...workout, revision: 2 };
  const f = setup([original]);
  const arrived = deferred(), release = deferred();
  const native = f.setPlans.getMockImplementation()!;
  f.setPlans.mockImplementationOnce(async (...args) => { arrived.resolve(); await release.promise; return native(...args); });
  const delayed = f.publisher.publish(f.options);
  await arrived.promise;
  f.publisher.observeLibrary([saved]);
  const finish = vi.fn(async () => {});
  await expect(f.publisher.publish({ ...f.options, accepted: { workout: saved, finish }, upsert: w => f.setLibrary([w]) })).resolves.toBe("queued");
  expect(finish).toHaveBeenCalledOnce();
  release.resolve();
  await expect(delayed).resolves.toBe("pending");
  expect(f.setPlans.mock.calls.map(call => call[4])).toEqual([21, 22]);
  expect(f.latest().plans[0].source.workout_revision).toBe(2);
  const pinned = JSON.parse([...f.disk.values()][0]);
  expect(Object.values(pinned)).toEqual(expect.arrayContaining([
    expect.objectContaining({ revision: 1, title: "Original" }),
    expect.objectContaining({ revision: 2, title: saved.title }),
  ]));
});

it("prioritizes simultaneous Saves over a full context and preserves class date and activity", async () => {
  const f = setup(Array.from({ length: 20 }, (_, index) => ({ ...workout, id: `old-${index}` })));
  const second = { ...workout, id: "second", programming: { ...workout.programming!, date: "2026-12-12" } };
  const finish = vi.fn(async () => {});
  const arrived = deferred(), release = deferred();
  const native = f.setPlans.getMockImplementation()!;
  f.setPlans.mockImplementationOnce(async (...args) => { arrived.resolve(); await release.promise; return native(...args); });
  const newerCommitted = deferred(), acknowledge = deferred();
  f.setPlans.mockImplementationOnce(async (...args) => {
    const result = await native(...args);
    newerCommitted.resolve();
    await acknowledge.promise;
    return result;
  });
  const firstSave = f.publisher.publish({ ...f.options, accepted: { workout, finish } });
  await arrived.promise;
  const secondSave = f.publisher.publish({ ...f.options, accepted: { workout: second, finish } });
  await newerCommitted.promise;
  release.resolve();
  acknowledge.resolve();
  await expect(Promise.all([firstSave, secondSave])).resolves.toEqual(["queued", "queued"]);
  const latest = f.latest();
  expect(new TextEncoder().encode(JSON.stringify(latest)).length).toBeLessThan(16 * 1024);
  expect(latest).toMatchObject({ v: 1, plans: [
    expect.objectContaining({ source: { workout_id: "second", workout_revision: 1 }, date: "2026-12-12", activity_type: 11 }),
    expect.objectContaining({ source: { workout_id: "saved", workout_revision: 1 }, date: workout.programming?.date, activity_type: 11 }),
    ...latest.plans.slice(2),
  ] });
  expect(latest.plans.length).toBeLessThan(22);
});

it("keeps a saved class ahead of lower-priority plans after the library takes over", async () => {
  const f = setup();
  const saved = { ...workout, programming: { ...workout.programming!, date: "2026-11-18" } };
  const finish = vi.fn(async () => {});
  await expect(f.publisher.publish({ ...f.options, accepted: { workout: saved, finish } })).resolves.toBe("queued");
  const fillers = Array.from({ length: 20 }, (_, index) => ({ ...workout, id: `other-${index}` }));
  const library = [...fillers, saved];
  f.publisher.observeLibrary(library);
  f.setLibrary(library);
  // Keep the control context identical except for the publisher's Save history.
  const control = setup(library);
  await control.publisher.publish(control.options);
  const ids = (latest: ReturnType<typeof f.latest>) => latest.plans.map((plan: { source: { workout_id: string } }) => plan.source.workout_id);
  const unpinned = ids(control.latest());
  expect(unpinned).not.toContain(saved.id);

  await f.publisher.publish(f.options);
  const pinned = ids(f.latest());
  expect(pinned[0]).toBe(saved.id);
  expect(pinned.slice(1)).toEqual(unpinned.slice(0, -1));
  expect(new TextEncoder().encode(JSON.stringify(f.latest())).length).toBeLessThan(16 * 1024);
  expect(finish).toHaveBeenCalledOnce();

  await f.publisher.publish({ ...f.options, read: () => ({ ...f.options.read(), today: "2026-11-19" }) });
  expect(ids(f.latest())).not.toContain(saved.id);
});

it("follows a third publication when the second supersedes a Save but also loses its lease", async () => {
  const f = setup();
  const firstArrived = deferred(), rejectFirst = deferred();
  const secondArrived = deferred(), releaseSecond = deferred();
  const thirdCommitted = deferred(), acknowledgeThird = deferred();
  const native = f.setPlans.getMockImplementation()!;
  f.setPlans
    .mockImplementationOnce(async () => {
      firstArrived.resolve();
      await rejectFirst.promise;
      return { cached: false, transportAccepted: false };
    })
    .mockImplementationOnce(async (...args) => {
      secondArrived.resolve();
      await releaseSecond.promise;
      return native(...args);
    })
    .mockImplementationOnce(async (...args) => {
      const result = await native(...args);
      thirdCommitted.resolve();
      await acknowledgeThird.promise;
      return result;
    });
  const finish = vi.fn(async () => {});
  const first = f.publisher.publish({ ...f.options, accepted: { workout, finish } });
  await firstArrived.promise;
  const second = f.publisher.publish(f.options);
  await secondArrived.promise;
  rejectFirst.resolve();
  // Let the Save start waiting on the second attempt before starting the third.
  await new Promise<void>(resolve => setImmediate(resolve));
  const third = f.publisher.publish(f.options);
  await thirdCommitted.promise;
  releaseSecond.resolve();
  await expect(second).resolves.toBe("pending");
  await new Promise<void>(resolve => setImmediate(resolve));
  acknowledgeThird.resolve();
  await expect(third).resolves.toBe("queued");
  await expect(first).resolves.toBe("queued");
  expect(finish).toHaveBeenCalledOnce();
});

it.each(["unpaired", "app missing", "no bridge"])("retires the journal and overlay with the watch %s", async mode => {
  const f = setup();
  const key = draftKey("owner", "class-save:1:import");
  f.watchState(mode !== "unpaired", mode !== "app missing");
  const target = mode === "no bridge" ? null : f.options.bridge;
  const handoff = vi.fn((entry: Parameters<typeof retireClassSave>[1]) => f.publisher.publish({
    ...f.options, bridge: target, accepted: { workout: entry.accepted!, finish: reason => retireClassSave(f.scope, entry, reason) },
  }));
  const { watch } = await saveClass(f.scope, "import", "{}", undefined, handoff);
  await expect(watch).resolves.toBe(target ? "cached" : undefined);
  expect(f.disk.has(key)).toBe(false);
  await recoverClassSaves(f.scope, handoff);
  expect(f.scope.accept).toHaveBeenCalledOnce();
  expect(handoff).toHaveBeenCalledOnce();

  if (target) expect(f.latest().plans[0].source.workout_id).toBe(workout.id);
  else {
    await f.publisher.publish(f.options);
    expect(f.latest().plans).toEqual([]);
  }
  f.publisher.observeLibrary([workout]);
  f.publisher.observeLibrary([]);
  await f.publisher.publish(f.options);
  expect(f.latest().plans).toEqual([]);
});

it("retires an oversized journal with a reason and leaves no overlay to retry", async () => {
  const f = setup();
  const oversized = { ...workout, title: "é".repeat(9000) };
  const scope = { ...f.scope, accept: vi.fn(async () => oversized) };
  const handoff = vi.fn((entry: Parameters<typeof retireClassSave>[1]) => f.publisher.publish({
    ...f.options, accepted: { workout: oversized, finish: reason => retireClassSave(scope, entry, reason) },
  }));
  const { watch } = await saveClass(scope, "import", "{}", undefined, handoff);
  await expect(watch).resolves.toBe("too_large");
  await recoverClassSaves(scope, handoff);
  expect(handoff).toHaveBeenCalledOnce();
  expect(scope.accept).toHaveBeenCalledOnce();
  const saved = JSON.parse(f.disk.get(draftKey("owner", "class-save:1:import"))!);
  expect(saved).toMatchObject({ rejected: true, reason: "watch-context-too-large", accepted: oversized });
  await f.publisher.publish(f.options);
  expect(f.latest().plans).toEqual([]);
});

it("uses a newer authoritative revision when publishing a persisted acceptance", async () => {
  const f = setup();
  f.publisher.observeLibrary([{ ...workout, revision: 2, title: "Edited" }]);
  await expect(f.publisher.publish({ ...f.options, accepted: { workout, finish: async () => {} } })).resolves.toBe("queued");
  expect(f.latest().plans[0]).toMatchObject({ title: "Edited", source: { workout_revision: 2 } });
});

it("keeps a queued old-epoch publication from restoring a signed-out context", async () => {
  const f = setup();
  const arrived = deferred(), release = deferred();
  const native = f.setPlans.getMockImplementation()!;
  f.setPlans.mockImplementationOnce(async (...args) => { arrived.resolve(); await release.promise; return native(...args); });
  const finish = vi.fn(async () => {});
  const saving = f.publisher.publish({ ...f.options, accepted: { workout, finish } });
  await arrived.promise;
  f.clear();
  release.resolve();
  await expect(saving).resolves.toBe("pending");
  expect(f.latest().plans).toEqual([]);
  expect(finish).not.toHaveBeenCalled();
});

it("lets the Save continue after two seconds while a native attempt is still pending", async () => {
  vi.useFakeTimers();
  try {
    const wait = waitForWatchSave(new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(2000);
    await expect(wait).resolves.toBe("pending");
  } finally { vi.useRealTimers(); }
});
