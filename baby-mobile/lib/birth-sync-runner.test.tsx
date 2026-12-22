import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ baby: null as any }));
vi.mock("react-native", () => ({ AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}` }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("../lib/running-feed", () => ({ undoWindow: () => 20_500 }));
import { BirthSyncRunner } from "../components/birth-sync-runner";
import { emptyState, type Child, type DeviceState } from "./models";

const child = { id: "c", name: "Mia", birth_date: "2026-12-08", space_id: "fam", details: { hospital: { hep_b: true } } } as unknown as Child;

describe("the Birth record's background pass (review #4)", () => {
  let renderer: ReactTestRenderer | undefined;
  function setup(extra: Partial<DeviceState> = {}) {
    let state = { ...emptyState(), ...extra, bootstrap: { generation: 4, profile: { timezone: "UTC" }, children: [child], spaces: [{ id: "fam", kind: "family", role: "parent", generation: 1 }] } } as unknown as DeviceState;
    m.baby = { ready: true, online: true, syncing: false, error: "", unreachable: false, records: [], bootstrapFresh: () => true, get state() { return state; }, latest: () => state, sync: vi.fn(async () => undefined),
      commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { state = change(state); }) };
  }
  const draw = async (change: Record<string, unknown> = {}) => {
    Object.assign(m.baby, change);
    await act(async () => { if (renderer) renderer.update(<BirthSyncRunner />); else renderer = create(<BirthSyncRunner />); });
  };
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); setup(); });
  afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

  it("waits for a whole sync pass after the profile is read, so the other phone's rows are in first", async () => {
    await draw();
    expect(m.baby.commit).not.toHaveBeenCalled();
    await draw({ syncing: true });
    expect(m.baby.commit).not.toHaveBeenCalled();
    await draw({ syncing: false });
    expect(m.baby.commit).toHaveBeenCalledTimes(1);
    expect(m.baby.state.outbox.map((change: any) => change.record.title)).toEqual(["Hep B"]);
  });
  it("waits while offline, or while pages or a reset are still to come", async () => {
    await draw({ online: false, syncing: true });
    await draw({ syncing: false });
    expect(m.baby.commit).not.toHaveBeenCalled();
    setup({ changes: { cursor: {}, access: {}, more: true } });
    await act(async () => renderer!.unmount()); renderer = undefined;
    await draw({ syncing: true });
    await draw({ syncing: false });
    expect(m.baby.commit).not.toHaveBeenCalled();
    setup({ changes: { cursor: {}, access: {}, resync: ["fam"] } });
    await act(async () => renderer!.unmount()); renderer = undefined;
    await draw({ syncing: true });
    await draw({ syncing: false });
    expect(m.baby.commit).not.toHaveBeenCalled();
  });
  it("doesn't count a pass that failed, and runs after the next clean one", async () => {
    await draw({ syncing: true });
    await draw({ syncing: false, error: "Couldn’t sync — retrying" });
    await draw({ error: "" });
    expect(m.baby.commit).not.toHaveBeenCalled();
    await draw({ syncing: true, unreachable: true });
    await draw({ syncing: false });
    expect(m.baby.commit).not.toHaveBeenCalled();
    await draw({ syncing: true, unreachable: false });
    await draw({ syncing: false });
    expect(m.baby.commit).toHaveBeenCalledTimes(1);
  });

  describe("a birth just saved here waits out Undo on the monotonic clock (D4 review round 2)", () => {
    const birth = { id: "b1", generation: 4, type: "child_birth", child_id: "c", birth_date: "2026-12-08", previous: null, details: { hospital: { hep_b: true } } };
    let clock = 0;
    async function landedAfterUndoShows() {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      vi.setSystemTime(new Date("2026-12-09T10:00:00Z"));
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      clock = 1000;
      setup({ outbox: [birth] as never });
      await draw({ syncing: true });
      await draw({ syncing: false });
      // It reached the API: no longer queued, but Undo is still on screen.
      await act(async () => { await m.baby.commit((state: DeviceState) => ({ ...state, outbox: [] })); });
      m.baby.commit.mockClear();
    }
    it("a wall clock corrected forward doesn't end the wait early", async () => {
      await landedAfterUndoShows();
      clock = 6000;
      vi.setSystemTime(new Date("2026-12-09T11:00:00Z"));
      await draw({ records: [] });
      expect(m.baby.commit).not.toHaveBeenCalled();
      clock = 21_600;
      await act(async () => { vi.advanceTimersByTime(16_000); });
      expect(m.baby.commit).toHaveBeenCalledTimes(1);
    });
    it("sees a birth the screen still shows queued that landed before the pass looked", async () => {
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      clock = 1000;
      setup();
      const shown = { ...m.baby.state, outbox: [birth] };
      Object.defineProperty(m.baby, "state", { get: () => shown, configurable: true });
      await draw({ syncing: true });
      await draw({ syncing: false });
      expect(m.baby.commit).not.toHaveBeenCalled();
    });
    it("a wall clock corrected back doesn't stall it", async () => {
      await landedAfterUndoShows();
      vi.setSystemTime(new Date("2026-11-09T10:00:00Z"));
      clock = 21_600;
      await act(async () => { vi.advanceTimersByTime(20_600); });
      expect(m.baby.commit).toHaveBeenCalledTimes(1);
    });
  });
  it("starts over after the profile goes stale (a reconnect)", async () => {
    await draw({ syncing: true });
    await draw({ syncing: false, bootstrapFresh: () => false });
    await draw({ bootstrapFresh: () => true });
    expect(m.baby.commit).not.toHaveBeenCalled();
  });
});
