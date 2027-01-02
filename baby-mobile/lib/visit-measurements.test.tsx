import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type Child, type DeviceState, type Mutation } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), toast: vi.fn(), saved: vi.fn(), ids: 0, announce: vi.fn(), fontScale: 1 }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, AccessibilityInfo: { announceForAccessibility: m.announce }, View: "View", useWindowDimensions: () => ({ fontScale: m.fontScale }) }));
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
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Chips: "Chips", Copy: "Copy", Field: "Field", Grouped: "Grouped", Notice: "Notice", Row: "Row", tap: vi.fn(), useClosingToast: () => m.toast, useToast: () => m.toast }));
import { VisitMeasurements } from "../components/visit-measurements";

const guam = "Pacific/Guam";
const isla = { id: "isla", name: "Isla", birth_date: "2026-10-10", space_id: "fam", revision: 1 } as Child;
// Dec 10, 9 AM in Guam: the 2-month checkup.
const visitAt = "2026-12-09T23:00:00.000Z";
let renderer: ReactTestRenderer | undefined;
function setup(children: Child[], records: BabyRecord[] = []) {
  const account: any = {
    // Her own, so what one test types and leaves in the sheet isn't the next one's.
    owner: expect.getState().currentTestName,
    state: { ...emptyState(), records, bootstrap: { generation: 1, active: true, ai_available: false, children, profile: { display_name: "", timezone: guam, ai_consent: false } } } as DeviceState,
    get records() { return [...account.state.records, ...account.state.outbox.map((change: Mutation) => (change as any).record).filter(Boolean)]; },
    api: {}, sync: vi.fn(), latest: () => account.state, current: () => true,
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { account.state = change(account.state); }),
    queue: vi.fn(async (change: Mutation) => { account.state = { ...account.state, outbox: [...account.state.outbox, change] }; }),
  };
  m.baby = account;
  return account;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const button = (title: string) => all("Button").find((n) => n.props.title === title);
const field = (label: string) => all("Field").find((n) => n.props.label === label)!;
type Visit = Parameters<typeof VisitMeasurements>[0]["visit"];
/** The Numbers sheet, or with `adding` off the list on the visit's page. */
const mount = async (visit: Visit, at = visitAt, adding = true) => { await act(async () => { renderer = create(<VisitMeasurements visit={visit} at={at} adding={adding} onSaved={m.saved} />); }); };
const growth = (id: string, occurred_at: string, data: Record<string, unknown>, body = "") => ({ ...optimisticRecord({ id, kind: "growth", title: "Growth", body, child_id: "isla", occurred_at, data }), revision: 1 });

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.useFakeTimers({ now: new Date("2026-12-10T03:00:00.000Z"), toFake: ["Date"] }); m.ids = 0; m.fontScale = 1; m.push.mockReset(); m.toast.mockReset(); m.saved.mockReset(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("saves what was measured, with a note about it, as a Growth entry linked to the visit and dated at it", async () => {
  const juniper: Child = { id: "juniper", name: "Juniper", birth_date: "2026-10-10", space_id: "fam", revision: 1 };
  const visit = { id: "visit", child_id: juniper.id, space_id: "fam" }, b = setup([juniper]);
  b.units = "us";
  await mount(visit);
  await act(async () => { field("Pounds").props.onChange("11"); });
  await act(async () => { field("Ounces").props.onChange("8"); });
  await act(async () => { field("Length (in)").props.onChange("23"); });
  await act(async () => { field("Head circumference (in)").props.onChange("15.5"); });
  // Her note about the numbers, never labelled as the doctor's words: those stay in her private Journal (#978 review).
  expect(field("Note (optional)").props.placeholder).toBe("Optional note about these measurements");
  await act(async () => { field("Note (optional)").props.onChange("Right on track"); });
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(b.state.outbox).toHaveLength(1);
  expect(b.state.outbox[0]).toMatchObject({ type: "save", record: { kind: "growth", child_id: juniper.id, occurred_at: visitAt, body: "Right on track",
    data: { weight: 5.216, weight_unit: "kg", length: 58.4, length_unit: "cm", head: 39.4, head_unit: "cm", event_id: "visit" } } });
  expect(m.toast.mock.calls[0][0]).toBe("Measurements saved, and on the Growth chart.");
  // The sheet closes, and the visit lists what was measured.
  expect(m.saved).toHaveBeenCalledTimes(1);
  await act(async () => { renderer!.update(<VisitMeasurements visit={visit} at={visitAt} />); });
  expect(all("Row").map((row) => [row.props.title, row.props.detail])).toEqual([["Weight 11 lb 8 oz · Length 23 in · Head circumference 15.5 in", "Right on track"]]);
  b.units = "metric";
  await act(async () => { renderer!.update(<VisitMeasurements visit={visit} at={visitAt} />); });
  expect(all("Row")[0].props.title).toBe("Weight 5,216 g · Length 58.4 cm · Head circumference 39.4 cm");
  expect(b.state.outbox).toHaveLength(1);
  await act(async () => { all("Row")[0].props.onPress(); });
  expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: b.state.outbox[0].record.id, fromVisit: "visit", visitAt } });
  // Undo removes it like any entry.
  await act(async () => { await m.toast.mock.calls[0][1].onPress(); });
  expect(b.state.outbox.map((change: Mutation) => [change.type, (change as { record?: { id: string } }).record?.id])).toEqual([["save", b.state.outbox[0].record.id], ["delete", b.state.outbox[0].record.id]]);
});

