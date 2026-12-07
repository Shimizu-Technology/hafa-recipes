import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type DeviceState, type Mutation } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, push: vi.fn() }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/components/child-filter", () => ({ ChildFilter: "ChildFilter" }));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Choice: "Choice", Copy: "Copy", Empty: "Empty", HeaderAction: "HeaderAction",
  Notice: "Notice", Row: "Row", Screen: "Screen", Section: "Section" }));
import Routines from "../app/routines";

const routine = { id: "r", kind: "routine", title: "Evening wind-down", body: "", child_id: null, occurred_at: "2026-11-15T00:00:00.000Z", revision: 1,
  created_at: "", updated_at: "", data: { routine_type: "checklist", enabled: false, repeat: "none",
    items: [{ id: "a", label: "Bath", done: false }, { id: "b", label: "Story", done: false }] } } as unknown as BabyRecord;
let view: ReactTestRenderer;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const b: any = {
    get records() { return [routine]; },
    state: { ...emptyState(), bootstrap: { generation: 1, children: [] } } as unknown as DeviceState,
    queue: vi.fn(async (mutation: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, mutation] }; }), sync: vi.fn(async () => {}),
  };
  m.baby = b;
});
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

it("keeps what needs her up top and the quiet line after the list, so ticking an item moves none of them (UI-07)", async () => {
  await act(async () => { view = create(<Routines />); });
  expect(view.root.findAll((n) => String(n.type) === "SyncStatus").map((n) => n.props.only)).toEqual(["alerts", "line"]);
  const tree = JSON.stringify(view.toJSON(), (key, value) => (key === "action" ? undefined : value));
  expect(tree.indexOf("SyncStatus")).toBeLessThan(tree.indexOf("Bath"));
  expect(tree.lastIndexOf("SyncStatus")).toBeGreaterThan(tree.indexOf("Story"));
  // Ticking one queues it, which is when the quiet line says "Saved on this phone".
  await act(async () => { await view.root.findAll((n) => String(n.type) === "Choice")[0].props.onPress(); });
  expect(m.baby.state.outbox).toHaveLength(1);
});
