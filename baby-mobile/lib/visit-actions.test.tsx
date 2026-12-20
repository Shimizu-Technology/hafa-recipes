import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { optimisticRecord, type BabyRecord, type Child } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), add: vi.fn(), width: 480, fontScale: 1, papers: { busy: false, error: "", caregiver: false } }));
vi.mock("react-native", () => ({ View: "View", useWindowDimensions: () => ({ width: m.width, fontScale: m.fontScale }) }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/visits", () => import("./visits"));
vi.mock("../components/detail-chrome", () => ({ ActionSheet: "ActionSheet" }));
vi.mock("../components/ui", () => ({ Button: "Button", Copy: "Copy", Notice: "Notice" }));
vi.mock("../components/visit-papers", () => ({ useVisitPapers: () => ({ ...m.papers, add: m.add }) }));
import { VisitActions } from "../components/visit-actions";
import { visitParts } from "./visits";
import { expectNothingAboveMoves } from "./expect-ui07";

const guam = "Pacific/Guam";
const mia = { id: "mia", name: "Mia", birth_date: "2026-10-01", space_id: "fam", revision: 1 } as Child;
const checkup = { ...optimisticRecord({ id: "visit", kind: "event", title: "2 month checkup", body: "", child_id: "mia", occurred_at: "2026-12-01T00:00:00Z", data: { category: "appointment", timezone: guam } }), space_id: "fam" };
let renderer: ReactTestRenderer | undefined;
const setup = (children: Child[] = [mia]) => { m.baby = { state: { bootstrap: { profile: { timezone: guam }, children } } }; };
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const titles = () => all("Button").map((n) => n.props.title);
/** Something under the grid, the way the saved rows and Next steps are on the page. */
const Below = "Below", below = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === Below)[0];
const page = (visit: BabyRecord = checkup, at = visit.occurred_at) => <><VisitActions visit={visit} event={visit} at={at} />{React.createElement(Below)}</>;
const mount = (visit?: BabyRecord, at?: string) => act(async () => { renderer = create(page(visit, at)); });
// Dec 8, 2026 in Guam, a week after the checkup.
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-08T00:00:00Z")); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); m.width = 480; m.fontScale = 1; m.papers = { busy: false, error: "", caregiver: false }; setup(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("decides the buttons by whom the visit is for: a born baby's from the birth day, otherwise what they said and papers", () => {
  const expecting = { id: "bump", name: "Baby", due_date: "2027-03-01", space_id: "fam", revision: 1 } as Child;
  expect(visitParts([mia], { id: "v", child_id: "mia" }, "2026-12-01", "2026-12-08")).toEqual({ ahead: false, parts: ["numbers", "shots", "said", "paper"] });
  // Hers, after the birth: never the baby's numbers or shots.
  expect(visitParts([mia], { id: "v", child_id: null }, "2026-12-01", "2026-12-08")).toEqual({ ahead: false, parts: ["said", "paper"] });
  expect(visitParts([expecting], { id: "v", child_id: "bump" }, "2026-12-01", "2026-12-08")).toEqual({ ahead: false, parts: ["said", "paper"] });
  // A prenatal visit for a baby since born, and a baby's checkup still to come.
  expect(visitParts([mia], { id: "v", child_id: "mia" }, "2026-09-20", "2026-12-08").parts).toEqual(["said", "paper"]);
  expect(visitParts([mia], { id: "v", child_id: "mia" }, "2026-12-20", "2026-12-08")).toEqual({ ahead: true, parts: ["numbers", "shots", "said", "paper"] });
  // Her own visit still to come has nothing that waits for the day.
  expect(visitParts([mia], { id: "v", child_id: null }, "2026-12-20", "2026-12-08").ahead).toBe(false);
});

it("shows a baby's checkup four buttons in the order things happen, two across, opening their sheets", async () => {
  await mount();
  for (const action of all("Button")) expect(action.props.lines).toBeUndefined();
  expect(titles()).toEqual(["Measurements", "Shots", "What they said", "Photo of a paper"]);
  const rows = all("View").filter((n) => n.props.style?.flexDirection);
  expect(rows.map((n) => [n.props.style.flexDirection, n.findAll((child) => String(child.type) === "Button").length])).toEqual([["row", 2], ["row", 2]]);
  await act(async () => { all("Button")[1].props.onPress(); });
  expect(m.push).toHaveBeenCalledWith({ pathname: "/visit/[part]", params: { part: "shots", id: "visit", at: checkup.occurred_at } });
});