it("says what's wrong and saves nothing when there's no measurement", async () => {
  const b = setup([isla]);
  await mount({ id: "visit", child_id: "isla" });
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(all("Notice")[0].props.children).toBe("Enter a measurement.");
  expect(b.state.outbox).toHaveLength(0);
  expect(m.saved).not.toHaveBeenCalled();
  // Under Save, so nothing above it moves; and typing doesn't take it away, so the fields don't jump either (UI-07).
  const sheet = renderer!.root.findAll((n) => String(n.type) === "View")[0].props.children.flat().filter(Boolean).map((node: any) => node.props?.title ?? String(node.type));
  expect(sheet.slice(-2)).toEqual(["Save measurements", "Notice"]);
  await act(async () => { field("Pounds").props.onChange("11"); });
  expect(all("Notice")).toHaveLength(1);
});

it("uses the visit's date and child for standing height and lets a parent add head circumference", async () => {
  const juniper: Child = { ...isla, id: "juniper", name: "Juniper", birth_date: "2019-12-10" };
  const b = setup([isla, juniper]);
  b.units = "us";
  const visit = { id: "visit", child_id: juniper.id, space_id: "fam" };
  await mount({ ...visit, occurred_at: "2021-12-08T23:00:00Z" });
  expect(field("Length (in)")).toBeDefined();
  expect(field("Head circumference (in)")).toBeDefined();
  await act(async () => renderer!.unmount());

  const secondBirthday = "2021-12-09T23:00:00.000Z";
  await mount({ ...visit, occurred_at: secondBirthday }, secondBirthday);
  expect(field("Length (in)")).toBeUndefined();
  expect(field("Head circumference (in)")).toBeUndefined();
  await act(async () => field("Height (in)").props.onChange("35"));
  await act(async () => button("Add head circumference (optional)")!.props.onPress());
  await act(async () => field("Head circumference (in)").props.onChange("19"));
  await act(async () => field("Note (optional)").props.onChange("Checkup"));
  await act(async () => button("Save measurements")!.props.onPress());
  expect(b.records[0]).toMatchObject({ child_id: juniper.id, occurred_at: secondBirthday, body: "Checkup",
    data: { event_id: visit.id, length: 88.9, length_unit: "cm", head: 48.3, head_unit: "cm" } });
  await act(async () => renderer!.update(<VisitMeasurements visit={visit} at={secondBirthday} />));
  expect(all("Row")[0].props.title).toContain("Height 35 in · Head circumference 19 in");
});

