import { describe, expect, it } from "vitest";
import { amountWords, bottleFits, bottleGoodFor, bottleInHand, bottleLeftover, bottleFinder, earlierBottles, expiredShowsFor, formulaAdditions, leftAfter, leftoverAt, leftoverLine, leftoverRoom, leftoverSpoken, sameBottleFor, sourceStart } from "./bottle-leftover";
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
    expect(leftoverLine(left)).toBe("Bottle good for 42\u00A0min · 25\u00A0mL left");
    expect(leftoverSpoken(left)).toBe("Leftover bottle, 25 milliliters, good for 42 more minutes.");
  });

  it("is past the hour at exactly one hour, and gone half an hour after", () => {
    const rows = [formula(0, 35, "ml", made60)];
    expect(bottleLeftover(rows, new Date(start + bottleGoodFor - 1), "a")).toMatchObject({ expired: false, msLeft: 1 });
    expect(leftoverLine(bottleLeftover(rows, new Date(start + bottleGoodFor - 1), "a")!)).toBe("Bottle good for 1\u00A0min · 25\u00A0mL left");
    const past = bottleLeftover(rows, new Date(start + bottleGoodFor), "a")!;
    expect(past).toMatchObject({ expired: true, msLeft: 0 });
    expect(leftoverLine(past)).toBe("Bottle past 1 hour · Toss the 25\u00A0mL left");
    expect(leftoverSpoken(past)).toBe("Leftover bottle is past 1 hour. Toss the 25 milliliters left.");
    expect(bottleLeftover(rows, new Date(start + bottleGoodFor + expiredShowsFor - 1), "a")?.expired).toBe(true);
    expect(bottleLeftover(rows, new Date(start + bottleGoodFor + expiredShowsFor), "a")).toBeNull();
  });

  it("never shows more than the hour when a clock runs ahead, and nothing for a bottle backdated long ago", () => {
    // Logged on a phone a few minutes ahead: still the full hour, not 65 minutes.
    expect(bottleLeftover([formula(5, 35, "ml", made60)], after(0), "a")).toMatchObject({ msLeft: bottleGoodFor, expired: false });
    expect(leftoverLine(bottleLeftover([formula(5, 35, "ml", made60)], after(0), "a")!)).toBe("Bottle good for 60\u00A0min · 25\u00A0mL left");
    expect(bottleLeftover([formula(-120, 35, "ml", made60)], after(0), "a")).toBeNull();
  });

  it("ignores a bottle dated well ahead, so a typo'd time can't stretch the hour or hide the bottle in hand", () => {
    const real = formula(0, 35, "ml", made60), typo = formula(180, 20, "ml", { made: { amount: 90, unit: "ml" } });
    expect(bottleLeftover([real, typo], after(30), "a")).toMatchObject({ bottleId: real.id, amount: 25, goodUntil: after(60).toISOString() });
    expect(bottleLeftover([typo], after(30), "a")).toBeNull();
    // Nor does a leftover feed dated ahead take from it yet.
    expect(bottleLeftover([real, formula(180, 20, "ml", { from_bottle: real.id })], after(30), "a")?.amount).toBe(25);
    // Up to five minutes ahead is a phone's clock, and counts.
    expect(bottleLeftover([real, formula(35, 20, "ml", { made: { amount: 90, unit: "ml" } })], after(30), "a")).toMatchObject({ amount: 70 });
    expect(bottleLeftover([real, formula(36, 20, "ml", { made: { amount: 90, unit: "ml" } })], after(30), "a")).toMatchObject({ bottleId: real.id });
  });

  it("keeps a mL leftover's tenth, as amounts are logged, and says one in the singular", () => {
    const left = bottleLeftover([formula(0, 59.5, "ml", made60)], after(1), "a")!;
    expect(left.amount).toBe(0.5);
    expect(leftoverLine(left)).toBe("Bottle good for 59\u00A0min · 0.5\u00A0mL left");
    expect(leftoverSpoken(bottleLeftover([formula(0, 59, "ml", made60)], after(1), "a")!)).toBe("Leftover bottle, 1 milliliter, good for 59 more minutes.");
    expect(leftoverSpoken(bottleLeftover([formula(0, 1, "oz", { made: { amount: 2, unit: "oz" } })], after(1), "a")!)).toBe("Leftover bottle, 1 ounce, good for 59 more minutes.");
    // The biggest leftover there can be still fits the line's room.
    const most = bottleLeftover([formula(0, 0.1, "ml", { made: { amount: 1000, unit: "ml" } })], after(61), "a")!;
    expect(leftoverLine(most)).toBe("Bottle past 1 hour · Toss the 999.9\u00A0mL left");
    expect(leftoverLine(most).length).toBeLessThanOrEqual(leftoverRoom.length);
  });

  it("converts what she drank into the bottle's own unit", () => {
    const rows = [formula(0, 1, "oz", { made: { amount: 60, unit: "ml" } })];
    expect(bottleLeftover(rows, after(1), "a")).toMatchObject({ amount: 30, unit: "ml" });
    const ounces = [formula(0, 30, "ml", { made: { amount: 4, unit: "oz" } })];
    expect(bottleLeftover(ounces, after(1), "a")).toMatchObject({ amount: 3, unit: "oz" });
    expect(leftoverLine(bottleLeftover(ounces, after(1), "a")!)).toBe("Bottle good for 59\u00A0min · 3\u00A0oz left");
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
  const bottle = formula(0, 35, "ml", made60), left = bottleLeftover([bottle], after(30), "a")!, size = { amount: 60, unit: "ml" as const };

  it("starts from the leftover while it's good, and a new bottle otherwise", () => {
    expect(sourceStart(left)).toBe("leftover");
    expect(sourceStart(bottleLeftover([bottle], after(61), "a"))).toBe("new");
    expect(sourceStart(null)).toBe("new");
  });

  it("links a feed from the leftover, and gives a new bottle its size", () => {
    expect(formulaAdditions(bottle.id, size, [bottle], after(30), "a")).toEqual({ from_bottle: bottle.id });
    expect(formulaAdditions(null, { amount: 2, unit: "oz" }, [bottle], after(30), "a")).toEqual({ made: { amount: 2, unit: "oz" } });
    expect(formulaAdditions(null, null, [], after(30), "a")).toEqual({});
    // A size the API won't keep is left off, so the feed still saves.
    expect(formulaAdditions(null, { amount: 35, unit: "oz" }, [], after(30), "a")).toEqual({});
  });

  it("is checked as it saves: the same bottle past the hour or since replaced links, one that's gone adds nothing, and it's never a new bottle", () => {
    // What she drank from, however late: it links, and never starts a new hour.
    expect(formulaAdditions(bottle.id, size, [bottle], after(60), "a")).toEqual({ from_bottle: bottle.id });
    expect(formulaAdditions(bottle.id, size, [bottle], after(600), "a")).toEqual({ from_bottle: bottle.id });
    // Deleted or undone on the other phone.
    expect(formulaAdditions(bottle.id, size, [], after(30), "a")).toEqual({});
    // A newer bottle was made there: she still chose this one. Changed to breast milk or a leftover itself, it isn't one.
    expect(formulaAdditions(bottle.id, size, [bottle, formula(20, 30, "ml", made60)], after(30), "a")).toEqual({ from_bottle: bottle.id });
    for (const changed of [{ contents: "breast_milk" as const }, { from_bottle: "earlier" }])
      expect(formulaAdditions(bottle.id, size, [{ ...bottle, data: { ...bottle.data, ...changed } }], after(30), "a")).toEqual({});
    // Moved back before the bottle was made.
    expect(formulaAdditions(bottle.id, size, [bottle], after(-6), "a")).toEqual({});
    expect(leftoverAt([bottle], after(-6), "a")).toBeNull();
    expect(leftoverAt([bottle], after(59), "a")).toMatchObject({ bottleId: bottle.id });
    expect(leftoverAt([bottle], after(75), "a")).toMatchObject({ bottleId: bottle.id, expired: true, amount: 25 });
    // Another baby's bottle is never this one's leftover.
    expect(formulaAdditions(bottle.id, size, [bottle], after(30), "b")).toEqual({});
  });

  it("a late feed from the same bottle takes from it, keeps its hour past, and never starts one", () => {
    const late = formula(61, 20, "ml", formulaAdditions(bottle.id, size, [bottle], after(61), "a"));
    expect(late.data).not.toHaveProperty("made");
    expect(bottleLeftover([bottle, late], after(62), "a")).toMatchObject({ bottleId: bottle.id, amount: 5, expired: true, msLeft: 0 });
  });

  it("keeps the bottle in hand for four hours, long after Today stops showing it", () => {
    expect(bottleLeftover([bottle], after(91), "a")).toBeNull();
    expect(bottleInHand([bottle], after(91), "a")).toMatchObject({ bottleId: bottle.id, amount: 25, expired: true });
    expect(bottleInHand([bottle], new Date(start + sameBottleFor - 1), "a")).not.toBeNull();
    expect(bottleInHand([bottle], new Date(start + sameBottleFor), "a")).toBeNull();
    // Finished, or another bottle made since: nothing to offer.
    expect(bottleInHand([bottle, formula(80, 25, "ml", { from_bottle: bottle.id })], after(91), "a")).toBeNull();
    expect(bottleInHand([bottle, formula(80, 60, "ml", made60)], after(91), "a")).toBeNull();
  });

  it("names the bottle a feed came from, for counting", () => {
    const rest = formula(5, 5, "ml", { from_bottle: bottle.id }), milk = feed(5, { method: "bottle", contents: "breast_milk", from_bottle: bottle.id }),
      gone = formula(5, 5, "ml", { from_bottle: "gone" });
    expect([bottle, rest, milk, gone].map(bottleFinder([bottle, rest, milk, gone]))).toEqual([bottle.id, bottle.id, milk.id, "gone"]);
  });

  it("follows a correction still waiting on this phone, so what came from that feed is from the earlier bottle too", () => {
    const first = formula(0, 20, "ml", made60), corrected = formula(10, 15, "ml", { from_bottle: first.id }), last = formula(20, 10, "ml", { from_bottle: corrected.id }), rows = [last, corrected, first];
    expect(new Set(rows.map(bottleFinder(rows))).size).toBe(1);
    expect(bottleInHand(rows, after(21), "a")).toMatchObject({ bottleId: first.id, amount: 15 });
    // Links in a circle can't be saved, and wouldn't hang it.
    const one = { ...formula(0, 5, "ml", { from_bottle: "two" }), id: "one" }, two = { ...formula(1, 5, "ml", { from_bottle: "one" }), id: "two" };
    expect([one, two].map(bottleFinder([one, two]))).toHaveLength(2);
  });

  it("offers a saved feed the earlier bottles it could have finished, newest first", () => {
    const at = (minutes: number) => formula(minutes, 30, "ml", made60), late = at(300), rows = [at(-500), at(-30), at(10), at(60), at(200),
      formula(250, 5, "ml", { from_bottle: "x" }), at(301), formula(100, 5, "ml", made60, "b"), feed(110, { method: "bottle", contents: "breast_milk" }), late];
    expect(earlierBottles(rows, late).map((row) => row.occurred_at)).toEqual([200, 60, 10].map((minutes) => after(minutes).toISOString()));
    expect(earlierBottles([at(-419), at(-421)], late)).toHaveLength(1);
    // Never one kept in another space, which the API won't link.
    expect(earlierBottles([{ ...at(10), space_id: "mine" }], { ...late, space_id: "fam" })).toEqual([]);
  });

  it("allows the same clock skew before the bottle's start as bottleLeftover does after now", () => {
    // The other phone's clock ran a few minutes ahead: a feed just "before" its bottle is still from it.
    expect(leftoverAt([bottle], after(-3), "a")).toMatchObject({ bottleId: bottle.id });
    expect(formulaAdditions(bottle.id, size, [bottle], after(-3), "a")).toEqual({ from_bottle: bottle.id });
    expect(leftoverAt([bottle], after(-5), "a")).toMatchObject({ bottleId: bottle.id });
  });

  it("a feed from the leftover takes from it and doesn't restart the hour; a new bottle replaces it", () => {
    const from = formula(30, 10, "ml", formulaAdditions(bottle.id, size, [bottle], after(30), "a"));
    expect(bottleLeftover([bottle, from], after(31), "a")).toMatchObject({ amount: 15, goodUntil: after(60).toISOString() });
    const fresh = formula(30, 40, "ml", formulaAdditions(null, size, [bottle], after(30), "a"));
    expect(bottleLeftover([bottle, fresh], after(31), "a")).toMatchObject({ bottleId: fresh.id, amount: 20, goodUntil: after(90).toISOString() });
  });

  it("knows the sizes the API keeps", () => {
    expect([bottleFits({ amount: 1000, unit: "ml" }), bottleFits({ amount: 1001, unit: "ml" }), bottleFits({ amount: 34, unit: "oz" }),
      bottleFits({ amount: 34.5, unit: "oz" }), bottleFits({ amount: 0, unit: "ml" })]).toEqual([true, false, true, false, false]);
  });

  it("works out what a new bottle leaves as she changes what she drank, across units", () => {
    expect(leftAfter({ amount: 60, unit: "ml" }, { amount: 35, unit: "ml" })).toBe(25);
    expect(leftAfter({ amount: 60, unit: "ml" }, { amount: 1.5, unit: "oz" })).toBe(15);
    expect(leftAfter({ amount: 2, unit: "oz" }, { amount: 45, unit: "ml" })).toBe(0.5);
    expect(leftAfter({ amount: 60, unit: "ml" }, { amount: 90, unit: "ml" })).toBe(0);
  });

  it("keeps numbers tied to their units with a no-break space", () => {
    expect(amountWords(3, "oz")).toBe("3\u00A0oz");
    expect(amountWords(25, "ml")).toBe("25\u00A0mL");
    const left = bottleLeftover([bottle], after(18), "a")!;
    expect(leftoverLine(left)).toBe("Bottle good for 42\u00A0min · 25\u00A0mL left");
  });
});
