import React from "react";
import TestRenderer, { act, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replaceRecord } from "./outbox";
import { currentListRows } from "./changes";
import { createBabyApi } from "./api";
import { emptyState, optimisticRecord, type DeviceState } from "./models";
import { arrivedSince, carePollMs, glanceLimit, todayCareRows, useTodayCare } from "./today-care";

const scope = vi.hoisted(() => ({ account: null as unknown, focused: true, appState: "active" }));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("react-native", () => ({ AppState: { get currentState() { return scope.appState; }, addEventListener: () => ({ remove() {} }) } }));
vi.mock("expo-router", async () => {
  const React = await import("react");
  return { useFocusEffect: (callback: () => (() => void) | undefined) =>
    React.useEffect(() => scope.focused ? callback() : undefined, [callback, scope.focused]) };
});
const care = (id: string, child_id: string | null = null, occurred_at = "2026-10-19T00:00:00Z") => optimisticRecord({
  id, kind: "feeding", child_id, occurred_at, title: id, body: "", data: { method: "breast" },
});
const page = (rows: ReturnType<typeof care>[]) => Response.json({ items: rows, total: rows.length, has_more: false });
let renderer: ReactTestRenderer | undefined, result: ReturnType<typeof useTodayCare>;
function Probe() { result = useTodayCare(); return null; }
function setup(transport: (url: string, init?: RequestInit) => Promise<Response>) {
  const account = {
    owner: "parent", current: () => true,
    state: { ...emptyState(), bootstrap: { generation: 1, active: true, ai_available: true, children: [],
      profile: { display_name: "Parent", ai_consent: true, timezone: "Pacific/Guam" } } } as DeviceState,
    api: createBabyApi("https://service.example", async () => "token", () => true, transport),
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { account.state = change(account.state); }),
  };
  scope.account = account;
  return account;
}
async function mount() { await act(async () => { renderer = TestRenderer.create(React.createElement(Probe)); }); }
async function render() { await act(async () => renderer!.update(React.createElement(Probe))); }
beforeEach(() => {
  scope.focused = true;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated")) throw Error(String(args[0]));
  });
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.restoreAllMocks(); });

it("restores real older care behind100newer sources using the scoped latest3API request", async () => {
  const saved = care("older-care"), transport = vi.fn(async (_url: string) => page([saved]));
  const account = setup(transport);
  account.state.records = Array.from({ length: 100 }, (_, i) => ({ ...care(`source-${i}`), kind: "source" }));
  expect(todayCareRows(account.state, null, null)).toEqual([]);
  await mount();
  const params = new URL(transport.mock.calls[0][0] ?? "").searchParams;
  expect(params.getAll("kinds")).toEqual(["feeding", "sleep", "diaper"]);
  expect(params.get("limit")).toBe("100");
  expect(params.get("include_general")).toBe("true");
  expect(result.rows.map((row) => row.id)).toEqual([saved.id]);
  expect(account.state.records).toContainEqual(saved);
});
it("clears loading when a quiet sync replaces the initial read and ignores the late reply", async () => {
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  setup(vi.fn(async () => page([care("latest")])).mockImplementationOnce(() => pending));
  await mount();
  expect(result.loading).toBe(true);
  await act(async () => { await result.refresh({ quiet: true }); });
  expect(result.loading).toBe(false);
  await act(async () => finish(page([care("late")])));
  expect(result.rows.map(row => row.id)).toEqual(["latest"]);
});
it("switches child scope and refuses an older child's late response", async () => {
  let release!: (response: Response) => void;
  const transport = vi.fn(async (url: string) => new URL(url).searchParams.get("child_id") === "first"
    ? new Promise<Response>((resolve) => { release = resolve; }) : page([care("second-care", "second")]));
  const account = setup(transport);
  account.state.selectedChild = "first";
  await mount();
  account.state = { ...account.state, selectedChild: "second" };
  await render();
  await act(async () => release(page([care("first-care", "first")])));
  expect(result.rows.map((row) => row.id)).toEqual(["second-care"]);
  expect(account.state.records.map((row) => row.id)).toEqual(["second-care"]);
});
it("keeps a cached row missing from a finished offset read with no overlap", async () => {
  const cached = care("skipped", "juniper", "2026-10-18T23:00:00Z");
  const first = Array.from({ length: glanceLimit }, (_, i) => care(`feed-${i}`, "juniper"));
  const last = care("older", "juniper", "2026-10-18T22:00:00Z");
  const transport = vi.fn(async (url: string) => new URL(url).searchParams.has("offset")
    ? Response.json({ items: [last], total: glanceLimit + 1, has_more: false })
    : Response.json({ items: first, total: glanceLimit + 2, has_more: true }));
  const account = setup(transport);
  account.state.records = [cached];
  function History() { result = useTodayCare({ child: "juniper", pages: 2, limit: 200 }); return null; }
  await act(async () => { renderer = TestRenderer.create(React.createElement(History)); });
  expect(transport).toHaveBeenCalledTimes(2);
  expect((await result.finishRead())?.find(row => row.id === cached.id)).toEqual(cached);
});
it.each([true, false])("only excludes the original cached feed after a complete response (more: %s)", async more => {
  const account = setup(async () => Response.json({ items: [], total: more ? 1 : 0, has_more: more }));
  account.state.selectedChild = "child";
  const old = care("gone", "child");
  account.state.records = [old];
  await mount();
  expect(result.absentFeeds?.has(old) ?? false).toBe(!more);
  expect(result.absentFeeds?.has({ ...old, revision: 2 }) ?? false).toBe(false);
  expect(account.state.records).toContain(old);
});
it("a partial first page rules out missing newer timers but not feeds beyond its boundary", async () => {
  const edge = care("b", "child"), newer = care("new", "child", "2026-10-19T00:00:00.000001Z"),
    older = care("old", "child", "2026-10-18T23:59:59Z"), before = care("a", "child"), after = care("c", "child");
  const account = setup(async () => Response.json({ items: [edge], total: 101, has_more: true }));
  account.state.selectedChild = "child";
  account.state.records = [newer, older, before, after, edge];
  await mount();
  expect([newer, older, before, after, edge].map(row => result.absentFeeds?.has(row))).toEqual([true, false, true, false, false]);
});

