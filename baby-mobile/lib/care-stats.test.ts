import { describe, expect, it } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { apiAverage, averageNote, basedOn, bottleSplit, customProblem, diaperColorsForDay, splitAtMidnight, diaperStack, bottlesUsed, feedingMix, longestSleep, perLoggedDay, spokenAverageNote, statsNote, waitingEntries, wholePercents } from "./care-stats";
import { answer, day } from "./care-stats-fixtures";

const guam = "Pacific/Guam", now = new Date("2026-11-04T10:00:00Z"); // 8 PM on Nov 4 in Guam.
const row = (id: string, kind: BabyRecord["kind"], occurred_at: string, data: BabyRecord["data"] = {}) => optimisticRecord({ id, kind, title: "", body: "", child_id: "baby", occurred_at, data });
const save = (record: BabyRecord): Mutation => ({ id: `m${record.id}`, generation: 1, type: "save", files: [], record });
const state = (outbox: Mutation[], records: BabyRecord[] = []): DeviceState => ({ ...emptyState(), outbox, records });

describe("diaper colors from care stats", () => {
  it("pairs each logged color count with its swatch", () => {
    const statsDay = day("2026-11-03", false, { diapers: { count: 5, pee: 2, poo: 4, dry: 0,
      color_counts: { yellow: 2, green: 1, red: 0 } } });
    expect(diaperColorsForDay(statsDay)).toEqual([
      { color: "green", fill: "#5E6B38", count: 1 },
      { color: "yellow", fill: "#D8AE3F", count: 2 },
    ]);
  });

  it("returns no marks for empty counts or an older response without counts", () => {
    const statsDay = day("2026-11-03");
    expect(diaperColorsForDay(statsDay)).toEqual([]);
    expect(diaperColorsForDay({ ...statsDay, diapers: { ...statsDay.diapers, color_counts: {} } })).toEqual([]);
  });
});

describe("what the app says about dates and days", () => {
  it("counts logged days out of finished ones, in her words", () => {
    expect(basedOn(6, 7)).toBe("based on 6 logged days of 7");
    expect(basedOn(1, 7)).toBe("based on 1 logged day of 7");
  });
  it("stops dates the API would refuse, in the API's own words", () => {
    expect(customProblem("2026-11-02", "2026-11-01", "2026-11-04")).toBe("Choose a start before the end");
    expect(customProblem("2026-11-05", "2026-11-06", "2026-11-04")).toBe("Choose dates that have already started");
    expect(customProblem("2026-01-01", "2026-11-01", "2026-11-04")).toBe("Choose 92 days or fewer");
    expect(customProblem("2026-08-04", "2026-11-03", "2026-11-04")).toBeNull();
    expect(customProblem("2026-08-03", "2026-11-03", "2026-11-04")).toBe("Choose 92 days or fewer");
  });
});

