import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answer, day } from "./care-stats-fixtures";
import { addDays } from "./tracker";
import { compareDays, countChange, dailyBottles, perDay, trendRange, type Period } from "./care-trends";
import { duration } from "./care-format";
import { basedOn } from "./care-stats";

const m = vi.hoisted(() => ({ child: "a", push: vi.fn(), read: vi.fn() }));
vi.mock("expo-router", () => ({ router: { push: m.push }, useLocalSearchParams: () => ({ child: m.child }) }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ state: { records: [], outbox: [], bootstrap: {
  children: [{ id: "a", name: "Mika" }, { id: "b", name: "Sam" }], profile: { timezone: "Pacific/Guam" },
} } }) }));
vi.mock("@/lib/use-care-stats", () => ({ useCareStats: m.read }));
vi.mock("@/components/care-glance", () => ({ useMinuteClock: () => new Date("2027-01-07T15:00:00Z") }));
vi.mock("../components/stat-bars", () => ({ StatBars: "StatBars", useSeriesColors: () => ["blue"] }));
vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", FilterChips: "FilterChips",
  Loading: "Loading", Notice: "Notice", QuietRow: "QuietRow", Screen: "Screen", useColors: () => ({ progressFill: "rust" }) }));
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
  expect(periods[0].bottles?.text).toBe("about 165\u00A0mL (5.5\u00A0oz)");
  expect(periods[0].nursing).toBe(22);
});
describe("Compare days sleep days, as the API counts them", () => {
  // Guam, one day a period: Jan 6 is Previous, Jan 7 is Latest. Spans are the API's pieces, cut at each midnight.
  const span = (record_id: string, from: string, to: string) => ({ record_id, from, to });
  function nights(first: ReturnType<typeof span>[], second: ReturnType<typeof span>[], minutes: [number, number]) {
    const from = trendRange(today, 1).from, stats = answer([first, second].map((spans, i) =>
      day(addDays(from, i), false, { sleep: { total_minutes: minutes[i], longest_minutes: minutes[i], spans } })), "custom");
    stats.range.start = "2027-01-06T00:00:00+10:00";
    return stats;
  }
  // 8 PM Jan 6 to 6 AM Jan 7: four hours on the 6th, six carried over into the 7th.
  const overnight = [span("night", "2027-01-06T10:00:00+00:00", "2027-01-06T14:00:00+00:00"),
    span("night", "2027-01-06T14:00:00+00:00", "2027-01-06T20:00:00+00:00")] as const;

  it("doesn't count a day whose only sleep carried over from the night before", () => {
    const [latest, previous] = compareDays(nights([overnight[0]], [overnight[1]], [240, 360]), today, 1)!;
    expect([previous.sleepDays, previous.sleep]).toEqual([1, 240]);
    // Six hours on the 7th, but nothing began on it: no sleep day, and its minutes stay out of the average, as the API's do.
    expect([latest.sleepDays, latest.sleep]).toEqual([0, 0]);
  });
  it("counts that day once anything began on it: a feed, a diaper or a nap", () => {
    const fed = nights([overnight[0]], [overnight[1]], [240, 360]);
    fed.days[1].feeding.count = 1;
    expect(compareDays(fed, today, 1)![0]).toMatchObject({ sleepDays: 1, sleep: 360 });
    const changed = nights([overnight[0]], [overnight[1]], [240, 360]);
    changed.days[1].diapers = { count: 1, pee: 1, poo: 0, dry: 0 };
    expect(compareDays(changed, today, 1)![0].sleepDays).toBe(1);
    const nap = nights([overnight[0]], [overnight[1], span("nap", "2027-01-07T03:00:00+00:00", "2027-01-07T04:00:00+00:00")], [240, 420]);
    expect(compareDays(nap, today, 1)![0]).toMatchObject({ sleepDays: 1, sleep: 420 });
  });
  it("doesn't count the first day for a sleep begun before the report", () => {
    // From 9 PM Jan 5, cut at the report's start.
    const early = nights([span("before", "2027-01-05T14:00:00+00:00", "2027-01-05T20:00:00+00:00")], [], [360, 0]);
    expect(compareDays(early, today, 1)![1].sleepDays).toBe(0);
    const begun = nights([span("first", "2027-01-05T15:00:00+00:00", "2027-01-05T20:00:00+00:00")], [], [300, 0]);
    expect(compareDays(begun, today, 1)![1].sleepDays).toBe(1);
  });
  it("over several days a period, keeps a carried-over day's minutes out and a logged day's in", () => {
    // Two days a period, Jan 4–5 and Jan 6–7. 8 PM Jan 5 to 6 AM Jan 6 runs over into Latest's first day; a nap from
    // exactly midnight on Jan 7 began that day, so the 7th counts though nothing else did.
    const from = trendRange(today, 2).from, spans = [[],
      [span("night", "2027-01-05T10:00:00+00:00", "2027-01-05T14:00:00+00:00")],
      [span("night", "2027-01-05T14:00:00+00:00", "2027-01-05T20:00:00+00:00")],
      [span("midnight", "2027-01-06T14:00:00+00:00", "2027-01-06T16:00:00+00:00")]], minutes = [0, 240, 360, 120];
    const stats = answer(spans.map((pieces, i) =>
      day(addDays(from, i), false, { sleep: { total_minutes: minutes[i], longest_minutes: minutes[i], spans: pieces } })), "custom");
    stats.range.start = "2027-01-04T00:00:00+10:00";
    const [latest, previous] = compareDays(stats, today, 2)!;
    expect([previous.sleepDays, previous.sleep, previous.sleepShown]).toEqual([1, 240, 240]);
    // The 6th's six carried-over hours stay on its bar but out of the average; the 7th's midnight nap counts.
    expect([latest.sleepDays, latest.sleep, latest.sleepShown]).toEqual([1, 120, 480]);
  });
  it("counts a day a sleep began on that hasn't ended yet, but not its minutes", () => {
    // Six hours carried into the 7th, and a sleep from 1 PM that afternoon still going.
    const open = nights([overnight[0]], [overnight[1]], [240, 360]);
    open.sleep.open = [{ record_id: "now", started_at: "2027-01-07T13:00:00+10:00" }];
    expect(compareDays(open, today, 1)![0]).toMatchObject({ sleepDays: 1, sleep: 360 });
    // One still going from before the report doesn't make its first day count.
    const before = nights([span("before", "2027-01-05T14:00:00+00:00", "2027-01-05T20:00:00+00:00")], [], [360, 0]);
    before.sleep.open = [{ record_id: "old", started_at: "2027-01-05T21:00:00+10:00" }];
    expect(compareDays(before, today, 1)![1].sleepDays).toBe(0);
  });
  it("counts every day with minutes from an API that sends no spans", () => {
    const old = nights([], [], [240, 360]);
    old.days.forEach(d => { delete d.sleep.spans; });
    expect(compareDays(old, today, 1)!.map(p => p.sleepDays)).toEqual([1, 1]);
  });
});
function bottleDays(bottles: { ml: number; oz: number }[]) {
  const from = trendRange(today, bottles.length / 2).from;
  return answer(bottles.map(({ ml, oz }, i) => day(addDays(from, i), false, { feeding: { ...day("x").feeding, count: 1, bottle_ml: ml, bottle_oz: oz } })));
}
describe("Compare days bottle amounts", () => {
  it("writes both periods in the unit used most across them, never mL + oz", () => {
    // Previous: 495 mL. Latest: 2370 mL and 18 oz, once shown as "2370 mL + 18 oz".
    const [latest, previous] = compareDays(bottleDays([{ ml: 495, oz: 0 }, { ml: 2370, oz: 18 }]), today, 1)!;
    expect(latest.bottles?.text).toBe("about 2,910\u00A0mL (97\u00A0oz)");
    expect(previous.bottles?.text).toBe("495\u00A0mL");
  });
  it("converts a period logged only in the less-used unit, so the two line up", () => {
    const [latest, previous] = compareDays(bottleDays([{ ml: 0, oz: 18 }, { ml: 2370, oz: 0 }]), today, 1)!;
    expect(latest.bottles).toMatchObject({ text: "2,370\u00A0mL", converted: false });
    expect(previous.bottles).toMatchObject({ text: "about 540\u00A0mL (18\u00A0oz)", converted: true });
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
  all("QuietRow").find(n => n.props.detail === "10\u00A0mL per day · based on 7 logged days of 7")!.props.onPress();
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

/** Mia's week from the audit: the earlier period had feeds on only 2 of its 7 days. */
function gappy() {
  const stats = sample();
  stats.days.forEach((d, i) => { d.feeding.count = i < 7 ? (i < 2 ? 10 : 0) : (i === 9 ? 0 : 10); });
  stats.days.slice(0, 2).forEach(d => { d.feeding.bottle_ml = 247.5; });
  stats.days.slice(7).forEach(d => { if (d.feeding.count) { d.feeding.bottle_ml = 395; d.feeding.breast_minutes = 83.5; } });
  stats.days[13].feeding.bottle_oz = 18;
  return stats;
}
it("averages over the days something was logged, not the period's total", () => {
  const [latest, previous] = compareDays(gappy(), today, 7)!;
  expect([latest.feedingDays, previous.feedingDays]).toEqual([6, 2]);
  expect(perDay(latest.count("Feeds"), latest.feedingDays)).toBe(10);
  expect(perDay(5, 0)).toBeNull();
  // One unit for both periods, as the totals use.
  expect(dailyBottles(latest)?.text).toBe("about 485\u00A0mL (16\u00A0oz)");
  expect(dailyBottles(previous)?.text).toBe("248\u00A0mL");
});
it("converts a period logged only in the other unit once, and never shows some milk as 0", () => {
  const at = (ml: number, oz: number, unit: "mL" | "oz", feedingDays = 7) =>
    dailyBottles({ ml, oz, unit, feedingDays, bottles: {} } as unknown as Period)?.text;
  expect(at(0, 18, "mL")).toBe("about 77\u00A0mL (2.6\u00A0oz)");
  expect(at(0, 0.2, "mL")).toBe("about 1\u00A0mL (0.1\u00A0oz)");
  expect(at(10, 0, "oz")).toBe("about 0.1\u00A0oz (1.4\u00A0mL)");
  expect(at(1000, 0, "oz")).toBe("about 4.8\u00A0oz (143\u00A0mL)");
  expect(at(3, 0.1, "mL", 14)).toBe("about 1\u00A0mL (0.1\u00A0oz)");
  expect(at(0, 0.5, "mL", 14)).toBe("about 1\u00A0mL (0.1\u00A0oz)");
  // Logged in the shared unit, it stays as logged.
  expect(at(0, 0.2, "oz")).toBe("0.1\u00A0oz");
});
it("compares feeds, bottles and nursing per logged day and says what each rests on", async () => {
  m.read.mockReturnValue({ stats: gappy() });
  await mount();
  const details = all("QuietRow").map(n => n.props.detail);
  expect(details).toEqual([
    "10 per day · based on 6 logged days of 7", "10 per day · based on 2 logged days of 7",
    "about 485\u00A0mL (16\u00A0oz) per day · based on 6 logged days of 7", "248\u00A0mL per day · based on 2 logged days of 7",
    `${duration(84)} per day · based on 6 logged days of 7`, "No time logged",
  ]);
});
it("draws each period under its own row, on one scale, in the Stats feed colour", async () => {
  const stats = gappy();
  stats.days[3].feeding.count = 14;
  m.read.mockReturnValue({ stats });
  await mount();
  const [latest, previous] = all("StatBars");
  expect(all("StatBars")).toHaveLength(2);
  expect(latest.props.bars.map((bar: { key: string }) => bar.key)).toEqual(stats.days.slice(7).map(d => d.date));
  expect(previous.props.bars.map((bar: { key: string }) => bar.key)).toEqual(stats.days.slice(0, 7).map(d => d.date));
  expect(latest.props.bars.every((bar: { partial: boolean }) => !bar.partial)).toBe(true);
  expect(previous.props.bars.every((bar: { partial: boolean }) => bar.partial)).toBe(true);
  expect([latest.props.top, previous.props.top]).toEqual([14, 14]);
  expect(latest.props.colors).toEqual(["rust"]);
});
it("says a few minutes of breastfeeding over a week as under 1 min a day, never 0 min", async () => {
  const stats = sample();
  stats.days[10].feeding.breast_minutes = 2;
  m.read.mockReturnValue({ stats });
  await mount();
  expect(all("QuietRow").map(n => n.props.detail)).toEqual(expect.arrayContaining([expect.stringMatching(/^under 1\u00A0min per day/)]));
});
it("compares sleep a day and opens its logs", async () => {
  const stats = sample();
  stats.days.forEach((d, i) => { d.sleep.total_minutes = i < 7 ? (i === 0 ? 0 : 540) : 600; });
  m.read.mockReturnValue({ stats });
  await mount();
  await act(async () => all("FilterChips")[0].props.onChange("Sleep"));
  const rows = all("QuietRow");
  expect(rows.map(n => n.props.detail)).toEqual([`${duration(600)} per day · based on 7 logged days of 7`, `${duration(540)} per day · based on 6 logged days of 7`]);
  rows[1].props.onPress();
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/stat-details", params: { child: "a", kind: "sleep", filter: "All",
    start: "2026-12-24T14:00:00.000Z", end: "2026-12-31T14:00:00.000Z", part: "period", statsStart: "2026-12-24T14:00:00.000Z" } });
  // The Latest period and its day bars look back from the report's start too, so a sleep begun days before still lists.
  rows[0].props.onPress();
  expect(m.push.mock.lastCall![0].params).toMatchObject({ start: "2026-12-31T14:00:00.000Z", statsStart: "2026-12-24T14:00:00.000Z" });
  all("StatBars")[0].props.onOpen(all("StatBars")[0].props.bars[3].key);
  expect(m.push.mock.lastCall![0].params.statsStart).toBe("2026-12-24T14:00:00.000Z");
  const bar = all("StatBars")[1].props.bars[0];
  expect([bar.cap, bar.spoken]).toEqual(["–", "Dec 25, Sleep, none logged"]);
  expect(all("StatBars")[0].props.bars[0].cap).toBe("10h");
});
describe("a Compare days period whose only sleep carried over", () => {
  const piece = (record_id: string) => ({ record_id, from: "2026-12-24T14:00:00+00:00", to: "2026-12-25T14:00:00+00:00" });
  function quiet(sleep: (i: number) => { minutes: number; spans: ReturnType<typeof piece>[] }) {
    const stats = sample();
    stats.range.start = "2026-12-25T00:00:00+10:00";
    stats.days.forEach((d, i) => {
      d.feeding.count = 0; d.diapers = { count: 0, pee: 0, poo: 0, dry: 0 };
      const { minutes, spans } = sleep(i);
      d.sleep = { total_minutes: minutes, longest_minutes: minutes, spans };
    });
    return stats;
  }
  async function sleepRows(stats: ReturnType<typeof sample>) {
    m.read.mockReturnValue({ stats });
    await mount();
    await act(async () => all("FilterChips")[0].props.onChange("Sleep"));
    return all("QuietRow");
  }
  const waiting = "– per day · starts after a full day is logged";

  it("keeps its bars and says the average waits, as Stats does, instead of no sleep logged", async () => {
    // A nap on Dec 30, then a night from Dec 31 into Jan 1, the Latest period's first and only day with sleep.
    const rows = await sleepRows(quiet(i => i === 5 ? { minutes: 60, spans: [piece("nap")] }
      : i === 6 || i === 7 ? { minutes: 300, spans: [piece("night")] } : { minutes: 0, spans: [] }));
    expect(rows.map(n => n.props.detail)).toEqual([waiting, `${duration(180)} per day · ${basedOn(2, 7)}`]);
    expect(rows[0].props.spokenDetail).toBe("No average yet, starts after a full day is logged");
    expect(JSON.stringify(screen.toJSON())).not.toContain("No sleep logged");
    expect(all("StatBars")[0].props.bars[0].cap).toBe("5h");
  });
  it("shows the card when neither period has a day a sleep began on", async () => {
    // One long sleep begun before the report: every day carries it over.
    const rows = await sleepRows(quiet(() => ({ minutes: 1440, spans: [piece("long")] })));
    expect(rows.map(n => n.props.detail)).toEqual([waiting, waiting]);
    expect(JSON.stringify(screen.toJSON())).not.toContain("No sleep logged in either period");
    expect(all("StatBars")).toHaveLength(2);
  });
});
it("shows bottle amounts in one unit and explains the conversion once", async () => {
  const stats = sample();
  stats.days[2].feeding.bottle_ml = 495;
  stats.days[12].feeding.bottle_ml = 2370;
  stats.days[13].feeding.bottle_oz = 18;
  m.read.mockReturnValue({ stats });
  await mount();
  expect(all("QuietRow").map(n => n.props.detail)).toEqual(expect.arrayContaining([
    "about 416\u00A0mL (14\u00A0oz) per day · based on 7 logged days of 7", "71\u00A0mL per day · based on 7 logged days of 7"]));
  // VoiceOver hears the words, as on Stats.
  expect(all("QuietRow").map(n => n.props.spokenDetail)).toEqual(expect.arrayContaining([
    "about 416 milliliters, or 14 ounces per day, based on 7 logged days of 7", "71 milliliters per day, based on 7 logged days of 7"]));
  const json = JSON.stringify(screen.toJSON());
  expect(json).not.toContain(" + ");
  expect(json.split("so totals count 1\u00A0oz as about 30\u00A0mL").length - 1).toBe(1);
});