it("opens measurements on the all-day visit's date when the profile is still a day behind", async () => {
  vi.setSystemTime(new Date("2026-12-09T20:00:00Z"));
  setup([{ ...mia, id: "juniper", name: "Juniper", birth_date: "2024-12-10" }]);
  m.baby.state.bootstrap.profile.timezone = "Pacific/Honolulu";
  await mount({ ...checkup, child_id: "juniper", occurred_at: "2026-12-09T14:00:00Z", data: { ...checkup.data, all_day: true } });
  expect(all("Button").find((node) => node.props.title === "Measurements")?.props.disabled).toBe(false);
});
it.each([[375, 1], [390, 1], [480, 1.25], [768, 1.5]])("keeps Measurements together at width %i and scale %s", async (width, scale) => {
  m.width = width;
  m.fontScale = scale;
  await mount();
  expect(all("View").filter((n) => n.props.style?.flexDirection).map((n) => n.props.style.flexDirection)).toEqual(["column", "column"]);
});
it("shows her own visit her Numbers first, then What they said and Photo of a paper, opening her numbers sheet", async () => {
  m.baby.owner = "kami";
  await mount({ ...checkup, child_id: null, data: { ...checkup.data, for_member: "kami" }, created_by: "leon" });
  expect(titles()).toEqual(["Measurements", "What they said", "Photo of a paper"]);
  expect(all("View").filter((n) => n.props.style?.flexDirection).map((n) => n.findAll((child) => String(child.type) === "Button").length)).toEqual([2, 1]);
  await act(async () => { all("Button")[0].props.onPress(); });
  expect(m.push).toHaveBeenCalledWith({ pathname: "/visit/[part]", params: { part: "numbers", id: "visit", at: checkup.occurred_at } });
  // One made before visits named whose they are is its maker's.
  await act(async () => renderer!.unmount());
  await mount({ ...checkup, child_id: null, created_by: "kami" });
  expect(titles()[0]).toBe("Measurements");
});
it("gives Leon no Numbers on a visit he booked for Kami, nor on hers from before, since her numbers are hers alone", async () => {
  m.baby.owner = "leon";
  await mount({ ...checkup, child_id: null, data: { ...checkup.data, for_member: "kami" }, created_by: "leon" });
  expect(titles()).toEqual(["What they said", "Photo of a paper"]);
  await act(async () => renderer!.unmount());
  await mount({ ...checkup, child_id: null, created_by: "kami" });
  expect(titles()).toEqual(["What they said", "Photo of a paper"]);
  // The same visit, by whose phone it is on.
  expect(visitParts([mia], { id: "v", child_id: null, data: { for_member: "kami" } }, "2026-12-01", "2026-12-08", "kami").parts).toEqual(["numbers", "said", "paper"]);
  expect(visitParts([mia], { id: "v", child_id: null, data: { for_member: "kami" } }, "2026-12-01", "2026-12-08", "leon").parts).toEqual(["said", "paper"]);
});
it("opens the camera for a paper, and offers photos and files when it brings none back", async () => {
  await mount();
  await act(async () => { all("Button")[3].props.onPress(); });
  expect(m.add).toHaveBeenCalledWith("camera", undefined, expect.any(Function));
  expect(all("ActionSheet")[0].props.visible).toBe(false);
  await act(async () => { m.add.mock.calls[0][2](); });
  const sheet = all("ActionSheet")[0];
  expect(sheet.props.visible).toBe(true);
  expect(sheet.props.actions.map((a: { title: string }) => a.title)).toEqual(["Choose from photos", "Choose a file"]);
  await act(async () => { sheet.props.actions[1].onPress(); });
  expect(m.add).toHaveBeenLastCalledWith("document");
});
it("gives a caregiver none of them", async () => {
  m.papers.caregiver = true;
  await mount();
  expect(all("Button")).toHaveLength(0);
  expect(all("Copy")).toHaveLength(0);
});

