import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type DeviceState, type Mutation } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), replace: vi.fn(), setParams: vi.fn(), params: {} as Record<string, string> }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ router: { push: m.push, replace: m.replace, setParams: m.setParams }, useLocalSearchParams: () => m.params }));
vi.mock("@/components/first-week-sheet", () => ({ FirstWeekSheet: "FirstWeekSheet" }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/components/child-filter", () => ({ ChildFilter: "ChildFilter", everyBaby: "all" }));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus" }));
vi.mock("../components/tab-stack", () => ({ HeaderPill: "HeaderPill" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Choice: "Choice", Copy: "Copy", Empty: "Empty", 
  Notice: "Notice", Row: "Row", Screen: "Screen", Section: "Section" }));
import Routines from "../app/routines";

const routine = { id: "r", kind: "routine", title: "Evening wind-down", body: "", child_id: null, occurred_at: "2026-11-15T00:00:00.000Z", revision: 1,
  created_at: "", updated_at: "", data: { routine_type: "checklist", enabled: false, repeat: "none",
    items: [{ id: "a", label: "Bath", done: false }, { id: "b", label: "Story", done: false }] } } as unknown as BabyRecord;
let view: ReactTestRenderer, records: BabyRecord[] = [routine];
beforeEach(() => {
  records = [routine]; m.params = {}; m.push.mockClear(); m.replace.mockClear(); m.setParams.mockClear();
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

describe("on one child (#1206)", () => {
  const ana = { id: "ana", name: "Ana", revision: 1, space_id: "me", birth_date: "2026-11-01" }, kai = { id: "kai", name: "Kai", revision: 1, space_id: "me", birth_date: "2024-03-01" };
  const hers = { ...routine, id: "hers", title: "Ana's bath", child_id: "ana" } as BabyRecord, his = { ...routine, id: "his", title: "Kai's bedtime", child_id: "kai" } as BabyRecord;
  const titles = () => view.root.findAll((n) => String(n.type) === "Copy" && n.props.kind === "heading").map((n) => n.props.children);
  const said = () => view.root.findAll((n) => String(n.type) === "Copy" && n.props.kind === "small").map((n) => n.props.children);
  const tapCreate = () => view.root.findByType("Screen" as any).props.action.props.onPress();
  beforeEach(() => {
    records = [routine, hers, his];
    m.baby.state = { ...m.baby.state, selectedChild: "kai", bootstrap: { ...parent, children: [ana, kai] } };
  });

  it("shows that child's lists and those for no baby, says whose, switches in place and writes for that child", async () => {
    m.params = { child: "ana" };
    await act(async () => { view = create(<Routines />); });
    expect(titles()).toEqual(["Evening wind-down", "Ana's bath"]);
    expect(said()).toContain("Lists for Ana, and those for no baby in particular.");
    const chips = view.root.findByType("ChildFilter" as any);
    expect(chips.props.chosen).toBe("ana");
    chips.props.onChoose("kai");
    expect(m.setParams).toHaveBeenCalledWith({ child: "kai" });
    // Everything stays offered here, as this page's own choice.
    chips.props.onChoose("");
    expect(m.setParams).toHaveBeenLastCalledWith({ child: "all" });
    await act(async () => { tapCreate(); });
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "routine", startFor: "ana" } });
    // Today's choice is left as it was.
    expect(m.baby.state.selectedChild).toBe("kai");
  });

  it("leaves a kept routine draft with the baby it was started for", async () => {
    m.params = { child: "ana" };
    m.baby.state = { ...m.baby.state, drafts: { "new:routine": { id: "d", kind: "routine", child_id: "kai" } } };
    await act(async () => { view = create(<Routines />); });
    await act(async () => { tapCreate(); });
    // Only `startFor`, which never moves Kai's kept draft to Ana.
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "routine", startFor: "ana" } });
  });

  it("with Everything chosen on a page opened for one baby, shows every baby's, whoever Today shows", async () => {
    m.params = { child: "all" };
    await act(async () => { view = create(<Routines />); });
    expect(titles()).toEqual(["Evening wind-down", "Ana's bath", "Kai's bedtime"]);
    expect(said()).toContain("Every baby’s lists, and those for no baby in particular.");
    expect(view.root.findByType("ChildFilter" as any).props.chosen).toBeNull();
    await act(async () => { tapCreate(); });
    // Create says Everything, so the new list starts for no baby, not Kai, Today's.
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "routine", startFor: "all" } });
  });

  it("starts a list for no child when Everything is selected globally", async () => {
    m.baby.state.selectedChild = null;
    m.params = {};
    await act(async () => { view = create(<Routines />); });
    await act(async () => { tapCreate(); });
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "routine", startFor: "all" } });
  });

  it("keeps the baby chips on one scrolling row at standard text size, so names never wrap the lists down (UI-01)", async () => {
    m.params = { child: "ana" };
    await act(async () => { view = create(<Routines />); });
    expect(view.root.findByType("ChildFilter" as any).props.scroll).toBe(true);
    await act(async () => view.unmount());
    // Unscoped, Create still starts as before, with nothing said.
    m.params = {};
    await act(async () => { view = create(<Routines />); });
    expect(view.root.findByType("ChildFilter" as any).props.scroll).toBe(true);
    await act(async () => { tapCreate(); });
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "routine" } });
  });

  it("keeps a sibling's list called Hospital bag that baby's, not the shortcut's", async () => {
    const bag = { ...routine, id: "bag", title: "Hospital bag", child_id: null } as BabyRecord, kais = { ...routine, id: "kbag", title: "Hospital bag", child_id: "kai" } as BabyRecord;
    records = [bag, kais];
    m.params = { child: "ana" };
    await act(async () => { view = create(<Routines />); });
    const shortcut = view.root.findAll((n) => String(n.type) === "Row" && n.props.title === "Hospital bag")[0];
    expect(shortcut.props.detail).toMatch(/^No child assigned · /);
    expect(titles()).toEqual([]);
    await act(async () => view.unmount());
    m.params = { child: "kai" };
    await act(async () => { view = create(<Routines />); });
    // Kai's is his own list, with his name on it, beside the bag for no baby.
    expect(titles()).toEqual(["Hospital bag"]);
    expect(said()).toContain("Kai");
  });

  it("says when it's every baby's", async () => {
    m.baby.state = { ...m.baby.state, selectedChild: null };
    await act(async () => { view = create(<Routines />); });
    expect(titles()).toEqual(["Evening wind-down", "Ana's bath", "Kai's bedtime"]);
    expect(said()).toContain("Every baby’s lists, and those for no baby in particular.");
    expect(said()).toEqual(expect.arrayContaining(["No child assigned", "Ana", "Kai"]));
  });

  it("distinguishes identical routine titles for siblings with the same name", async () => {
    records = [hers, his].map(row => ({ ...row, title: "Bedtime" }));
    m.baby.state = { ...m.baby.state, selectedChild: null, bootstrap: { ...parent, children: [ana, { ...kai, name: "Ana" }] } };
    await act(async () => { view = create(<Routines />); });
    expect(said()).toEqual(expect.arrayContaining(["Ana · Born 2026-11-01", "Ana · Born 2024-03-01"]));
  });

  it("tells same-named siblings born the same day apart too", async () => {
    records = [hers, his].map(row => ({ ...row, title: "Bedtime" }));
    m.baby.state = { ...m.baby.state, selectedChild: null, bootstrap: { ...parent, children: [ana, { ...kai, name: "Ana", birth_date: ana.birth_date }] } };
    await act(async () => { view = create(<Routines />); });
    expect(said()).toEqual(expect.arrayContaining(["Ana · Born 2026-11-01 · Profile 1", "Ana · Born 2026-11-01 · Profile 2"]));
  });

  it("keeps Search's child after the First week preview closes", async () => {
    m.params = { start: "first-week", child: "ana" };
    await act(async () => { view = create(<Routines />); });
    await act(async () => { view.root.findByType("FirstWeekSheet" as any).props.onClose(); });
    expect(m.setParams).toHaveBeenCalledWith({ start: undefined });
  });

  it("a missing or no-longer-shared child shows no lists and offers them all", async () => {
    m.params = { child: "gone" };
    await act(async () => { view = create(<Routines />); });
    expect(titles()).toEqual([]);
    expect(view.root.findByType("Notice" as any).props.children).toContain("no longer available");
    await act(async () => { view.root.findByType("Button" as any).props.onPress(); });
    expect(m.replace).toHaveBeenCalledWith("/routines");
  });
});