it.each(["deleted", "running", "ended", "offline"])("checks a cached timer older than 101 newer bottles by ID (%s)", async outcome => {
  const timer = care("timer", "child"), at = timer.occurred_at;
  timer.data = { method: "breast", state: "running", actions: [{ id: "s", action: "start", at, side: "left" }] };
  const bottles = Array.from({ length: 100 }, (_, i) => ({ ...care(String(i), "child", "2026-10-20T00:00:00Z"), data: { method: "bottle" } }));
  const lookup = vi.fn(async () => {
    if (outcome === "offline") throw Error("offline");
    if (outcome === "deleted") return Response.json({}, { status: 404 });
    if (outcome === "ended") return Response.json({ ...timer, data: { method: "breast", state: "finished" } });
    return Response.json(timer);
  });
  const account = setup(async url => new URL(url).pathname.endsWith("/records/timer")
    ? lookup() : Response.json({ items: bottles, total: 102, has_more: true }));
  account.state.selectedChild = "child";
  account.state.records = [timer];
  await mount();
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(result.absentFeeds?.has(timer)).toBe(outcome !== "running");
  expect(result.absentFeeds?.has({ ...timer, revision: 2 })).toBe(false);
  expect(account.state.records).toContain(timer);
  expect(result.loading).toBe(false);
});

it("keeps an off-screen deleted timer out of the save check after offline refocus and remount", async () => {
  const timer = care("deleted", "child");
  timer.data = { method: "breast", state: "running", actions: [{ id: "s", action: "start", at: timer.occurred_at, side: "left" }] };
  const bottles = Array.from({ length: 101 }, (_, i) => ({ ...care(String(i), "child", "2026-10-20T00:00:00Z"), data: { method: "bottle" as const } }));
  let offline = false;
  const account = setup(async url => {
    if (offline) throw Error("offline");
    if (new URL(url).pathname.endsWith("/records/deleted")) return Response.json({}, { status: 404 });
    return Response.json({ items: bottles.slice(0, 100), total: 101, has_more: true });
  });
  account.state.selectedChild = "child";
  account.state.records = [timer, ...bottles];
  await mount();
  expect(result.absentFeeds?.has(timer)).toBe(true);
  offline = true;
  scope.focused = false; await render();
  scope.focused = true; await render();
  expect(result.error).toBeTruthy();
  expect(result.all).toHaveLength(100);
  expect(result.absentFeeds?.has(timer)).toBe(true);
  await act(async () => renderer?.unmount());
  await mount();
  expect(result.absentFeeds?.has(timer)).toBe(true);
  expect(result.absentFeeds?.has({ ...timer, revision: 2 })).toBe(false);
  account.state.records = [timer];
  await render();
  expect(result.all).toContain(timer);
  expect(result.absentFeeds?.has(timer)).toBeFalsy();
});

it("does not wait for an old timer or revive it after a newer refresh", async () => {
  const timer = care("timer", "child");
  timer.data = { method: "breast", state: "running", actions: [{ id: "s", action: "start", at: timer.occurred_at, side: "left" }] };
  let finish!: (response: Response) => void;
  const lookup = new Promise<Response>(resolve => { finish = resolve; });
  let first = true;
  const account = setup(async url => {
    if (new URL(url).pathname.endsWith("/records/timer")) return lookup;
    if (!first) return page([]);
    first = false;
    return Response.json({ items: [{ ...care("b", "child", "2026-10-20T00:00:00Z"), data: { method: "bottle" } }], total: 101, has_more: true });
  });
  account.state.selectedChild = "child";
  account.state.records = [timer];
  await mount();
  expect(result.loading).toBe(false);
  expect(result.absentFeeds?.has(timer)).toBe(true);
  await act(async () => { await result.refresh({ quiet: true }); });
  await act(async () => finish(Response.json(timer)));
  expect(result.absentFeeds?.has(timer)).toBe(true);
});

