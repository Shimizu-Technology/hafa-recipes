import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { expectNothingAboveMoves } from "./expect-ui07";
import type { Child, EventOccurrence } from "./models";

const m = vi.hoisted(() => ({ push: vi.fn(), items: [] as EventOccurrence[], role: "parent", fontScale: 1, failed: false, ask: false, record: null as unknown }));
vi.mock("react-native", () => ({ View: "View", useWindowDimensions: () => ({ fontScale: m.fontScale }) }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ current: () => true, owner: "mom", records: [], api: { record: async () => m.record }, state: { bootstrap: { children: [{ id: "juniper" }, { id: "newborn" }], profile: { timezone: "Pacific/Guam" },
  spaces: [{ id: "family", kind: "family", role: m.role }] } } }) }));
vi.mock("@/lib/use-events", () => ({ useUpcomingEvents: () => ({ items: m.items, failed: m.failed }) }));
vi.mock("@/lib/events", () => import("./events"));
vi.mock("../components/visit-sections", () => ({ useVisitAsk: () => m.ask ? { row: React.createElement("Row", { title: "Questions for the doctor" }) } : {} }));
vi.mock("../components/ui", () => ({ Row: "Row", Copy: "Copy", Grouped: "Grouped", useClosingToast: () => vi.fn(), useToast: () => vi.fn() }));
import { NextEvent, UpcomingChildVisit } from "../components/event-row";

const child: Child = { id: "juniper", name: "Juniper", birth_date: "2019-10-01", revision: 1, space_id: "family" };
const today = "2026-12-20", now = new Date(`${today}T02:00:00Z`);
const appointment = (id: string, child_id: string, day: string, title: string): EventOccurrence => {
  const start = `${day}T03:00:00Z`;
  return { event_id: id, child_id, title, category: "appointment", occurrence_start: start, original_start: start, occurrence_end: null,
    all_day: false, repeats: false, timezone: "Pacific/Guam", location: null, attendees: [], changed: false, revision: 1 };
};
let view: ReactTestRenderer | undefined;
const row = () => view!.root.findAllByType("Row" as never).find((node) => node.props.title === "Next visit");
const visitSection = (page: string) => page === "Today"
  ? <NextEvent childId={child.id} visitChild={child} today={today} now={now} />
  : <UpcomingChildVisit child={child} today={today} now={now} />;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.items = []; m.role = "parent"; m.fontScale = 1; m.failed = false; m.ask = false; m.push.mockClear(); });
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); });

it.each(["Today", "Tracker"])("opens Juniper’s visit from %s instead of the newborn’s earlier visit", async (page) => {
  const visit = appointment("juniper-visit", child.id, "2026-12-23", "School checkup");
  m.items = [appointment("newborn-visit", "newborn", "2026-12-21", "Newborn checkup"), visit];
  await act(async () => { view = create(visitSection(page)); });
  expect(row()!.props.detail).toContain("School checkup");
  await act(async () => row()!.props.onPress());
  expect(m.push).toHaveBeenCalledWith({ pathname: "/event/[id]", params: { id: visit.event_id, at: visit.original_start } });
});

it("prefills the child and appointment category for a parent", async () => {
  await act(async () => { view = create(<UpcomingChildVisit child={child} today={today} now={now} />); });
  await act(async () => row()!.props.onPress());
  expect(m.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "event", category: "appointment", startFor: child.id } });
});

it.each([["Today", "parent"], ["Today", "caregiver"], ["Tracker", "parent"], ["Tracker", "caregiver"]])(
  "keeps the visit slot on %s when the %s's calendar read fails (UI-07)", async (page, role) => {
    m.role = role;
    const tree = () => <>{visitSection(page)}{React.createElement("Button", { title: "Care logs" })}</>;
    await act(async () => { view = create(tree()); });
    const target = (root: ReactTestRenderer["root"]) => root.findByProps({ title: "Care logs" });
    const reservedLines = row()!.props.reservedDetailLines;
    expect(reservedLines).toBe(3);
    await expectNothingAboveMoves(view!, target, () => { m.failed = true; view!.update(tree()); });
    expect(row()!.props.detail).toBe("Couldn't check visits just now. Pull down to try again.");
    expect(row()!.props.onPress).toBeUndefined();
    expect(row()!.props.reservedDetailLines).toBe(reservedLines);

    await expectNothingAboveMoves(view!, target, () => {
      m.items = [appointment("juniper-visit", child.id, "2026-12-23", "School checkup")];
      view!.update(tree());
    });
    expect(row()!.props.detail).toContain("School checkup");
    expect(row()!.props.onPress).toBeTypeOf("function");
    expect(row()!.props.reservedDetailLines).toBe(reservedLines);
  },
);

