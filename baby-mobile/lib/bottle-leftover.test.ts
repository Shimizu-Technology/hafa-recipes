import { describe, expect, it } from "vitest";
import { bottleGoodFor, bottleLeftover, expiredShowsFor, formulaAdditions, leftAfter, leftoverLine, leftoverRoom, leftoverSpoken, sourceStart } from "./bottle-leftover";
import type { BabyRecord, RecordData } from "./models";

const start = Date.parse("2026-12-19T10:00:00Z"), minute = 60_000;
const after = (minutes: number) => new Date(start + minutes * minute);
let id = 0;
const feed = (minutes: number, data: RecordData, child_id: string | null = "a") =>
  ({ id: `f${++id}`, kind: "feeding", title: "", body: "", child_id, occurred_at: after(minutes).toISOString(), data, revision: 1,
    created_at: "", updated_at: "" }) as BabyRecord;
const formula = (minutes: number, amount: number, unit: "ml" | "oz", extra: RecordData = {}, child?: string | null) =>
  feed(minutes, { method: "bottle", amount, unit, contents: "formula", ...extra }, child);
const made60 = { made: { amount: 60, unit: "ml" as const } };

describe("bottleLeftover", () => {
  it("is what was made less what she drank, good for an hour from the feed's start", () => {
    const left = bottleLeftover([formula(0, 35, "ml", made60)], after(18), "a")!;
    expect(left).toMatchObject({ amount: 25, unit: "ml", expired: false, goodUntil: after(60).toISOString(), msLeft: 42 * minute });
    expect(leftoverLine(left)).toBe("Bottle good for 42 min · 25 mL left");
    expect(leftoverSpoken(left)).toBe("Leftover bottle, 25 milliliters, good for 42 more minutes.");
  });

  it("is past the hour at exactly one hour, and gone half an hour after", () => {
    const rows = [formula(0, 35, "ml", made60)];
    expect(bottleLeftover(rows, new Date(start + bottleGoodFor - 1), "a")).toMatchObject({ expired: false, msLeft: 1 });
    expect(leftoverLine(bottleLeftover(rows, new Date(start + bottleGoodFor - 1), "a")!)).toBe("Bottle good for 1 min · 25 mL left");
    const past = bottleLeftover(rows, new Date(start + bottleGoodFor), "a")!;
    expect(past).toMatchObject({ expired: true, msLeft: 0 });
    expect(leftoverLine(past)).toBe("Bottle past 1 hour · Toss the 25 mL left");
    expect(leftoverSpoken(past)).toBe("Leftover bottle is past 1 hour. Toss the 25 milliliters left.");
    expect(bottleLeftover(rows, new Date(start + bottleGoodFor + expiredShowsFor - 1), "a")?.expired).toBe(true);
    expect(bottleLeftover(rows, new Date(start + bottleGoodFor + expiredShowsFor), "a")).toBeNull();
  });

  it("never shows more than the hour when a clock runs ahead, and nothing for a bottle backdated long ago", () => {
    // Logged on a phone a few minutes ahead: still the full hour, not 65 minutes.
    expect(bottleLeftover([formula(5, 35, "ml", made60)], after(0), "a")).toMatchObject({ msLeft: bottleGoodFor, expired: false });
    expect(leftoverLine(bottleLeftover([formula(5, 35, "ml", made60)], after(0), "a")!)).toBe("Bottle good for 60 min · 25 mL left");
    expect(bottleLeftover([formula(-120, 35, "ml", made60)], after(0), "a")).toBeNull();
  });

  it("converts what she drank into the bottle's own unit", () => {
    const rows = [formula(0, 1, "oz", { made: { amount: 60, unit: "ml" } })];
    expect(bottleLeftover(rows, after(1), "a")).toMatchObject({ amount: 30, unit: "ml" });
    const ounces = [formula(0, 30, "ml", { made: { amount: 4, unit: "oz" } })];
    expect(bottleLeftover(ounces, after(1), "a")).toMatchObject({ amount: 3, unit: "oz" });
    expect(leftoverLine(bottleLeftover(ounces, after(1), "a")!)).toBe("Bottle good for 59 min · 3 oz left");
    // An amount with no unit counts as mL, as the totals do.
    expect(bottleLeftover([feed(0, { method: "bottle", amount: 20, contents: "formula", ...made60 })], after(1), "a")?.amount).toBe(40);
  });

  it("takes what she drank from the leftover off the same bottle, and keeps its hour", () => {
    const bottle = formula(0, 35, "ml", made60), rows = [bottle, formula(40, 10, "ml", { from_bottle: bottle.id })];
    expect(bottleLeftover(rows, after(45), "a")).toMatchObject({ bottleId: bottle.id, amount: 15, goodUntil: after(60).toISOString() });
    // A waiting copy and the API's copy of the same feed count once.
    expect(bottleLeftover([...rows, ...rows], after(45), "a")?.amount).toBe(15);
    expect(bottleLeftover([...rows, formula(50, 15, "ml", { from_bottle: bottle.id })], after(50), "a")).toBeNull();
  });

  it("has none when nothing is left or nothing was said about the size", () => {
    expect(bottleLeftover([formula(0, 60, "ml", made60)], after(1), "a")).toBeNull();
    expect(bottleLeftover([formula(0, 90, "ml", made60)], after(1), "a")).toBeNull();
    expect(bottleLeftover([formula(0, 35, "ml")], after(1), "a")).toBeNull();
  });

  it("is replaced by a new formula bottle, but not by breast milk, nursing or another baby's bottle", () => {
    const first = formula(0, 35, "ml", made60);
    expect(bottleLeftover([first, formula(20, 50, "ml", { made: { amount: 90, unit: "ml" } })], after(21), "a")).toMatchObject({ amount: 40, goodUntil: after(80).toISOString() });
    // A bottle from an older build, with no size: a new bottle with nothing known left.
    expect(bottleLeftover([first, formula(20, 50, "ml")], after(21), "a")).toBeNull();
    const others = [first, feed(20, { method: "bottle", amount: 60, unit: "ml", contents: "breast_milk" }), feed(25, { method: "breast", side: "left" }),
      formula(30, 10, "ml", made60, "b")];
    expect(bottleLeftover(others, after(31), "a")).toMatchObject({ bottleId: first.id, amount: 25 });
    expect(bottleLeftover(others, after(31), "b")).toMatchObject({ amount: 50, childId: "b" });
    // A feed claiming a bottle that isn't the one in hand changes nothing.
    expect(bottleLeftover([first, formula(10, 20, "ml", { from_bottle: "gone" })], after(11), "a")?.amount).toBe(25);
  });

  it("with no baby given, reads the newest bottle's, for a widget snapshot", () => {
    const left = bottleLeftover([formula(0, 35, "ml", made60), formula(10, 20, "ml", made60, "b")], after(11));
    expect(left).toMatchObject({ childId: "b", amount: 40 });
    expect(leftoverLine(left!).length).toBeLessThanOrEqual(leftoverRoom.length);
  });
});

