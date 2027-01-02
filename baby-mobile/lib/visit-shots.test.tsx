import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { optimisticRecord, type BabyRecord } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, logged: [] as any[], toast: vi.fn(), push: vi.fn(), saved: vi.fn(), focus: vi.fn(), fail: "", gate: null as Promise<void> | null }));
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  // The box's handle, so the test hears when it's focused.
  return { ...actual, useRef: (value: unknown) => actual.useRef(value === null ? { focus: m.focus } : value) };
});
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/milestones", () => import("./milestones"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/quick-care", () => ({
  careWrite: (kind: string, child_id: string, data: unknown, at: Date) => ({ id: "new", kind, title: "Entry", body: "", child_id, data, occurred_at: at.toISOString() }),
  logCare: async (_: unknown, record: never) => { if (m.gate) await m.gate; if (m.fail) throw Error(m.fail); m.logged.push(record); return async () => undefined; },
}));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/visits", () => import("./visits"));
vi.mock("@/lib/well-visits", () => import("./well-visits"));
vi.mock("../components/ui", () => ({ Button: "Button", Copy: "Copy", Field: "Field", Grouped: "Grouped", Notice: "Notice", Row: "Row", tap: vi.fn(), useClosingToast: () => m.toast, useToast: () => m.toast }));
import { recordDay } from "./tracker";
import { VisitShots } from "../components/visit-shots";
import { shotNames } from "./well-visits";

let renderer: ReactTestRenderer | undefined;
const guam = "Pacific/Guam";
const event = { ...optimisticRecord({ id: "visit", kind: "event", title: "2 month checkup", body: "", child_id: "mia", occurred_at: "2026-12-01T00:00:00Z", data: { category: "appointment", timezone: guam } }), space_id: "fam" };
const shot = (id: string, title: string, data: BabyRecord["data"], at = "2026-12-01T02:00:00Z", child = "mia") => ({ ...optimisticRecord({ id, kind: "custom", title, body: "", child_id: child, occurred_at: at, data }), created_at: at });
function setup(records: BabyRecord[], born = "2026-10-01") {
  m.baby = { owner: expect.getState().currentTestName, records, state: { bootstrap: { profile: { timezone: guam }, children: [{ id: "mia", name: "Mia", birth_date: born, space_id: "fam" }] } } };
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const button = (title: string) => all("Button").find((n) => n.props.title === title)!;
/** The Shots sheet, once it's still; with `adding` off, the list on the visit's page. */
const mount = (at = "2026-12-01T00:00:00Z", visit: BabyRecord = event, adding = true, arrived = true) =>
  act(async () => { renderer = create(<VisitShots visit={visit} at={at} adding={adding} arrived={arrived} onSaved={m.saved} />); });
// Today is Dec 8, 2026 in Guam for every test, whatever day they run.
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-08T00:00:00Z")); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); m.logged = []; m.fail = ""; m.gate = null; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("the first time, offers no names, only the box, focused once the sheet is still", async () => {
  setup([shot("other-baby", "Flu", { label: "Shot" }, undefined, "kai")]);
  await mount(undefined, event, true, false);
  expect(all("Button").map((n) => n.props.title)).toEqual(["Add shot"]);
  expect(all("Copy")[0].props.children).toBe("For Mia");
  expect(m.focus).not.toHaveBeenCalled();
  await act(async () => { renderer!.update(<VisitShots visit={event} at={event.occurred_at} adding arrived onSaved={m.saved} />); });
  expect(m.focus).toHaveBeenCalledTimes(1);
});
it.each(["2027-03-10T00:00:00Z", "2027-03-12T00:00:00Z"])("keeps a Guam birth-day shot on the checkup date from Los Angeles at %s", async now => {
  vi.setSystemTime(new Date(now));
  setup([], "2027-03-10");
  m.baby.state.bootstrap.profile.timezone = "America/Los_Angeles";
  const visit = { ...event, occurred_at: "2027-03-09T16:00:00Z", data: { ...event.data, completed_test: true } };
  await mount(undefined, visit);
  await act(async () => { all("Field")[0].props.onChange("Example shot"); });
  await act(async () => { await button("Add shot").props.onPress(); });
  expect(m.logged[0]).toMatchObject({ child_id: "mia", data: { event_id: "visit" } });
  for (const zone of [guam, "America/Los_Angeles"]) expect(recordDay(m.logged[0].occurred_at, zone)).toBe("2027-03-10");
});