it.each(["Today", "Tracker"])("reserves the caregiver's Next visit row on %s before the visit arrives (UI-07)", async (page) => {
  m.role = "caregiver";
  const visit = appointment("juniper-visit", child.id, "2026-12-23", "School checkup");
  const tree = () => <>{visitSection(page)}{React.createElement("Button", { title: "Care logs" })}</>;
  await act(async () => { view = create(tree()); });
  const emptyRow = row()?.props;
  await expectNothingAboveMoves(view!, (root) => root.findByProps({ title: "Care logs" }), () => {
    m.items = [visit];
    view!.update(tree());
  });
  expect(emptyRow?.detail).toBe("No visit booked");
  expect(emptyRow?.onPress).toBeUndefined();
  expect(row()!.props.detail).toContain("School checkup");
  await act(async () => row()!.props.onPress());
  expect(m.push).toHaveBeenCalledWith({ pathname: "/event/[id]", params: { id: visit.event_id, at: visit.original_start } });
});

it.each([[1, 2], [1.3, undefined]])("uses the right detail line limit at font scale %s", async (fontScale, lines) => {
  m.fontScale = fontScale;
  m.items = [appointment("juniper-visit", child.id, "2026-12-23", "School checkup and conversation with the pediatrician")];
  await act(async () => { view = create(visitSection("Today")); });
  expect(row()!.props.detailLines).toBe(lines);
});

it("renders nothing in quiet mode without an upcoming event or a child visit row", async () => {
  await act(async () => { view = create(<NextEvent childId={child.id} today={today} now={now} quiet />); });
  expect(view!.toJSON()).toBeNull();
});

it("shows the checkup in Next up behind something sooner, once each, with its questions under it", async () => {
  m.ask = true;
  const checkup = appointment("checkup", child.id, "2026-12-28", "2-month checkup"), family = { ...appointment("visit", child.id, "2026-12-23", "Grandparents"), category: "family" as const };
  const titles = () => view!.root.findAllByType("Grouped" as never)[0].findAllByType("Row" as never).map((node) => node.props.title);
  m.items = [family, checkup];
  await act(async () => { view = create(<NextEvent childId={child.id} today={today} now={now} quiet />); });
  expect(titles()).toEqual(["Grandparents", "2-month checkup", "Doctor summary", "Questions for the doctor"]);
  await act(async () => view!.unmount());
  m.items = [checkup, family];
  await act(async () => { view = create(<NextEvent childId={child.id} today={today} now={now} quiet />); });
  expect(titles()).toEqual(["2-month checkup", "Doctor summary", "Questions for the doctor"]);
  // An older child's own visit row has it already.
  await act(async () => view!.unmount());
  await act(async () => { view = create(<NextEvent childId={child.id} visitChild={child} today={today} now={now} />); });
  expect(titles()).toEqual(["Doctor summary", "Questions for the doctor"]);
  // With something else sooner, they stay under her visit, never under the other event.
  await act(async () => view!.unmount());
  m.items = [family, { ...checkup, child_id: child.id }];
  await act(async () => { view = create(<NextEvent childId={child.id} visitChild={child} today={today} now={now} />); });
  const groups = view!.root.findAllByType("Grouped" as never).map((group) => group.findAllByType("Row" as never).map((node) => node.props.title));
  expect(groups).toEqual([["Doctor summary", "Questions for the doctor"], ["Grandparents"]]);
});

const summary = () => view!.root.findAllByType("Row" as never).find(node => node.props.title === "Doctor summary");
it.each(["parent", "caregiver"])("keeps the older child's summary row in place as a visit comes in for a %s (UI-07)", async (role) => {
  m.role = role;
  const tree = () => <>{visitSection("Today")}{React.createElement("Button", { title: "Care logs" })}</>;
  await act(async () => { view = create(tree()); });
  if (role === "caregiver") expect(summary()).toBeUndefined();
  else {
    await act(async () => summary()!.props.onPress());
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/doctor-summary", params: { child: child.id } });
  }
  const visit = appointment("checkup", child.id, "2026-12-28", "Juniper’s checkup");
  await expectNothingAboveMoves(view!, (root) => root.findByProps({ title: "Care logs" }), () => { m.items = [visit]; view!.update(tree()); });
  expect(row()!.props.detail).toContain(visit.title);
  if (role === "caregiver") return expect(summary()).toBeUndefined();
  await act(async () => summary()!.props.onPress());
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/doctor-summary", params: expect.objectContaining({
    child: child.id, visit: visit.event_id, at: visit.occurrence_start, visitAt: visit.original_start,
  }) });
});

it("opens a visit that lost its child, so its page can ask whose totals to include", async () => {
  const visit = { ...appointment("lost", "", "2026-12-23", "Checkup"), child_id: null };
  m.items = [visit];
  await act(async () => { view = create(<NextEvent childId={child.id} today={today} now={now} quiet />); });
  m.record = { id: "lost", child_id: null, created_by: "mom", data: { category: "appointment" } };
  await act(async () => summary()!.props.onPress());
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/event/[id]", params: { id: "lost", at: visit.original_start } });
  // Her own visit, named for her, goes straight to the summary; her partner's brings only its questions and notes.
  for (const member of ["mom", "dad"]) {
    m.record = { id: "lost", child_id: null, created_by: "mom", data: { category: "appointment", for_member: member } };
    await act(async () => summary()!.props.onPress());
    const { pathname, params } = m.push.mock.lastCall![0];
    expect([pathname, params.visit, params.visitOnly]).toEqual(["/doctor-summary", "lost", member === "dad" ? "1" : undefined]);
  }
});