it("makes latest successful IDs authoritative over cached remotely deleted care", async () => {
  const account = setup(async () => page([]));
  account.state.records = [care("deleted-remotely")];
  await mount();
  expect(result.rows).toEqual([]);
  expect(account.state.records).toHaveLength(1); // cache retained for other offline views
});
it("keeps offline cached care, overlays pending saves/deletes, and limits to3in child order", async () => {
  const account = setup(async () => { throw Error("offline"); });
  account.state.selectedChild = "child";
  account.state.records = [care("deleted", "child"), care("old", "child"), care("other", "other"),
    care("general"), care("third", "child", "2026-10-18T00:00:00Z")];
  account.state.outbox = [
    { type: "save", id: "save", generation: 1, files: [], record: care("new", "child", "2026-10-20T00:00:00Z") },
    { type: "delete", id: "delete", generation: 1, record: care("deleted", "child") },
  ];
  await mount();
  expect(result.error).toContain("Could not connect");
  expect(result.loading).toBe(false);
  expect(result.rows.map((row) => row.id)).toEqual(["new", "old", "general"]);
});
it("keeps just-synced local care visible while excluding unrelated oldcache from a server page", async () => {
  const account = setup(async () => page([care("server")]));
  const local = care("local", null, "2026-10-20T00:00:00Z");
  account.state.records = [care("old-unrelated")];
  account.state.outbox = [{ type: "save", id: "save", generation: 1, files: [], record: local }];
  await mount();
  account.state = { ...account.state, records: [...account.state.records, local], outbox: [] };
  await render();
  expect(result.rows.map((row) => row.id)).toEqual(["local", "server"]);
});
it("falls back to all private cached care on offline refocus after a local save finished syncing", async () => {
  const transport = vi.fn().mockResolvedValueOnce(page([care("server")])).mockRejectedValueOnce(Error("offline"));
  const account = setup(transport);
  await mount();
  account.state.records.push(care("new-local", null, "2026-10-20T00:00:00Z"));
  scope.focused = false; await render();
  scope.focused = true; await render();
  expect(result.error).toBeTruthy();
  expect(result.rows.map((row) => row.id)).toEqual(["new-local", "server"]);
});
it("does not roll back a newer synced revision or resurrect a just-synced delete from a held read", async () => {
  let release!: (response: Response) => void;
  const account = setup(() => new Promise<Response>((resolve) => { release = resolve; }));
  const older = { ...care("corrected"), revision: 1 }, removed = care("removed");
  account.state.records = [older, removed];
  await mount();
  account.state.outbox = [{ type: "delete", id: "delete", generation: 1, record: removed }];
  await render();
  const correction = { ...older, title: "Corrected feeding", revision: 2 };
  account.state = { ...account.state, records: [correction], outbox: [] };
  await render();
  await act(async () => release(page([older, removed])));
  expect(account.state.records).toEqual([correction]);
  expect(result.rows).toEqual([correction]);
});
it("fences overlapping refreshes and refreshes again on focus", async () => {
  let release!: (response: Response) => void;
  const transport = vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }))
    .mockResolvedValueOnce(page([care("fresh")])).mockResolvedValueOnce(page([care("refocused")]));
  const account = setup(transport);
  await mount();
  await act(async () => result.refresh());
  await act(async () => release(page([care("stale")])));
  expect(account.state.records.map((row) => row.id)).toEqual(["fresh"]);
  scope.focused = false; await render();
  scope.focused = true; await render();
  expect(result.rows.map((row) => row.id)).toEqual(["refocused"]);
  expect(transport).toHaveBeenCalledTimes(3);
});
it("does not merge a held response after blur or owner change", async () => {
  let release!: (response: Response) => void;
  const account = setup(() => new Promise<Response>((resolve) => { release = resolve; }));
  await mount();
  scope.focused = false; await render();
  scope.account = { ...account, owner: "another-parent", state: { ...account.state, records: [] } };
  await render();
  await act(async () => release(page([care("private-old-care")])));
  expect(account.commit).not.toHaveBeenCalled();
  expect(result.rows).toEqual([]);
});
it("retires a prior owner's response even while the screen remains focused", async () => {
  let release!: (response: Response) => void;
  const first = setup(() => new Promise<Response>((resolve) => { release = resolve; }));
  await mount();
  const second = setup(async () => page([care("new-owner-care")]));
  second.owner = "another-parent";
  await render();
  await act(async () => release(page([care("old-owner-private-care")])));
  expect(first.commit).not.toHaveBeenCalled();
  expect(result.rows.map((row) => row.id)).toEqual(["new-owner-care"]);
});
it("rechecks the generation lease inside a queued durable commit before merging returned care", async () => {
  const account = setup(async () => page([care("retired-care")]));
  let commit!: () => void;
  account.commit.mockImplementation((change) => new Promise<void>((resolve, reject) => {
    commit = () => { try { account.state = change(account.state); resolve(); } catch (failure) { reject(failure); } };
  }));
  await mount();
  await act(async () => {
    await account.api.erase(1);
    account.state = { ...emptyState(), bootstrap: { ...account.state.bootstrap!, generation: 2 } };
    commit();
  });
  expect(account.state.records).toEqual([]);
  expect(result.rows).toEqual([]);
});

it("looks for the other phone's care every 15 seconds while focused, quietly, and only in the foreground", async () => {
  vi.useFakeTimers();
  try {
    const transport = vi.fn(async (_url: string) => page([care("mine")]));
    setup(transport);
    await mount();
    expect(transport).toHaveBeenCalledTimes(1);
    transport.mockImplementation(async () => page([care("mine"), care("other-phone", null, "2026-10-20T00:00:00Z")]));
    await act(async () => { await vi.advanceTimersByTimeAsync(carePollMs); });
    expect(transport).toHaveBeenCalledTimes(2);
    expect(result.all.map((row) => row.id)).toEqual(["other-phone", "mine"]);
    // A dropped signal doesn't throw away what's on screen or raise a banner.
    transport.mockImplementation(async () => { throw new TypeError("offline"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(carePollMs); });
    expect(result.error).toBe("");
    expect(result.loading).toBe(false);
    expect(result.all.map((row) => row.id)).toEqual(["other-phone", "mine"]);
    // But a panel showing a "Last" can say it may be behind, until a look gets through.
    expect(result.stale).toBe(true);
    transport.mockImplementation(async () => page([care("mine"), care("other-phone", null, "2026-10-20T00:00:00Z")]));
    await act(async () => { await vi.advanceTimersByTimeAsync(carePollMs); });
    expect(result.stale).toBe(false);
    transport.mockImplementation(async () => { throw new TypeError("offline"); });
    scope.appState = "background";
    const calls = transport.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(carePollMs * 2); });
    expect(transport).toHaveBeenCalledTimes(calls);
    scope.appState = "active";
    await act(async () => renderer!.unmount());
    renderer = undefined;
    await vi.advanceTimersByTimeAsync(carePollMs * 2);
    expect(transport).toHaveBeenCalledTimes(calls);
  } finally { vi.useRealTimers(); scope.appState = "active"; }
});