describe("which queued changes could move these numbers", () => {
  const week = () => answer([day("2026-11-01"), day("2026-11-02"), day("2026-11-03"), day("2026-11-04", true)]);
  const rolling = () => answer([day("2026-11-03", true), day("2026-11-04", true)], "24h");
  const waiting = (stats: ReturnType<typeof answer>, outbox: Mutation[], records: BabyRecord[] = []) => waitingEntries(state(outbox, records), "baby", stats, guam);
  const range = () => { const stats = week(); stats.range.start = "2026-10-31T14:00:00.000Z"; return stats; }; // Midnight on Nov 1 in Guam.
  it("counts nothing when nothing is queued", () => {
    expect(waiting(week(), [])).toBe(0);
  });
  it("counts an entry once however many changes it has, and each kind Stats adds up", () => {
    const feed = row("f", "feeding", "2026-11-03T02:00:00Z");
    expect(waiting(range(), [save(feed), { ...save(feed), id: "again" }, save(row("k", "kick_session", "2026-11-03T03:00:00Z"))])).toBe(2);
  });
  it("leaves out what isn't in these days, this baby's, or added up here", () => {
    expect(waiting(range(), [save(row("before", "feeding", "2026-10-30T02:00:00Z"))])).toBe(0);
    expect(waiting(range(), [save(row("after", "feeding", "2026-11-05T02:00:00Z"))])).toBe(0);
    expect(waiting(range(), [save({ ...row("sister", "feeding", "2026-11-03T02:00:00Z"), child_id: "sister" })])).toBe(0);
    expect(waiting(range(), [save(row("q", "question", "2026-11-03T02:00:00Z"))])).toBe(0);
  });
  it("counts an entry being moved out of these days and one being deleted, since both change them", () => {
    const held = { ...row("d", "diaper", "2026-11-03T02:00:00Z"), revision: 1 };
    expect(waiting(range(), [save({ ...held, occurred_at: "2026-10-01T02:00:00Z" })], [held])).toBe(1);
    expect(waiting(range(), [{ id: "x", generation: 1, type: "delete", record: held }], [held])).toBe(1);
  });
  it("counts a sleep that runs into the range from before it, and not one that ended before", () => {
    expect(waiting(range(), [save(row("s", "sleep", "2026-10-31T12:00:00Z", { end_at: "2026-10-31T16:00:00Z" }))])).toBe(1);
    expect(waiting(range(), [save(row("t", "sleep", "2026-10-31T10:00:00Z", { end_at: "2026-10-31T12:00:00Z" }))])).toBe(0);
  });
  it("a rolling range counts by its window, not by the days it touches, and takes in what's logged since it was read", () => {
    // The fixture's window opens at 8 PM on Nov 3 in Guam: this is 8 AM that same day.
    expect(waiting(rolling(), [save(row("early", "feeding", "2026-11-02T22:00:00Z"))])).toBe(0);
    expect(waiting(rolling(), [save(row("since", "feeding", "2026-11-04T10:30:00Z"))])).toBe(1);
  });
  it("doesn't count what she chose to keep on this phone, which is never going to sync", () => {
    expect(waiting(range(), [{ ...save(row("f", "feeding", "2026-11-03T02:00:00Z")), localOnly: true }])).toBe(0);
  });
});

describe("the one line under the range", () => {
  const read = new Date("2026-11-04T04:14:00Z"); // 2:14 PM on Nov 4 in Guam.
  it("is nothing at all when the numbers are fresh and nothing is waiting", () => {
    expect(statsNote(read, false, 0, guam, now)).toBeNull();
  });
  it("gives the time of the numbers and how many are waiting, in plain words", () => {
    expect(statsNote(read, false, 3, guam, now)).toMatch(/^Showing numbers from 2:14\sPM\. 3 entries are still waiting to sync\.$/);
    expect(statsNote(read, true, 1, guam, now)).toMatch(/^Showing numbers from 2:14\sPM\. 1 entry is still waiting to sync\.$/);
  });
  it("says only when, if it's just an earlier read", () => {
    expect(statsNote(read, true, 0, guam, now)).toMatch(/^Showing numbers from 2:14\sPM\.$/);
  });
  it("names the day once the numbers are from another one", () => {
    expect(statsNote(new Date("2026-11-03T04:14:00Z"), true, 0, guam, now)).toMatch(/^Showing numbers from Nov 3, 2:14\sPM\.$/);
  });
});