it("keeps what she typed when the sheet closes without saving, and starts clean once it's saved", async () => {
  const b = setup([isla]);
  b.units = "us";
  await mount({ id: "visit", child_id: "isla" });
  await act(async () => { field("Pounds").props.onChange("11"); });
  await act(async () => { field("Note (optional)").props.onChange("Half typed"); });
  await act(async () => renderer!.unmount());
  await mount({ id: "visit", child_id: "isla" });
  expect(field("Pounds").props.value).toBe("11");
  expect(field("Note (optional)").props.value).toBe("Half typed");
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(b.state.outbox).toHaveLength(1);
  await act(async () => renderer!.unmount());
  await mount({ id: "visit", child_id: "isla" });
  expect(field("Pounds").props.value).toBe("");
  expect(field("Note (optional)").props.value).toBe("");
});

it("on a series, each date shows only what was measured that day", async () => {
  setup([isla], [
    { ...optimisticRecord({ id: "series", kind: "event", title: "Checkups", body: "", child_id: "isla", occurred_at: "2026-11-10T23:00:00.000Z", data: { recurrence: { frequency: "monthly" } } }), revision: 1 },
    growth("nov", "2026-11-10T23:00:00.000Z", { weight: 9, weight_unit: "lb", event_id: "series" }),
    growth("dec", visitAt, { weight: 11.5, weight_unit: "lb", event_id: "series" }),
  ]);
  await mount({ id: "series", child_id: "isla", data: { recurrence: { frequency: "monthly" } } as never }, visitAt, false);
  expect(all("Row").map((row) => row.props.title)).toEqual(["Weight 11 lb 8 oz"]);
});

it("dates an all-day visit's measurements at midday on the family's clock, on the visit's own day", async () => {
  const b = setup([isla]);
  // All day on Dec 9 in Honolulu: its midnight there is Dec 10, 10 AM UTC, already Dec 10 in Guam.
  await mount({ id: "allday", child_id: "isla", data: { all_day: true, timezone: "Pacific/Honolulu" } as never }, "2026-12-09T10:00:00.000Z");
  await act(async () => { field("Pounds").props.onChange("11"); });
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  // Midday Dec 9 in Guam.
  expect(b.state.outbox[0].record.occurred_at).toBe("2026-12-09T02:00:00.000Z");
});

it("uses length when a Guam birthday visit is saved before the birthday in Honolulu", async () => {
  vi.setSystemTime(new Date("2026-12-09T20:00:00Z"));
  const juniper: Child = { ...isla, id: "juniper", name: "Juniper", birth_date: "2024-12-10" };
  const b = setup([juniper]);
  b.state.bootstrap.profile.timezone = "Pacific/Honolulu";
  b.units = "us";
  const at = "2026-12-09T14:00:00.000Z";
  const visit: Visit = { id: "allday", child_id: juniper.id, data: { all_day: true, timezone: guam } as Visit["data"] };
  await mount(visit, at);
  expect(field("Length (in)")).toBeDefined();
  expect(field("Height (in)")).toBeUndefined();
  await act(async () => field("Length (in)").props.onChange("35"));
  await act(async () => button("Save measurements")!.props.onPress());
  expect(b.records[0]).toMatchObject({ occurred_at: "2026-12-09T20:00:00.000Z", data: { event_id: visit.id, length: 88.9 } });
  await act(async () => renderer!.update(<VisitMeasurements visit={visit} at={at} />));
  expect(all("Row")[0].props.title).toBe("Length 35 in");
});

it("lists what's on an event that's no longer an appointment, without offering to add more", async () => {
  setup([isla], [growth("m", visitAt, { weight: 11.5, weight_unit: "lb", event_id: "visit" })]);
  await mount({ id: "visit", child_id: "isla" }, visitAt, false);
  expect(all("Row").map((row) => row.props.title)).toEqual(["Weight 11 lb 8 oz"]);
  expect(button("Save measurements")).toBeUndefined();
  // With nothing measured, the page shows nothing.
  await act(async () => renderer!.unmount());
  setup([isla]);
  await mount({ id: "visit", child_id: "isla" }, visitAt, false);
  expect(renderer!.toJSON()).toBeNull();
});

