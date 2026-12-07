import { describe, expect, it } from "vitest";
import { optimisticRecord, type BabyRecord } from "./models";
import { ownContractions } from "./contractions";
import { activeRule, defaultRule, matchLockScreen, matchWords, readRule, ruleLine, ruleMet, ruleName, ruleOf, ruleSaved, sessionKey, type LaborRule } from "./labor-rule";

const now = new Date("2026-12-08T02:00:00.000Z"), T = now.getTime() - 10 * 60_000;
/** A contraction that began `before` seconds before the anchor T, lasting `seconds` (none: never stopped). */
const row = (id: string, before: number, seconds?: number, at = T): BabyRecord => ({ ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby",
  occurred_at: new Date(at - before * 1000).toISOString(), data: seconds === undefined ? {} : { end_at: new Date(at - before * 1000 + seconds * 1000).toISOString() } }), revision: 1 });
/** Contractions every `every` seconds back from the anchor, `count` of them, each `seconds` long. */
const every = (every: number, count: number, seconds = 60) => Array.from({ length: count }, (_, k) => row(`c${k}`, k * every, seconds));
const met = (rows: BabyRecord[], rule: LaborRule = defaultRule, at = now) => ruleMet(ownContractions(rows, "baby"), rule, at);

describe("the default rule", () => {
  it("is 5-1-1, and is how the app names it", () => {
    expect(defaultRule).toEqual({ apart_min: 5, long_min: 1, hours: 1 });
    expect([ruleName(defaultRule), ruleLine(defaultRule)]).toEqual(["5-1-1", "When to go: 5-1-1"]);
    expect(ruleOf(null)).toEqual(defaultRule);
    expect(ruleOf({ details: { sex: "girl" } })).toEqual(defaultRule);
    expect(ruleSaved({ details: { sex: "girl" } })).toBe(false);
  });
  it("is met by an hour of contractions 5 minutes apart and a minute long, and carries when and which session", () => {
    const rows = every(300, 13), result = met(rows)!;
    expect(result).toEqual({ at: new Date(T).toISOString(), session: "c12" });
  });
  it("is met a little off 5-1-1: the spacing and the length are 'about'", () => {
    expect(met(every(320, 12, 55))).not.toBeNull();
  });
  it("is not met by one contraction, a few, or nothing", () => {
    expect(met([])).toBeNull();
    expect(met([row("a", 0, 60)])).toBeNull();
    expect(met([row("a", 0, 60), row("b", 300, 60), row("c", 600, 60)])).toBeNull();
  });
});

describe("spacing: on average 5 minutes apart, with 10% tolerance", () => {
  it("passes at exactly 5:30 apart and fails a second over", () => {
    expect(met(every(330, 11))).not.toBeNull();
    expect(met(every(331, 11))).toBeNull();
    // 5:30 is the same bound whatever the count, as long as the hour is covered.
    expect(met(every(330, 12))).not.toBeNull();
  });
  it("is measured start to start, so long ones that overlap the next gap don't count against it", () => {
    expect(met(every(300, 13, 90))).not.toBeNull();
  });
  it("uses the average, so one longer gap in a good hour doesn't hide it", () => {
    // Six 5 minutes apart, then a gap of 7 minutes, then six more: 310 seconds apart on average.
    const rows = [...every(300, 6), ...every(300, 6).map((r, k) => row(`d${k}`, 1920 + k * 300, 60))];
    expect(met(rows)).not.toBeNull();
    expect(met([...rows.slice(0, 11), row("late", 3420 + 200, 60)])).toBeNull();
  });
});

describe("the whole period: contractions must span the hour", () => {
  it("fails when timing began 40 minutes ago, however regular", () => {
    expect(met(every(300, 9))).toBeNull();
  });
  it("passes when the oldest began within one allowed gap (5:30) of the hour opening, and fails a second after", () => {
    const rest = every(300, 11), oldest = (before: number) => [...rest, row("old", before, 60)];
    // The window opens 3600 s before the anchor. The oldest at 3270 is 330 s in.
    expect(met(oldest(3270))).not.toBeNull();
    expect(met(oldest(3269))).toBeNull();
  });
  it("only looks at the hour up to the newest stopped contraction: older ones before it don't pad it", () => {
    // Two hours of 5-minute contractions with a hole in the middle hour is still judged on the last hour alone.
    const recent = every(300, 13), old = every(300, 13).map((r, k) => row(`o${k}`, 7200 + k * 300, 60));
    expect(met([...recent, ...old])).not.toBeNull();
    expect(met([...every(300, 8), ...old])).toBeNull();
  });
});

describe("length: each lasting about a minute", () => {
  it("passes at a minute less 10 seconds and fails at 49 seconds", () => {
    expect(met(every(300, 13, 50))).not.toBeNull();
    expect(met(every(300, 13, 49))).toBeNull();
  });
  it("lets a quarter of them be shorter: 10 of 13 long enough passes, 9 doesn't", () => {
    const some = (long: number) => every(300, 13).map((r, k) => k < long ? r : row(r.id, k * 300, 30));
    expect(met(some(10))).not.toBeNull();
    expect(met(some(9))).toBeNull();
  });
  it("needs at least half of them stopped, and counts one never stopped for spacing only", () => {
    const stopped = (n: number) => every(300, 13).map((r, k) => k < n || k === 0 ? r : row(r.id, k * 300));
    expect(met(stopped(7))).not.toBeNull();
    expect(met(stopped(6))).toBeNull();
  });
  it("judges against her own length: 1:30 each for a 5-2-1", () => {
    const rule = { apart_min: 5, long_min: 2, hours: 1 };
    expect(met(every(300, 13, 110), rule)).not.toBeNull();
    expect(met(every(300, 13, 109), rule)).toBeNull();
    expect(met(every(300, 13, 60), rule)).toBeNull();
  });
});