it("keeps the clinic date when the two days have no hours in common", async () => {
  vi.setSystemTime(new Date("2027-03-09T12:00:00Z"));
  setup([], "2027-03-10");
  m.baby.state.bootstrap.profile.timezone = "Pacific/Honolulu";
  const visit = { ...event, occurred_at: "2027-03-09T11:00:00Z", data: { ...event.data, completed_test: true, timezone: "Pacific/Kiritimati" } };
  await mount(undefined, visit);
  await act(async () => { all("Field")[0].props.onChange("Example shot"); });
  await act(async () => { await button("Add shot").props.onPress(); });
  expect(m.logged[0]).toMatchObject({ child_id: "mia", data: { event_id: "visit" } });
  expect(recordDay(m.logged[0].occurred_at, "Pacific/Kiritimati")).toBe("2027-03-10");
});

it("adds a shot typed in, linked to the visit and dated its day, and closes", async () => {
  setup([]);
  await mount();
  expect(button("Add shot").props.disabled).toBe(true);
  await act(async () => { all("Field")[0].props.onChange("  DTaP "); });
  await act(async () => { await button("Add shot").props.onPress(); });
  expect(m.logged).toEqual([expect.objectContaining({ kind: "custom", title: "DTaP", child_id: "mia", data: { label: "Shot", event_id: "visit" }, occurred_at: "2026-12-01T02:00:00.000Z" })]);
  expect(all("Field")[0].props.value).toBe("");
  expect(m.toast).toHaveBeenCalledWith("Shot saved on this visit.", expect.objectContaining({ label: "Undo" }));
  expect(m.saved).toHaveBeenCalledTimes(1);
});
it("offers the names this baby has had, newest first and once each, and saves one in a tap", async () => {
  setup([shot("old", "Hep B", { label: "Shot" }, "2026-10-01T02:00:00Z"), shot("newer", "hep b ", { label: "Shot" }, "2026-11-01T02:00:00Z"),
    shot("dtap", "DTaP", { label: "Shot" }, "2026-11-02T02:00:00Z"), shot("note", "Fussy", { label: "Note" }), shot("kai", "Flu", { label: "Shot" }, undefined, "kai")]);
  await mount();
  expect(all("Button").map((n) => n.props.title)).toEqual(["DTaP", "hep b", "Add shot"]);
  expect(all("Copy")[0].props.children).toBe("For Mia");
  expect(m.focus).not.toHaveBeenCalled();
  await act(async () => { await button("DTaP").props.onPress(); });
  expect(m.logged).toEqual([expect.objectContaining({ title: "DTaP", data: { label: "Shot", event_id: "visit" } })]);
  expect(m.saved).toHaveBeenCalledTimes(1);
});
it("leaves out a name already given on this date", async () => {
  expect(shotNames([shot("a", "DTaP", { label: "Shot" }), shot("b", "Hib", { label: "Shot" }, "2026-11-01T02:00:00Z")], "mia", ["dtap"])).toEqual(["Hib"]);
  expect(shotNames([], "mia")).toEqual([]);
});
it("keeps the name and says why when it can't be saved, under the button", async () => {
  setup([]);
  m.fail = "Storage is full.";
  await mount();
  await act(async () => { all("Field")[0].props.onChange("DTaP"); });
  await act(async () => { await button("Add shot").props.onPress(); });
  expect(all("Field")[0].props.value).toBe("DTaP");
  expect(all("Notice")[0].props.children).toBe("Storage is full.");
  expect(m.saved).not.toHaveBeenCalled();
});
it("keeps a half-typed name for the next time the sheet opens", async () => {
  setup([]);
  await mount();
  await act(async () => { all("Field")[0].props.onChange("Rotav"); });
  await act(async () => renderer!.unmount());
  await mount();
  expect(all("Field")[0].props.value).toBe("Rotav");
});
it("adds nothing before the baby is born, on a visit still to come, or from before the birth", async () => {
  const none = () => { expect(all("Field")).toHaveLength(0); expect(all("Notice")[0].props.children).toBe("Shots can be added from the day of the visit, once the baby is born. Nothing has changed."); };
  setup([], "2027-02-01");
  await mount();
  none();
  await act(async () => renderer!.unmount());
  setup([]);
  const later = "2026-12-15T00:00:00Z";
  await mount(later, { ...event, occurred_at: later });
  none();
  await act(async () => renderer!.unmount());
  setup([], "2026-11-15");
  const prenatal = "2026-11-01T00:00:00Z";
  await mount(prenatal, { ...event, occurred_at: prenatal });
  none();
});

