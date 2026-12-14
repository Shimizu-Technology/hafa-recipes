import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type DeviceState, type Mutation } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), params: {} as Record<string, string> }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ router: { push: m.push }, useLocalSearchParams: () => m.params }));
vi.mock("@/components/first-week-sheet", () => ({ FirstWeekSheet: "FirstWeekSheet" }));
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
let view: ReactTestRenderer, records: BabyRecord[] = [routine];
beforeEach(() => {
  records = [routine]; m.params = {};
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const b: any = {
    get records() { return records; },
    state: { ...emptyState(), bootstrap: { generation: 1, children: [] } } as unknown as DeviceState,
    commit: async (write: (state: DeviceState) => DeviceState) => { b.state = write({ ...b.state, records }); },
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

const parent = { generation: 1, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1, access_version: 1 }],
  children: [{ id: "a", name: "Baby A", revision: 1, space_id: "me" }] };
const rows = () => view.root.findAll((n) => String(n.type) === "Row" && n.props.title === "First week");

it("offers a parent the First week starter, and opens its preview only when asked or from Search", async () => {
  m.baby.state = { ...m.baby.state, bootstrap: parent };
  await act(async () => { view = create(<Routines />); });
  expect(rows()).toHaveLength(1);
  expect(view.root.findAll((n) => String(n.type) === "FirstWeekSheet")).toHaveLength(0);
  await act(async () => { rows()[0].props.onPress(); });
  expect(view.root.findByType("FirstWeekSheet" as any).props.child).toBe("a");
  await act(async () => view.unmount());
  m.params = { start: "first-week", child: "a" };
  await act(async () => { view = create(<Routines />); });
  expect(view.root.findByType("FirstWeekSheet" as any).props.child).toBe("a");
  expect(m.baby.state.outbox).toHaveLength(0);
});

it("shows a started list's progress, and its card ticks like any routine", async () => {
  const week = { ...routine, id: "w", title: "First week", child_id: "a", data: { routine_type: "checklist", enabled: false, repeat: "none",
    items: [{ id: "week:papers", label: "Papers", done: true }, { id: "week:visitors", label: "Visitors", done: false }] } } as unknown as BabyRecord;
  records = [routine, week];
  m.baby.state = { ...m.baby.state, bootstrap: parent };
  await act(async () => { view = create(<Routines />); });
  expect(rows()[0].props.detail).toBe("1 of 2 done");
  await act(async () => { rows()[0].props.onPress(); });
  expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "w" } });
  expect(view.root.findAll((n) => String(n.type) === "Copy" && n.props.children === "1 of 2 done")).toHaveLength(1);
  const visitors = view.root.findAll((n) => String(n.type) === "Choice" && n.props.label === "Visitors")[0];
  await act(async () => { await visitors.props.onPress(); });
  expect(m.baby.state.outbox.at(-1).record.data.items[1].done).toBe(true);
  // Recovery wins the commit race while the old control is still visible.
  records = [];
  const recovery = { ...m.baby.state.outbox[0], error: "Review", record: { ...week, id: "copy", child_id: null } };
  m.baby.state.outbox = [recovery];
  await act(async () => { await visitors.props.onPress(); });
  expect(m.baby.state.outbox).toEqual([recovery]);
  expect(view.root.findAll(n => String(n.type) === "Notice" && n.props.error)).toHaveLength(1);
});

it("gives a caregiver no starter, only a list a parent started", async () => {
  m.baby.state = { ...m.baby.state, bootstrap: { ...parent, spaces: [...parent.spaces, { id: "fam", kind: "family", role: "caregiver", generation: 1, access_version: 1 }],
    children: [{ id: "a", name: "Baby A", revision: 1, space_id: "fam" }] } };
  await act(async () => { view = create(<Routines />); });
  expect(rows()).toHaveLength(0);
});