describe("a custom rule", () => {
  it("3-1-1 needs 3 minutes apart, which 5 minutes apart doesn't give, and 3 minutes apart does", () => {
    const rule = { apart_min: 3, long_min: 1, hours: 1 };
    expect(met(every(300, 13), rule)).toBeNull();
    expect(met(every(180, 21), rule)).not.toBeNull();
    // 10% tolerance of 3 minutes is 3:18.
    expect(met(every(198, 19), rule)).not.toBeNull();
    expect(met(every(199, 19), rule)).toBeNull();
  });
  it("a rule for two hours (4-1-2) needs two hours of them", () => {
    const rule = { apart_min: 4, long_min: 1, hours: 2 };
    expect(met(every(240, 16), rule)).toBeNull();
    expect(met(every(240, 31), rule)).not.toBeNull();
  });
  it("a longer-spaced rule (10-1-1) accepts what 5-1-1 also would, and what only it would", () => {
    const rule = { apart_min: 10, long_min: 1, hours: 1 };
    expect(met(every(600, 6), rule)).not.toBeNull();
    expect(met(every(600, 6))).toBeNull();
  });
  it("is read only when it's one the API would accept", () => {
    expect(readRule({ apart_min: 4, long_min: 1, hours: 1 })).toEqual({ apart_min: 4, long_min: 1, hours: 1 });
    for (const bad of [null, undefined, "5-1-1", {}, { apart_min: 1, long_min: 1, hours: 1 }, { apart_min: 16, long_min: 1, hours: 1 }, { apart_min: 5, long_min: 0, hours: 1 },
      { apart_min: 5, long_min: 1, hours: 5 }, { apart_min: 5.5, long_min: 1, hours: 1 }, { apart_min: "5", long_min: 1, hours: 1 }]) expect(readRule(bad)).toBeNull();
    expect(ruleOf({ details: { labor_rule: { apart_min: 4, long_min: 1, hours: 1 } } })).toEqual({ apart_min: 4, long_min: 1, hours: 1 });
    expect(ruleOf({ details: { labor_rule: { apart_min: 99, long_min: 1, hours: 1 } } })).toEqual(defaultRule);
  });
});

describe("which contractions count", () => {
  it("leaves out one still being timed, and judges from the newest stopped one", () => {
    const timing = row("now", 0, undefined, now.getTime() - 60_000);
    expect(met([...every(300, 13), timing])).not.toBeNull();
    expect(met([...every(300, 13), timing])!.at).toBe(new Date(T).toISOString());
  });
  it("is not met once the newest was over 2 hours ago: that session is over", () => {
    expect(met(every(300, 13), defaultRule, new Date(T + 2 * 60 * 60_000 + 1000))).toBeNull();
    expect(met(every(300, 13), defaultRule, new Date(T + 2 * 60 * 60_000 - 1000))).not.toBeNull();
  });
  it("stays met when she stops timing for a while within the session (judged at the last stop, not at the clock)", () => {
    expect(met(every(300, 13), defaultRule, new Date(T + 90 * 60_000))).not.toBeNull();
  });
  it("names a session by its oldest contraction, and a break over 2 hours is another session", () => {
    const rows = ownContractions([...every(300, 13), row("before", 13 * 300 + 2 * 3600 + 1, 60), row("longbefore", 13 * 300 + 2 * 3600 + 2 + 600, 60)], "baby");
    expect(sessionKey(rows, rows[0])).toBe("c12");
    expect(sessionKey(rows, rows[rows.length - 2])).toBe("longbefore");
  });
});

describe("the words", () => {
  it("name the real numbers of the active rule, and the hours it covers", () => {
    expect(matchWords(defaultRule)).toBe("Your contractions match your 5-1-1 plan for the last hour. Call your provider or head in, as planned.");
    expect(matchWords({ apart_min: 3, long_min: 1, hours: 1 })).toContain("3-1-1 plan for the last hour");
    expect(matchWords({ apart_min: 4, long_min: 2, hours: 2 })).toContain("4-2-2 plan for the last 2 hours");
  });
  it("read about her by name on her partner's phone, and plainly when it isn't settled", () => {
    expect(matchWords(defaultRule, { name: "Kami" })).toBe("Kami’s contractions match her 5-1-1 plan for the last hour. Call her provider or head in, as planned.");
    expect(matchWords(defaultRule, "neutral")).toBe("The contractions match the 5-1-1 plan for the last hour. Call the provider or head in, as planned.");
  });
  it("never say it's too early or not yet, and the Lock Screen's holds no numbers", () => {
    for (const words of [matchWords(defaultRule), matchWords(defaultRule, "neutral"), matchWords(defaultRule, { name: "Kami" }), matchLockScreen])
      expect(words).not.toMatch(/not yet|too early|too soon|wait|not time|isn’t|okay|fine|normal/i);
    expect(matchLockScreen).not.toMatch(/\d/);
  });
});

describe("before 37 weeks", () => {
  it("the app's own rule isn't used (the preterm notice says don't wait), but her saved one always is", () => {
    expect(activeRule(null, 36)).toBeNull();
    expect(activeRule(null, 37)).toEqual(defaultRule);
    expect(activeRule(null, undefined)).toEqual(defaultRule);
    expect(activeRule({ details: { labor_rule: { apart_min: 4, long_min: 1, hours: 1 } } }, 34)).toEqual({ apart_min: 4, long_min: 1, hours: 1 });
  });
});
