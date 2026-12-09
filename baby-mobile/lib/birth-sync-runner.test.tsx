import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ baby: null as any }));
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
    m.baby = { ready: true, online: true, syncing: false, records: [], bootstrapFresh: () => true, get state() { return state; }, latest: () => state, sync: vi.fn(async () => undefined),
      commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { state = change(state); }) };
  }
  const draw = async (change: Record<string, unknown> = {}) => {
    Object.assign(m.baby, change);
    await act(async () => { if (renderer) renderer.update(<BirthSyncRunner />); else renderer = create(<BirthSyncRunner />); });
  };
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); setup(); });
  afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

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
  it("starts over after the profile goes stale (a reconnect)", async () => {
    await draw({ syncing: true });
    await draw({ syncing: false, bootstrapFresh: () => false });
    await draw({ bootstrapFresh: () => true });
    expect(m.baby.commit).not.toHaveBeenCalled();
  });
});
