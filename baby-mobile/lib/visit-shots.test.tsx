import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { optimisticRecord, type BabyRecord } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, logged: [] as any[], toast: vi.fn(), push: vi.fn(), add: vi.fn(), fail: "", gate: null as Promise<void> | null }));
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
vi.mock("../components/detail-chrome", () => ({ ActionSheet: "ActionSheet" }));
vi.mock("../components/visit-papers", () => ({ useVisitPapers: () => ({ add: m.add, busy: false, error: "" }) }));
vi.mock("../components/ui", () => ({ Button: "Button", Copy: "Copy", Field: "Field", Grouped: "Grouped", Notice: "Notice", Row: "Row", tap: vi.fn(), useToast: () => m.toast }));
import { VisitShots } from "../components/visit-shots";

let renderer: ReactTestRenderer | undefined;
const guam = "Pacific/Guam";
const event = { ...optimisticRecord({ id: "visit", kind: "event", title: "2 month checkup", body: "", child_id: "mia", occurred_at: "2026-12-01T00:00:00Z", data: { category: "appointment", timezone: guam } }), space_id: "fam" };
const shot = (id: string, title: string, data: BabyRecord["data"]) => optimisticRecord({ id, kind: "custom", title, body: "", child_id: "mia", occurred_at: "2026-12-01T02:00:00Z", data });
function setup(records: BabyRecord[], born = "2026-10-01") {
  m.baby = { records, state: { bootstrap: { profile: { timezone: guam }, children: [{ id: "mia", name: "Mia", birth_date: born, space_id: "fam" }] } } };
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const button = (title: string) => all("Button").find((n) => n.props.title === title)!;
const mount = (at = "2026-12-01T00:00:00Z", visit: BabyRecord = event) => act(async () => { renderer = create(<VisitShots visit={visit} event={visit} at={at} />); });
// Today is Dec 8, 2026 in Guam for every test, whatever day they run.
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-08T00:00:00Z")); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); m.logged = []; m.fail = ""; m.gate = null; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("adds a shot on the visit, linked to it and dated its day, and clears for the next", async () => {
  setup([shot("given", "Hep B", { label: "Shot", event_id: "visit" }), shot("other", "Flu", { label: "Shot" })]);
  await mount();
  expect(all("Row").map((n) => n.props.title)).toEqual(["Hep B"]);
  // The field and buttons come before the list, so a new shot never moves them.
  const order = renderer!.root.findAll((n) => ["Field", "Button", "Grouped"].includes(String(n.type))).map((n) => String(n.type));
  expect(order).toEqual(["Field", "Button", "Button", "Grouped"]);
  expect(button("Add shot").props.disabled).toBe(true);
  await act(async () => { all("Field")[0].props.onChange("  DTaP "); });
  await act(async () => { await button("Add shot").props.onPress(); });
  expect(m.logged).toEqual([expect.objectContaining({ kind: "custom", title: "DTaP", child_id: "mia", data: { label: "Shot", event_id: "visit" }, occurred_at: "2026-12-01T02:00:00.000Z" })]);
  expect(all("Field")[0].props.value).toBe("");
  expect(m.toast).toHaveBeenCalledWith("Shot saved on this visit.", expect.anything());
});
it("keeps the name and says why when it can't be saved", async () => {
  setup([]);
  m.fail = "Storage is full.";
  await mount();
  await act(async () => { all("Field")[0].props.onChange("DTaP"); });
  await act(async () => { await button("Add shot").props.onPress(); });
  expect(all("Field")[0].props.value).toBe("DTaP");
  expect(all("Notice")[0].props.children).toBe("Storage is full.");
});
it("puts the vaccine card with the visit's papers, by photo or camera", async () => {
  setup([]);
  await mount();
  await act(async () => { button("Add a photo of the vaccine card").props.onPress(); });
  const sheet = all("ActionSheet")[0];
  expect(sheet.props.visible).toBe(true);
  await act(async () => { sheet.props.actions[1].onPress(); });
  expect(m.add).toHaveBeenCalledWith("photo", "vaccine-card.jpg");
});
it("shows nothing before the baby is born, and no adding on a visit still to come", async () => {
  setup([], "2027-02-01");
  await mount();
  expect(renderer!.toJSON()).toBeNull();
  setup([shot("given", "Hep B", { label: "Shot", event_id: "visit" })]);
  await act(async () => renderer!.unmount());
  const later = "2026-12-15T00:00:00Z";
  await mount(later, { ...event, occurred_at: later });
  expect(all("Row")).toHaveLength(1);
  expect(all("Field")).toHaveLength(0);
});

it("dates a shot on a moved occurrence by the day it's shown on, and comes back to the date it was opened from", async () => {
  setup([shot("given", "Hep B", { label: "Shot", event_id: "visit" })]);
  // A repeat's Dec 1 date moved to Dec 2: the screen shows Dec 2, and `at` is still the Dec 1 it was opened by.
  await mount("2026-12-01T00:00:00Z", { ...event, occurred_at: "2026-12-02T00:00:00Z" });
  await act(async () => { all("Field")[0].props.onChange("DTaP"); });
  await act(async () => { await button("Add shot").props.onPress(); });
  expect(m.logged[0].occurred_at).toBe("2026-12-02T02:00:00.000Z");
  await act(async () => { all("Row")[0].props.onPress(); });
  expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "given", fromVisit: "visit", visitAt: "2026-12-01T00:00:00Z" } });
});
it("offers no shot on a visit from before the baby was born", async () => {
  setup([], "2026-11-15");
  const prenatal = "2026-11-01T00:00:00Z";
  await mount(prenatal, { ...event, occurred_at: prenatal });
  expect(renderer!.toJSON()).toBeNull();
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

it("on a repeating visit, shows only the shots given on this date (#995)", async () => {
  const weekly = { ...event, data: { ...event.data, recurrence: { frequency: "weekly" } } } as BabyRecord;
  setup([shot("first", "Hep B", { label: "Shot", event_id: "visit" }), { ...shot("next", "Flu", { label: "Shot", event_id: "visit" }), occurred_at: "2026-12-08T02:00:00Z" }]);
  await mount("2026-12-01T00:00:00Z", weekly);
  expect(all("Row").map((n) => n.props.title)).toEqual(["Hep B"]);
  await act(async () => renderer!.unmount());
  await mount("2026-12-08T00:00:00Z", { ...weekly, occurred_at: "2026-12-08T00:00:00Z" });
  expect(all("Row").map((n) => n.props.title)).toEqual(["Flu"]);
  // A visit that doesn't repeat shows every shot linked to it.
  await act(async () => renderer!.unmount());
  await mount();
  expect(all("Row").map((n) => n.props.title)).toEqual(["Hep B", "Flu"]);
});
it("with nothing to add, shows the shots already given and no way to add one (#995)", async () => {
  setup([shot("given", "Hep B", { label: "Shot", event_id: "visit" })]);
  await act(async () => { renderer = create(<VisitShots visit={event} event={event} at={event.occurred_at} adding={false} />); });
  expect(all("Row").map((n) => n.props.title)).toEqual(["Hep B"]);
  expect(all("Field")).toHaveLength(0);
  await act(async () => renderer!.unmount());
  setup([]);
  await act(async () => { renderer = create(<VisitShots visit={event} event={event} at={event.occurred_at} adding={false} />); });
  expect(renderer!.toJSON()).toBeNull();
});
