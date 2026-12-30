import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BabyRecord, RecordData } from "./models";
import { busiest, byTime, milkMix, peak, timeBars, timeNoun } from "./daily-patterns";

const m = vi.hoisted(() => ({ child: "a", read: vi.fn(), setParams: vi.fn(), rows: [] as unknown[], flags: {} as Record<string, unknown> }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ useLocalSearchParams: () => ({ child: m.child }), router: { setParams: m.setParams } }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ owner: "me", state: { outbox: [], bootstrap: {
  children: [{ id: "a", name: "Mika" }, { id: "b", name: "Koa" }], profile: { timezone: "Pacific/Guam" },
} } }) }));
vi.mock("@/components/child-filter", () => ({ ChildFilter: "ChildFilter" }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: m.read }));
vi.mock("@/components/care-glance", () => ({ useMinuteClock: () => new Date("2027-01-07T15:00:00Z") }));
vi.mock("../components/stat-bars", () => ({ Legend: "Legend", SplitBar: "SplitBar", StatBars: "StatBars", useSeriesColors: () => ["blue"] }));
vi.mock("@/components/record-row", () => ({ RecordRow: "RecordRow" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", FilterChips: "FilterChips",
  Loading: "Loading", Notice: "Notice", Screen: "Screen", Grouped: "Grouped", useColors: () => ({ progressFill: "rust" }) }));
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
const chips = (label: string) => all("FilterChips").find(n => n.props.label === label)!;
const text = () => JSON.stringify(screen.toJSON());
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  m.child = "a"; m.setParams.mockReset(); m.flags = {}; m.rows = [b,a,c];
  // Each read answers for its own kind, as the vault does.
  m.read.mockReset().mockImplementation((q: { kinds: string[] }) => ({ read: true, ...m.flags, all: (m.rows as BabyRecord[]).filter(row => q.kinds.includes(row.kind)) }));
});
afterEach(async () => { await act(async () => screen?.unmount()); vi.unstubAllGlobals(); });
it("limits vault reads to the chosen child, kind and completed days and reveals only that window", async () => {
  await mount();
  // One read per activity, so a week of one activity stays in one page.
  expect(m.read.mock.calls.slice(0, 3).map(([q]) => q.kinds)).toEqual([["feeding"], ["diaper"], ["sleep"]]);
  const query = m.read.mock.calls[0][0];
  expect(query).toMatchObject({ child: "a", occurred_from: "2026-12-31T14:00:00.000Z", occurred_to: "2027-01-07T14:00:00.000Z" });
  expect(query.accepts(feed(query.occurred_from))).toBe(true);
  expect(query.accepts(feed(query.occurred_to))).toBe(false);
  expect(query.accepts({ ...a, child_id: "b" })).toBe(false);
  expect(query.accepts({ ...a, kind: "sleep" })).toBe(false);
  expect(m.read.mock.calls[2][0].accepts({ ...a, kind: "sleep" })).toBe(true);
  await act(async () => all("StatBars")[0].props.onOpen("Midnight – 4 am"));
  expect(all("RecordRow").map(r => r.props.record)).toEqual([b,a]);
  // Switching the chart's activity reuses the same read and shows only that activity.
  const reads = m.read.mock.calls.length;
  await act(async () => chips("Activity").props.onChange("sleep"));
  expect(m.read.mock.calls.slice(reads).map(([q]) => q.kinds[0])).toEqual(["feeding", "diaper", "sleep"]);
  expect(all("RecordRow")).toHaveLength(0);
});
it("does not fetch for a removed child", async () => {
  m.child = "gone";
  await mount();
  expect(m.read).not.toHaveBeenCalled();
});
it.each([["stale", true], ["incomplete", true], ["error", "Could not connect."]])("withholds conclusions when the read is %s", async (flag, value) => {
  m.rows = [a,b]; m.flags = { [flag]: value };
  await mount();
  expect(all("Notice")).toHaveLength(1);
  expect(all("SplitBar")).toHaveLength(0);
  expect(all("Button")[0].props.title).toBe("Try again");
  if (flag === "incomplete") expect(JSON.stringify(screen.toJSON())).toContain("shorter range");
  if (flag === "error") expect(all("Notice")[0].props.children).toBe("Could not connect.");
});
const named = (name: string) => screen.root.findAll(n => (n.type as { name?: string }).name === name || String(n.type) === name);
it("withholds every conclusion when one read failed, one is incomplete and one is still loading", async () => {
  m.rows = week;
  const flags: Record<string, object> = { feeding: { error: "Could not connect." }, diaper: { incomplete: true, stale: true }, sleep: { read: false, loading: true } };
  const plain = m.read.getMockImplementation()!;
  m.read.mockImplementation((q: { kinds: string[] }) => ({ ...plain(q), ...flags[q.kinds[0]] }));
  await mount();
  for (const name of ["Busiest", "StatBars", "SplitBar", "Milk", "Loading"]) expect(named(name)).toHaveLength(0);
  // The network error alone: a shorter range wouldn't fix it.
  expect(all("Notice").map(n => n.props.children)).toEqual(["Could not connect."]);
  expect(text()).not.toContain("shorter range");
  expect(all("Button")[0].props).toMatchObject({ title: "Try again", busy: true });
});
it("filters timing without changing the full bottle mix and collapses the previous logs", async () => {
  const nursing = feed("2027-01-03T14:12:00Z", { method: "breast" });
  m.rows = [nursing,b,a];
  await mount();
  await act(async () => all("StatBars")[0].props.onOpen("Midnight – 4 am"));
  await act(async () => chips("Show by time").props.onChange("Breast"));
  expect(all("RecordRow")).toHaveLength(0);
  expect(all("SplitBar")[0].props.values).toEqual([30,60,0]);
  await act(async () => all("StatBars")[0].props.onOpen("Midnight – 4 am"));
  expect(all("RecordRow").map(row => row.props.record)).toEqual([nursing]);
});
it("splits bottles by what was in them: Breast milk and Formula filter the bars and the logs", async () => {
  // Guam is UTC+10: a, b and the nursing feed fall in Midnight – 4 am; c (unmarked) is 4 am.
  const nursing = feed("2027-01-03T14:12:00Z", { method: "breast" });
  m.rows = [nursing,b,a,c];
  await mount();
  expect(chips("Show by time").props.options).toEqual([
    { value: "All", label: "All" }, { value: "Breast", label: "Nursing" }, { value: "Breast milk", label: "Breast milk" }, { value: "Formula", label: "Formula" }]);
  const caps = () => all("StatBars")[0].props.bars.map((bar: { cap: string }) => bar.cap);
  const open = async () => { await act(async () => all("StatBars")[0].props.onOpen("Midnight – 4 am")); };
  expect(caps()).toEqual(["3", "1", "0", "0", "0", "0"]);

  await act(async () => chips("Show by time").props.onChange("Breast milk"));
  expect(caps()).toEqual(["1", "0", "0", "0", "0", "0"]);
  expect(all("StatBars")[0].props.bars[0].spoken).toBe("Midnight to 4 am. 1 breast-milk bottle feed, on 1 day.");
  await open();
  expect(all("RecordRow").map(row => row.props.record)).toEqual([a]);

  await act(async () => chips("Show by time").props.onChange("Formula"));
  expect(caps()).toEqual(["1", "0", "0", "0", "0", "0"]);
  expect(all("StatBars")[0].props.bars[0].spoken).toBe("Midnight to 4 am. 1 formula feed, on 1 day.");
  await open();
  expect(all("RecordRow").map(row => row.props.record)).toEqual([b]);
  // The bottle mix below still counts every bottle.
  expect(all("SplitBar")[0].props.values).toEqual([30,60,10]);
});