describe("how long a log saved on this phone outlives a look that doesn't have it", () => {
  const dose = (id: string, at: string) => ({ ...care(id, "baby", at), kind: "medicine" as const, title: "Tylenol", data: { name: "Tylenol" } });
  const older = dose("older-dose", "2026-11-03T00:00:00Z"), recent = dose("recent-dose", "2026-11-04T00:00:00Z");
  const save = (record: ReturnType<typeof dose>) => ({ id: `save-${record.id}`, generation: 1, type: "save" as const, record, files: [] });
  function Medicine() { result = useTodayCare({ kinds: ["medicine"], child: "baby" }); return null; }
  const mountMedicine = () => act(async () => { renderer = TestRenderer.create(React.createElement(Medicine)); });
  const rerender = () => act(async () => renderer!.update(React.createElement(Medicine)));
  const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(carePollMs); });
  const ids = () => result.all.map((row) => row.id);
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("lets go once a look begun after the save finished doesn't have it: another phone deleted it", async () => {
    let remote = [older];
    const account = setup(async () => page(remote as never));
    account.state = { ...account.state, records: [older], outbox: [save(recent)] };
    await mountMedicine();
    expect(ids()).toEqual(["recent-dose", "older-dose"]);
    // It lands, and another phone removes it before any look sees it.
    account.state = { ...account.state, records: [older, { ...recent, revision: 1 }], outbox: [] };
    await rerender();
    await poll();
    expect(ids()).toEqual(["older-dose"]);
    await poll();
    expect(ids()).toEqual(["older-dose"]);
  });
  it("keeps a save still queued, however many looks don't have it", async () => {
    const account = setup(async () => page([older] as never));
    account.state = { ...account.state, records: [older], outbox: [save(recent)] };
    await mountMedicine();
    await poll();
    await poll();
    expect(ids()).toEqual(["recent-dose", "older-dose"]);
  });
  it("keeps a save that landed during a look begun before it did: that look can't know", async () => {
    let answer!: (response: Response) => void;
    const transport = vi.fn(async (_url: string) => page([older] as never));
    const account = setup(transport);
    account.state = { ...account.state, records: [older], outbox: [save(recent)] };
    await mountMedicine();
    // A look begins while it's queued, and is still out when the save lands.
    transport.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
    await poll();
    account.state = { ...account.state, records: [older, { ...recent, revision: 1 }], outbox: [] };
    await rerender();
    await act(async () => { answer(page([older] as never)); await vi.advanceTimersByTimeAsync(0); });
    expect(ids()).toEqual(["recent-dose", "older-dose"]);
    // The next look began after it landed, so it has the last word, whichever way that goes.
    transport.mockImplementation(async () => page([{ ...recent, revision: 1 }, older] as never));
    await poll();
    expect(ids()).toEqual(["recent-dose", "older-dose"]);
    transport.mockImplementation(async () => page([older] as never));
    await poll();
    expect(ids()).toEqual(["older-dose"]);
  });
  it("keeps a save queued and landed entirely inside one look", async () => {
    let answer!: (response: Response) => void;
    const transport = vi.fn(async (_url: string) => page([older] as never));
    const account = setup(transport);
    account.state = { ...account.state, records: [older] };
    await mountMedicine();
    transport.mockImplementationOnce(() => new Promise<Response>((resolve) => { answer = resolve; }));
    await poll();
    account.state = { ...account.state, outbox: [save(recent)] };
    await rerender();
    account.state = { ...account.state, records: [older, { ...recent, revision: 1 }], outbox: [] };
    await rerender();
    await act(async () => { answer(page([older] as never)); await vi.advanceTimersByTimeAsync(0); });
    expect(ids()).toEqual(["recent-dose", "older-dose"]);
    await poll();
    expect(ids()).toEqual(["older-dose"]);
  });
  it("doesn't let a failed look retire anything", async () => {
    const transport = vi.fn(async (_url: string) => page([older] as never));
    const account = setup(transport);
    account.state = { ...account.state, records: [older], outbox: [save(recent)] };
    await mountMedicine();
    account.state = { ...account.state, records: [older, { ...recent, revision: 1 }], outbox: [] };
    await rerender();
    transport.mockImplementation(async () => { throw new TypeError("offline"); });
    await poll();
    expect(ids()).toEqual(["recent-dose", "older-dose"]);
    expect(result.stale).toBe(true);
  });
});

it("reads every page with the real hook, so an old shot behind a hundred newer custom logs is still found", async () => {
  const shot = { ...care("old-shot", "baby", "2026-10-01T00:00:00Z"), kind: "custom" as const, title: "Hep B", data: { label: "Shot" } };
  const newer = Array.from({ length: 100 }, (_, index) => ({ ...care(`custom-${index}`, "baby"), kind: "custom" as const, data: { label: "Bath" } }));
  const transport = vi.fn(async (url: string) => Response.json({ items: new URL(url).searchParams.has("offset") ? [shot] : newer, total: 101, has_more: !new URL(url).searchParams.has("offset") }));
  setup(transport);
  function Paged() { result = useTodayCare({ kinds: ["custom"], pages: 50, limit: 5000, child: "baby" }); return null; }
  await act(async () => { renderer = TestRenderer.create(React.createElement(Paged)); });
  expect(transport).toHaveBeenCalledTimes(2);
  expect(new URL(transport.mock.calls[1][0]).searchParams.get("offset")).toBe("100");
  expect(result.all.find((row) => row.id === "old-shot")).toMatchObject({ title: "Hep B" });
});

