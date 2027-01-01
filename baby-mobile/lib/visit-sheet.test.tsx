import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { optimisticRecord, type BabyRecord } from "./models";
import { visitDayOf } from "./visits";

const m = vi.hoisted(() => ({ baby: null as any, params: {} as Record<string, string>, back: vi.fn(), goBack: vi.fn(), push: vi.fn(), keyboard: false, hidden: [] as (() => void)[], arrive: [] as (() => void)[], removals: [] as (() => void)[], returns: [] as (() => void)[], covered: false }));
vi.mock("react-native", () => ({ View: "View", ScrollView: "ScrollView",
  Keyboard: { isVisible: () => m.keyboard, dismiss: vi.fn(), addListener: (_: string, done: () => void) => { m.hidden.push(done); return { remove() {} }; } } }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 34 }) }));
vi.mock("expo-router", () => ({ router: { back: m.back, push: m.push }, useLocalSearchParams: () => m.params,
  useNavigation: () => ({ canGoBack: () => true, goBack: m.goBack, isFocused: () => !m.covered, addListener: (event: string, heard: () => void) => { (event === "beforeRemove" ? m.removals : event === "focus" ? m.returns : m.arrive).push(heard); return () => {}; } }) }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/events", () => import("./events"));
vi.mock("@/components/ui", () => ({ Copy: "Copy", Notice: "Notice", TopBar: "TopBar", space: {}, useColors: () => ({}) }));
vi.mock("@/components/tab-stack", () => ({ HelpButton: "HelpButton" }));
vi.mock("@/components/visit-measurements", () => ({ VisitMeasurements: "VisitMeasurements" }));
vi.mock("@/components/visit-shots", () => ({ VisitShots: "VisitShots" }));
vi.mock("@/components/visit-numbers", () => ({ VisitNumbers: "VisitNumbers" }));
vi.mock("@/components/visit-sections", () => ({ VisitQuestions: "VisitQuestions", VisitSaid: "VisitSaid" }));
import VisitSheet from "../app/visit/[part]";

const visit = { ...optimisticRecord({ id: "visit", kind: "event", title: "Checkup", body: "", child_id: "mia", occurred_at: "2026-12-01T00:00:00Z", data: { category: "appointment" } }), space_id: "fam" };
let renderer: ReactTestRenderer | undefined;
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const open = async (part: string, role = "parent", event: BabyRecord = visit, at = "2026-12-01T00:00:00Z") => {
  m.params = { part, id: "visit", at };
  m.baby = { records: [event], state: { bootstrap: { spaces: [{ id: "fam", kind: "family", role }] } } };
  await act(async () => { renderer = create(<VisitSheet />); });
};
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); m.keyboard = false; m.hidden = []; m.arrive = []; m.removals = []; m.returns = []; m.covered = false; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("opens each button's form on the date shown, and closes once on Save", async () => {
  await open("numbers");
  expect(all("Copy")[0].props.children).toBe("Measurements");
  const numbers = all("VisitMeasurements")[0];
  expect(numbers.props).toMatchObject({ visit: { id: "visit", occurred_at: "2026-12-01T00:00:00.000Z" }, at: "2026-12-01T00:00:00Z", adding: true });
  await act(async () => { numbers.props.onSaved(); numbers.props.onSaved(); });
  expect(m.goBack).toHaveBeenCalledTimes(1);
});
it("opens her own numbers on a parent's visit, and the baby's measurements on a baby's", async () => {
  await open("numbers", "parent", { ...visit, child_id: null });
  expect(all("VisitMeasurements")).toHaveLength(0);
  const hers = all("VisitNumbers")[0];
  expect(hers.props).toMatchObject({ visit: { id: "visit", child_id: null }, adding: true, arrived: false });
  await act(async () => { m.arrive.forEach((arrived) => arrived()); });
  expect(all("VisitNumbers")[0].props.arrived).toBe(true);
  await act(async () => { all("VisitNumbers")[0].props.onSaved(); });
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
it("has Help before Close, and leaves it up when a save finishes under it", async () => {
  await open("numbers");
  expect(all("TopBar")[0].props.help.type).toBe("HelpButton");
  m.covered = true;
  await act(async () => { all("VisitMeasurements")[0].props.onSaved(); });
  expect(m.goBack).not.toHaveBeenCalled();
  m.covered = false;
  await act(async () => { m.returns.forEach((heard) => heard()); });
  expect(m.goBack).toHaveBeenCalledTimes(1);
});
it("adds nothing for a caregiver, a visit this phone doesn't hold, or a part it doesn't know", async () => {
  for (const [part, role, id] of [["numbers", "caregiver", "visit"], ["shots", "caregiver", "visit"], ["numbers", "parent", "gone"], ["papers", "parent", "visit"]]) {
    await open(part, role);
    if (id === "gone") { m.params = { ...m.params, id }; await act(async () => { renderer!.update(<VisitSheet />); }); }
    expect(all("Notice").map((n) => n.props.children)).toEqual(["This can’t be added to this visit from here. Nothing has changed."]);
    expect([...all("VisitShots"), ...all("VisitMeasurements"), ...all("VisitSaid")]).toHaveLength(0);
    await act(async () => renderer!.unmount()); renderer = undefined;
  }
});

it("saves on the day the page shows: a date of a timed series made all day keeps its own day, and `at` stays the way back", async () => {
  // Weekly at 9 AM in Guam; Nov 9's date changed to all day. Her profile is in Los Angeles, where that midnight is Nov 8.
  const series = { ...visit, occurred_at: "2026-11-01T23:00:00.000Z", data: { category: "appointment", timezone: "Pacific/Guam", recurrence: { frequency: "weekly" },
    exceptions: [{ original_start: "2026-11-08T23:00:00.000Z", overrides: { all_day: true, start: "2026-11-08T14:00:00.000Z" } }] } } as unknown as BabyRecord;
  await open("shots", "parent", series, "2026-11-08T23:00:00.000Z");
  const shots = all("VisitShots")[0].props;
  expect(shots).toMatchObject({ at: "2026-11-08T23:00:00.000Z", visit: { occurred_at: "2026-11-08T14:00:00.000Z", data: { all_day: true } } });
  expect(visitDayOf(shots.visit.occurred_at, shots.visit.data, "America/Los_Angeles")).toBe("2026-11-09");
  // Opened without a date, it's the series' first, as the page shows it then.
  await act(async () => renderer!.unmount());
  await open("shots", "parent", series, undefined as never);
  expect(all("VisitShots")[0].props.visit).toMatchObject({ occurred_at: "2026-11-01T23:00:00.000Z", data: { all_day: false } });
});
it("never goes back for a save that finishes after the sheet was swiped away", async () => {
  await open("numbers");
  await act(async () => { m.removals.forEach((heard) => heard()); });
  await act(async () => { all("VisitMeasurements")[0].props.onSaved(); });
  expect(m.goBack).not.toHaveBeenCalled();
  // Nor once the keyboard it waited on goes.
  await act(async () => renderer!.unmount()); renderer = undefined;
  await open("said");
  m.keyboard = true;
  const go = vi.fn();
  await act(async () => { all("VisitSaid")[0].props.open(go); });
  await act(async () => { m.removals.forEach((heard) => heard()); m.hidden.forEach((done) => done()); });
  expect(m.goBack).not.toHaveBeenCalled();
  expect(go).not.toHaveBeenCalled();
});

it("opens the questions from Today, still before the keyboard comes, and closes on a save", async () => {
  await open("question");
  expect(all("Copy")[0].props.children).toBe("Questions for the doctor");
  expect(all("VisitQuestions")[0].props).toMatchObject({ visit: { id: "visit" }, arrived: false });
  await act(async () => { m.arrive.forEach((arrived) => arrived()); });
  expect(all("VisitQuestions")[0].props.arrived).toBe(true);
  await act(async () => { all("VisitQuestions")[0].props.onSaved(); });
  expect(m.goBack).toHaveBeenCalledTimes(1);
});