const at = (day: string, hour: string, kind: string, data: RecordData = {}) =>
  ({ id: day + hour + kind, kind, child_id: "a", occurred_at: `2027-01-${day}T${hour}:00:00Z`, data } as BabyRecord);
// Guam is UTC+10: 11:00Z is 9 pm, 23:00Z is 9 am and 03:00Z is 1 pm.
const week = [
  at("01", "11", "feeding", { method: "breast" }), at("02", "11", "feeding", { method: "bottle" }), at("02", "23", "feeding", { method: "breast" }),
  at("01", "23", "diaper", { type: "dirty" }), at("02", "23", "diaper", { type: "both" }), at("02", "03", "diaper", { type: "wet" }),
  at("01", "11", "sleep"), at("03", "11", "sleep"),
];
it("answers when each activity is busiest, in one line each, and says so when there's no clear answer", () => {
  const lines = busiest(week, "a", "me", { from: Date.parse("2026-12-31T14:00:00Z"), to: Date.parse("2027-01-07T14:00:00Z") }, "Pacific/Guam");
  expect(lines.map(line => [line.label, line.answer])).toEqual([
    ["Feeds", "8 pm – midnight"], ["Pee diapers", "No clear busiest time yet"], ["Poo diapers", "8 am – Noon"], ["Sleep starts", "8 pm – midnight"],
  ]);
  expect(lines[0].spoken).toBe("Feeds, busiest 8 pm to midnight");
  expect(lines[1].spoken).toBe("Pee diapers, No clear busiest time yet");
  // Two blocks with the same count, each over two days: a tie, not a winner.
  const tie = [at("01", "11", "feeding"), at("02", "11", "feeding"), at("01", "23", "feeding"), at("02", "23", "feeding")];
  expect(busiest(tie, "a", "me", { from: Date.parse("2026-12-31T14:00:00Z"), to: Date.parse("2027-01-07T14:00:00Z") }, "Pacific/Guam")[0])
    .toMatchObject({ at: null, answer: "No clear busiest time yet" });
  expect(busiest([], "a", "me", { from: 0, to: Date.parse("2028-01-01T00:00:00Z") }, "UTC")[3].answer).toBe("None logged");
});
it("draws six time-of-day bars with a real zero and a spoken count", () => {
  const bars = timeBars(byTime(week.filter(r => r.kind === "feeding"), "Pacific/Guam"), timeNoun("feeding", "All"));
  expect(bars.map(bar => bar.cap)).toEqual(["0", "0", "1", "0", "0", "2"]);
  expect(bars[0].labels).toEqual(["12 am", "–4 am"]);
  expect(bars[5]).toMatchObject({ key: "8 pm – midnight", labels: ["8 pm", "–12 am"], values: [2], spoken: "8 pm to midnight. 2 feeds, on 2 days." });
  expect(bars[0].spoken).toBe("Midnight to 4 am. 0 feeds.");
  expect(bars[2].spoken).toBe("8 am to Noon. 1 feed, on 1 day.");
  const nursing = timeBars(byTime([at("01", "23", "feeding")], "Pacific/Guam"), timeNoun("feeding", "Breast"));
  expect(nursing[2].spoken).toBe("8 am to Noon. 1 nursing session, on 1 day.");
  expect(timeBars(byTime([at("01", "11", "sleep")], "Pacific/Guam"), timeNoun("sleep", "All"))[5].spoken).toBe("8 pm to midnight. 1 sleep start, on 1 day.");
  expect(timeNoun("feeding", "Bottle")).toEqual(["bottle feed", "bottle feeds"]);
  expect(timeNoun("feeding", "Breast milk")).toEqual(["breast-milk bottle feed", "breast-milk bottle feeds"]);
  expect(timeNoun("feeding", "Formula")).toEqual(["formula feed", "formula feeds"]);
  expect(timeNoun("diaper", "All")).toEqual(["diaper", "diapers"]);
});
// Sleeps that began before the range: Stats counts the part inside it, but they aren't starts in this range.
const lookback = [{ ...at("01", "00", "sleep"), id: "back1", occurred_at: "2026-12-30T11:00:00Z" },
  { ...at("01", "00", "sleep"), id: "back2", occurred_at: "2026-12-31T11:00:00Z", data: { end_at: "2026-12-31T20:00:00Z" } }];