describe("formula and breast milk", () => {
  const feeding = (bottle_count: number, bottle_contents?: NonNullable<ReturnType<typeof answer>["feeding"]["bottle_contents"]>, totals = { bottle_ml: 0, bottle_oz: 0 }) => ({ ...answer([day("2026-11-04", true)]).feeding, bottle_count, bottle_contents, ...totals });
  it("gives each a count and an amount in the range's unit, and the older bottles that don't say", () => {
    expect(bottleSplit(feeding(6, { formula: { count: 3, ml: 90, oz: 5.5 }, breast_milk: { count: 2, ml: 160, oz: 0 } }, { bottle_ml: 250, bottle_oz: 5.5 }))).toEqual({
      values: [3, 2, 1],
      items: ["Formula 3 · about 255\u00A0mL (8.5\u00A0oz)", "Breast milk 2 · 160\u00A0mL", "Not marked 1"],
      spoken: "Formula 3 bottles, about 255 milliliters, or 8.5 ounces; Breast milk 2 bottles, 160 milliliters; 1 not marked",
    });
  });
  it("counts a formula bottle finished over two feeds once", () => {
    const shared = { ...feeding(4, { formula: { count: 2, bottles: 1, ml: 60, oz: 0 }, breast_milk: { count: 1, bottles: 1, ml: 60, oz: 0 } }, { bottle_ml: 150, bottle_oz: 0 }), bottles: 3 };
    expect(bottleSplit(shared)).toEqual({ values: [1, 1, 1], items: ["Formula 1 · 60\u00A0mL", "Breast milk 1 · 60\u00A0mL", "Not marked 1"],
      spoken: "Formula 1 bottle, 60 milliliters; Breast milk 1 bottle, 60 milliliters; 1 not marked" });
  });
  it("puts a part logged only in the other unit into the range's unit, keeping what was logged in brackets", () => {
    expect(bottleSplit(feeding(2, { formula: { count: 1, ml: 0, oz: 4 }, breast_milk: { count: 1, ml: 0, oz: 4.5 } }, { bottle_ml: 0, bottle_oz: 8.5 }))?.items)
      .toEqual(["Formula 1 · 4\u00A0oz", "Breast milk 1 · 4.5\u00A0oz"]);
    expect(bottleSplit(feeding(3, { formula: { count: 2, ml: 300, oz: 0 }, breast_milk: { count: 1, ml: 0, oz: 2.5 } }, { bottle_ml: 300, bottle_oz: 2.5 }))?.items)
      .toEqual(["Formula 2 · 300\u00A0mL", "Breast milk 1 · about 75\u00A0mL (2.5\u00A0oz)"]);
  });
  it("leaves out an amount nobody entered, and Not marked when every bottle says", () => {
    expect(bottleSplit(feeding(1, { formula: { count: 0, ml: 0, oz: 0 }, breast_milk: { count: 1, ml: 0, oz: 0 } }))?.items).toEqual(["Formula 0", "Breast milk 1"]);
  });
  it("shows nothing when no bottle says, or the API is older", () => {
    expect(bottleSplit(feeding(2, { formula: { count: 0, ml: 0, oz: 0 }, breast_milk: { count: 0, ml: 0, oz: 0 } }))).toBeNull();
    expect(bottleSplit(feeding(2))).toBeNull();
  });
});

describe("diaper bars", () => {
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  it("stack to the day's count when a diaper has both, drawing it once as poo", () => {
    // 8 diapers: 4 pee only, 2 poo only, 2 with both. The API counts both in pee and in poo.
    const stack = diaperStack({ count: 8, pee: 6, poo: 4, dry: 0 });
    expect(stack.values).toEqual([4, 4, 0]);
    expect(sum(stack.values)).toBe(8);
    expect(stack.both).toBe(2);
    expect(stack.spoken).toBe("4 pee only, 2 poo only, 2 with both, 0 dry");
  });
  it("draws two days with the same count at the same height", () => {
    expect(sum(diaperStack({ count: 8, pee: 8, poo: 3, dry: 0 }).values)).toBe(sum(diaperStack({ count: 8, pee: 5, poo: 3, dry: 0 }).values));
  });
  it("leaves a day with no mixed diapers as it was", () => {
    expect(diaperStack({ count: 6, pee: 3, poo: 2, dry: 1 })).toEqual({ values: [3, 2, 1], both: 0, spoken: "3 pee, 2 poo, 1 dry" });
    expect(diaperStack({ count: 0, pee: 0, poo: 0, dry: 0 }).values).toEqual([0, 0, 0]);
  });
});

describe("the feeding mix", () => {
  const feeding = (changes: Partial<ReturnType<typeof answer>["feeding"]>) => ({ ...answer([day("2026-11-03")]).feeding, ...changes });
  it("adds up to every feed, with other feeds and unmarked bottles together", () => {
    const mix = feedingMix(feeding({ count: 12, bottle_count: 7, breast_count: 4, breast_milk_count: 3, formula_count: 3, other_count: 1 }))!;
    expect(mix.values).toEqual([4, 3, 3, 2]);
    expect(mix.items).toEqual(["Nursing 4 (33%)", "Breast milk 3 (25%)", "Formula 3 (25%)", "Other or not marked 2 (17%)"]);
    expect(mix.spoken).toContain("Other or not marked, 2 feeds, 17%");
  });
  it("keeps a kind with none, so the colors stay with their names, and is nothing without the API's counts", () => {
    expect(feedingMix(feeding({ count: 2, breast_count: 2 }))!.items).toEqual(["Nursing 2 (100%)", "Breast milk 0 (0%)", "Formula 0 (0%)"]);
    expect(feedingMix(feeding({ count: 2 }))).toBeNull();
    expect(feedingMix(feeding({ count: 0, breast_count: 0 }))).toBeNull();
  });
});

