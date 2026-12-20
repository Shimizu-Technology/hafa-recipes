import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState } from "./models";
import { answer, day } from "./care-stats-fixtures";
import type { StatsChoice } from "./care-stats";

const mock = vi.hoisted(() => ({ baby: null as any, appState: "active", listeners: new Set<(state: string) => void>() }));
vi.mock("react-native", () => ({ AppState: { get currentState() { return mock.appState; }, addEventListener: (_: string, listener: (state: string) => void) => { mock.listeners.add(listener); return { remove: () => mock.listeners.delete(listener) }; } } }));
vi.mock("expo-router", async () => { const { useEffect } = await import("react"); return { useFocusEffect: (effect: () => void | (() => void)) => useEffect(effect, [effect]) }; });
vi.mock("./context", () => ({ useBaby: () => mock.baby }));
import { statsChangeWaitMs, useCareStats } from "./use-care-stats";

const seven: StatsChoice = { range: "7d" }, rolling: StatsChoice = { range: "24h" };
let renderer: ReactTestRenderer | undefined, shown: ReturnType<typeof useCareStats>;
function Probe({ choice, child = "baby" }: { choice: StatsChoice | null; child?: string }) { shown = useCareStats(choice, child); return null; }
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
async function mount(choice: StatsChoice | null) { await act(async () => { renderer = create(<Probe choice={choice} />); }); await settle(); }
const careStats = () => mock.baby.api.careStats as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.useFakeTimers({ now: new Date("2026-11-04T04:14:00Z") });
  mock.appState = "active"; mock.listeners.clear();
  mock.baby = { owner: "owner", state: { ...emptyState(), bootstrap: { generation: 1, profile: { timezone: "Pacific/Guam" } } }, api: { careStats: vi.fn(async () => answer([day("2026-11-04", true)], "24h")) } };
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("keeps the time of its read, and has no error when it's fresh", async () => {
  await mount(seven);
  expect(shown.stats).toBeTruthy();
  expect(shown.error).toBeUndefined();
  expect(shown.fetchedAt).toEqual(new Date("2026-11-04T04:14:00Z"));
});
it("reads a rolling 24 hours again as the window moves, but only while the app is in front", async () => {
  await mount(rolling);
  expect(careStats()).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(careStats()).toHaveBeenCalledTimes(2);
  expect(shown.fetchedAt).toEqual(new Date("2026-11-04T04:15:00Z"));
  mock.appState = "background";
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(careStats()).toHaveBeenCalledTimes(2);
});
it("says it's reading again when its range comes back, while it still has the old answer", async () => {
  await mount(rolling);
  expect(shown.reading).toBe(false);
  const show = (choice: StatsChoice | null) => act(async () => { renderer!.update(<Probe choice={choice} />); });
  await show(null);
  expect(shown.reading).toBe(false);
  let arrive = (_: unknown) => {};
  careStats().mockImplementationOnce(() => new Promise((resolve) => { arrive = resolve; }));
  await act(async () => { vi.setSystemTime(new Date("2026-11-04T04:20:00Z")); });
  await show(rolling);
  expect(shown).toMatchObject({ loading: false, reading: true, fetchedAt: new Date("2026-11-04T04:14:00Z") });
  await act(async () => arrive(answer([day("2026-11-04", true)], "24h")));
  expect(shown).toMatchObject({ reading: false, fetchedAt: new Date("2026-11-04T04:20:00Z") });
});
it("leaves calendar ranges alone between reads", async () => {
  await mount(seven);
  await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
  expect(careStats()).toHaveBeenCalledTimes(1);
});
it("reads again on coming back to the app, so numbers from hours ago don't sit there unmarked", async () => {
  await mount(seven);
  await act(async () => { for (const listener of mock.listeners) listener("active"); });
  await settle();
  expect(careStats()).toHaveBeenCalledTimes(2);
});
it("keeps the last numbers and their time when a read fails, with the reason", async () => {
  await mount(seven);
  const first = shown.stats;
  careStats().mockRejectedValueOnce(Error("You're offline."));
  await vi.setSystemTime(new Date("2026-11-04T05:00:00Z"));
  await act(async () => { await shown.refresh(); });
  expect(shown.stats).toBe(first);
  expect(shown.error).toBe("You're offline.");
  expect(shown.fetchedAt).toEqual(new Date("2026-11-04T04:14:00Z"));
});
it("has nothing to show for another baby's range, however fresh the last one was", async () => {
  await mount(seven);
  careStats().mockRejectedValueOnce(Error("You're offline."));
  await act(async () => { renderer!.update(<Probe choice={seven} child="sister" />); });
  await settle();
  expect(shown.stats).toBeUndefined();
  expect(shown.fetchedAt).toBeUndefined();
  expect(shown.error).toBe("You're offline.");
});
it("reads again when the queue changes, even if it's the same length", async () => {
  mock.baby.state = { ...mock.baby.state, outbox: [{ id: "one" }] };
  await mount(seven);
  mock.baby = { ...mock.baby, state: { ...mock.baby.state, outbox: [{ id: "two" }] } };
  await act(async () => { renderer!.update(<Probe choice={seven} />); });
  await settle();
  expect(careStats()).toHaveBeenCalledTimes(2);
});
it("requires a fresh answer after the outbox drains, even if the last successful read also saw an empty queue", async () => {
  await mount(seven);
  const initial = shown.stats;
  expect(shown.queueCurrent).toBe(true);
  careStats().mockImplementationOnce(() => new Promise(() => undefined));
  mock.baby.state.outbox = [{ id: "queued" }];
  await act(async () => renderer!.update(<Probe choice={seven} />));
  expect(shown.queueCurrent).toBe(false);

  const latest = answer([day("2026-11-04", true)]);
  let finish!: (stats: typeof latest) => void;
  careStats().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  mock.baby.state.outbox = [];
  await act(async () => renderer!.update(<Probe choice={seven} />));
  expect(shown.stats).toBe(initial);
  expect(shown.queueCurrent).toBe(false);
  await act(async () => finish(latest));
  expect(shown.stats).toBe(latest);
  expect(shown.queueCurrent).toBe(true);
});

