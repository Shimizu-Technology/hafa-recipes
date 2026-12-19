import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BabyRecord, RecordData } from "./models";
import { byTime, milkMix, peak } from "./daily-patterns";

const m = vi.hoisted(() => ({ child: "a", read: vi.fn() }));
vi.mock("expo-router", () => ({ useLocalSearchParams: () => ({ child: m.child }) }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ state: { outbox: [], bootstrap: {
  children: [{ id: "a", name: "Mika" }], profile: { timezone: "Pacific/Guam" },
} } }) }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: m.read }));
vi.mock("@/components/care-glance", () => ({ useMinuteClock: () => new Date("2027-01-07T15:00:00Z") }));
vi.mock("../components/stat-bars", () => ({ Legend: "Legend", SplitBar: "SplitBar", useSeriesColors: () => ["blue"] }));
vi.mock("@/components/record-row", () => ({ RecordRow: "RecordRow" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", FilterChips: "FilterChips",
  Loading: "Loading", Notice: "Notice", QuietRow: "QuietRow", Screen: "Screen", Grouped: "Grouped" }));
import DailyPatterns from "../app/daily-patterns";

function feed(at: string, data: RecordData = {}) {
  return { id: at, kind: "feeding", child_id: "a", occurred_at: at, data: { method: "bottle", ...data } } as BabyRecord;
}
const a = feed("2027-01-01T14:00:00Z", { amount: 2, unit: "oz", contents: "breast_milk" });
const b = feed("2027-01-02T17:59:59Z", { amount: 30, unit: "ml", contents: "formula" });
const c = feed("2027-01-02T18:00:00Z", { amount: 10 });
it("counts measured volume, keeps unmarked milk in the denominator and never estimates nursing", () => {
  const mix = milkMix([a,b,c,feed("d"),feed("e", { amount: 0 }),feed("f", { method: "breast", duration_minutes: 25 })]);
  expect(mix).toMatchObject({ values: [30,60,10], missing: 2, nursing: 1, converted: true });
  expect(mix.items).toEqual(["Formula · 30 mL · 30%", "Breast milk · 60 mL · 60%", "Not marked · 10 mL · 10%"]);
  expect(milkMix([feed("d")]).items).toEqual([]);
});
it("uses local four-hour boundaries, median sizes and separate peaks", () => {
  const bins = byTime([a,b,c,feed("2027-01-02T19:00:00Z",{amount:100}),feed("2027-01-03T19:00:00Z",{amount:90}),
    feed("2027-01-02T15:00:00Z"),feed("2027-01-02T16:00:00Z")], "Pacific/Guam");
  expect(bins[0]).toMatchObject({ days: 2, median: 45, total: 90 });
  expect(peak(byTime([a,b],"Pacific/Guam"),"median")).toBeNull();
  expect(peak(bins,"count")).toBe("Midnight – 4 am");
  expect(peak(bins,"median")).toBe("4 am – 8 am");
  expect(peak(byTime([a,c],"UTC"),"count")).toBeNull();
  expect(peak(byTime([a,feed("2027-01-01T15:00:00Z")],"Pacific/Guam"),"count")).toBeNull();
});
it("names a busiest or largest time only from two days or more, each guard on its own", () => {
  // Guam is UTC+10: 15:00Z is 1 am (Midnight – 4 am), 23:00Z is 9 am (8 am – Noon).
  const at = (day: string, hour: string, data: Partial<RecordData> = {}) => feed(`2027-01-${day}T${hour}:00:00Z`, data);
  // Three in one window on a single day, one in another: more entries, but not a pattern yet.
  expect(peak(byTime([at("01", "15"), at("01", "16"), at("01", "17"), at("01", "23")], "Pacific/Guam"), "count")).toBeNull();
  // Feeds on two days, but bottle sizes from only one of them: no largest typical bottle.
  const sizes = byTime([at("01", "15", { amount: 200 }), at("02", "15"), at("01", "23", { amount: 50 }), at("02", "23", { amount: 50 })], "Pacific/Guam");
  expect(sizes[0]).toMatchObject({ days: 2, bottleDays: 1 });
  expect(peak(sizes, "median")).toBeNull();
});
it("calls two bottles that read the same size a tie, whatever the float underneath", () => {
  const at = (day: string, hour: string, data: Partial<RecordData>) => feed(`2027-01-${day}T${hour}:00:00Z`, data);
  // 4.1 oz is 122.999… mL and shows as 123 mL, the same as a 123 mL bottle.
  const groups = byTime([at("01", "15", { amount: 4.1, unit: "oz" }), at("02", "15", { amount: 4.1, unit: "oz" }),
    at("01", "23", { amount: 123, unit: "ml" }), at("02", "23", { amount: 123, unit: "ml" })], "Pacific/Guam");
  expect(peak(groups, "median")).toBeNull();
});
it("counts a mixed diaper once and both repeated hours on a fall-back day", () => {
  const diapers = ["05","06"].map(hour => ({ ...feed("2026-11-01T"+hour+":15:00Z"), kind: "diaper", data: { type: "both" } } as BabyRecord));
  const group = byTime(diapers, "America/New_York")[0];
  expect(group).toMatchObject({ days: 1, pee: 2, poo: 2, median: null });
  expect(group.records).toHaveLength(2);
});
let screen: ReactTestRenderer;
const mount = async () => { await act(async () => { screen = create(<DailyPatterns />); }); };
const all = (type: string) => screen.root.findAll(n => String(n.type) === type);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  m.child = "a"; m.read.mockReset().mockReturnValue({ read: true, all: [b,a,c] });
});
afterEach(async () => { await act(async () => screen?.unmount()); vi.unstubAllGlobals(); });
it("limits vault reads to the chosen child, kind and completed days and reveals only that window", async () => {
  await mount();
  const query = m.read.mock.calls[0][0];
  expect(query).toMatchObject({ child: "a", kinds: ["feeding"], occurred_from: "2026-12-31T14:00:00.000Z", occurred_to: "2027-01-07T14:00:00.000Z" });
  expect(query.accepts(feed(query.occurred_from))).toBe(true);
  expect(query.accepts(feed(query.occurred_to))).toBe(false);
  expect(query.accepts({ ...a, child_id: "b" })).toBe(false);
  expect(query.accepts({ ...a, kind: "sleep" })).toBe(false);
  await act(async () => all("QuietRow")[0].props.onPress());
  expect(all("RecordRow").map(r => r.props.record)).toEqual([b,a]);
  m.read.mockReturnValue({ read: true, all: [] });
  await act(async () => all("FilterChips")[0].props.onChange("sleep"));
  expect(m.read).toHaveBeenLastCalledWith(expect.objectContaining({ kinds: ["sleep"] }));
  expect(all("RecordRow")).toHaveLength(0);
});
it("does not fetch for a removed child", async () => {
  m.child = "gone";
  await mount();
  expect(m.read).not.toHaveBeenCalled();
});
it.each(["stale","incomplete","error"])("withholds conclusions when the read is %s", async flag => {
  m.read.mockReturnValue({ read: true, all: [a,b], [flag]: true });
  await mount();
  expect(all("Notice")).toHaveLength(1);
  expect(all("SplitBar")).toHaveLength(0);
  expect(all("Button")[0].props.title).toBe("Try again");
  if (flag === "incomplete") expect(JSON.stringify(screen.toJSON())).toContain("shorter range");
});
it("filters timing without changing the full bottle mix and collapses the previous logs", async () => {
  const nursing = feed("2027-01-03T14:12:00Z", { method: "breast" });
  m.read.mockReturnValue({ read: true, all: [nursing,b,a] });
  await mount();
  await act(async () => all("QuietRow")[0].props.onPress());
  await act(async () => all("FilterChips")[2].props.onChange("Breast"));
  expect(all("RecordRow")).toHaveLength(0);
  expect(all("SplitBar")[0].props.values).toEqual([30,60,0]);
  await act(async () => all("QuietRow")[0].props.onPress());
  expect(all("RecordRow").map(row => row.props.record)).toEqual([nursing]);
});