it("stacks pounds and ounces at large text, so neither is cut off on a small phone", async () => {
  m.fontScale = 1.3;
  setup([isla]);
  await mount({ id: "visit", child_id: "isla" });
  const pounds = renderer!.root.findAll((n) => String(n.type) === "View" && n.findAll((child) => String(child.type) === "Field" && child.props.label === "Pounds").length > 0);
  expect(pounds.some((view) => view.props.style?.flexDirection === "column")).toBe(true);
});

it("starts in the units she last used for growth", async () => {
  setup([isla], [{ ...optimisticRecord({ id: "g", kind: "growth", title: "Growth", body: "", child_id: "isla", occurred_at: "2026-11-01T00:00:00.000Z", data: { weight: 4.2, weight_unit: "kg", length: 55, length_unit: "cm" } }), revision: 1 }]);
  await mount({ id: "visit", child_id: "isla" });
  expect(field("Weight in kg")).toBeDefined();
  expect(field("Length (cm)")).toBeDefined();
});

it("never takes its units from a reading still to come or one dated before birth", async () => {
  const reading = (id: string, occurred_at: string, data: Record<string, unknown>) => ({ ...optimisticRecord({ id, kind: "growth", title: "Growth", body: "", child_id: "isla", occurred_at, data }), revision: 1 });
  // Isla was born Oct 10 and today is Dec 10: Nov 1 in kg leads, not the Dec 22 or Oct 1 readings in pounds.
  setup([isla], [reading("past", "2026-11-01T00:00:00.000Z", { weight: 4.2, weight_unit: "kg" }),
    reading("ahead", "2026-12-22T00:00:00.000Z", { weight: 12, weight_unit: "lb" }),
    reading("early", "2026-10-01T00:00:00.000Z", { weight: 6, weight_unit: "lb" })]);
  await mount({ id: "visit", child_id: "isla" });
  expect(field("Weight in kg")).toBeDefined();
});

it("takes a baby's numbers only on that baby's visit, from its day: never her own OB or postpartum visit, a pregnancy's, or one still to come", async () => {
  const expecting = { id: "bump", name: "Baby", due_date: "2027-03-01", space_id: "fam", revision: 1 } as Child;
  const refused = () => { expect(field("Pounds")).toBeUndefined(); expect(all("Notice").map((n) => n.props.children)).toEqual(["Measurements can be added from the day of the visit, once the baby is born. Nothing has changed."]); };
  setup([isla, expecting]);
  // Her own visit after the birth, for no baby.
  await mount({ id: "postpartum", child_id: null });
  refused();
  await act(async () => renderer!.unmount());
  setup([expecting]);
  await mount({ id: "ob", child_id: "bump" });
  refused();
  await act(async () => renderer!.unmount());
  setup([isla]);
  await mount({ id: "later", child_id: "isla" }, "2026-12-20T23:00:00.000Z");
  refused();
});

