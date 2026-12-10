import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type Child, type DeviceState } from "./models";
import { addMutation, pendingRecords } from "./outbox";
import { expectNothingAboveMoves } from "./expect-ui07";

const NOW = "2026-12-09T12:30:00.000Z"; // 10:30 PM in Guam
const m = vi.hoisted(() => ({ baby: null as any, toast: vi.fn(), push: vi.fn(), params: {} as Record<string, string>, n: 0, drawn: () => undefined as void, reader: false }));
vi.mock("react-native", () => ({ View: "View", Modal: "Modal", Platform: { OS: "ios" }, useWindowDimensions: () => ({ fontScale: 1 }),
  AccessibilityInfo: { isScreenReaderEnabled: async () => m.reader } }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("../components/detail-chrome", () => ({ ActionSheet: "ActionSheet", MenuButton: "MenuButton" }));
vi.mock("@/components/category-picker", () => ({ CategoryPicker: "CategoryPicker" }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: () => ({}) }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${++m.n}` }));
vi.mock("expo-router", () => ({ router: { push: m.push, back: vi.fn() }, useLocalSearchParams: () => m.params }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("../components/care-glance", () => ({ useMinuteClock: () => new Date(NOW) }));
vi.mock("../components/date-field", () => ({ DateField: "DateField" }));
const ui = vi.hoisted(() => () => ({ Button: "Button", Card: "Card", Copy: "Copy", Field: "Field", Grouped: "Grouped", Notice: "Notice", Row: "Row", Screen: "Screen",
  Section: "Section", tap: () => undefined, useToast: () => m.toast, useColors: () => ({ scrim: "black" }) }));
vi.mock("@/components/ui", ui);
vi.mock("../components/ui", ui);
import BirthDay from "../app/birth-day";
import { BirthTimeline } from "../components/birth-day";

const expecting = { id: "c", name: "Mia", space_id: "fam", birth_date: null, due_date: "2026-12-10", details: {} } as unknown as Child;
let renderer: ReactTestRenderer | undefined;
const all = (type: string) => renderer!.root.findAll((node) => String(node.type) === type);
const row = (title: string) => (root: ReactTestInstance) => root.findAll((node) => String(node.type) === "Row" && node.props.title === title)[0];
const button = (title: string) => (root: ReactTestInstance) => root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
const press = (find: (root: ReactTestInstance) => ReactTestInstance | undefined) => act(async () => { await find(renderer!.root)!.props.onPress(); });
const saves = () => (m.baby.state as DeviceState).outbox.filter((one) => one.type === "save") as Extract<DeviceState["outbox"][number], { type: "save" }>[];
const undo = () => act(async () => { await m.toast.mock.calls.at(-1)![1].onPress(); });

function setup(role = "parent", child: Child = expecting, records: BabyRecord[] = []) {
  let state = { ...emptyState(), records, bootstrap: { active: true, generation: 4, personal_space_id: "me", profile: { timezone: "Pacific/Guam" }, children: [child],
    spaces: [{ id: "fam", kind: "family", role, generation: 1 }] } } as unknown as DeviceState;
  m.baby = { owner: "kami", get state() { return state; }, latest: () => state, get records() { return pendingRecords(state); }, sync: vi.fn(),
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { state = change(state); m.drawn(); }),
    queue: vi.fn(async (mutation) => { state = addMutation(state, mutation); m.drawn(); }) };
}
/** Draws again on every change on this phone, as the app's own store does. */
function Live({ children }: { children: () => React.ReactElement }) {
  const [, draw] = React.useState(0);
  m.drawn = () => draw((n) => n + 1);
  return children();
}
const mount = async () => { await act(async () => { renderer = create(<Live>{() => <BirthDay />}</Live>); }); };

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(NOW)); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  m.toast.mockClear(); m.push.mockClear(); m.params = { child: "c" }; m.n = 0; m.reader = false; setup(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("the birth day screen (Kami, Dec 9)", () => {
  it("logs each step in one tap, with no signal, at this minute, for both parents, with Undo", async () => {
    await mount();
    expect(all("Copy")[0].props.children).toContain("Both parents see this; caregivers don’t.");
    await press(row("Left for the hospital"));
    expect(saves()[0]).toMatchObject({ space_id: "fam", record: { kind: "journal", title: "Left for the hospital", child_id: "c", occurred_at: NOW, data: { birth_step: "left_home" } } });
    expect(m.toast.mock.calls[0][0]).toBe("Left for the hospital · 10:30 PM");
    expect(row("Left for the hospital")(renderer!.root)!.props.detail).toBe("10:30 PM · Tap to change");
    await undo();
    expect(row("Left for the hospital")(renderer!.root)!.props.detail).toBe("Tap when it happens");
    await press(row("Checked in"));
    await press(button("Water broke"));
    await act(async () => { all("Field")[0].props.onChange("Epidural"); });
    await press(button("Log it now"));
    expect(m.baby.records.filter((one: BabyRecord) => one.data.birth_step).map((one: BabyRecord) => [one.title, one.data.birth_step]))
      .toEqual(expect.arrayContaining([["Checked in", "checked_in"], ["Water broke", "other"], ["Epidural", "other"]]));
    expect(all("Field")[0].props.value).toBe("");
    // Nothing is sent from here: it waits in the outbox until there's signal.
    expect(m.baby.state.outbox.every((one: { sent?: boolean }) => !one.sent)).toBe(true);
  });
  it("fixes a time, keeps the steps in order, and deletes with Undo", async () => {
    await mount();
    await press(button("Water broke"));
    await press(button("Epidural"));
    await press(row("Water broke"));
    const field = all("DateField")[0];
    expect(field.props).toMatchObject({ value: NOW, timeZone: "Pacific/Guam" });
    await act(async () => { field.props.onChange("2026-12-09T12:00:00.000Z"); });
    expect(saves().at(-1)!.record).toMatchObject({ title: "Water broke", occurred_at: "2026-12-09T12:00:00.000Z", data: { birth_step: "other" } });
    await act(async () => { vi.setSystemTime(new Date("2026-12-09T12:31:00Z")); });
    await press(button("Pushing started"));
    expect(all("Row").slice(4).map((node) => node.props.title)).toEqual(["Water broke", "Epidural", "Pushing started"]);
    await press(button("Delete"));
    expect(all("Row").slice(4).map((node) => node.props.title)).toEqual(["Epidural", "Pushing started"]);
    expect(all("DateField")).toHaveLength(0);
    await undo();
    expect(all("Row").slice(4).map((node) => node.props.title)).toEqual(["Water broke", "Epidural", "Pushing started"]);
  });
  it("offers labor's start from the first contraction timed, under the rows", async () => {
    const contraction = (id: string, at: string) => ({ id, kind: "contraction", title: "Contraction", body: "", child_id: "c", occurred_at: at, data: {}, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
    setup("parent", expecting, [contraction("one", "2026-12-09T10:00:00Z"), contraction("two", "2026-12-09T10:07:00Z")]);
    await mount();
    await expectNothingAboveMoves(renderer!, row("Labor started"), () => button("Labor started 8:00 PM")(renderer!.root)!.props.onPress());
    expect(saves()[0].record).toMatchObject({ title: "Labor started", occurred_at: "2026-12-09T10:00:00.000Z", data: { birth_step: "labor" } });
    expect(button("Labor started 8:00 PM")(renderer!.root)).toBeUndefined();
  });
  it("links Baby is here to the birth flow, and never saves a birth of its own", async () => {
    await mount();
    await press(row("Baby is here"));
    expect(m.push).toHaveBeenCalledWith({ pathname: "/birth", params: { id: "c" } });
    expect(m.baby.state.outbox).toHaveLength(0);
  });
  it("is the parents': a caregiver is told so and gets no steps", async () => {
    setup("caregiver");
    await mount();
    expect(all("Notice")[0].props.children).toBe("Only a parent can see and change the birth day.");
    expect(all("Row")).toHaveLength(0);
  });
  it("never moves what's above a tap: logging, opening a time, or adding a moment (UI-07)", async () => {
    await mount();
    await expectNothingAboveMoves(renderer!, row("Left for the hospital"), () => row("Left for the hospital")(renderer!.root)!.props.onPress());
    await expectNothingAboveMoves(renderer!, row("Left for the hospital"), () => row("Left for the hospital")(renderer!.root)!.props.onPress());
    expect(all("DateField")).toHaveLength(1);
    await expectNothingAboveMoves(renderer!, button("Water broke"), () => button("Water broke")(renderer!.root)!.props.onPress());
    expect(row("Water broke")(renderer!.root)).toBeDefined();
  });
});

describe("the birth day's step sheet (#1023)", () => {
  it("keeps Undo working for as long as VoiceOver's toast stays", async () => {
    m.reader = true;
    await mount();
    await press(button("Water broke"));
    await press(row("Water broke"));
    await press(button("Delete"));
    expect(row("Water broke")(renderer!.root)).toBeUndefined();
    expect(all("Modal")).toHaveLength(0);
    // Past the 8 seconds a sighted toast stays, still inside VoiceOver's.
    await act(async () => { vi.setSystemTime(new Date(Date.parse(NOW) + 15_000)); });
    await undo();
    expect(row("Water broke")(renderer!.root)).toBeDefined();
  });
  // The sheet covers the app's toasts, so a problem is said in it, under Done and Delete, in room kept from the start.
  const problem = () => all("Copy").find((node) => node.props.tone === "error");
  it("says inside the sheet when a new time can't be kept, under the buttons, moving nothing (UI-07)", async () => {
    await mount();
    await press(button("Water broke"));
    await press(row("Water broke"));
    m.toast.mockClear();
    expect(problem()!.props.children).toBe("");
    const commit = m.baby.commit;
    m.baby.commit = vi.fn(async () => { throw Error("This phone is out of space."); });
    await expectNothingAboveMoves(renderer!, button("Delete"), () => all("DateField")[0].props.onChange("2026-12-09T12:00:00.000Z"));
    expect(problem()!.props.children).toBe("This phone is out of space.");
    expect(m.toast).not.toHaveBeenCalled();
    expect(all("Modal")).toHaveLength(1);
    m.baby.commit = commit;
  });
  it("says inside the sheet when a delete didn't happen, and keeps it open", async () => {
    await mount();
    await press(button("Water broke"));
    await press(row("Water broke"));
    m.toast.mockClear();
    // Her place in the family changes as she taps: nothing is deleted.
    const commit = m.baby.commit;
    m.baby.commit = vi.fn(async (change: (s: DeviceState) => DeviceState) => commit((s: DeviceState) =>
      change({ ...s, bootstrap: { ...s.bootstrap!, spaces: s.bootstrap!.spaces!.map((one) => ({ ...one, generation: 2 })) } } as DeviceState)));
    await press(button("Delete"));
    expect(problem()!.props.children).toBe("That couldn’t be deleted. Try again.");
    expect(all("Modal")).toHaveLength(1);
    expect(row("Water broke")(renderer!.root)).toBeDefined();
  });
  it("opens over the page, so switching from a fixed step to one of hers moves nothing (UI-07)", async () => {
    await mount();
    await press(row("Checked in"));
    await press(button("Water broke"));
    await press(row("Checked in"));
    expect(all("Modal")).toHaveLength(1);
    await expectNothingAboveMoves(renderer!, row("Water broke"), () => row("Water broke")(renderer!.root)!.props.onPress());
    expect(all("DateField")[0].props.value).toBe(NOW);
    expect(all("Modal")).toHaveLength(1);
  });
  it("lists the other parent's tap of the same step, to change here too", async () => {
    const step = (id: string, at: string) => ({ id, kind: "journal", title: "Checked in", body: "", child_id: "c", occurred_at: at, data: { birth_step: "checked_in" }, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
    setup("parent", expecting, [step("mine", "2026-12-09T11:00:00Z"), step("theirs", "2026-12-09T11:02:00Z")]);
    await mount();
    const rows = all("Row").filter((node) => node.props.title === "Checked in");
    expect(rows).toHaveLength(2);
    await act(async () => { rows[1].props.onPress(); });
    expect(all("DateField")[0].props.value).toBe("2026-12-09T11:02:00Z");
  });
});

describe("the timeline on the birth record", () => {
  it("is in order, with the birth, what the hospital measured, and how long it took", async () => {
    const step = (id: string, at: string, title: string, birth_step: string) => ({ id, kind: "journal", title, body: "", child_id: "c", occurred_at: at, data: { birth_step }, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
    const born = { ...expecting, birth_date: "2026-11-02", details: { birth_time: "12:45" } } as unknown as Child,
      growth = { ...step("g", "2026-11-02T02:45:00Z", "Growth", ""), kind: "growth", data: { weight: 7.5, weight_unit: "lb", length: 20, length_unit: "in" } } as BabyRecord;
    setup("parent", born, [step("in", "2026-11-01T13:30:00Z", "Checked in", "checked_in"), step("left", "2026-11-01T12:40:00Z", "Left for the hospital", "left_home"),
      step("labor", "2026-11-01T17:15:00Z", "Labor started", "labor"), growth]);
    await act(async () => { renderer = create(<Live>{() => <BirthTimeline child={born} />}</Live>); });
    expect(all("Copy").map((node) => node.props.children)).toEqual(["Nov 1, 10:40 PM · Left for the hospital", "Nov 1, 11:30 PM · Checked in", "Nov 2, 3:15 AM · Labor started",
      "Nov 2, 12:45 PM · Mia was born · 7 lb 8 oz · 20 in", "About 14 hours from leaving home to meeting Mia", "Labor: about 9½ hours"]);
  });
  it("puts a step after the birth when it was, whatever offset its phone wrote (#1023)", async () => {
    const born = { ...expecting, birth_date: "2026-11-02", details: { birth_time: "12:45" } } as unknown as Child,
      // 10:50 PM in New York on Nov 1 is 12:50 PM Nov 2 in Guam: five minutes after the birth, though its text sorts first.
      after = { id: "after", kind: "journal", title: "Skin to skin", body: "", child_id: "c", occurred_at: "2026-11-01T22:50:00-04:00", data: { birth_step: "other" }, revision: 1, created_at: "", updated_at: "" } as BabyRecord;
    setup("parent", born, [after]);
    await act(async () => { renderer = create(<Live>{() => <BirthTimeline child={born} />}</Live>); });
    expect(all("Copy").map((node) => node.props.children)).toEqual(["Nov 2, 12:45 PM · Mia was born", "Nov 2, 12:50 PM · Skin to skin"]);
  });
});
