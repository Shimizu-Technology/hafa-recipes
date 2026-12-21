import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ params: {} as Record<string, string>, care: vi.fn() }));
vi.mock("expo-router", () => ({ useLocalSearchParams: () => mock.params }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ owner: "parent", state: { outbox: [], bootstrap: {
  children: [{ id: "a", name: "Mika" }, { id: "b", name: "Sam" }], profile: { timezone: "Pacific/Guam" },
} } }) }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: mock.care }));
const ui = vi.hoisted(() => ({ Button: "Button", Copy: "Copy", FilterChips: "FilterChips", Grouped: "Grouped", HeaderAction: "HeaderAction", Icon: "Icon", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget", useColors: () => ({}), Screen: "Screen" }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("react-native", () => ({ AccessibilityInfo: { announceForAccessibility: vi.fn() }, Platform: { OS: "ios" }, View: "View" }));
vi.mock("../components/date-field", () => ({ DateField: "DateField", DatePicker: "DatePicker" }));
vi.mock("../components/row-menu", () => ({ RecordMenuRow: "RecordMenuRow" }));
vi.mock("../components/record-menu", () => ({ DeleteQuestions: "DeleteQuestions" }));
import StatDetails from "../app/stat-details";
import { StatsRangePicker } from "../components/stats-range";
import { clearStatsChoice, setStatsChoice } from "./stats-choice";

let screen: ReactTestRenderer;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.params = { kind: "diaper", child: "a", start: "2026-12-01T00:00:00.000Z", end: "2026-12-02T00:00:00.000Z", filter: "Poo" };
  mock.care.mockReset();
  setStatsChoice({ view: { unit: "week", day: null }, custom: null });
});
afterEach(async () => { await act(async () => screen.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); });

const chips = (label: string) => screen.root.find(n => String(n.type) === "FilterChips" && n.props.label === label);

it("shows only the selected baby's poo, then all their diapers without reading a different window", async () => {
  const row = { id: "wet", kind: "diaper", child_id: "a", occurred_at: mock.params.start, data: { type: "wet" } };
  const poo = { ...row, id: "poo", data: { type: "both", color: "yellow", texture: "soft" } };
  mock.care.mockReturnValue({ read: true, all: [poo, row, { ...poo, id: "other", child_id: "b" }] });
  await act(async () => { screen = create(<StatDetails />); });
  const records = () => screen.root.findAll(n => String(n.type) === "RecordMenuRow").map(n => n.props.record);
  expect(records()).toEqual([poo]);
  await act(async () => chips("Show").props.onChange("All"));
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
  expect(screen.root.find(n => String(n.type) === "RecordMenuRow").props.record.id).toBe("cached");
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
  expect(screen.root.find(n => String(n.type) === "RecordMenuRow").props.record.id).toBe("long");
});

describe("changing the range on the logs page", () => {
  // Noon on Dec 10 in Guam.
  const now = new Date("2026-12-10T02:00:00Z");
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); mock.care.mockReturnValue({ read: true, all: [] }); });
  const request = () => mock.care.mock.lastCall![0];

  it("reads the new window for the same baby and keeps Poo, and Stats shows the same range", async () => {
    // Stats stays mounted under this page; its picker stands in for it.
    await act(async () => { screen = create(<><StatDetails /><StatsRangePicker today="2026-12-10" /></>); });
    expect(chips("Date range").props.value).toBe("week");
    await act(async () => chips("Date range").props.onChange("day"));
    expect(request()).toEqual(expect.objectContaining({ child: "a", kinds: ["diaper"],
      occurred_from: "2026-12-09T14:00:00.000Z", occurred_to: now.toISOString() }));
    expect(chips("Show").props.value).toBe("Poo");
    expect(chips("Stats range").props.value).toBe("day");
    const poo = { id: "poo", kind: "diaper", child_id: "a", occurred_at: "2026-12-09T20:00:00Z", data: { type: "both" } };
    expect(request().accepts(poo)).toBe(true);
    expect(request().accepts({ ...poo, child_id: "b" })).toBe(false);
    // Six full days in Guam plus today so far, as Stats asks the API for.
    await act(async () => chips("Date range").props.onChange("week"));
    expect(request()).toEqual(expect.objectContaining({ child: "a", occurred_from: "2026-12-03T14:00:00.000Z", occurred_to: now.toISOString() }));
    expect(chips("Stats range").props.value).toBe("week");
  });

  it("opened for one tapped day, shows no range as chosen until she picks one, then reads that whole range", async () => {
    mock.params = { ...mock.params, part: "day" };
    await act(async () => { screen = create(<><StatDetails /><StatsRangePicker today="2026-12-10" /></>); });
    expect(chips("Date range").props.value).toBe("");
    expect(chips("Stats range").props.value).toBe("week");
    expect(request()).toEqual(expect.objectContaining({ occurred_from: mock.params.start, occurred_to: mock.params.end }));
    await act(async () => chips("Date range").props.onChange("week"));
    expect(chips("Date range").props.value).toBe("week");
    expect(request()).toEqual(expect.objectContaining({ child: "a", occurred_from: "2026-12-03T14:00:00.000Z", occurred_to: now.toISOString() }));
    expect(chips("Show").props.value).toBe("Poo");
  });
  it("opened for one day, Custom with unfinished dates left from before starts again at two weeks, so Stats never asks for them", async () => {
    mock.params = { ...mock.params, part: "day" };
    setStatsChoice({ custom: { from: "2026-12-09", to: "2026-12-05" } });
    await act(async () => { screen = create(<><StatDetails /><StatsRangePicker today="2026-12-10" /></>); });
    await act(async () => chips("Date range").props.onChange("custom"));
    expect(chips("Stats range").props.value).toBe("custom");
    expect(request()).toEqual(expect.objectContaining({ child: "a", occurred_from: "2026-11-26T14:00:00.000Z", occurred_to: now.toISOString() }));
    const from = screen.root.findAll(n => String(n.type) === "DateField" && n.props.label === "From");
    expect(from.map(f => f.props.value)).toEqual(["2026-11-27", "2026-11-27"]);
    expect(JSON.stringify(screen.toJSON())).not.toContain("Choose a start before the end");
  });
  it("tapping Custom again over an unfinished edit keeps Stats on dates the API takes", async () => {
    await act(async () => { screen = create(<><StatDetails /><StatsRangePicker today="2026-12-10" /></>); });
    await act(async () => chips("Date range").props.onChange("custom"));
    const from = () => screen.root.findAll(n => String(n.type) === "DateField" && n.props.label === "From")[0];
    await act(async () => from().props.onChange("2026-12-11"));
    const before = request().occurred_from;
    await act(async () => chips("Date range").props.onChange("custom"));
    expect(from().props.value).toBe("2026-11-27");
    expect(request().occurred_from).toBe("2026-11-26T14:00:00.000Z");
    expect(before).toBe("2026-11-26T14:00:00.000Z");
  });
  it("keeps the accepted default dates when today moves on past midnight", async () => {
    await act(async () => { screen = create(<StatsRangePicker today="2026-12-10" />); });
    await act(async () => chips("Stats range").props.onChange("custom"));
    await act(async () => { screen.update(<StatsRangePicker today="2026-12-11" />); });
    const field = (label: string) => screen.root.find(n => String(n.type) === "DateField" && n.props.label === label).props.value;
    expect([field("From"), field("To")]).toEqual(["2026-11-27", "2026-12-10"]);
  });
  it("goes back to today and no dates of hers at a sign-in boundary", async () => {
    await act(async () => { screen = create(<StatsRangePicker today="2026-12-10" />); });
    await act(async () => chips("Stats range").props.onChange("custom"));
    const from = () => screen.root.find(n => String(n.type) === "DateField" && n.props.label === "From");
    await act(async () => from().props.onChange("2026-12-01"));
    await act(async () => clearStatsChoice());
    expect(chips("Stats range").props.value).toBe("day");
    // Her dates are gone too: Custom starts again at the default two weeks.
    await act(async () => chips("Stats range").props.onChange("custom"));
    expect(from().props.value).toBe("2026-11-27");
  });
  it("takes custom dates here and gives them to Stats", async () => {
    await act(async () => { screen = create(<><StatDetails /><StatsRangePicker today="2026-12-10" /></>); });
    await act(async () => chips("Date range").props.onChange("custom"));
    // The page's own fields come first, then Stats'.
    const field = (label: string) => screen.root.findAll(n => String(n.type) === "DateField" && n.props.label === label), from = () => field("From");
    expect(from()).toHaveLength(2);
    await act(async () => from()[0].props.onChange("2026-12-01"));
    await act(async () => field("To")[0].props.onChange("2026-12-03"));
    expect(request()).toEqual(expect.objectContaining({ child: "a", occurred_from: "2026-11-30T14:00:00.000Z", occurred_to: "2026-12-03T14:00:00.000Z" }));
    expect(chips("Show").props.value).toBe("Poo");
    // Stats' own fields show the same dates.
    expect(from()[1].props.value).toBe("2026-12-01");
    expect(chips("Stats range").props.value).toBe("custom");
    // Dates the API would refuse leave the list where it was.
    await act(async () => from()[0].props.onChange("2026-12-05"));
    expect(request().occurred_from).toBe("2026-11-30T14:00:00.000Z");
    expect(JSON.stringify(screen.toJSON())).toContain("Choose a start before the end");
  });

  it("looks back from the new range's own start for sleep", async () => {
    mock.params = { kind: "sleep", child: "a", statsStart: "2026-10-01T00:00:00Z", start: "2026-10-04T00:00:00Z", end: "2026-10-05T00:00:00Z" };
    await act(async () => { screen = create(<StatDetails />); });
    await act(async () => chips("Date range").props.onChange("week"));
    // Two days before Dec 4 starts in Guam, not before the October Stats it was opened from.
    expect(request()).toEqual(expect.objectContaining({ kinds: ["sleep"], occurred_from: "2026-12-01T14:00:00.000Z", occurred_to: now.toISOString() }));
    const sleep = { id: "night", kind: "sleep", child_id: "a", occurred_at: "2026-12-03T10:00:00Z", data: { end_at: "2026-12-03T20:00:00Z" } };
    expect(request().accepts(sleep)).toBe(true);
    expect(request().accepts({ ...sleep, data: { end_at: "2026-12-03T13:00:00Z" } })).toBe(false);
  });
});