describe("knowing whether the pages read were all there is", () => {
  const contraction = (i: number) => ({ ...care(`c-${i}`, "baby", new Date(Date.UTC(2026, 11, 6, 12) - i * 60_000).toISOString()), kind: "contraction" as const, data: {} });
  /** Pages of 100 from a list of `total`, with the API's own `has_more`. `shift` re-reads page 2 one row early, as when another phone adds one. */
  const paged = (total: number, shift = false) => vi.fn(async (url: string) => {
    const offset = Number(new URL(url).searchParams.get("offset") ?? 0), from = shift && offset === 100 ? 99 : offset;
    const items = Array.from({ length: Math.max(0, Math.min(100, total - from)) }, (_, i) => contraction(from + i));
    return Response.json({ items, total, has_more: from + items.length < total });
  });
  function Paged() { result = useTodayCare({ kinds: ["contraction"], pages: 5, limit: 500, child: "baby" }); return null; }
  const read = (total: number, shift = false) => { const transport = paged(total, shift); setup(transport); return transport; };
  it("is complete at exactly 500 when the API says there's no more", async () => {
    const transport = read(500);
    await act(async () => { renderer = TestRenderer.create(React.createElement(Paged)); });
    expect(transport).toHaveBeenCalledTimes(5);
    expect(result.all).toHaveLength(500);
    expect(result.incomplete).toBe(false);
  });
  it("is incomplete at 501, from the API's has_more after the last page read", async () => {
    const transport = read(501);
    await act(async () => { renderer = TestRenderer.create(React.createElement(Paged)); });
    expect(transport).toHaveBeenCalledTimes(5);
    expect(result.all).toHaveLength(500);
    expect(result.incomplete).toBe(true);
  });
  it("keeps one copy of a row two pages both return, and says the pages can't be trusted to be whole", async () => {
    const transport = read(150, true);
    await act(async () => { renderer = TestRenderer.create(React.createElement(Paged)); });
    expect(new URL(transport.mock.calls[1][0]).searchParams.get("offset")).toBe("100");
    expect(result.all.map((row) => row.id).filter((id) => id === "c-99")).toHaveLength(1);
    expect(new Set(result.all.map((row) => row.id)).size).toBe(result.all.length);
    expect(result.incomplete).toBe(true);
  });
  it("is incomplete when this phone's unsent contraction pushes the session's first read row past 500", async () => {
    const transport = paged(500); const account = setup(transport);
    const mine = { ...contraction(-1), id: "mine" };
    account.state = { ...account.state, records: [mine], outbox: [{ id: "save-mine", generation: 1, type: "save" as const, record: mine, files: [] }] };
    await act(async () => { renderer = TestRenderer.create(React.createElement(Paged)); });
    expect(result.all).toHaveLength(500);
    expect(result.all[0].id).toBe("mine");
    expect(result.all.some((row) => row.id === "c-499")).toBe(false);
    expect(result.incomplete).toBe(true);
  });
  it("is complete with a single short page", async () => {
    read(12);
    await act(async () => { renderer = TestRenderer.create(React.createElement(Paged)); });
    expect(result.incomplete).toBe(false);
  });
});

it("doesn't carry a failed look's staleness to another baby's view", async () => {
  vi.useFakeTimers();
  try {
    let child = "first", failing = false;
    const transport = vi.fn(async (_url: string) => { if (failing) throw new TypeError("offline"); return page([care("a", child)]); });
    setup(transport);
    function View() { result = useTodayCare({ child }); return null; }
    await act(async () => { renderer = TestRenderer.create(React.createElement(View)); });
    failing = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(carePollMs); });
    expect(result.stale).toBe(true);
    // Another baby's view has had no failed look of its own yet, whatever its first look then finds.
    child = "second";
    let held!: (response: Response) => void;
    transport.mockImplementationOnce(() => new Promise<Response>((resolve) => { held = resolve; }));
    await act(async () => renderer!.update(React.createElement(View)));
    expect(result.stale).toBe(false);
    await act(async () => { held(page([care("b", "second")])); await vi.advanceTimersByTimeAsync(0); });
    expect(result.stale).toBe(false);
  } finally { vi.useRealTimers(); }
});