it.each([1, 1.5])("on a baby's checkup still to come, shows Measurements and Shots turned off where they'll be, says they open on the visit day, and the day comes moving nothing (UI-07, text %s)", async (scale) => {
  m.fontScale = scale;
  const later = { ...checkup, occurred_at: "2026-12-20T00:00:00Z" };
  await mount(later);
  // In sight, so she can see what the visit day brings, and not tappable before it.
  expect(all("View").filter((n) => n.props.style?.opacity === 0)).toHaveLength(0);
  expect(titles()).toEqual(["Measurements", "Shots", "What they said", "Photo of a paper"]);
  const button = (title: string) => all("Button").find((n) => n.props.title === title)!;
  expect(["Measurements", "Shots"].map((title) => [button(title).props.disabled, button(title).props.accessibilityLabel]))
    .toEqual([[true, "Measurements, opens on the visit day"], [true, "Shots, opens on the visit day"]]);
  expect(all("Copy").map((n) => [n.props.children, n.props.limit])).toEqual([["Weight, length, head circumference and shots open on the visit day.", 2]]);
  // What they said and Photo of a paper are there to use before the day, laid out as on any other day.
  expect(button("What they said").props.disabled).toBe(false);
  await act(async () => { button("What they said").props.onPress(); });
  expect(m.push).toHaveBeenCalledWith({ pathname: "/visit/[part]", params: { part: "said", id: "visit", at: later.occurred_at } });
  await act(async () => { button("Photo of a paper").props.onPress(); });
  expect(m.add).toHaveBeenCalledWith("camera", undefined, expect.any(Function));
  const rows = all("View").filter((n) => n.props.style?.flexDirection).map((n) => n.props.style.flexDirection);
  expect(rows).toEqual(scale >= 1.5 ? ["column", "column"] : ["row", "row"]);
  // The day comes: Numbers and Shots turn on where they were, the line says what they're for, and nothing moves.
  const first = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "Button" && n.props.title === "Measurements")[0];
  const arrive = () => { vi.setSystemTime(new Date("2026-12-20T01:00:00Z")); renderer!.update(page(later)); };
  await expectNothingAboveMoves(renderer!, first, arrive);
  vi.setSystemTime(new Date("2026-12-08T00:00:00Z")); await act(async () => { renderer!.update(page(later)); });
  await expectNothingAboveMoves(renderer!, below, arrive);
  expect(button("Measurements").props.disabled).toBe(false);
  expect(button("Measurements").props.accessibilityLabel).toBeUndefined();
  expect(all("Copy").map((n) => n.props.children)).toEqual(["At the visit, save weight, length, head circumference and shots as they happen."]);
  await act(async () => { button("Measurements").props.onPress(); });
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/visit/[part]", params: { part: "numbers", id: "visit", at: later.occurred_at } });
});
it("says what the grid is for by the visit's day, never anything a doctor would say", async () => {
  // A week after: add what was missed, and change what's saved from its row.
  await mount();
  expect(all("Copy").map((n) => n.props.children)).toEqual(["Add anything you missed. You can also review or edit saved details."]);
  expect(all("Button").every((n) => !n.props.disabled)).toBe(true);
  await act(async () => renderer!.unmount());
  // A parent's own visit on its day: nothing waits for the day, and no baby's numbers are named.
  m.baby.owner = "leon";
  await mount({ ...checkup, child_id: null, occurred_at: "2026-12-08T01:00:00Z", data: { ...checkup.data, for_member: "kami" }, created_by: "leon" });
  expect(all("Copy").map((n) => n.props.children)).toEqual(["At the visit, save what they said or a photo of a paper."]);
  await act(async () => renderer!.unmount());
  // Her own visit still to come: nothing turned off, since nothing of hers waits for the day.
  await mount({ ...checkup, child_id: null, occurred_at: "2026-12-20T00:00:00Z", data: { ...checkup.data, for_member: "leon" }, created_by: "leon" });
  expect(all("Button").every((n) => !n.props.disabled)).toBe(true);
  expect(all("Copy")[0].props.children).toContain("your measurements");
});
it("opening a sheet, a paper's choices or a camera problem moves nothing on the page above what's under the grid (UI-07)", async () => {
  await mount();
  await expectNothingAboveMoves(renderer!, below, () => all("Button")[0].props.onPress());
  await expectNothingAboveMoves(renderer!, (root) => root.findAll((n) => String(n.type) === "Button" && n.props.title === "Photo of a paper")[0], async () => {
    all("Button")[3].props.onPress();
    m.add.mock.calls.at(-1)![2]();
    m.papers.error = "Camera access is off. You can turn it on in Settings, or choose a photo you already took.";
    renderer!.update(page());
  });
  // The problem shows under the grid.
  expect(all("Notice")).toHaveLength(1);
});