describe("the log's from-leftover choice", () => {
  const bottle = formula(0, 35, "ml", made60), left = bottleLeftover([bottle], after(30), "a")!;

  it("starts from the leftover while it's good, and a new bottle otherwise", () => {
    expect(sourceStart(left)).toBe("leftover");
    expect(sourceStart(bottleLeftover([bottle], after(61), "a"))).toBe("new");
    expect(sourceStart(null)).toBe("new");
  });

  it("links a feed from the leftover, and gives a new bottle its size", () => {
    expect(formulaAdditions("leftover", left, { amount: 60, unit: "ml" })).toEqual({ from_bottle: bottle.id });
    expect(formulaAdditions("new", left, { amount: 2, unit: "oz" })).toEqual({ made: { amount: 2, unit: "oz" } });
    // Past the hour while the log was open: it's a new bottle, never one from formula that's gone off.
    expect(formulaAdditions("leftover", bottleLeftover([bottle], after(61), "a"), { amount: 60, unit: "ml" })).toEqual({ made: { amount: 60, unit: "ml" } });
    expect(formulaAdditions("new", null, null)).toEqual({});
  });

  it("a feed from the leftover takes from it and doesn't restart the hour; a new bottle replaces it", () => {
    const from = formula(30, 10, "ml", formulaAdditions("leftover", left, { amount: 60, unit: "ml" }));
    expect(bottleLeftover([bottle, from], after(31), "a")).toMatchObject({ amount: 15, goodUntil: after(60).toISOString() });
    const fresh = formula(30, 40, "ml", formulaAdditions("new", left, { amount: 60, unit: "ml" }));
    expect(bottleLeftover([bottle, fresh], after(31), "a")).toMatchObject({ bottleId: fresh.id, amount: 20, goodUntil: after(90).toISOString() });
  });

  it("works out what a new bottle leaves as she changes what she drank, across units", () => {
    expect(leftAfter({ amount: 60, unit: "ml" }, { amount: 35, unit: "ml" })).toBe(25);
    expect(leftAfter({ amount: 60, unit: "ml" }, { amount: 1.5, unit: "oz" })).toBe(15);
    expect(leftAfter({ amount: 2, unit: "oz" }, { amount: 45, unit: "ml" })).toBe(0.5);
    expect(leftAfter({ amount: 60, unit: "ml" }, { amount: 90, unit: "ml" })).toBe(0);
  });
});