describe("once the app fetches changes", () => {
  const live = { personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }] };
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it("stops its own timer, and reads again when the other phone's change arrives", async () => {
    const transport = vi.fn(async (_url: string) => page([]));
    const account = setup(transport) as ReturnType<typeof setup> & { changeTick?: number };
    Object.assign(account.state.bootstrap!, live);
    await mount();
    expect(transport).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(carePollMs * 3); });
    expect(transport).toHaveBeenCalledTimes(1);
    account.changeTick = 1;
    await render();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(transport).toHaveBeenCalledTimes(2);
    await render();
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it("shows a row the change feed brought since its last read at once, before reading again", async () => {
    const transport = vi.fn(async (_url: string) => Response.json({ items: [], total: 0, has_more: false, server_now: "2026-10-19T01:00:00Z" }));
    const account = setup(transport) as ReturnType<typeof setup> & { changeTick?: number };
    Object.assign(account.state.bootstrap!, live);
    await mount();
    expect(result.all).toEqual([]);
    // Held: Today's own read hasn't answered yet.
    transport.mockImplementation(() => new Promise(() => undefined));
    const fromFeed = { ...care("other-phone"), revision: 1, updated_at: "2026-10-19T01:00:05Z" },
      older = { ...care("gone-before"), revision: 1, updated_at: "2026-10-19T00:59:00Z" };
    account.state = { ...account.state, records: [fromFeed, older] };
    account.changeTick = 1;
    await render();
    expect(result.all.map((row) => row.id)).toEqual(["other-phone"]);
  });
  it("reads once more after a look a change arrived during, however many arrived", async () => {
    let finish!: () => void;
    const transport = vi.fn(async (_url: string) => page([]));
    const account = setup(transport) as ReturnType<typeof setup> & { changeTick?: number };
    Object.assign(account.state.bootstrap!, live);
    await mount();
    transport.mockImplementationOnce(() => new Promise((done) => { finish = () => done(page([])); }));
    account.changeTick = 1;
    await render();
    account.changeTick = 2;
    await render();
    account.changeTick = 3;
    await render();
    expect(transport).toHaveBeenCalledTimes(2);
    await act(async () => { finish(); await vi.advanceTimersByTimeAsync(0); });
    expect(transport).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(carePollMs); });
    expect(transport).toHaveBeenCalledTimes(3);
  });
  it("keeps an older baby's look from ending or repeating the new baby's", async () => {
    const held: Array<() => void> = [];
    const hold = () => new Promise<Response>((done) => { held.push(() => done(page([]))); });
    const transport = vi.fn(async (_url: string) => page([]));
    const account = setup(transport) as ReturnType<typeof setup> & { changeTick?: number };
    Object.assign(account.state.bootstrap!, live);
    account.state.selectedChild = "first";
    await mount();
    // The first baby's look is out, and another change arrives meanwhile.
    transport.mockImplementationOnce(hold);
    account.changeTick = 1;
    await render();
    account.changeTick = 2;
    await render();
    expect(transport).toHaveBeenCalledTimes(2);
    // She switches baby: the new view reads, then its own look goes out.
    account.state = { ...account.state, selectedChild: "second" };
    await render();
    expect(transport).toHaveBeenCalledTimes(3);
    transport.mockImplementationOnce(hold);
    account.changeTick = 3;
    await render();
    expect(transport).toHaveBeenCalledTimes(4);
    // The first baby's look ends: the second's is still out, so nothing more starts, now or on the next change.
    await act(async () => { held[0](); await vi.advanceTimersByTimeAsync(0); });
    expect(transport).toHaveBeenCalledTimes(4);
    account.changeTick = 4;
    await render();
    expect(transport).toHaveBeenCalledTimes(4);
    // The second's ends: the change that arrived during it gets its one more look.
    await act(async () => { held[1](); await vi.advanceTimersByTimeAsync(0); });
    expect(transport).toHaveBeenCalledTimes(5);
    expect(new URL(transport.mock.calls[4][0]).searchParams.get("child_id")).toBe("second");
  });
  it("lets the new baby's look clear its spinner and show, when the old baby's look ends after it (#1281)", async () => {
    const held: Array<() => void> = [];
    const rows = (url: string) => page(new URL(url).searchParams.get("child_id") === "second" ? [care("second-care", "second")] : []);
    const hold = (url: string) => new Promise<Response>((done) => { held.push(() => done(rows(url))); });
    const transport = vi.fn(async (url: string) => rows(url));
    const account = setup(transport) as ReturnType<typeof setup> & { changeTick?: number };
    Object.assign(account.state.bootstrap!, live);
    account.state.selectedChild = "first";
    await mount();
    // The first baby's quiet look is out.
    transport.mockImplementationOnce(hold);
    account.changeTick = 1;
    await render();
    // She switches baby: its first read is out, spinner showing. With live spaces there's no timer to rescue it.
    transport.mockImplementationOnce(hold);
    account.state = { ...account.state, selectedChild: "second" };
    await render();
    expect(result.loading).toBe(true);
    // Two changes arrive: the new baby's own look goes out (taking over from its first read), and one more is owed after it.
    transport.mockImplementationOnce(hold);
    account.changeTick = 2;
    await render();
    account.changeTick = 3;
    await render();
    expect(transport).toHaveBeenCalledTimes(4);
    // The first baby's look ends: it neither looks again for the old view nor takes over from the new one's.
    await act(async () => { held[0](); await vi.advanceTimersByTimeAsync(0); });
    expect(transport).toHaveBeenCalledTimes(4);
    // The new baby's look answers: its spinner clears and what it read shows, then the look it owed follows, for that baby.
    await act(async () => { held[2](); await vi.advanceTimersByTimeAsync(0); });
    expect(result.loading).toBe(false);
    expect(result.rows.map((row) => row.id)).toEqual(["second-care"]);
    expect(transport).toHaveBeenCalledTimes(5);
    expect(new URL(transport.mock.calls[4][0]).searchParams.get("child_id")).toBe("second");
    await act(async () => { held[1](); await vi.advanceTimersByTimeAsync(0); });
    expect(result.loading).toBe(false);
  });
  it("doesn't look while the app isn't in front", async () => {
    const transport = vi.fn(async (_url: string) => page([]));
    const account = setup(transport) as ReturnType<typeof setup> & { changeTick?: number };
    Object.assign(account.state.bootstrap!, live);
    await mount();
    scope.appState = "inactive";
    try {
      account.changeTick = 1;
      await render();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(transport).toHaveBeenCalledTimes(1);
    } finally { scope.appState = "active"; }
  });
  it("keeps its timer while the API doesn't list spaces", async () => {
    const transport = vi.fn(async (_url: string) => page([]));
    setup(transport);
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(carePollMs); });
    expect(transport).toHaveBeenCalledTimes(2);
  });
});

it("numbers each answer and gives the server's server_now for it, and nothing else in its place", async () => {
  const logged = { ...care("logged"), created_at: "2026-12-20T13:59:00.123456Z" };
  const transport = vi.fn()
    .mockImplementationOnce(async () => Response.json({ items: [logged], total: 1, has_more: false, server_now: "2026-12-20T14:00:07.5+00:00" }))
    // An older API, as a web build sees it: a Date header it can't read, and no server_now. The newest entry doesn't stand in.
    .mockImplementationOnce(async () => Response.json({ items: [logged], total: 1, has_more: false }, { headers: { Date: "Sun, 20 Dec 2026 14:00:07 GMT" } }))
    .mockImplementationOnce(async () => Response.json({ items: [logged], total: 1, has_more: false, server_now: "garbled" }))
    .mockImplementationOnce(async () => Response.json({ items: [], total: 0, has_more: false, server_now: "2026-12-20T14:01:00+00:00" }));
  setup(transport);
  await mount();
  const first = result.answer!;
  expect(first.serverAt).toBe("2026-12-20T14:00:07.5+00:00");
  await act(async () => { await result.refresh({ quiet: true }); });
  expect(result.answer!.seq).toBeGreaterThan(first.seq);
  expect(result.answer!.serverAt).toBeNull();
  await act(async () => { await result.refresh({ quiet: true }); });
  expect(result.answer!.serverAt).toBeNull();
  // An empty page still says when.
  await act(async () => { await result.refresh({ quiet: true }); });
  expect(result.answer!.serverAt).toBe("2026-12-20T14:01:00+00:00");
});
it("has no answer before the API has spoken for this view", async () => {
  setup(async () => { throw Error("offline"); });
  await mount();
  expect(result.answer).toBeNull();
});

