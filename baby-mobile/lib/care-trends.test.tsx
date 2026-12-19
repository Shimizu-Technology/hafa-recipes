import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer, day } from "./care-stats-fixtures";
import { addDays } from "./tracker";
import { compareDays, countChange, trendRange } from "./care-trends";

const m = vi.hoisted(() => ({ child: "a", push: vi.fn(), read: vi.fn() }));
vi.mock("expo-router", () => ({ router: { push: m.push }, useLocalSearchParams: () => ({ child: m.child }) }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ state: { records: [], outbox: [], bootstrap: {
  children: [{ id: "a", name: "Mika" }, { id: "b", name: "Sam" }], profile: { timezone: "Pacific/Guam" },
} } }) }));
vi.mock("@/lib/use-care-stats", () => ({ useCareStats: m.read }));
vi.mock("@/components/care-glance", () => ({ useMinuteClock: () => new Date("2027-01-07T15:00:00Z") }));
vi.mock("../components/stat-bars", () => ({ StatBars: "StatBars", useSeriesColors: () => ["blue"] }));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", FilterChips: "FilterChips",
  Loading: "Loading", Notice: "Notice", QuietRow: "QuietRow", Screen: "Screen" }));
import CareTrends from "../app/care-trends";

const today = "2027-01-08";
function sample() {
  return answer(Array.from({ length: 14 }, (_, i) => {
    const d = day(addDays(today, i - 14));
    d.feeding.count = i < 7 ? 5 : 6;
    d.diapers = { count: 5, pee: 5, poo: i < 7 ? 2 : 1, dry: 0 };
    return d;
  }), "custom");
}
it("uses adjacent full days across New Year and counts mixed diapers once", () => {
  expect(trendRange(today, 3)).toEqual({ range: "custom", from: "2027-01-02", to: "2027-01-07" });
  const periods = compareDays(sample(), today, 7)!;
  expect(periods[0].count("Diapers")).toBe(35);
  expect(countChange(periods, "Diapers")).toBe("Same number logged");
  expect(countChange(periods, "Feeds")).toBe("7 more logged");
  expect(countChange(periods, "Poo")).toBe("7 fewer logged");
});
it("separates missing logs from zero poo and adds bottle amounts in one unit", () => {
  const stats = sample();
  stats.days[0].feeding.count = 0;
  stats.days[10].feeding.bottle_ml = 90;
  stats.days[11].feeding.bottle_oz = 2.5;
  stats.days[12].feeding.breast_minutes = 22;
  stats.days.slice(7).forEach(d => { d.diapers.poo = 0; });
  const periods = compareDays(stats, today, 7)!;
  expect(periods[1].feedingDays).toBe(6);
  expect(countChange(periods, "Feeds")).toBeNull();
  expect(countChange(periods, "Poo")).toBe("14 fewer logged");
  expect(periods[0].bottles?.text).toBe("about 165 mL (5.5 oz)");
  expect(periods[0].nursing).toBe(22);
});
function bottleDays(bottles: { ml: number; oz: number }[]) {
  const from = trendRange(today, bottles.length / 2).from;
  return answer(bottles.map(({ ml, oz }, i) => day(addDays(from, i), false, { feeding: { ...day("x").feeding, count: 1, bottle_ml: ml, bottle_oz: oz } })));
}
describe("Compare days bottle amounts", () => {
  it("writes both periods in the unit used most across them, never mL + oz", () => {
    // Previous: 495 mL. Latest: 2370 mL and 18 oz, once shown as "2370 mL + 18 oz".
    const [latest, previous] = compareDays(bottleDays([{ ml: 495, oz: 0 }, { ml: 2370, oz: 18 }]), today, 1)!;
    expect(latest.bottles?.text).toBe("about 2,910 mL (97 oz)");
    expect(previous.bottles?.text).toBe("495 mL");
  });
  it("converts a period logged only in the less-used unit, so the two line up", () => {
    const [latest, previous] = compareDays(bottleDays([{ ml: 0, oz: 18 }, { ml: 2370, oz: 0 }]), today, 1)!;
    expect(latest.bottles).toMatchObject({ text: "2,370 mL", converted: false });
    expect(previous.bottles).toMatchObject({ text: "about 540 mL (18 oz)", converted: true });
  });
  it("has no amount for a period with none logged", () => {
    expect(compareDays(bottleDays([{ ml: 0, oz: 0 }, { ml: 120, oz: 0 }]), today, 1)![1].bottles).toBeNull();
  });
});
it("rejects truncated, partial or wrong-day answers", () => {
  const stats = sample();
  expect(compareDays({ ...stats, complete: false }, today, 7)).toBeNull();
  expect(compareDays(stats, addDays(today, 1), 7)).toBeNull();
  stats.days[13].partial = true;
  expect(compareDays(stats, today, 7)).toBeNull();
});

