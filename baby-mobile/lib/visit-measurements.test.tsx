import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type Child, type DeviceState, type Mutation } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), toast: vi.fn(), ids: 0 }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${++m.ids}` }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("./context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/more-logs", () => import("./more-logs"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/text-limits", () => import("./text-limits"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/visits", () => import("./visits"));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Chips: "Chips", Copy: "Copy", Field: "Field", Grouped: "Grouped", Notice: "Notice", Row: "Row", tap: vi.fn(), useToast: () => m.toast }));
import { VisitMeasurements } from "../components/visit-measurements";

const guam = "Pacific/Guam";
const isla = { id: "isla", name: "Isla", birth_date: "2026-10-10", space_id: "fam", revision: 1 } as Child;
// Dec 10, 9 AM in Guam: the 2-month checkup.
const visitAt = "2026-12-09T23:00:00.000Z";
let renderer: ReactTestRenderer | undefined;
function setup(children: Child[], records: BabyRecord[] = []) {
  const account: any = {
    state: { ...emptyState(), records, bootstrap: { generation: 1, active: true, ai_available: false, children, profile: { display_name: "", timezone: guam, ai_consent: false } } } as DeviceState,
    get records() { return [...account.state.records, ...account.state.outbox.map((change: Mutation) => (change as any).record).filter(Boolean)]; },
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { account.state = change(account.state); }),
    queue: vi.fn(async (change: Mutation) => { account.state = { ...account.state, outbox: [...account.state.outbox, change] }; }),
  };
  m.baby = account;
  return account;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const button = (title: string) => all("Button").find((n) => n.props.title === title);
const field = (label: string) => all("Field").find((n) => n.props.label === label)!;
const mount = async (visit: { id: string; child_id: string | null; space_id?: string }, at = visitAt) => { await act(async () => { renderer = create(<VisitMeasurements visit={visit} at={at} />); }); };

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.useFakeTimers({ now: new Date("2026-12-10T03:00:00.000Z"), toFake: ["Date"] }); m.ids = 0; m.push.mockReset(); m.toast.mockReset(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("saves what the doctor measured, with her note, as a Growth entry linked to the visit and dated at it", async () => {
  const b = setup([isla]);
  await mount({ id: "visit", child_id: "isla", space_id: "fam" });
  await act(async () => { button("Add measurements")!.props.onPress(); });
  await act(async () => { field("Pounds").props.onChange("11"); });
  await act(async () => { field("Ounces").props.onChange("8"); });
  await act(async () => { field("Length in in").props.onChange("23"); });
  await act(async () => { field("Head around in in").props.onChange("15.5"); });
  await act(async () => { field("Notes (optional)").props.onChange("Right on track"); });
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(b.state.outbox).toHaveLength(1);
  expect(b.state.outbox[0]).toMatchObject({ type: "save", record: { kind: "growth", child_id: "isla", occurred_at: visitAt, body: "Right on track",
    data: { weight: 11.5, weight_unit: "lb", length: 23, length_unit: "in", head: 15.5, head_unit: "in", event_id: "visit" } } });
  expect(m.toast.mock.calls[0][0]).toBe("Measurements saved, and on the Growth chart.");
  // The form closes, and the visit lists what was measured.
  await act(async () => { renderer!.update(<VisitMeasurements visit={{ id: "visit", child_id: "isla", space_id: "fam" }} at={visitAt} />); });
  expect(button("Add measurements")).toBeDefined();
  expect(all("Row").map((row) => [row.props.title, row.props.detail])).toEqual([["11 lb 8 oz · 23 in · Head 15.5 in", "Right on track"]]);
  await act(async () => { all("Row")[0].props.onPress(); });
  expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: b.state.outbox[0].record.id, fromVisit: "visit", visitAt } });
});

it("says what's wrong and saves nothing when there's no measurement", async () => {
  const b = setup([isla]);
  await mount({ id: "visit", child_id: "isla" });
  await act(async () => { button("Add measurements")!.props.onPress(); });
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(all("Notice")[0].props.children).toBe("Enter a measurement.");
  expect(b.state.outbox).toHaveLength(0);
});

it("starts in the units she last used for growth", async () => {
  setup([isla], [{ ...optimisticRecord({ id: "g", kind: "growth", title: "Growth", body: "", child_id: "isla", occurred_at: "2026-11-01T00:00:00.000Z", data: { weight: 4.2, weight_unit: "kg", length: 55, length_unit: "cm" } }), revision: 1 }]);
  await mount({ id: "visit", child_id: "isla" });
  await act(async () => { button("Add measurements")!.props.onPress(); });
  expect(field("Weight in kg")).toBeDefined();
  expect(field("Length in cm")).toBeDefined();
});

it("on a whole-family visit takes the one baby who's born, and offers nothing for a pregnancy or before the visit", async () => {
  const expecting = { id: "bump", name: "Baby", due_date: "2027-03-01", space_id: "fam", revision: 1 } as Child;
  setup([isla, expecting]);
  await mount({ id: "visit", child_id: null });
  expect(button("Add measurements")).toBeDefined();
  await act(async () => renderer!.unmount());
  setup([expecting]);
  await mount({ id: "ob", child_id: "bump" });
  expect(renderer!.toJSON()).toBeNull();
  await act(async () => renderer!.unmount());
  setup([isla]);
  await mount({ id: "later", child_id: "isla" }, "2026-12-20T23:00:00.000Z");
  expect(renderer!.toJSON()).toBeNull();
});