describe("a contraction another phone deleted (no change-fetching, #979)", () => {
  const contraction = (id: string, updated_at = "2026-12-08T00:00:00Z") => ({ ...optimisticRecord({ id, kind: "contraction", child_id: "baby", occurred_at: "2026-12-08T00:00:00Z", title: "Contraction", body: "", data: {} }), revision: 1, updated_at });
  function Contractions() { result = useTodayCare({ kinds: ["contraction"], child: "baby" }); return null; }
  const answer = (rows: ReturnType<typeof contraction>[], extra: object = {}) => Response.json({ items: rows, total: rows.length, has_more: false, server_now: "2026-12-08T01:00:00Z", ...extra });
  async function read(response: Response, mutate?: (account: ReturnType<typeof setup>) => void) {
    const account = setup(async () => response);
    account.state.records = [contraction("kept"), contraction("deleted-elsewhere"), contraction("newer", "2026-12-08T01:00:01Z"), contraction("queued")];
    account.state.outbox = [{ id: "m", generation: 1, type: "save", record: contraction("queued"), files: [] } as never];
    mutate?.(account);
    await act(async () => { renderer = TestRenderer.create(React.createElement(Contractions)); });
    return account;
  }
  it("is dropped from this phone once a complete answer doesn't have it, unless it's queued here or newer than the answer", async () => {
    const account = await read(answer([contraction("kept")]));
    expect(account.state.records.map((r) => r.id).sort()).toEqual(["kept", "newer", "queued"]);
  });
  it("is left alone by an answer that isn't complete (it is still taken in), or when the API fetches changes itself", async () => {
    // One full page was read (100 distinct rows) and the API says there are more: the read stops there, the answer is merged, and what it doesn't list isn't concluded gone.
    let requests = 0;
    const full = Array.from({ length: 100 }, (_, k) => contraction(`r${k}`)), account = setup(async () => { requests += 1; return Response.json({ items: full, total: 150, has_more: true, server_now: "2026-12-08T01:00:00Z" }); });
    account.state.records = [contraction("kept"), contraction("deleted-elsewhere")];
    await act(async () => { renderer = TestRenderer.create(React.createElement(function One() { result = useTodayCare({ kinds: ["contraction"], child: "baby", pages: 1 }); return null; })); });
    expect(requests).toBe(1);
    expect(account.state.records).toHaveLength(102);
    expect(account.state.records.map((r) => r.id)).toContain("deleted-elsewhere");
    await act(async () => renderer?.unmount()); renderer = undefined;
    const live = await read(answer([contraction("kept")]), (account) => { account.state.bootstrap = { ...account.state.bootstrap!, spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }] as never, personal_space_id: "p" }; });
    expect(live.state.records.map((r) => r.id)).toContain("deleted-elsewhere");
  });
  /** Two pages, each reporting a total of 2, then the API's word on each contraction they didn't have. */
  const twoPages = (lookup: (id: string) => Response) => {
    let calls = 0;
    const asked: string[] = [];
    const account = setup(async (url) => {
      const one = /\/records\/([^/?]+)$/.exec(new URL(url).pathname);
      if (one) { asked.push(one[1]); return lookup(one[1]); }
      calls += 1;
      return calls === 1 ? Response.json({ items: [contraction("kept")], total: 2, has_more: true, server_now: "2026-12-08T01:00:00Z" })
        : Response.json({ items: [contraction("second")], total: 2, has_more: false, server_now: "2026-12-08T01:00:00Z" });
    });
    account.state.records = [contraction("kept"), contraction("deleted-elsewhere"), contraction("also-missing")];
    return { account, asked, calls: () => calls };
  };
  const readMany = () => act(async () => { renderer = TestRenderer.create(React.createElement(function Many() { result = useTodayCare({ kinds: ["contraction"], child: "baby", pages: 2, limit: 10 }); return null; })); });
  it("is left alone when more than one page answered the read and the API still has it: pages read one after another can shift as another phone writes", async () => {
    // The two distinct rows add up to the total, and it still isn't one snapshot: one could have been skipped.
    const { account, asked, calls } = twoPages((id) => Response.json(contraction(id)));
    await readMany();
    expect(calls()).toBe(2);
    expect(asked).toEqual(["deleted-elsewhere", "also-missing"]);
    expect(account.state.records.map((r) => r.id).sort()).toEqual(["also-missing", "deleted-elsewhere", "kept", "second"]);
    // Skipped by the pages, so it joins the answer and lists (#991).
    expect(result.all.map((r) => r.id).sort()).toEqual(["also-missing", "deleted-elsewhere", "kept", "second"]);
  });
  it("is dropped after a read of more than one page once the API says it doesn't exist, so a long labor's deleted anchor goes (#991)", async () => {
    const { account } = twoPages(() => Response.json({ detail: "Not found" }, { status: 404 }));
    await readMany();
    expect(account.state.records.map((r) => r.id).sort()).toEqual(["kept", "second"]);
  });
  it("keeps what a lookup found when it's another baby's now, so that copy stops being asked about (#991)", async () => {
    const { account } = twoPages((id) => Response.json({ ...contraction(id), child_id: "twin" }));
    await readMany();
    expect(account.state.records.filter((r) => r.child_id === "twin").map((r) => r.id).sort()).toEqual(["also-missing", "deleted-elsewhere"]);
    expect(result.all.map((r) => r.id).sort()).toEqual(["kept", "second"]);
  });
  it.each([
    ["no signal", () => { throw new TypeError("Network request failed"); }],
    ["a server error", () => Response.json({ detail: "Oops" }, { status: 500 })],
    ["a refusal", () => Response.json({ detail: "Forbidden" }, { status: 403 })],
  ])("stops asking and drops nothing after %s (#991)", async (_, lookup) => {
    const { account, asked } = twoPages(lookup as () => Response);
    await readMany();
    expect(asked).toEqual(["deleted-elsewhere"]);
    expect(account.state.records.map((r) => r.id).sort()).toEqual(["also-missing", "deleted-elsewhere", "kept", "second"]);
  });
  it("compares its window as instants: a bound written with an offset is the same moment as one written in Z", async () => {
    // 10:00+10:00 is 00:00Z. A string comparison would call a row at 00:30Z earlier than the bound and leave it.
    const account = setup(async () => answer([contraction("kept")]));
    account.state.records = [{ ...contraction("kept"), occurred_at: "2026-12-08T00:30:00Z" }, { ...contraction("deleted-elsewhere"), occurred_at: "2026-12-08T00:30:00Z" }];
    await act(async () => { renderer = TestRenderer.create(React.createElement(function Windowed() { result = useTodayCare({ kinds: ["contraction"], child: "baby", occurred_from: "2026-12-08T10:00:00+10:00", occurred_to: "2026-12-08T11:00:00+00:00" }); return null; })); });
    expect(account.state.records.map((r) => r.id)).toEqual(["kept"]);
  });
});