describe("the list (#6)", () => {
  // Noon on Dec 10 in Guam.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-10T02:00:00Z")); });
  const feed = (id: string, at: string, data: Record<string, unknown>) => ({ id, kind: "feeding", child_id: "a", occurred_at: at, data });
  const rows = [feed("today", "2026-12-10T01:00:00Z", { method: "breast" }), feed("formula", "2026-12-09T13:00:00Z", { method: "bottle", contents: "formula" }),
    feed("milk", "2026-12-09T12:00:00Z", { method: "bottle", contents: "breast_milk" })];
  const copies = () => screen.root.findAll(n => String(n.type) === "Copy").map(n => [n.props.children].flat().join(""));
  const listed = () => screen.root.findAll(n => String(n.type) === "RecordMenuRow").map(n => [n.props.record.id, n.props.underDay]);

  it("puts each day's feeds under its own header with its count, and drops the always-on note", async () => {
    mock.params = { kind: "feeding", child: "a", start: "2026-12-02T14:00:00Z", end: "2026-12-10T02:00:00Z" };
    mock.care.mockReturnValue({ read: true, all: rows });
    await act(async () => { screen = create(<StatDetails />); });
    expect(copies()).toEqual(expect.arrayContaining(["3 feeds", "Newest first", "Today · 1 feed", "Yesterday · 2 feeds"]));
    expect(copies().join(" ")).not.toContain("Logs load separately");
    // Each day is a header VoiceOver can jump to, read without the middle dot.
    const headers = screen.root.findAll(n => String(n.type) === "View" && n.props.accessibilityRole === "header");
    expect(headers.map(n => [n.props.accessible, n.props.accessibilityLabel])).toEqual([[true, "Today, 1 feed"], [true, "Yesterday, 2 feeds"]]);
    expect(listed()).toEqual([["today", true], ["formula", true], ["milk", true]]);
    expect(chips("Show").props.options.map((o: { label: string }) => o.label)).toEqual(["All", "Nursing", "Breast milk", "Formula"]);
    await act(async () => chips("Show").props.onChange("Formula"));
    expect(listed()).toEqual([["formula", true]]);
    expect(copies()).toContain("Yesterday · 1 feed");
  });
  it("reads out her own logs' total by the name on its chip, not the one it's saved under", async () => {
    mock.params = { kind: "custom", child: "a", start: "2026-12-02T14:00:00Z", end: "2026-12-10T02:00:00Z", filter: "Vitamins and medicine" };
    mock.care.mockReturnValue({ read: true, all: [{ id: "iron", kind: "custom", title: "", body: "", child_id: null, occurred_at: "2026-12-09T20:00:00Z", data: { label: "Vitamins and medicine", value: "Iron" } }] });
    await act(async () => { screen = create(<StatDetails />); });
    expect(chips("Show").props.options.map((o: { label: string }) => o.label)).toContain("My vitamins & medicine");
    const total = screen.root.findAll(n => String(n.type) === "View" && n.props.accessible && !n.props.accessibilityRole);
    expect(total.map(n => n.props.accessibilityLabel)).toEqual([expect.stringMatching(/^My vitamins & medicine: 1 /)]);
  });
  it("keeps all bottles as one more chip when Compare days opens it that way", async () => {
    mock.params = { kind: "feeding", child: "a", start: "2026-12-02T14:00:00Z", end: "2026-12-10T02:00:00Z", filter: "Bottle", part: "period" };
    mock.care.mockReturnValue({ read: true, all: rows });
    await act(async () => { screen = create(<StatDetails />); });
    expect(chips("Show").props.value).toBe("Bottle");
    expect(chips("Show").props.options.map((o: { label: string }) => o.label)).toEqual(["All", "Nursing", "Breast milk", "Formula", "All bottles"]);
    expect(listed().map(([id]) => id)).toEqual(["formula", "milk"]);
  });
});

it("gives each log its long-press row, read against the phone's own logs, and asks a co-parent's Still delete? here", async () => {
  const poo = { id: "juniper-poo", kind: "diaper", child_id: "a", occurred_at: mock.params.start, data: { type: "both" } };
  mock.care.mockReturnValue({ read: true, all: [poo] });
  await act(async () => { screen = create(<StatDetails />); });
  expect(screen.root.findAll(n => String(n.type) === "DeleteQuestions")).toHaveLength(1);
  const props = screen.root.find(n => String(n.type) === "RecordMenuRow").props;
  expect(props).toMatchObject({ record: poo, underDay: true });
  // Not the filtered list: a newer feed than the window shows still says a timer was left going.
  expect("rows" in props).toBe(false);
});
