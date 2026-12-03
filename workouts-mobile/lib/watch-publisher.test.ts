import { expect, it, vi } from "vitest";
import { createWatchPublisher, waitForWatchSave } from "./watch-publisher";
import { drafts } from "./drafts";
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
  const publisher = createWatchPublisher("owner", 1, drafts({
    async getItem(key) { return disk.get(key) ?? null; },
    async setItem(key, value) { disk.set(key, value); },
    async removeItem(key) { disk.delete(key); },
  }));
  let sequence = 20, highWater = 20, epoch = 1, latest = "", transport = true;
  const setPlans = vi.fn<WatchBridge["setPlans"]>(async (json, owner, generation, leaseEpoch, seq) => {
    expect(owner).toBe("owner");
    expect(generation).toBe(1);
    if (leaseEpoch !== epoch || seq <= highWater) return { cached: false, transportAccepted: false };
    latest = json;
    highWater = seq;
    return { cached: true, transportAccepted: transport };
  });
  const bridge = { setPlans, reservePlans: async () => ({ epoch, sequence: ++sequence }) };
  const options = {
    bridge, current: () => true,
    read: () => ({ account: "owner:1", units: "metric", today: "2026-11-17", programs: [], library, leadIn: 3 }),
  };
  return { publisher, options, setPlans, disk, latest: () => JSON.parse(latest), setLibrary: (rows: Workout[]) => { library = rows; },
    clear: () => { epoch++; latest = '{"v":1,"plans":[]}'; },
    transport: (value: boolean) => { transport = value; } };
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
  await Promise.all([workout, second].map(saved => f.publisher.publish({ ...f.options, accepted: { workout: saved, finish } })));
  const latest = f.latest();
  expect(new TextEncoder().encode(JSON.stringify(latest)).length).toBeLessThan(16 * 1024);
  expect(latest).toMatchObject({ v: 1, plans: [
    expect.objectContaining({ source: { workout_id: "second", workout_revision: 1 }, date: "2026-12-12", activity_type: 11 }),
    expect.objectContaining({ source: { workout_id: "saved", workout_revision: 1 }, date: workout.programming?.date, activity_type: 11 }),
    ...latest.plans.slice(2),
  ] });
  expect(latest.plans.length).toBeLessThan(22);
});

it("keeps a retry after transport fails and advertises a newer authoritative revision", async () => {
  const f = setup();
  const finish = vi.fn(async () => {});
  f.transport(false);
  await expect(f.publisher.publish({ ...f.options, accepted: { workout, finish } })).resolves.toBe("cached");
  expect(finish).not.toHaveBeenCalled();
  f.publisher.observeLibrary([{ ...workout, revision: 2, title: "Edited" }]);
  f.transport(true);
  await expect(f.publisher.publish(f.options)).resolves.toBe("queued");
  expect(f.latest().plans[0]).toMatchObject({ title: "Edited", source: { workout_revision: 2 } });
  expect(finish).toHaveBeenCalledOnce();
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
