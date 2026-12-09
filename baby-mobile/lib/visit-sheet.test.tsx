import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { optimisticRecord } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, params: {} as Record<string, string>, back: vi.fn(), goBack: vi.fn(), push: vi.fn(), keyboard: false, hidden: [] as (() => void)[], arrive: [] as (() => void)[] }));
vi.mock("react-native", () => ({ View: "View", ScrollView: "ScrollView",
  Keyboard: { isVisible: () => m.keyboard, dismiss: vi.fn(), addListener: (_: string, done: () => void) => { m.hidden.push(done); return { remove() {} }; } } }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 34 }) }));
vi.mock("expo-router", () => ({ router: { back: m.back, push: m.push }, useLocalSearchParams: () => m.params,
  useNavigation: () => ({ canGoBack: () => true, goBack: m.goBack, addListener: (_: string, arrived: () => void) => { m.arrive.push(arrived); return () => {}; } }) }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/components/ui", () => ({ Copy: "Copy", Notice: "Notice", TopBar: "TopBar", space: {}, useColors: () => ({}) }));
vi.mock("@/components/visit-measurements", () => ({ VisitMeasurements: "VisitMeasurements" }));
vi.mock("@/components/visit-shots", () => ({ VisitShots: "VisitShots" }));
vi.mock("@/components/visit-sections", () => ({ VisitSaid: "VisitSaid" }));
import VisitSheet from "../app/visit/[part]";

const visit = { ...optimisticRecord({ id: "visit", kind: "event", title: "Checkup", body: "", child_id: "mia", occurred_at: "2026-12-01T00:00:00Z", data: { category: "appointment" } }), space_id: "fam" };
let renderer: ReactTestRenderer | undefined;
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const open = async (part: string, role = "parent") => {
  m.params = { part, id: "visit", at: "2026-12-01T00:00:00Z", on: "2026-12-02T00:00:00Z" };
  m.baby = { records: [visit], state: { bootstrap: { spaces: [{ id: "fam", kind: "family", role }] } } };
  await act(async () => { renderer = create(<VisitSheet />); });
};
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); m.keyboard = false; m.hidden = []; m.arrive = []; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("opens each button's form on the date shown, and closes once on Save", async () => {
  await open("numbers");
  expect(all("Copy")[0].props.children).toBe("Numbers");
  const numbers = all("VisitMeasurements")[0];
  expect(numbers.props).toMatchObject({ visit: { id: "visit", occurred_at: "2026-12-02T00:00:00Z" }, at: "2026-12-01T00:00:00Z", adding: true });
  await act(async () => { numbers.props.onSaved(); numbers.props.onSaved(); });
  expect(m.goBack).toHaveBeenCalledTimes(1);
});
it("tells Shots when the sheet is still, so the box can take the keyboard then", async () => {
  await open("shots");
  expect(all("VisitShots")[0].props).toMatchObject({ adding: true, arrived: false });
  await act(async () => { m.arrive.forEach((arrived) => arrived()); });
  expect(all("VisitShots")[0].props.arrived).toBe(true);
});
it("lets the keyboard go first, and opens Journal's editor only once the sheet has gone", async () => {
  await open("said");
  m.keyboard = true;
  const go = vi.fn();
  await act(async () => { all("VisitSaid")[0].props.open(go); });
  expect(m.goBack).not.toHaveBeenCalled();
  await act(async () => { m.hidden.forEach((done) => done()); });
  expect(m.goBack).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledTimes(1);
  expect(m.goBack.mock.invocationCallOrder[0]).toBeLessThan(go.mock.invocationCallOrder[0]);
});
it("adds nothing for a caregiver, a visit this phone doesn't hold, or a part it doesn't know", async () => {
  for (const [part, role, id] of [["shots", "caregiver", "visit"], ["numbers", "parent", "gone"], ["papers", "parent", "visit"]]) {
    await open(part, role);
    if (id === "gone") { m.params = { ...m.params, id }; await act(async () => { renderer!.update(<VisitSheet />); }); }
    expect(all("Notice").map((n) => n.props.children)).toEqual(["This can’t be added to this visit from here. Nothing has changed."]);
    expect([...all("VisitShots"), ...all("VisitMeasurements"), ...all("VisitSaid")]).toHaveLength(0);
    await act(async () => renderer!.unmount()); renderer = undefined;
  }
});
