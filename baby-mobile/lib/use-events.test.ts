import { ApiError } from "./api";
import { expect, it, vi } from "vitest";
import { applyChanges } from "./changes";
import { emptyState, type DeviceState, optimisticRecord, type BabyRecord, type RecordPage } from "./models";

vi.mock("expo-router", () => ({ useFocusEffect: () => undefined }));
vi.mock("./context", () => ({ useBaby: () => null }));
vi.mock("./use-care-summary", () => ({ useDeleted: () => new Set() }));
import { allPages, keepEvents } from "./use-events";

const row = (n: number): BabyRecord => ({ ...optimisticRecord({ id: `e${n}`, kind: "event", title: "E", body: "", child_id: null, occurred_at: "2026-01-01T00:00:00Z", data: {} }), revision: 1 });

it("reads every page, however many there are, so an old repeat isn't missed", async () => {
  const all = Array.from({ length: 730 }, (_, n) => row(n)),
    read = vi.fn(async ({ limit, offset = 0 }: { limit: number; offset?: number }): Promise<RecordPage> => ({ items: all.slice(offset, offset + limit), total: all.length, has_more: offset + limit < all.length }));
  const found = await allPages(read);
  expect(found).toHaveLength(730);
  expect(found.at(-1)!.id).toBe("e729");
  expect(read).toHaveBeenCalledTimes(8);
});
it("counts a row once when a new one shifts the next page", async () => {
  const read = vi.fn<(page: { limit: number; offset?: number }) => Promise<RecordPage>>()
    .mockResolvedValueOnce({ items: [row(1), row(2)], total: 3, has_more: true })
    .mockResolvedValueOnce({ items: [row(2), row(3)], total: 3, has_more: false });
  expect((await allPages(read)).map((item) => item.id)).toEqual(["e1", "e2", "e3"]);
});

it.each(["removal", "restore", "access change"])("discards a calendar snapshot across a Birth record %s", async (change) => {
  const birth = { ...row(1), space_id: "family", generation: 1, data: { birth_record: true } };
  const newer = { ...birth, revision: 3 };
  let state: DeviceState = { ...emptyState(), bootstrap: {
    generation: 1, ai_available: false, children: [], profile: { display_name: "", timezone: "UTC", ai_consent: false },
    spaces: [{ id: "family", kind: "family", role: "parent", generation: 1, access_version: 1 }],
  } };
  let release!: (page: RecordPage) => void;
  const held = new Promise<RecordPage>(resolve => { release = resolve; });
  const records = vi.fn().mockReturnValueOnce(held).mockResolvedValue({
    items: change === "restore" ? [newer] : [], total: change === "restore" ? 1 : 0, has_more: false,
  });
  const account = {
    state, latest: () => state, current: () => true,
    api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const read = keepEvents(account);
  state = applyChanges(state, {
    spaces: [{ id: "family", generation: 1, access_version: change === "access change" ? 2 : 1,
      cursor: 2, reset: false, has_more: false, items: change === "access change" ? [] : change === "removal"
        ? [{ id: birth.id, seq: 2, removed: true }] : [{ ...newer, seq: 2, entity: "record" }] }],
    cursor: { family: 2 }, has_more: false, removed_space_ids: [],
  }, () => "id").state;
  release({ items: change === "restore" ? [] : [birth], total: 1, has_more: false });
  await read;
  expect(state.records).toEqual(change === "restore" ? [newer] : []);
  expect(records).toHaveBeenCalledTimes(2);
});

it("reports an incomplete lookup when both calendar snapshots are superseded", async () => {
  let state = emptyState();
  const records = vi.fn(async () => {
    state = { ...state, laborArrivalVersion: (state.laborArrivalVersion ?? 0) + 1 };
    return { items: [{ ...row(1), data: { birth_record: true } }], total: 1, has_more: false };
  });
  const account = {
    latest: () => state, current: () => true,
    api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  expect(await keepEvents(account)).toBe(false);
  expect(records).toHaveBeenCalledTimes(2);
  expect(state.records).toEqual([]);
});

it.each(["request", "commit", "twice", "storage", "offline", "partial", "server"])("distinguishes a calendar interruption from a first offline read (%s)", async (failure) => {
  let state = emptyState(), epoch = 1;
  const birth = { ...row(1), data: { birth_record: true } };
  const records = vi.fn(async ({ offset }: { offset?: number }) => {
    if (failure === "partial" && !offset) return { items: [birth], total: 101, has_more: true };
    if (failure === "partial") throw new ApiError("offline", 0);
    if (failure === "offline") throw new ApiError("offline", 0);
    if (failure === "server") throw new ApiError("unavailable", 503);
    if (epoch === 1 || failure === "twice") {
      epoch++;
      if (failure === "request") throw new ApiError("changed", 410, true);
    }
    return { items: [birth], total: 1, has_more: false };
  });
  const account = {
    latest: () => state, current: () => true,
    api: { records, lease: () => epoch, assertLease(lease: number) {
      if (lease !== epoch) throw new ApiError("changed", 410, true);
    } },
    commit: async (change: (s: DeviceState) => DeviceState) => {
      if (failure === "storage") throw Error("storage unavailable");
      state = change(state);
    },
  } as unknown as Parameters<typeof keepEvents>[0];
  const recovered = failure === "request" || failure === "commit";
  expect(await keepEvents(account)).toBe(failure === "offline" ? "offline" : recovered);
  expect(records).toHaveBeenCalledTimes(recovered || failure === "twice" || failure === "partial" ? 2 : 1);
  if (failure === "partial") {
    records.mockRejectedValueOnce(new ApiError("offline", 0));
    expect(await keepEvents(account)).toBe(false);
  }
  expect(state.records).toEqual(recovered ? [birth] : []);
});

it("keeps the completed calendar read across an unrelated diaper deletion", async () => {
  const diaper: BabyRecord = { ...row(2), kind: "diaper", space_id: "family" };
  const birth = { ...row(1), space_id: "family", generation: 1, data: { birth_record: true } };
  let state: DeviceState = { ...emptyState(), records: [diaper] };
  const records = vi.fn().mockImplementationOnce(async () => {
    state = applyChanges(state, {
      spaces: [{ id: "family", generation: 1, access_version: 1, cursor: 2, reset: false, has_more: false,
        items: [{ id: diaper.id, seq: 2, removed: true }] }],
      cursor: { family: 2 }, has_more: false, removed_space_ids: [],
    }, () => "id").state;
    return { items: [birth], total: 1, has_more: false };
  }).mockRejectedValue(new ApiError("offline", 0));
  const account = {
    latest: () => state, current: () => true,
    api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  expect(await keepEvents(account)).toBe(true);
  expect(records).toHaveBeenCalledTimes(1);
  expect(state.records).toEqual([birth]);
});