it("keeps what she typed for one baby off another's: an appointment changed to another baby starts clean", async () => {
  const noa = { ...isla, id: "noa", name: "Noa" } as Child;
  setup([isla, noa]);
  await mount({ id: "visit", child_id: "isla" });
  await act(async () => { field("Pounds").props.onChange("11"); });
  await act(async () => renderer!.unmount());
  await mount({ id: "visit", child_id: "noa" });
  expect(field("Pounds").props.value).toBe("");
  await act(async () => renderer!.unmount());
  await mount({ id: "visit", child_id: "isla" });
  expect(field("Pounds").props.value).toBe("11");
});
it("keeps numbers typed while the last Save was on its way, for next time", async () => {
  const b = setup([isla]);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; }), commit = b.commit;
  b.commit = vi.fn(async (change: (s: DeviceState) => DeviceState) => { await gate; return commit(change); });
  await mount({ id: "visit", child_id: "isla" });
  await act(async () => { field("Pounds").props.onChange("11"); });
  let saving!: Promise<void>;
  await act(async () => { saving = button("Save measurements")!.props.onPress(); });
  await act(async () => { field("Pounds").props.onChange("12"); });
  await act(async () => { release(); await saving; });
  expect(b.state.outbox[0].record.data.weight).toBe(4.99);
  await act(async () => renderer!.unmount());
  await mount({ id: "visit", child_id: "isla" });
  expect(field("Pounds").props.value).toBe("12");
});
it("on a date of a series moved to today, saves on the day shown, not the one it was opened by", async () => {
  const b = setup([isla]);
  // The Dec 3 date moved to today, Dec 10: the page shows Dec 10, and `at` is still Dec 3.
  await mount({ id: "series", child_id: "isla", occurred_at: visitAt, data: { recurrence: { frequency: "weekly" } } as never }, "2026-12-02T23:00:00.000Z");
  await act(async () => { field("Pounds").props.onChange("11"); });
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(b.state.outbox[0].record.occurred_at).toBe(visitAt);
});
it("keeps what was typed for one date of a series off the others, and gives it back on its own date", async () => {
  const visit = { id: "series", child_id: "isla", data: { recurrence: { frequency: "weekly" } } as never };
  setup([isla]);
  await mount(visit, "2026-12-02T23:00:00.000Z");
  await act(async () => { field("Pounds").props.onChange("11"); });
  await act(async () => renderer!.unmount());
  await mount(visit, visitAt);
  expect(field("Pounds").props.value).toBe("");
  await act(async () => renderer!.unmount());
  await mount(visit, "2026-12-02T23:00:00.000Z");
  expect(field("Pounds").props.value).toBe("11");
});

it("shows the other baby's numbers, not these, when the visit changes babies while the sheet is open", async () => {
  const noa = { ...isla, id: "noa", name: "Noa" } as Child;
  setup([isla, noa]);
  await mount({ id: "visit", child_id: "isla" });
  await act(async () => { field("Pounds").props.onChange("11"); });
  await act(async () => { renderer!.update(<VisitMeasurements visit={{ id: "visit", child_id: "noa" }} at={visitAt} adding onSaved={m.saved} />); });
  expect(field("Pounds").props.value).toBe("");
  await act(async () => { renderer!.update(<VisitMeasurements visit={{ id: "visit", child_id: "isla" }} at={visitAt} adding onSaved={m.saved} />); });
  expect(field("Pounds").props.value).toBe("11");
});

it("checks who the visit is for as it saves: moved to another baby or gone since, it sends nothing and keeps what she typed", async () => {
  const noa = { ...isla, id: "noa", name: "Noa" } as Child;
  const event = (child_id: string) => ({ ...optimisticRecord({ id: "visit", kind: "event", title: "Checkup", body: "", child_id, occurred_at: visitAt, data: { category: "appointment" } }), revision: 1 });
  const b = setup([isla, noa], [event("isla")]);
  await mount({ id: "visit", child_id: "isla", occurred_at: visitAt });
  await act(async () => { field("Pounds").props.onChange("11"); });
  // Another phone moved it to Noa; this render hasn't caught up.
  b.state = { ...b.state, records: [event("noa")] };
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(b.state.outbox).toHaveLength(0);
  expect(all("Notice")[0].props.children).toBe("This visit changed while the sheet was open, so nothing was saved. What you typed is kept.");
  expect(field("Pounds").props.value).toBe("11");
  // Deleted since.
  b.state = { ...b.state, records: [] };
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(b.state.outbox).toHaveLength(0);
  // Still hers and still for Isla, it saves.
  b.state = { ...b.state, records: [event("isla")] };
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(b.state.outbox[0]).toMatchObject({ record: { child_id: isla.id, data: { weight: 4.99, event_id: "visit" } } });
});

