import { readRecord } from "./record-read";
import { ApiError } from "./api";
import { expect, it, vi } from "vitest";
import { applyChanges, confirmedBirthRestore } from "./changes";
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

it.each(["newer", "remote", "access changed", "older"])("reconciles a calendar overlapping a paper restore before an offline retry (%s)", async scenario => {
  const restored = { ...row(1), space_id: "family", generation: 1, revision: 3, data: { birth_record: true, attachment_ids: ["paper"] } };
  const response = { ...restored, revision: scenario === "older" ? 2 : 4, data: { birth_record: true, attachment_ids: [] } };
  let state: DeviceState = { ...emptyState(), bootstrap: {
    generation: 1, ai_available: false, children: [], profile: { display_name: "", timezone: "UTC", ai_consent: false },
    spaces: [{ id: "family", kind: "family", role: "parent", generation: 1, access_version: 1 }],
  } };
  const records = vi.fn().mockResolvedValueOnce({ items: [response], total: 1, has_more: false })
    .mockRejectedValue(new ApiError("offline", 0));
  const account = {
    latest: () => state, current: () => true, api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const delayed = keepEvents(account);
  state = scenario === "remote" ? applyChanges(state, {
    spaces: [{ id: "family", generation: 1, access_version: 1, cursor: 3, reset: false, has_more: false,
      items: [{ ...restored, entity: "record", seq: 3 }] }],
    cursor: { family: 3 }, has_more: false, removed_space_ids: [],
  }, () => "id").state : confirmedBirthRestore(state, state, restored);
  if (scenario === "access changed") state = { ...state, changes: { cursor: {}, access: { family: 2 } } };
  await delayed;
  expect(state.records).toEqual([scenario === "newer" || scenario === "remote" ? response : restored]);
  expect(records).toHaveBeenCalledTimes(2);
});

it("reports an incomplete lookup when both calendar snapshots are superseded", async () => {
  let state = emptyState();
  const records = vi.fn(async () => {
    state = { ...state, calendarVersion: (state.calendarVersion ?? 0) + 1 };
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
  expect(await keepEvents(account, "birth")).toBe(failure === "offline" ? "offline" : recovered);
  expect(records).toHaveBeenCalledTimes(recovered || failure === "twice" || failure === "partial" ? 2 : 1);
  if (failure === "partial") {
    records.mockRejectedValueOnce(new ApiError("offline", 0));
    expect(await keepEvents(account, "birth")).toBe(false);
  }
  expect(state.records).toEqual(recovered ? [birth] : []);
});

it.each([true, false])("keeps a calendar read across an unrelated deletion, diaper cached: %s", async (cached) => {
  const diaper: BabyRecord = { ...row(2), kind: "diaper", space_id: "family" };
  const birth = { ...row(1), space_id: "family", generation: 1, data: { birth_record: true } };
  let state: DeviceState = { ...emptyState(), records: cached ? [diaper] : [] };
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

it.each(["created", "deleted", "detail", "late server read"])("ignores an older calendar page after a newer Birth record read (%s)", async (scenario) => {
  const birth = { ...row(1), data: { birth_record: true } };
  const older = scenario === "deleted" || scenario === "late server read" ? [birth] : [], newer = older.length ? [] : [birth];
  let state: DeviceState = { ...emptyState(), records: older };
  let release!: (page: RecordPage) => void;
  const held = new Promise<RecordPage>(resolve => { release = resolve; });
  const records = vi.fn().mockReturnValueOnce(held).mockResolvedValue({ items: newer, total: newer.length, has_more: false });
  const account = {
    latest: () => state, current: () => true,
    api: { records, record: async () => birth, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const delayed = keepEvents(account);
  if (scenario === "detail") await readRecord(account, birth.id);
  else expect(await keepEvents(account)).toBe(true);
  expect(state.records).toEqual(newer);
  if (scenario === "late server read") records.mockResolvedValue({ items: [birth], total: 1, has_more: false });
  release({ items: older, total: older.length, has_more: false });
  await delayed;
  expect(state.records).toEqual(scenario === "late server read" ? [birth] : newer);
});

it("rechecks a delayed Birth record detail after a later complete calendar omitted it", async () => {
  const birth = { ...row(1), data: { birth_record: true } };
  let state = emptyState(), release!: (r: BabyRecord) => void;
  const record = vi.fn().mockReturnValueOnce(new Promise<BabyRecord>(resolve => { release = resolve; }))
    .mockRejectedValueOnce(new ApiError("gone", 404));
  const account = {
    latest: () => state, current: () => true,
    api: { records: async () => ({ items: [], total: 0, has_more: false }), record, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const delayed = readRecord(account, birth.id);
  expect(await keepEvents(account)).toBe(true);
  release(birth);
  await expect(delayed).rejects.toMatchObject({ status: 404 });
  expect(record).toHaveBeenCalledTimes(2);
  expect(state.records).toEqual([]);
});

it("a background calendar failure does not block the first offline Birth record lookup", async () => {
  const records = vi.fn().mockRejectedValueOnce(new ApiError("unavailable", 503)).mockRejectedValue(new ApiError("offline", 0));
  const account = {
    latest: emptyState, current: () => true, api: { records, lease: () => 1 },
  } as unknown as Parameters<typeof keepEvents>[0];
  expect(await keepEvents(account)).toBe(false);
  expect(await keepEvents(account, "birth")).toBe("offline");
});

it("blocks offline paper creation while a previous lookup still has a page outstanding", async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const records = vi.fn().mockResolvedValueOnce({ items: [row(1)], total: 2, has_more: true })
    .mockImplementationOnce(async () => { await held; throw new ApiError("offline", 0); })
    .mockRejectedValue(new ApiError("offline", 0));
  const account = {
    latest: emptyState, current: () => true, api: { records, lease: () => 1 },
  } as unknown as Parameters<typeof keepEvents>[0];
  const original = keepEvents(account, "birth");
  await vi.waitFor(() => expect(records).toHaveBeenCalledTimes(2));
  const reopened = await keepEvents(account, "birth");
  release();
  expect(await original).toBe(false);
  expect(reopened).toBe(false);
});

it("an older background calendar cannot clear an interrupted paper lookup", async () => {
  let release!: (answer: RecordPage) => void, fail!: (error: Error) => void;
  const prior = new Promise<RecordPage>(resolve => { release = resolve; });
  const last = new Promise<RecordPage>((_, reject) => { fail = reject; });
  const records = vi.fn().mockReturnValueOnce(prior)
    .mockResolvedValueOnce({ items: [{ ...row(1), data: { birth_record: true } }], total: 2, has_more: true })
    .mockReturnValueOnce(last).mockRejectedValue(new ApiError("offline", 0));
  let state = emptyState();
  const account = {
    latest: () => state, current: () => true, api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const background = keepEvents(account), papers = keepEvents(account, "birth");
  await vi.waitFor(() => expect(records).toHaveBeenCalledTimes(3));
  release({ items: [], total: 0, has_more: false });
  await background;
  fail(new ApiError("offline", 0));
  expect(await papers).toBe(false);
  expect(await keepEvents(account, "birth")).toBe(false);
});

it("rechecks a later-started empty lookup when an earlier request already committed a new Birth record", async () => {
  const birth = { ...row(1), data: { birth_record: true } };
  let state = emptyState(), finish!: (page: RecordPage) => void, release!: (page: RecordPage) => void;
  const latest = { items: [birth], total: 1, has_more: false };
  const records = vi.fn().mockReturnValueOnce(new Promise<RecordPage>(resolve => { finish = resolve; }))
    .mockReturnValueOnce(new Promise<RecordPage>(resolve => { release = resolve; })).mockResolvedValue(latest);
  const account = {
    latest: () => state, current: () => true, api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const background = keepEvents(account), papers = keepEvents(account, "birth");
  finish(latest);
  await background;
  release({ items: [], total: 0, has_more: false });
  expect(await papers).toBe(true);
  expect(state.records).toEqual([birth]);
  expect(records).toHaveBeenCalledTimes(3);
});

it("keeps a restored sibling out of the calendar without blocking the newborn's papers", async () => {
  const sibling = { ...row(1), space_id: "family", child_id: "older", data: { birth_record: true } };
  let state: DeviceState = { ...emptyState(), removed: ["family:e1"],
    records: [row(2), row(3), { ...row(4), data: { birth_record: true } }],
    outbox: [{ type: "save", id: "queued", generation: 1, record: row(3), files: [] }] };
  const records = vi.fn().mockResolvedValue({ items: [sibling], total: 1, has_more: false });
  const account = {
    latest: () => state, current: () => true, api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  expect(await keepEvents(account, "birth", "older")).toBe(false);
  expect(await keepEvents(account, "birth", "newborn")).toBe(true);
  expect(state.records.map(row => row.id).sort()).toEqual(["e3", "e4"]);
  records.mockRejectedValue(new ApiError("offline", 0));
  expect(await keepEvents(account, "birth", "older")).toBe(false);
});

it("rechecks an empty paper lookup after a partial calendar cached the newborn's record", async () => {
  const sibling = { ...row(1), space_id: "family", child_id: "older", data: { birth_record: true } };
  const newborn = { ...row(2), space_id: "family", child_id: "newborn", data: { birth_record: true } };
  let state: DeviceState = { ...emptyState(), removed: ["family:e1"] };
  let release!: (answer: RecordPage) => void;
  const records = vi.fn().mockReturnValueOnce(new Promise<RecordPage>(resolve => { release = resolve; }))
    .mockResolvedValue({ items: [sibling, newborn], total: 2, has_more: false });
  const account = {
    latest: () => state, current: () => true, api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const papers = keepEvents(account, "birth", "newborn");
  expect(await keepEvents(account)).toBe(false);
  expect(state.records).toEqual([newborn]);
  release({ items: [], total: 0, has_more: false });
  expect(await papers).toBe(true);
  expect(state.records).toEqual([newborn]);
  expect(records).toHaveBeenCalledTimes(3);
});

it("does not retry a newborn lookup after a background read filtered every sibling row", async () => {
  const sibling = { ...row(1), space_id: "family", child_id: "older", data: { birth_record: true } };
  const state = { ...emptyState(), removed: ["family:e1"] };
  let release!: (answer: RecordPage) => void;
  const page = { items: [sibling], total: 1, has_more: false };
  const records = vi.fn().mockReturnValueOnce(new Promise<RecordPage>(resolve => { release = resolve; }))
    .mockResolvedValueOnce(page).mockRejectedValue(new ApiError("offline", 0));
  const account = {
    latest: () => state, current: () => true, api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const papers = keepEvents(account, "birth", "newborn");
  expect(await keepEvents(account)).toBe(false);
  release(page);
  expect(await papers).toBe(true);
  expect(records).toHaveBeenCalledTimes(2);
});

it.each(["calendar", "birth"] as const)("a later %s read cannot release an in-flight paper lookup", async purpose => {
  let state = emptyState(), release!: (page: RecordPage) => void;
  const records = vi.fn().mockReturnValueOnce(new Promise<RecordPage>(resolve => { release = resolve; }))
    .mockResolvedValueOnce({ items: [], total: 0, has_more: false }).mockRejectedValue(new ApiError("offline", 0));
  const account = {
    latest: () => state, current: () => true, api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const papers = keepEvents(account, "birth", "baby");
  expect(await keepEvents(account, purpose, "baby")).toBe(true);
  release({ items: [{ ...row(1), child_id: "baby", data: { birth_record: true } }], total: 1, has_more: false });
  expect(await papers).toBe(false);
  expect(await keepEvents(account, "birth", "baby")).toBe(false);
  state = JSON.parse(JSON.stringify(state));
  const reopened = { ...account, api: { ...account.api, records, lease: () => 1, assertLease() {} } } as typeof account;
  expect(await keepEvents(reopened, "birth", "baby")).toBe(false);
  expect(await keepEvents(reopened, "birth", "sibling")).toBe("offline");
  records.mockResolvedValueOnce({ items: [], total: 0, has_more: false });
  expect(await keepEvents(account)).toBe(true);
  expect(await keepEvents(account, "birth", "baby")).toBe("offline");
});

it("keeps a newer Birth detail when the calendar commits an older revision first", async () => {
  const birth = { ...row(1), space_id: "family", generation: 1, data: { birth_record: true } };
  const restored = { ...birth, revision: 2, data: { ...birth.data, attachment_ids: ["paper"] } };
  let state = emptyState(), release!: (r: BabyRecord) => void;
  const record = vi.fn().mockReturnValueOnce(new Promise<BabyRecord>(resolve => { release = resolve; }))
    .mockRejectedValueOnce(new ApiError("offline", 0));
  const account = {
    latest: () => state, current: () => true,
    api: { records: async () => ({ items: [birth], total: 1, has_more: false }), record, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const delayed = readRecord(account, birth.id);
  await keepEvents(account);
  release(restored);
  expect(await delayed).toBe(true);
  expect(record).toHaveBeenCalledTimes(1);
  expect(state.records).toEqual([restored]);
});

it.each(["earlier", "later", "unknown"])("checks creation against the overlapping calendar's server time (%s)", async timing => {
  const birth = { ...row(1), child_id: "baby", space_id: "family", generation: 1, data: { birth_record: true }, created_at: "2026-12-12T10:00:01Z" };
  let state = emptyState(), release!: (r: BabyRecord) => void;
  const record = vi.fn().mockReturnValueOnce(new Promise<BabyRecord>(resolve => { release = resolve; }))
    .mockRejectedValueOnce(new ApiError("offline", 0));
  const account = {
    latest: () => state, current: () => true,
    api: { records: async () => ({ items: [], total: 0, has_more: false, server_now: timing === "unknown" ? undefined :
      timing === "earlier" ? "2026-12-12T10:00:00Z" : "2026-12-12T10:00:02Z" }), record, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const calendar = keepEvents(account);
  const delayed = readRecord(account, birth.id);
  await calendar;
  release(birth);
  if (timing === "earlier") expect(await delayed).toBe(true);
  else await expect(delayed).rejects.toMatchObject({ status: 0 });
  expect(state.records).toEqual(timing === "earlier" ? [birth] : []);
  if (timing !== "earlier") {
    state = JSON.parse(JSON.stringify(state));
    const offline = { ...account, api: { ...account.api, records: async () => { throw new ApiError("offline", 0); } } } as typeof account;
    expect(await keepEvents(offline, "birth", "baby")).toBe(false);
    expect(await keepEvents(offline, "birth", "other")).toBe("offline");
  }
});

it.each(["earlier", "later", "unknown"])("reconciles a missing Birth event when its detail commits first (%s calendar)", async timing => {
  const birth = { ...row(1), child_id: "baby", space_id: "family", generation: 1, data: { birth_record: true }, created_at: "2026-12-12T10:00:01Z" };
  let state = emptyState(), release!: (page: RecordPage) => void;
  const records = vi.fn().mockReturnValueOnce(new Promise<RecordPage>(resolve => { release = resolve; }))
    .mockRejectedValue(new ApiError("offline", 0));
  const account = {
    latest: () => state, current: () => true,
    api: { records, record: async () => birth, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const calendar = keepEvents(account);
  await readRecord(account, birth.id);
  expect(state.records).toEqual([birth]);
  release({ items: [], total: 0, has_more: false, server_now: timing === "unknown" ? undefined :
    timing === "earlier" ? "2026-12-12T10:00:00Z" : "2026-12-12T10:00:02Z" });
  expect(await calendar).toBe(false);
  expect(state.records).toEqual(timing === "earlier" ? [birth] : []);
  if (timing !== "earlier") {
    expect(await keepEvents(account, "birth", "baby")).toBe(false);
    state = JSON.parse(JSON.stringify(state));
    const reopened = { ...account, api: { ...account.api, records, lease: () => 1, assertLease() {} } } as typeof account;
    expect(await keepEvents(reopened, "birth", "baby")).toBe(false);
    expect(await keepEvents(reopened, "birth", "other")).toBe("offline");
    records.mockResolvedValue({ items: [birth], total: 1, has_more: false });
    expect(await keepEvents(reopened, "birth", "baby")).toBe(true);
    expect(state.records).toEqual([birth]);
    expect(state.birthLookupPending ?? []).toEqual([]);
  }
});

it.each([false, true])("withholds a Birth event omitted by an overlapping list across relaunch (cached %s)", async cached => {
  const birth = { ...row(1), child_id: "baby", data: { birth_record: true } };
  let state = { ...emptyState(), records: cached ? [birth] as BabyRecord[] : [] }, release!: (page: RecordPage) => void;
  const records = vi.fn().mockReturnValueOnce(new Promise<RecordPage>(resolve => { release = resolve; }))
    .mockResolvedValueOnce({ items: [birth], total: 1, has_more: false }).mockRejectedValue(new ApiError("offline", 0));
  const account = {
    latest: () => state, current: () => true, api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const background = keepEvents(account);
  expect(await keepEvents(account, "birth", "baby")).toBe(true);
  expect(state.records).toEqual([birth]);
  release({ items: [], total: 0, has_more: false });
  expect(await background).toBe(false);
  state = JSON.parse(JSON.stringify(state));
  expect(state.records).toEqual([]);
  const reopened = { ...account, api: { ...account.api, records, lease: () => 1, assertLease() {} } } as typeof account;
  expect(await keepEvents(reopened, "birth", "baby")).toBe(false);
  expect(await keepEvents(reopened, "birth", "other")).toBe("offline");
});

it("withholds an omitted Birth event when an unrelated appointment sync interrupts the calendar", async () => {
  const birth = { ...row(1), child_id: "baby", space_id: "family", generation: 1, data: { birth_record: true } };
  const appt = { ...row(2), space_id: "family", generation: 1, revision: 2 };
  let state: DeviceState = { ...emptyState(), records: [birth], bootstrap: {
    generation: 1, ai_available: false, children: [], profile: { display_name: "", timezone: "UTC", ai_consent: false },
    spaces: [{ id: "family", kind: "family", role: "parent", generation: 1, access_version: 1 }],
  } };
  const records = vi.fn().mockResolvedValueOnce({ items: [appt], total: 1, has_more: false })
    .mockRejectedValue(new ApiError("offline", 0));
  const account = {
    latest: () => state, current: () => true, api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const background = keepEvents(account);
  state = applyChanges(state, {
    spaces: [{ id: "family", generation: 1, access_version: 1, cursor: 3, reset: false, has_more: false,
      items: [{ ...appt, entity: "record", seq: 3 }] }],
    cursor: { family: 3 }, has_more: false, removed_space_ids: [],
  }, () => "id").state;
  expect(await background).toBe(false);
  state = JSON.parse(JSON.stringify(state));
  expect(state.records.map(row => row.id)).toEqual([appt.id]);
  const reopened = { ...account, api: { ...account.api, records, lease: () => 1, assertLease() {} } } as typeof account;
  expect(await keepEvents(reopened, "birth", "baby")).toBe(false);
});

it.each(["before", "before with edit", "before without second list", "before with removal", "reset", "overflow", "equal", "missing"])("keeps a new event only when the overlapping list predates creation (%s)", async timing => {
  const birth = { ...row(1), child_id: "baby", created_at: "2026-12-12T10:00:01Z", data: { birth_record: true } };
  let state: DeviceState = { ...emptyState(), changes: { access: { family: 1 }, cursor: {} } }, release!: (page: RecordPage) => void;
  const records = vi.fn().mockResolvedValueOnce({ items: [], total: 0, has_more: false,
    server_now: timing === "missing" ? undefined : timing === "equal" ? birth.created_at : "2026-12-12T10:00:00Z" })
    .mockReturnValueOnce(new Promise<RecordPage>(resolve => { release = resolve; })).mockRejectedValue(new ApiError("offline", 0));
  const account = {
    latest: () => state, current: () => true, api: { records, lease: () => 1, assertLease() {} },
    commit: async (change: (s: DeviceState) => DeviceState) => { state = change(state); },
  } as unknown as Parameters<typeof keepEvents>[0];
  const single = timing === "before without second list";
  if (single) records.mockReset().mockReturnValueOnce(new Promise<RecordPage>(resolve => { release = resolve; }))
    .mockRejectedValue(new ApiError("offline", 0));
  const background = single ? undefined : keepEvents(account), papers = keepEvents(account, "birth", "baby");
  await background;
  if (["before with edit", "before without second list", "before with removal", "reset", "overflow"].includes(timing)) {
    state = applyChanges(state, {
      spaces: [{ id: "family", generation: 1, access_version: 1, cursor: 400, reset: timing === "reset", has_more: false,
        items: [{ ...row(2), space_id: "family", generation: 1, entity: "record", seq: 3 },
          ...Array.from({ length: timing === "overflow" ? 301 : timing === "before with removal" ? 1 : 0 },
            (_, i) => ({ id: "removed-" + i, removed: true as const, seq: 4 + i }))] }],
      cursor: { family: 3 }, has_more: false, removed_space_ids: [],
    }, () => "id").state;
    expect(state.calendarVersion).toBe(1);
  }
  release({ items: [birth], total: 1, has_more: false });
  await papers;
  expect(state.records.filter(r => r.id === birth.id)).toEqual(timing.startsWith("before") ? [birth] : []);
  expect(state.birthLookupPending ?? []).toEqual(timing.startsWith("before") ? [] : ["baby"]);
});
