import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ baby: null as any, days: undefined as any, total: undefined as any }));
vi.mock("react-native", () => ({ AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) } }));
vi.mock("expo-router", async () => {
  const { useEffect } = await import("react");
  return { useFocusEffect: (fn: () => void) => useEffect(fn, [fn]) };
});
vi.mock("./context", () => ({ useBaby: () => mock.baby }));
import { dayOverlay } from "./care-summary";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { useCareSummary, useDeleted, sendingMs, summaryPollMs } from "./use-care-summary";

const day = (feeds: number) => ({ days: [{ date: "2026-11-05", feeding: { count: feeds }, diapers: { count: 0, pee: 0, poo: 0, dry: 0 }, sleep: { total_minutes: 0 }, dots: [] }] });
const row = (id: string, kind: "feeding" | "diaper" = "feeding", data: BabyRecord["data"] = {}) =>
  ({ ...optimisticRecord({ id, kind, title: "", body: "", child_id: "baby", occurred_at: "2026-11-05T01:00:00Z", data }), revision: 1 }) as BabyRecord;
const save = (record: BabyRecord, id = `s-${record.id}`): Mutation => ({ id, generation: 1, type: "save", record, files: [] });
const phone = (records: BabyRecord[], outbox: Mutation[] = []) => ({ ...emptyState(), records, outbox, bootstrap: { generation: 1 } }) as unknown as DeviceState;
function Probe() {
  const summary = useCareSummary("baby", "2026-11-05", "2026-11-05", { poll: true });
  mock.days = summary.days;
  mock.total = dayOverlay(mock.baby.state, "baby", "UTC", new Date("2026-11-05T10:00:00Z"), summary.known)(summary.days?.["2026-11-05"], "2026-11-05");
  return null;
}
const show = async (state: DeviceState) => { mock.baby = { ...mock.baby, state }; await act(async () => { renderer ? renderer.update(<Probe />) : renderer = create(<Probe />); }); };
let renderer: ReactTestRenderer | undefined;
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("doesn't let an older answer overwrite a newer one", async () => {
  const answers: ((value: unknown) => void)[] = [];
  mock.baby = { owner: "o", state: phone([]), api: { careSummary: vi.fn(() => new Promise((yes) => answers.push(yes))) } };
  await act(async () => { renderer = create(<Probe />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(summaryPollMs); });
  expect(answers).toHaveLength(2);
  // The second question is answered first, with the newer totals. The first then arrives late.
  await act(async () => { answers[1](day(5)); });
  expect(mock.days["2026-11-05"].feeding.count).toBe(5);
  await act(async () => { answers[0](day(1)); });
  expect(mock.days["2026-11-05"].feeding.count).toBe(5);
});

it("still shows an answer when a newer question is slow, rather than waiting on every poll", async () => {
  const answers: ((value: unknown) => void)[] = [];
  mock.baby = { owner: "o", state: phone([]), api: { careSummary: vi.fn(() => new Promise((yes) => answers.push(yes))) } };
  await act(async () => { renderer = create(<Probe />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(summaryPollMs); });
  await act(async () => { answers[0](day(1)); });
  expect(mock.days["2026-11-05"].feeding.count).toBe(1);
  await act(async () => { answers[1](day(2)); });
  expect(mock.days["2026-11-05"].feeding.count).toBe(2);
});

it("reads when changes arrive instead of on a timer, once the app fetches changes", async () => {
  const careSummary = vi.fn(async () => day(1));
  mock.baby = { owner: "o", changeTick: 0, state: { records: [], outbox: [], bootstrap: { generation: 1, spaces: [{ id: "p" }] } }, api: { careSummary } };
  await act(async () => { renderer = create(<Probe />); });
  expect(careSummary).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(summaryPollMs * 2); });
  expect(careSummary).toHaveBeenCalledTimes(1);
  mock.baby = { ...mock.baby, changeTick: 1 };
  await act(async () => { renderer!.update(<Probe />); });
  expect(careSummary).toHaveBeenCalledTimes(2);
});

it("counts a new log once all the way: queued, sent, and then in the API's answer", async () => {
  const answers: ((value: unknown) => void)[] = [], feed = row("b"), first = row("a");
  mock.baby = { owner: "o", api: { careSummary: vi.fn(() => new Promise((yes) => answers.push(yes))) } };
  await show(phone([first]));
  await act(async () => { answers[0](day(1)); });
  expect(mock.total.feeding.count).toBe(1);
  // Logged: nothing is asked beside its own save, whose answer could already have it.
  await show(phone([first], [save(feed)]));
  expect([mock.total.feeding.count, answers.length]).toEqual([2, 1]);
  await show(phone([first, feed]));
  expect([mock.total.feeding.count, answers.length]).toEqual([2, 2]);
  await act(async () => { answers[1](day(2)); });
  expect(mock.total.feeding.count).toBe(2);
});