it("sends nothing once the account or the baby's access has changed, and never shows one session's numbers in another", async () => {
  const b = setup([isla]);
  await mount({ id: "visit", child_id: "isla" });
  await act(async () => { field("Pounds").props.onChange("11"); });
  b.current = () => false;
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(b.state.outbox).toHaveLength(0);
  b.current = () => true;
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, generation: 2 } };
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(b.state.outbox).toHaveLength(0);
  // Opened again after the reset, it starts clean.
  await act(async () => renderer!.unmount());
  await mount({ id: "visit", child_id: "isla" });
  expect(field("Pounds").props.value).toBe("");
});

it("gives length and head circumference a unit each, converting what's typed", async () => {
  const b = setup([isla]);
  await mount({ id: "visit", child_id: "isla" });
  await act(async () => { field("Length (in)").props.onChange("20"); });
  await act(async () => { field("Head circumference (in)").props.onChange("13.5"); });
  const chips = (label: string) => all("Chips").find((n) => n.props.label === label)!;
  await act(async () => { chips("Head circumference unit").props.onChange("cm"); });
  expect(field("Head circumference (cm)").props.value).toBe("34.29");
  expect(field("Length (in)").props.value).toBe("20");
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(b.state.outbox[0].record.data).toMatchObject({ length: 50.8, length_unit: "cm", head: 34.3, head_unit: "cm" });
});

it("does not carry a measurement into a new sign-in for the same account", async () => {
  const b = setup([isla]);
  await mount({ id: "visit", child_id: isla.id });
  await act(async () => field("Pounds").props.onChange("11"));
  await act(async () => renderer!.unmount());
  b.api = {};
  await mount({ id: "visit", child_id: isla.id });
  expect(field("Pounds").props.value).toBe("");
});

it("refuses a cancelled first occurrence even though the series still starts on that date", async () => {
  const event = { ...optimisticRecord({ id: "visit", kind: "event", title: "Checkup", body: "", child_id: isla.id,
    occurred_at: visitAt, data: { category: "appointment", recurrence: { frequency: "weekly", interval: 1 } } }), revision: 1 };
  const b = setup([isla], [event]);
  await mount(event);
  await act(async () => field("Pounds").props.onChange("11"));
  b.state = { ...b.state, records: [{ ...event, data: { ...event.data,
    exceptions: [{ original_start: visitAt, cancelled: true, overrides: null }] } }] };
  await act(async () => button("Save measurements")!.props.onPress());
  expect(b.state.outbox).toHaveLength(0);
  expect(field("Pounds").props.value).toBe("11");
  expect(all("Notice")[0].props.children).toContain("visit changed");
});

it("keeps a family draft through a personal reset but clears it for a new family generation", async () => {
  const b = setup([isla]), visit = { id: "visit", child_id: isla.id, space_id: "fam" };
  b.state.bootstrap.spaces = [{ id: "fam", kind: "family", generation: 1, access_version: 1, membership_key: "same", role: "parent" }];
  await mount(visit);
  await act(async () => field("Pounds").props.onChange("11"));
  await act(async () => renderer!.unmount());
  b.state.bootstrap.generation++;
  await mount(visit);
  expect(field("Pounds").props.value).toBe("11");
  await act(async () => renderer!.unmount());
  b.state.bootstrap.spaces[0].generation++;
  await mount(visit);
  expect(field("Pounds").props.value).toBe("");
});

it("refuses an appointment rescheduled while the measurement waits to save", async () => {
  const event = { ...optimisticRecord({ id: "visit", kind: "event", title: "Checkup", body: "", child_id: isla.id,
    occurred_at: visitAt, data: { category: "appointment" } }), revision: 1 };
  const b = setup([isla], [event]);
  await mount(event);
  await act(async () => field("Pounds").props.onChange("11"));
  const commit = b.commit;
  b.commit = async (change: (s: DeviceState) => DeviceState) => {
    b.state = { ...b.state, records: [{ ...event, occurred_at: "2026-12-11T23:00:00.000Z" }] };
    return commit(change);
  };
  await act(async () => { await button("Save measurements")!.props.onPress(); });
  expect(b.state.outbox).toHaveLength(0);
  expect(m.saved).not.toHaveBeenCalled();
  expect(field("Pounds").props.value).toBe("11");
  expect(all("Notice")[0].props.children).toContain("visit changed");
});