it("averages over finished days with any of it logged, never today so far", () => {
  const days = [day("2026-11-01", false, { diapers: { count: 0, pee: 0, poo: 0, dry: 0 } }), day("2026-11-02", false, { diapers: { count: 7, pee: 6, poo: 2, dry: 0 } }),
    day("2026-11-03", false, { diapers: { count: 8, pee: 7, poo: 2, dry: 0 } }), day("2026-11-04", true, { diapers: { count: 3, pee: 3, poo: 0, dry: 0 } })];
  expect(perLoggedDay(days, (one) => one.diapers.count > 0, (one) => one.diapers.pee)).toBe(6.5);
  expect(perLoggedDay(days.slice(3), (one) => one.diapers.count > 0, (one) => one.diapers.pee)).toBeNull();
  expect(averageNote(0, 3)).toBe("starts after a full day is logged");
  expect(averageNote(6, 6, true)).toBe("avg without today (6 days)");
  expect(averageNote(1, 1, true)).toBe("avg without today (1 day)");
  expect(averageNote(2, 6, true)).toBe("avg without today (2 of 6 days)");
  expect(spokenAverageNote(averageNote(2, 6, true))).toBe("average without today (2 of 6 days)");
  expect(averageNote(0, 6, true)).toBe("starts after a full day is logged");
});

describe("feeding mix percents", () => {
  const feeding = (changes: Partial<ReturnType<typeof answer>["feeding"]>) => ({ ...answer([day("2026-11-03")]).feeding, ...changes });
  const shares = (items: string[]) => items.map((item) => Number(/\((\d+)%\)/.exec(item)![1]));
  it("add up to 100 when three kinds split evenly, seen and heard", () => {
    const mix = feedingMix(feeding({ count: 3, bottle_count: 2, breast_count: 1, breast_milk_count: 1, formula_count: 1 }))!;
    expect(mix.items).toEqual(["Nursing 1 (34%)", "Breast milk 1 (33%)", "Formula 1 (33%)"]);
    expect(mix.spoken).toBe("Feeding mix, by number of feeds: Nursing, 1 feed, 34%; Breast milk, 1 feed, 33%; Formula, 1 feed, 33%");
  });
  it("add up to 100 when each part rounds up on its own", () => {
    const mix = feedingMix(feeding({ count: 6, bottle_count: 2, breast_count: 1, breast_milk_count: 1, formula_count: 1, other_count: 3 }))!;
    expect(shares(mix.items)).toEqual([17, 17, 16, 50]);
  });
  it("add up to 100 for awkward counts", () => {
    for (const [nursing, milk, formula, other] of [[1, 1, 1, 4], [2, 2, 2, 1], [5, 3, 3, 0], [1, 0, 0, 6], [7, 7, 7, 7]]) {
      const mix = feedingMix(feeding({ count: nursing + milk + formula + other, bottle_count: milk + formula, breast_count: nursing, breast_milk_count: milk, formula_count: formula, other_count: other }))!;
      expect(shares(mix.items).reduce((sum, n) => sum + n, 0)).toBe(100);
    }
    expect(wholePercents([1, 1, 1])).toEqual([34, 33, 33]);
    expect(wholePercents([0, 0])).toEqual([0, 0]);
    // Every part loses 2/3 of a point: a tie, so the earlier parts get the two left over.
    expect(wholePercents([1, 1, 4])).toEqual([17, 17, 66]);
    expect(wholePercents([5])).toEqual([100]);
  });
});