it("keeps a feed with a second change queued behind it, and an edit followed by a delete, right until the next answer", async () => {
  const answers: ((value: unknown) => void)[] = [], feed = row("b"), wet = row("d", "diaper", { type: "wet" }), dirty = row("d", "diaper", { type: "dirty" });
  mock.baby = { owner: "o", api: { careSummary: vi.fn(() => new Promise((yes) => answers.push(yes))) } };
  await show(phone([wet]));
  await act(async () => { answers[0]({ days: [{ ...day(0).days[0], diapers: { count: 1, pee: 1, poo: 0, dry: 0 } }] }); });
  await show(phone([wet], [save(feed), save(feed, "again"), save(dirty)]));
  await show(phone([wet, feed], [save(feed, "again"), save(dirty)]));
  expect(mock.total.feeding.count).toBe(1);
  await show(phone([dirty, feed], [{ id: "x", generation: 1, type: "delete", record: dirty }]));
  expect(mock.total).toMatchObject({ feeding: { count: 1 }, diapers: { count: 0, pee: 0, poo: 0, dry: 0 } });
  await show(phone([feed]));
  expect(mock.total).toMatchObject({ feeding: { count: 1 }, diapers: { count: 0, pee: 0, poo: 0, dry: 0 } });
  // Nor does an answer that already left out the deleted diaper take it away twice.
  await act(async () => { answers.at(-1)!(day(1)); });
  expect(mock.total).toMatchObject({ feeding: { count: 1 }, diapers: { count: 0, pee: 0 } });
});

it("drops an answer asked before one change left and another joined, though the queue is as long as it was", async () => {
  const answers: ((value: unknown) => void)[] = [], first = row("a"), second = row("b");
  mock.baby = { owner: "o", api: { careSummary: vi.fn(() => new Promise((yes) => answers.push(yes))) } };
  await show(phone([], [save(first)]));
  await show(phone([first], [save(second)]));
  await act(async () => { answers[0](day(0)); });
  expect(mock.total.feeding.count).toBe(2);
  await act(async () => { answers[1](day(1)); });
  expect(mock.total.feeding.count).toBe(2);
});

it("adds nothing for an older entry whose delete was taken back, once this phone holds it", async () => {
  const old = row("old");
  mock.baby = { owner: "o", api: { careSummary: vi.fn(async () => day(3)) } };
  // On the page from its own read, but not one this phone keeps.
  await show(phone([]));
  await show(phone([], [{ id: "x", generation: 1, type: "delete", record: old }]));
  expect(mock.total.feeding.count).toBe(2);
  await show(phone([]));
  await show(phone([old]));
  expect(mock.total.feeding.count).toBe(3);
  await show(phone([old], [{ id: "y", generation: 1, type: "delete", record: old }]));
  expect(mock.total.feeding.count).toBe(2);
});

it("still reads the day when a new log can't go yet", async () => {
  const careSummary = vi.fn(async () => day(4));
  mock.baby = { owner: "o", changeTick: 0, api: { careSummary } };
  await show(phone([]));
  await show(phone([], [save(row("b"))]));
  await act(async () => { await vi.advanceTimersByTimeAsync(sendingMs); });
  expect(careSummary).toHaveBeenCalledTimes(2);
  expect(mock.total.feeding.count).toBe(5);
});

it("forgets a delete taken back with Undo, but remembers one that synced", async () => {
  let gone!: ReadonlySet<string>;
  function Deleted() { gone = useDeleted(); return null; }
  const row = { id: "nap" }, other = { id: "diaper" },
    remove = (record: { id: string }) => ({ id: `d-${record.id}`, type: "delete", record });
  mock.baby = { state: { records: [row, other], outbox: [remove(row), remove(other)] } };
  await act(async () => { renderer = create(<Deleted />); });
  expect([...gone]).toEqual(["nap", "diaper"]);
  // Undo takes the nap's delete out of the queue and the entry is still here; the diaper's synced, which removes the entry too.
  mock.baby = { state: { records: [row], outbox: [] } };
  await act(async () => { renderer!.update(<Deleted />); });
  expect([...gone]).toEqual(["diaper"]);
});