it("names the baby and explains a refused unit change without losing the original value", async () => {
  setup([isla, { ...isla, id: "other", name: "Kai" }]);
  await mount({ id: "visit", child_id: "isla", space_id: "fam" });
  expect(all("Copy").map(n => n.props.children)).toContain("For Isla");
  await act(async () => { field("Ounces").props.onChange("17"); });
  const change = () => all("Chips").find(n => n.props.label === "Weight unit")!.props.onChange("kg");
  await act(async () => { change(); });
  expect(field("Ounces").props.value).toBe("17");
  expect(m.announce).toHaveBeenCalledWith("Check the weight or clear it before changing units.");
  const controls = renderer!.root.findAll(n => ["Chips", "Notice", "Field"].includes(String(n.type)));
  expect(controls[1]).toBe(all("Notice")[0]);
  expect(all("Notice").some(n => n.props.children.includes("Check the weight"))).toBe(true);
  await act(async () => { field("Ounces").props.onChange("7"); });
  await act(async () => { change(); });
  expect(field("Weight in kg")).toBeDefined();
  expect(all("Notice")).toHaveLength(0);
});

it("keeps the numbers and note after an unrelated access update but refuses the stale save", async () => {
  const b = setup([isla]), visit = { id: "visit", child_id: isla.id, space_id: "fam" };
  b.state.bootstrap.spaces = [{ id: "fam", kind: "family", generation: 1, access_version: 1, membership_key: "same", role: "parent" }];
  await mount(visit);
  await act(async () => field("Pounds").props.onChange("11"));
  await act(async () => field("Note (optional)").props.onChange("With clothes"));
  b.state = { ...b.state, changes: { cursor: {}, access: { fam: 2 }, memberships: { fam: "same" } } };
  await act(async () => button("Save measurements")!.props.onPress());
  expect(b.state.outbox).toHaveLength(0);
  expect(field("Pounds").props.value).toBe("11");
  await act(async () => renderer!.unmount());
  await mount(visit);
  expect(field("Note (optional)").props.value).toBe("With clothes");
  await act(async () => button("Save measurements")!.props.onPress());
  expect(b.state.outbox[0].record.data.weight).toBe(4.99);
});

it("offers each unit before its field so a clinic reading can be entered directly in cm", async () => {
  const b = setup([isla]);
  await mount({ id: "visit", child_id: isla.id, space_id: "fam" });
  const labels = renderer!.root.findAll(n => ["Chips", "Field"].includes(String(n.type))).map(n => n.props.label);
  expect(labels.slice(0, 7)).toEqual(["Weight unit", "Pounds", "Ounces", "Length unit", "Length (in)", "Head circumference unit", "Head circumference (in)"]);
  for (const [name, value] of [["Length", "50"], ["Head circumference", "35"]]) {
    await act(async () => all("Chips").find(n => n.props.label === name + " unit")!.props.onChange("cm"));
    await act(async () => field(name + " (cm)").props.onChange(value));
  }
  await act(async () => button("Save measurements")!.props.onPress());
  expect(b.state.outbox[0].record.data).toMatchObject({ length: 50, length_unit: "cm", head: 35, head_unit: "cm" });
});

it("hides the draft if sync reports a new family membership before the next bootstrap", async () => {
  const b = setup([isla]), visit = { id: "visit", child_id: isla.id, space_id: "fam" };
  b.state.bootstrap.spaces = [{ id: "fam", kind: "family", generation: 1, access_version: 1, membership_key: "old", role: "parent" }];
  await mount(visit);
  await act(async () => field("Pounds").props.onChange("11"));
  await act(async () => renderer!.unmount());
  b.state = { ...b.state, changes: { cursor: {}, access: { fam: 3 }, memberships: { fam: "new" } } };
  await mount(visit);
  expect(field("Pounds").props.value).toBe("");
});