describe("a sleep split at midnight", () => {
  const zone = "UTC";
  const withSpans = (spans: { record_id: string; from: string; to: string }[]) => { const one = day("2026-11-04", false); (one.sleep as { spans?: unknown }).spans = spans; return one; };
  const sleep = (id: string, from: string, to: string) => ({ id, occurred_at: from, data: { end_at: to } });
  it("isn't when a sleep only ends at midnight, and is when the record runs past it", () => {
    const touching = withSpans([{ record_id: "s", from: "2026-11-04T20:00:00Z", to: "2026-11-05T00:00:00Z" }]);
    expect(splitAtMidnight(touching, zone, [sleep("s", "2026-11-04T20:00:00Z", "2026-11-05T00:00:00Z")])).toBe(false);
    expect(splitAtMidnight(touching, zone, [sleep("s", "2026-11-04T20:00:00Z", "2026-11-05T03:00:00Z")])).toBe(true);
    const fromBefore = withSpans([{ record_id: "n", from: "2026-11-04T00:00:00Z", to: "2026-11-04T05:00:00Z" }]);
    expect(splitAtMidnight(fromBefore, zone, [sleep("n", "2026-11-03T22:00:00Z", "2026-11-04T05:00:00Z")])).toBe(true);
    expect(splitAtMidnight(fromBefore, zone, [sleep("n", "2026-11-04T00:00:00Z", "2026-11-04T05:00:00Z")])).toBe(false);
    // Without the record here, a span at the edge still counts, as before.
    expect(splitAtMidnight(touching, zone)).toBe(true);
    expect(splitAtMidnight(withSpans([{ record_id: "m", from: "2026-11-04T10:00:00Z", to: "2026-11-04T12:00:00Z" }]), zone)).toBe(false);
  });
  it("works out the whole longest sleep when the phone holds the crossing record, and flags clipped otherwise", () => {
    const one = withSpans([{ record_id: "juniper-night", from: "2026-11-04T00:00:00Z", to: "2026-11-04T00:26:00Z" }]);
    const stats = answer([one], "custom");
    stats.sleep.longest_minutes = 26;
    expect(longestSleep(stats, true, zone, [sleep("juniper-night", "2026-11-03T23:06:00Z", "2026-11-04T00:26:00Z")])).toEqual({ minutes: 80, clipped: false, crosses: true });
    expect(longestSleep(stats, true, zone, [])).toEqual({ minutes: 26, clipped: true, crosses: false });
    // A sleep that starts right at midnight isn't clipped once its record confirms it.
    expect(longestSleep(stats, true, zone, [sleep("juniper-night", "2026-11-04T00:00:00Z", "2026-11-04T00:26:00Z")])).toEqual({ minutes: 26, clipped: false, crosses: false });
    // One that runs on past the day's own end counts as crossing too.
    const late = answer([withSpans([{ record_id: "juniper-late", from: "2026-11-04T22:00:00Z", to: "2026-11-05T00:00:00Z" }])], "custom");
    late.sleep.longest_minutes = 120;
    expect(longestSleep(late, true, zone, [sleep("juniper-late", "2026-11-04T22:00:00Z", "2026-11-05T03:00:00Z")])).toEqual({ minutes: 300, clipped: false, crosses: true });
    // An interior nap doesn't hide an unknown midnight-crossing sleep.
    const two = withSpans([
      { record_id: "juniper-night", from: "2026-11-04T00:00:00Z", to: "2026-11-04T00:26:00Z" },
      { record_id: "juniper-nap", from: "2026-11-04T09:00:00Z", to: "2026-11-04T09:45:00Z" },
    ]);
    const both = answer([two], "custom");
    both.sleep.longest_minutes = 45;
    expect(longestSleep(both, true, zone, [sleep("juniper-night", "2026-11-03T23:06:00Z", "2026-11-04T00:26:00Z")])).toEqual({ minutes: 80, clipped: false, crosses: true });
    // The longest stretch is a nap inside the day, though another sleep crossed midnight.
    both.sleep.longest_minutes = 90;
    both.days[0].sleep.spans![1].to = "2026-11-04T10:30:00Z";
    expect(longestSleep(both, true, zone, [sleep("juniper-night", "2026-11-03T23:06:00Z", "2026-11-04T00:26:00Z")])).toEqual({ minutes: 90, clipped: false, crosses: false });
    both.sleep.longest_minutes = 45;
    both.days[0].sleep.spans![1].to = "2026-11-04T09:45:00Z";
    expect(longestSleep(both, true, zone, [sleep("juniper-nap", "2026-11-04T09:00:00Z", "2026-11-04T09:45:00Z")])).toEqual({ minutes: 45, clipped: true, crosses: false });
  });
});