let screen: ReactTestRenderer;
const mount = async () => { await act(async () => { screen = create(<CareTrends />); }); };
const all = (type: string) => screen.root.findAll(n => String(n.type) === type);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  m.child = "a"; m.push.mockClear(); m.read.mockReset();
});
afterEach(async () => { await act(async () => screen?.unmount()); vi.unstubAllGlobals(); });

it("opens the precise child, day and filtered period in the family time zone", async () => {
  m.read.mockReturnValue({ stats: sample() });
  await mount();
  expect(m.read).toHaveBeenCalledWith({ range: "custom", from: "2026-12-25", to: "2027-01-07" }, "a");
  all("StatBars")[0].props.onOpen("2027-01-03");
  expect(m.push).toHaveBeenCalledWith({ pathname: "/stat-details", params: { child: "a", kind: "feeding", filter: "All",
    start: "2027-01-02T14:00:00.000Z", end: "2027-01-03T14:00:00.000Z", part: "period" } });
  await act(async () => all("FilterChips")[0].props.onChange("Diapers"));
  all("QuietRow")[4].props.onPress();
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/stat-details", params: { child: "a", kind: "diaper", filter: "Poo",
    start: "2026-12-31T14:00:00.000Z", end: "2027-01-07T14:00:00.000Z", part: "period" } });
});
it("never switches to a sibling when the linked child disappears", async () => {
  m.child = "gone";
  await mount();
  expect(m.read).not.toHaveBeenCalled();
  expect(all("Notice")).toHaveLength(1);
});
it("keeps a stale report marked and suppresses comparisons until refreshed", async () => {
  m.read.mockReturnValue({ stats: sample(), error: "Offline", fetchedAt: new Date("2027-01-07T14:30:00Z") });
  await mount();
  expect(JSON.stringify(screen.toJSON())).toContain("Showing numbers from");
  expect(JSON.stringify(screen.toJSON())).not.toContain("7 more logged");
});

it("keeps the period on the correct child when changing size, and opens bottle logs", async () => {
  const stats = sample();
  stats.days[13].feeding.bottle_ml = 70;
  m.read.mockReturnValue({ stats });
  await mount();
  all("QuietRow").find(n => n.props.detail === "70 mL")!.props.onPress();
  expect(m.push).toHaveBeenCalledWith({ pathname: "/stat-details", params: expect.objectContaining({ filter: "Bottle", child: "a" }) });
  await act(async () => all("FilterChips")[1].props.onChange("3"));
  expect(m.read).toHaveBeenLastCalledWith({ range: "custom", from: "2027-01-02", to: "2027-01-07" }, "a");
  expect(all("QuietRow")).toHaveLength(0);
  m.child = "b";
  m.read.mockReturnValue({ loading: true });
  await act(async () => screen.update(<CareTrends />));
  expect(m.read).toHaveBeenLastCalledWith(trendRange(today, 7), "b");
  expect(JSON.stringify(screen.toJSON())).not.toContain("70 mL");
});

it("keeps every card heading on one shrinking line, so a long word never breaks mid-word", async () => {
  const stats = sample();
  stats.days[13].feeding.breast_minutes = 25;
  m.read.mockReturnValue({ stats });
  await mount();
  const headings = all("Copy").filter(n => n.props.kind === "heading" && n.parent && String(n.parent.type) === "Card");
  expect(headings.map(n => n.props.children)).toContain("Breastfeeding time");
  expect(headings.every(n => n.props.fit === true)).toBe(true);
});

it("waits for the post-sync totals before comparing days", async () => {
  m.read.mockReturnValue({ stats: sample(), queueCurrent: false });
  await mount();
  expect(JSON.stringify(screen.toJSON())).not.toContain("7 more logged");
  m.read.mockReturnValue({ stats: sample(), queueCurrent: true });
  await act(async () => screen.update(<CareTrends />));
  expect(JSON.stringify(screen.toJSON())).toContain("7 more logged");
});

it("shows bottle amounts in one unit and explains the conversion once", async () => {
  const stats = sample();
  stats.days[2].feeding.bottle_ml = 495;
  stats.days[12].feeding.bottle_ml = 2370;
  stats.days[13].feeding.bottle_oz = 18;
  m.read.mockReturnValue({ stats });
  await mount();
  expect(all("QuietRow").map(n => n.props.detail)).toEqual(expect.arrayContaining(["about 2,910 mL (97 oz)", "495 mL"]));
  // VoiceOver hears the words, as on Stats.
  expect(all("QuietRow").map(n => n.props.spokenDetail)).toEqual(expect.arrayContaining(["about 2,910 milliliters, or 97 ounces", "495 milliliters"]));
  const json = JSON.stringify(screen.toJSON());
  expect(json).not.toContain(" + ");
  expect(json.split("so totals count 1 oz as about 30 mL").length - 1).toBe(1);
});
