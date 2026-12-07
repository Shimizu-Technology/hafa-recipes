import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { optimisticRecord, type BabyRecord } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, logged: [] as any[], toast: vi.fn(), push: vi.fn(), add: vi.fn(), fail: "" }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/milestones", () => import("./milestones"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/quick-care", () => ({
  careWrite: (kind: string, child_id: string, data: unknown, at: Date) => ({ id: "new", kind, title: "Entry", body: "", child_id, data, occurred_at: at.toISOString() }),
  logCare: async (_: unknown, record: never) => { if (m.fail) throw Error(m.fail); m.logged.push(record); return async () => undefined; },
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
const mount = (at = "2026-12-01T00:00:00Z") => act(async () => { renderer = create(<VisitShots visit={event} event={event} at={at} />); });
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); m.logged = []; m.fail = ""; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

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
  await mount(new Date(Date.now() + 7 * 86_400_000).toISOString());
  expect(all("Row")).toHaveLength(1);
  expect(all("Field")).toHaveLength(0);
});