describe("rounds averages as the API does", () => {
  // Python's round(t / d, 1) for every whole t from 0 to 12 a day over 1 to 31 days, where it gives a tenth less than
  // rounding half up: exact ties go to even (25/4), and ties a float can't hold go the way they were stored (3/20).
  // From python3: [f"{t}/{d}" for d in range(1, 32) for t in range(12 * d + 1) if round(t / d, 1) != math.floor(10 * t / d + 0.5) / 10]
  const lower = new Set("1/4 5/4 9/4 13/4 17/4 21/4 25/4 29/4 33/4 37/4 41/4 45/4 2/8 10/8 18/8 26/8 34/8 42/8 50/8 58/8 66/8 74/8 82/8 90/8 3/12 15/12 27/12 39/12 51/12 63/12 75/12 87/12 99/12 111/12 123/12 135/12 4/16 20/16 36/16 52/16 68/16 84/16 100/16 116/16 132/16 148/16 164/16 180/16 3/20 5/20 7/20 17/20 19/20 23/20 25/20 29/20 33/20 39/20 41/20 43/20 45/20 51/20 53/20 61/20 63/20 65/20 71/20 73/20 81/20 85/20 87/20 91/20 97/20 101/20 105/20 107/20 111/20 117/20 121/20 125/20 127/20 131/20 137/20 141/20 145/20 147/20 151/20 157/20 165/20 167/20 169/20 177/20 179/20 185/20 187/20 189/20 197/20 199/20 205/20 207/20 209/20 217/20 219/20 225/20 227/20 229/20 237/20 239/20 6/24 30/24 54/24 78/24 102/24 126/24 150/24 174/24 198/24 222/24 246/24 270/24 7/28 35/28 63/28 91/28 119/28 147/28 175/28 203/28 231/28 259/28 287/28 315/28".split(" "));
  const python = (t: number, d: number) => (Math.floor((20 * t + d) / (2 * d)) - (lower.has(`${t}/${d}`) ? 1 : 0)) / 10;
  it("gives what the API gives", () => {
    expect([apiAverage(25, 4), apiAverage(63, 20), apiAverage(3, 20), apiAverage(9, 20), apiAverage(39, 10), apiAverage(28, 10), apiAverage(0, 3)]).toEqual([6.2, 3.1, 0.1, 0.5, 3.9, 2.8, 0]);
    for (let d = 1; d <= 31; d++) for (let t = 0; t <= 12 * d; t++) expect(apiAverage(t, d), `${t}/${d}`).toBe(python(t, d));
  });
  it("never puts wet diapers above all diapers when every diaper is wet, over 1 to 31 days", () => {
    for (let d = 1; d <= 31; d++) for (let t = d; t <= 12 * d; t++) {
      const days = Array.from({ length: d }, (_, n) => { const count = Math.floor(t / d) + (n < t % d ? 1 : 0);
        return day(`2026-10-${String(n + 1).padStart(2, "0")}`, false, { diapers: { count, pee: count, poo: 0, dry: 0 } }); });
      const wet = perLoggedDay(days, (one) => one.diapers.count > 0, (one) => one.diapers.pee)!;
      expect(wet, `${t}/${d}`).toBeLessThanOrEqual(python(t, d));
      expect(wet, `${t}/${d}`).toBe(python(t, d));
    }
  });
});

it("counts bottles, not feeds from them, and falls back to feeds for an API that can't say", () => {
  const { feeding } = answer([]);
  expect(bottlesUsed({ ...feeding, bottle_count: 6, bottles: 5 })).toBe(5);
  expect(bottlesUsed({ ...feeding, bottle_count: 6 })).toBe(6);
});