const starts = [at("01", "11", "sleep"), at("02", "23", "sleep"), at("03", "23", "sleep")];
it("counts only sleeps that started inside the range", () => {
  const range = { from: Date.parse("2026-12-31T14:00:00Z"), to: Date.parse("2027-01-07T14:00:00Z") };
  expect(busiest([...lookback, ...starts], "a", "me", range, "Pacific/Guam")[3].answer).toBe("8 am – Noon");
});
it("leaves a lookback sleep out of the time-of-day bars", async () => {
  m.rows = [...lookback, ...starts];
  await mount();
  await act(async () => chips("Activity").props.onChange("sleep"));
  expect(all("StatBars")[0].props.bars.map((bar: { cap: string }) => bar.cap)).toEqual(["0", "0", "2", "0", "0", "1"]);
});
it("shows no bottle card when no feeds were logged", async () => {
  m.rows = week.filter(row => row.kind === "diaper");
  await mount();
  expect(chips("Activity").props.value).toBe("feeding");
  expect(text()).toContain("No matching entries on these days.");
  expect(text()).not.toContain("By bottle volume");
});
it("leads with busiest times for everything, then the chart, and opens a block's logs from its bar", async () => {
  m.rows = week;
  await mount();
  const order = screen.root.findAll(n => ["Busiest", "StatBars", "Milk"].includes((n.type as { name?: string }).name ?? String(n.type)));
  expect(order.map(n => (n.type as { name?: string }).name ?? String(n.type))).toEqual(["Busiest", "StatBars", "Milk"]);
  expect(all("View").map(row => row.props.accessibilityLabel)).toEqual([
    "Feeds, busiest 8 pm to midnight", "Pee diapers, No clear busiest time yet", "Poo diapers, busiest 8 am to Noon", "Sleep starts, busiest 8 pm to midnight"]);
  const bars = all("StatBars")[0];
  expect(bars.props).toMatchObject({ fromStart: true, selected: "", hint: "Shows this time’s logs below", selectedHint: "Hides this time’s logs" });
  expect(bars.props.bars.map((bar: { cap: string }) => bar.cap)).toEqual(["0", "0", "1", "0", "0", "2"]);
  await act(async () => bars.props.onOpen("8 pm – midnight"));
  expect(all("StatBars")[0].props.selected).toBe("8 pm – midnight");
  expect(all("RecordRow").map(row => row.props.record.id)).toEqual(["0111feeding", "0211feeding"]);
  await act(async () => all("Button").find(b => b.props.title === "Hide logs")!.props.onPress());
  expect(all("RecordRow")).toHaveLength(0);
  // The chart follows the activity chip without reading again; Busiest times stays for everything.
  await act(async () => chips("Activity").props.onChange("diaper"));
  expect(all("StatBars")[0].props.bars.map((bar: { cap: string }) => bar.cap)).toEqual(["0", "0", "2", "1", "0", "0"]);
  expect(all("View")).toHaveLength(4);
  expect(text()).not.toContain("By bottle volume");
});
it("switches babies on the screen and keeps the activity and range", async () => {
  m.rows = week;
  await mount();
  const filter = all("ChildFilter")[0];
  expect(filter.props.only).toBe("a");
  await act(async () => filter.props.onChoose("b"));
  expect(m.setParams).toHaveBeenCalledWith({ child: "b" });
  await act(async () => chips("Activity").props.onChange("sleep"));
  await act(async () => chips("Full days").props.onChange("14"));
  m.child = "b";
  await act(async () => screen.update(<DailyPatterns />));
  expect(m.read).toHaveBeenLastCalledWith(expect.objectContaining({ child: "b" }));
  expect(chips("Activity").props.value).toBe("sleep");
  expect(chips("Full days").props.value).toBe("14");
});
it("notes changed logs only when one activity's read spanned pages", async () => {
  m.rows = week;
  await mount();
  expect(text()).not.toContain("another phone");
  await act(async () => screen.unmount());
  const plain = m.read.getMockImplementation()!;
  m.read.mockImplementation((q: { kinds: string[] }) => ({ ...plain(q), multiPage: q.kinds[0] === "diaper" }));
  await mount();
  expect(all("Notice")).toHaveLength(1);
  expect(text()).toContain("another phone");
});
