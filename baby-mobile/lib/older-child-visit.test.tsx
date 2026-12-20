import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Child, EventOccurrence } from "./models";

const m = vi.hoisted(() => ({ push: vi.fn(), items: [] as EventOccurrence[], role: "parent" }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ state: { bootstrap: { profile: { timezone: "Pacific/Guam" },
  spaces: [{ id: "family", kind: "family", role: m.role }] } } }) }));
vi.mock("@/lib/use-events", () => ({ useUpcomingEvents: () => ({ items: m.items }) }));
vi.mock("@/lib/events", () => import("./events"));
vi.mock("../components/visit-sections", () => ({ NextVisitQuestions: "NextVisitQuestions" }));
vi.mock("../components/ui", () => ({ Row: "Row", Copy: "Copy" }));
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
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.items = []; m.role = "parent"; m.push.mockClear(); });
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); });

it.each(["Today", "Tracker"])("opens Juniper’s visit from %s instead of the newborn’s earlier visit", async (page) => {
  const visit = appointment("juniper-visit", child.id, "2026-12-23", "School checkup");
  m.items = [appointment("newborn-visit", "newborn", "2026-12-21", "Newborn checkup"), visit];
  await act(async () => {
    view = create(page === "Today" ? <NextEvent childId={child.id} visitChild={child} today={today} now={now} drafts={{ typed: {}, write() {}, choices: {}, choose() {} }} />
      : <UpcomingChildVisit child={child} today={today} now={now} />);
  });
  expect(row()!.props.detail).toContain("School checkup");
  await act(async () => row()!.props.onPress());
  expect(m.push).toHaveBeenCalledWith({ pathname: "/event/[id]", params: { id: visit.event_id, at: visit.original_start } });
});

it("prefills the child and appointment category for a parent, with no booking shortcut for a caregiver", async () => {
  await act(async () => { view = create(<UpcomingChildVisit child={child} today={today} now={now} />); });
  await act(async () => row()!.props.onPress());
  expect(m.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "event", category: "appointment", startFor: child.id } });
  m.role = "caregiver";
  await act(async () => view!.update(<UpcomingChildVisit child={child} today={today} now={now} />));
  expect(row()).toBeUndefined();
  m.items = [appointment("juniper-visit", child.id, "2026-12-23", "School checkup")];
  await act(async () => view!.update(<UpcomingChildVisit child={child} today={today} now={now} />));
  expect(row()!.props.detail).toContain("School checkup");
});