it("doesn't show a time zone's old days after the family's clock changes", async () => {
  await mount(seven);
  careStats().mockImplementationOnce(() => new Promise(() => undefined));
  mock.baby = { ...mock.baby, state: { ...mock.baby.state, bootstrap: { generation: 1, profile: { timezone: "Asia/Tokyo" } } } };
  await act(async () => { renderer!.update(<Probe choice={seven} />); });
  expect(shown.stats).toBeUndefined();
});

describe("when another phone's changes arrive (changeTick)", () => {
  const arrive = async (tick: number) => { mock.baby = { ...mock.baby, changeTick: tick }; await act(async () => { renderer!.update(<Probe choice={seven} />); }); };
  it("reads again once a burst of them settles, not once for each", async () => {
    await mount(seven);
    expect(careStats()).toHaveBeenCalledTimes(1);
    await arrive(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    await arrive(2);
    await arrive(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(statsChangeWaitMs - 1); });
    expect(careStats()).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(careStats()).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(careStats()).toHaveBeenCalledTimes(2);
  });
  it("shows the other phone's numbers without leaving and coming back", async () => {
    await mount(seven);
    const later = answer([day("2026-11-04", true)]);
    careStats().mockResolvedValueOnce(later);
    await arrive(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(statsChangeWaitMs); });
    expect(shown.stats).toBe(later);
  });
  it("waits for the app to be in front", async () => {
    await mount(seven);
    mock.appState = "background";
    await arrive(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(statsChangeWaitMs * 2); });
    expect(careStats()).toHaveBeenCalledTimes(1);
  });
  it("drops the waiting read when another read goes first, so the numbers aren't fetched twice", async () => {
    await mount(seven);
    await arrive(1);
    await act(async () => { for (const listener of mock.listeners) listener("active"); });
    await settle();
    expect(careStats()).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(statsChangeWaitMs * 2); });
    expect(careStats()).toHaveBeenCalledTimes(2);
  });
  it("drops the waiting read on leaving Stats", async () => {
    await mount(seven);
    await arrive(1);
    await act(async () => renderer?.unmount());
    renderer = undefined;
    await act(async () => { await vi.advanceTimersByTimeAsync(statsChangeWaitMs * 2); });
    expect(careStats()).toHaveBeenCalledTimes(1);
  });
  it("reads nothing with no range chosen", async () => {
    await mount(null);
    await act(async () => { renderer!.update(<Probe choice={null} />); });
    mock.baby = { ...mock.baby, changeTick: 1 };
    await act(async () => { renderer!.update(<Probe choice={null} />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(statsChangeWaitMs); });
    expect(careStats()).not.toHaveBeenCalled();
  });
});

describe("Doctor Summary's check of the totals before sharing (an asked-for read)", () => {
  const arrive = async (tick: number) => { mock.baby = { ...mock.baby, changeTick: tick }; await act(async () => { renderer!.update(<Probe choice={seven} />); }); };
  it("isn't taken over by a read for another phone's changes, which goes once it's back", async () => {
    await mount(seven);
    const checked = answer([day("2026-11-04", true)]);
    let finish!: (stats: typeof checked) => void;
    careStats().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    let verified: unknown = "pending";
    await act(async () => { void shown.refresh().then((stats) => { verified = stats; }); });
    expect(careStats()).toHaveBeenCalledTimes(2);
    // Another phone's change arrives while the check is out, and its wait runs out first.
    await arrive(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(statsChangeWaitMs * 2); });
    expect(careStats()).toHaveBeenCalledTimes(2);
    await act(async () => finish(checked));
    expect(verified).toBe(checked);
    expect(shown.stats).toBe(checked);
    // Then the numbers are read again for the change that waited.
    await act(async () => { await vi.advanceTimersByTimeAsync(statsChangeWaitMs); });
    expect(careStats()).toHaveBeenCalledTimes(3);
  });
  it("still answers when it goes out after a read for changes already started", async () => {
    await mount(seven);
    careStats().mockImplementationOnce(() => new Promise(() => undefined));
    await arrive(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(statsChangeWaitMs); });
    expect(careStats()).toHaveBeenCalledTimes(2);
    const checked = answer([day("2026-11-04", true)]);
    careStats().mockResolvedValueOnce(checked);
    let verified: unknown;
    await act(async () => { verified = await shown.refresh(); });
    expect(verified).toBe(checked);
  });
});
