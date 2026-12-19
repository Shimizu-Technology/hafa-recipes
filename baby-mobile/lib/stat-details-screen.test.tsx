import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ params: {} as Record<string, string>, care: vi.fn() }));
vi.mock("expo-router", () => ({ useLocalSearchParams: () => mock.params }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ owner: "parent", state: { outbox: [], bootstrap: {
  children: [{ id: "a", name: "Mika" }, { id: "b", name: "Sam" }], profile: { timezone: "Pacific/Guam" },
} } }) }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: mock.care }));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", FilterChips: "FilterChips", Grouped: "Grouped", Loading: "Loading", Notice: "Notice", Screen: "Screen" }));
vi.mock("@/components/record-row", () => ({ RecordRow: "RecordRow" }));
import StatDetails from "../app/stat-details";

let screen: ReactTestRenderer;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.params = { kind: "diaper", child: "a", start: "2026-12-01T00:00:00.000Z", end: "2026-12-02T00:00:00.000Z", filter: "Poo" };
  mock.care.mockReset();
});
afterEach(async () => { await act(async () => screen.unmount()); vi.unstubAllGlobals(); });

it("shows only the selected baby's poo, then all their diapers without reading a different window", async () => {
  const row = { id: "wet", kind: "diaper", child_id: "a", occurred_at: mock.params.start, data: { type: "wet" } };
  const poo = { ...row, id: "poo", data: { type: "both", color: "yellow", texture: "soft" } };
  mock.care.mockReturnValue({ read: true, all: [poo, row, { ...poo, id: "other", child_id: "b" }] });
  await act(async () => { screen = create(<StatDetails />); });
  const records = () => screen.root.findAll(n => String(n.type) === "RecordRow").map(n => n.props.record);
  expect(records()).toEqual([poo]);
  await act(async () => screen.root.find(n => String(n.type) === "FilterChips").props.onChange("All"));
  expect(records()).toEqual([poo, row]);
  expect(mock.care).toHaveBeenLastCalledWith(expect.objectContaining({ child: "a", kinds: ["diaper"], occurred_from: mock.params.start, occurred_to: mock.params.end }));
});

it("does not fall back to another baby after removal", async () => {
  mock.params.child = "removed";
  await act(async () => { screen = create(<StatDetails />); });
  expect(mock.care).not.toHaveBeenCalled();
  expect(JSON.stringify(screen.toJSON())).toContain("Open Stats again");
});

it("warns about gaps when another phone can change a paged result", async () => {
  mock.care.mockReturnValue({ read: true, multiPage: true, all: [] });
  await act(async () => { screen = create(<StatDetails />); });
  expect(JSON.stringify(screen.toJSON())).toContain("Pull down to refresh");
  const accepts = mock.care.mock.calls[0][0].accepts;
  const row = { kind: "diaper", occurred_at: mock.params.start, data: { type: "wet" } };
  expect(accepts({ ...row, child_id: "a" })).toBe(true);
  expect(accepts({ ...row, child_id: null })).toBe(false);
});

it("shows cached entries and a warning after the background request superseding initial load fails", async () => {
  mock.care.mockReturnValue({ read: false, stale: true, loading: false, error: "", all: [
    { id: "cached", kind: "diaper", child_id: "a", occurred_at: mock.params.start, data: { type: "both" } },
  ] });
  await act(async () => { screen = create(<StatDetails />); });
  expect(JSON.stringify(screen.toJSON())).toContain("Only logs on this phone");
  expect(screen.root.findAll(n => String(n.type) === "Loading")).toHaveLength(0);
  expect(screen.root.find(n => String(n.type) === "RecordRow").props.record.id).toBe("cached");
});

it("looks back from the original Stats start for sleep overlapping a later day", async () => {
  mock.params = { kind: "sleep", child: "a", statsStart: "2026-10-01T00:00:00Z",
    start: "2026-10-04T00:00:00Z", end: "2026-10-05T00:00:00Z" };
  const sleep = { id: "long", kind: "sleep", child_id: "a", occurred_at: "2026-10-01T12:00:00Z",
    data: { end_at: "2026-10-04T12:00:00Z" } };
  mock.care.mockReturnValue({ read: true, all: [sleep] });
  await act(async () => { screen = create(<StatDetails />); });
  const request = mock.care.mock.calls[0][0];
  expect(request.occurred_from).toBe("2026-09-29T00:00:00.000Z");
  expect(request.accepts(sleep)).toBe(true);
  expect(request.accepts({ ...sleep, data: { end_at: mock.params.start } })).toBe(false);
  expect(screen.root.find(n => String(n.type) === "RecordRow").props.record.id).toBe("long");
});