it("reads nothing while skipped, then a page before the time it's given, kept in this phone's records (contraction timer's earlier days)", async () => {
  const old = { ...care("old-contraction", "baby", "2026-11-20T03:00:00Z"), kind: "contraction" as const, data: { end_at: "2026-11-20T03:00:45Z" } };
  const transport = vi.fn(async (_url: string) => Response.json({ items: [old], total: 1, has_more: false }));
  const account = setup(transport);
  let before: string | undefined;
  function Older() { result = useTodayCare({ kinds: ["contraction"], child: "baby", limit: 500, pages: 5, poll: false, occurred_to: before, skip: !before }); return null; }
  account.state.records = [old];
  await act(async () => { renderer = TestRenderer.create(React.createElement(Older)); });
  expect(transport).not.toHaveBeenCalled();
  expect(result.read).toBe(false);
  // Skipped, it works out nothing, even with rows on this phone it could have shown (Neon on #1096).
  expect(result.all).toEqual([]);
  before = "2026-12-01T00:00:00Z";
  await act(async () => renderer!.update(React.createElement(Older)));
  expect(transport).toHaveBeenCalledTimes(1);
  expect(new URL(transport.mock.calls[0][0]).searchParams.get("occurred_to")).toBe(before);
  expect(result.all.map((row) => row.id)).toEqual(["old-contraction"]);
  expect(account.state.records.map((row) => row.id)).toContain("old-contraction");
});

it("clears the initial offline error when a quiet sync succeeds", async () => {
  setup(vi.fn(async () => page([care("fresh")])).mockResolvedValueOnce(new Response(null, { status: 503 })));
  await mount();
  expect(result.error).toBeTruthy();
  await act(async () => { await result.refresh({ quiet: true }); });
  expect(result.error).toBe("");
  expect(result.rows.map(row => row.id)).toEqual(["fresh"]);
});

it("keeps only matching Stats rows in the vault and flags a paged read even without duplicates", async () => {
  const transport = vi.fn(async (url: string) => new URL(url).searchParams.has("offset")
    ? page([care("last", "a")])
    : Response.json({ items: [care("first", "a"), care("general"), care("other", "b")], total: 5, has_more: true }));
  const account = setup(transport);
  function Stats() {
    result = useTodayCare({ child: "a", accepts: row => row.child_id === "a", pages: 2, poll: false });
    return null;
  }
  await act(async () => { renderer = TestRenderer.create(React.createElement(Stats)); });
  expect(new URL(transport.mock.calls[0][0]).searchParams.get("include_general")).not.toBe("true");
  expect(account.state.records.map(row => row.id).sort()).toEqual(["first", "last"]);
  expect(result.multiPage).toBe(true);
});

it("requests only unassigned records for Stats even with a selected child", async () => {
  const transport = vi.fn(async (_url: string) => page([care("mine"), care("other", "a")]));
  const account = setup(transport);
  account.state.selectedChild = "a";
  function Stats() {
    result = useTodayCare({ child: null, accepts: row => !row.child_id, poll: false });
    return null;
  }
  await act(async () => { renderer = TestRenderer.create(React.createElement(Stats)); });
  const params = new URL(transport.mock.calls[0][0]).searchParams;
  expect(params.get("unassigned")).toBe("true");
  expect(params.has("child_id")).toBe(false);
  expect(result.all.map(row => row.id)).toEqual(["mine"]);
});

it("keeps cached logs when a failed background sync overtakes the initial read", async () => {
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const account = setup(vi.fn(async () => new Response(null, { status: 503 })).mockImplementationOnce(() => pending));
  account.state.records = [care("cached")];
  await mount();
  Object.assign(account, { changeTick: 1 });
  await render();
  await act(async () => finish(page([care("late")])));
  expect(result).toMatchObject({ stale: true, read: false, loading: false });
  expect(result.all.map(row => row.id)).toEqual(["cached"]);
});

it("merges a page once while preserving newer revisions and equal-time ordering", async () => {
  const newer = { ...care("prior"), revision: 4 };
  const incoming = [care("one"), care("two"), { ...newer, revision: 2 }];
  const account = setup(async () => page(incoming));
  account.state.records = [newer, care("older", null, "2026-10-18T00:00:00Z")];
  const expected = currentListRows(account.state, incoming, account.state.laborArrivalVersion).reduce(replaceRecord, account.state.records);
  await mount();
  expect(account.state.records).toEqual(expected);
  expect(account.state.records.find(row => row.id === "prior")?.revision).toBe(4);
});

it("lets in only rows the server changed after the read, inside its window, and none without a server time", () => {
  const row = (updated_at: string, occurred_at = "2026-10-19T00:30:00Z") => ({ ...care("row", null, occurred_at), updated_at });
  const after = arrivedSince("2026-10-19T01:00:00Z", "2026-10-19T00:00:00Z", "2026-10-20T00:00:00Z")!;
  expect(after(row("2026-10-19T01:00:01Z"))).toBe(true);
  expect(after(row("2026-10-19T01:00:00Z"))).toBe(false);
  expect(after(row("2026-10-19T01:00:01Z", "2026-10-18T23:59:00Z"))).toBe(false);
  expect(arrivedSince(null)).toBeUndefined();
  expect(arrivedSince("garbled")).toBeUndefined();
});