it("dates a shot on a moved occurrence by the day it's shown on, and lists it coming back to the date it was opened from", async () => {
  setup([shot("given", "Hep B", { label: "Shot", event_id: "visit" })]);
  // A repeat's Dec 1 date moved to Dec 2: the screen shows Dec 2, and `at` is still the Dec 1 it was opened by.
  await mount("2026-12-01T00:00:00Z", { ...event, occurred_at: "2026-12-02T00:00:00Z" });
  await act(async () => { all("Field")[0].props.onChange("DTaP"); });
  await act(async () => { await button("Add shot").props.onPress(); });
  expect(m.logged[0].occurred_at).toBe("2026-12-02T02:00:00.000Z");
  await act(async () => renderer!.unmount());
  await mount("2026-12-01T00:00:00Z", event, false);
  await act(async () => { all("Row")[0].props.onPress(); });
  expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "given", fromVisit: "visit", visitAt: "2026-12-01T00:00:00Z" } });
});
it("keeps a name typed while the last shot was saving", async () => {
  setup([]);
  await mount();
  await act(async () => { all("Field")[0].props.onChange("DTaP"); });
  let release!: () => void;
  m.gate = new Promise<void>((resolve) => { release = resolve; });
  let saving!: Promise<void>;
  await act(async () => { saving = button("Add shot").props.onPress(); });
  await act(async () => { all("Field")[0].props.onChange("Hib"); });
  await act(async () => { release(); await saving; });
  expect(m.logged.map((r) => r.title)).toEqual(["DTaP"]);
  expect(all("Field")[0].props.value).toBe("Hib");
});

it("on a repeating visit, lists only the shots given on this date (#995)", async () => {
  const weekly = { ...event, data: { ...event.data, recurrence: { frequency: "weekly" } } } as BabyRecord;
  setup([shot("first", "Hep B", { label: "Shot", event_id: "visit" }), shot("next", "Flu", { label: "Shot", event_id: "visit" }, "2026-12-08T02:00:00Z")]);
  await mount("2026-12-01T00:00:00Z", weekly, false);
  expect(all("Row").map((n) => n.props.title)).toEqual(["Hep B"]);
  await act(async () => renderer!.unmount());
  await mount("2026-12-08T00:00:00Z", { ...weekly, occurred_at: "2026-12-08T00:00:00Z" }, false);
  expect(all("Row").map((n) => n.props.title)).toEqual(["Flu"]);
  // A visit that doesn't repeat shows every shot linked to it.
  await act(async () => renderer!.unmount());
  await mount(undefined, event, false);
  expect(all("Row").map((n) => n.props.title)).toEqual(["Hep B", "Flu"]);
});
it("on the page, lists the shots given with no way to add one, and nothing when there are none (#995)", async () => {
  setup([shot("given", "Hep B", { label: "Shot", event_id: "visit" })]);
  await mount(event.occurred_at, event, false);
  expect(all("Row").map((n) => n.props.title)).toEqual(["Hep B"]);
  expect(all("Field")).toHaveLength(0);
  expect(all("Button")).toHaveLength(0);
  await act(async () => renderer!.unmount());
  setup([]);
  await mount(event.occurred_at, event, false);
  expect(renderer!.toJSON()).toBeNull();
});
