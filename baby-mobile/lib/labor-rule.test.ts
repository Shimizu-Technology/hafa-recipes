import { describe, expect, it } from "vitest";
import { optimisticRecord, type BabyRecord } from "./models";
import { ownContractions } from "./contractions";
import { activeRule, alertOver, clusterRows, defaultRule, matchAction, matchHeadline, matchLockScreen, longestGap, matchPast, matchWords, matchedHeadline, oneEach, readRule, ruleLine, ruleMet, ruleName, ruleOf, ruleSaved, anchorGone, decideAlert, sameAlert, type LaborAlert, type LaborRule } from "./labor-rule";

const now = new Date("2026-12-08T02:00:00.000Z"), T = now.getTime() - 10 * 60_000;
/** A contraction that began `before` seconds before the anchor T, lasting `seconds` (none: never stopped). */
const row = (id: string, before: number, seconds?: number, at = T): BabyRecord => ({ ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby",
  occurred_at: new Date(at - before * 1000).toISOString(), data: seconds === undefined ? {} : { end_at: new Date(at - before * 1000 + seconds * 1000).toISOString() } }), revision: 1 });
/** Contractions every `every` seconds back from the anchor, `count` of them, each `seconds` long. */
const every = (every: number, count: number, seconds = 60, at = T) => Array.from({ length: count }, (_, k) => row(`c${k}`, k * every, seconds, at));
const met = (rows: BabyRecord[], rule: LaborRule = defaultRule, at = now, owner?: string) => ruleMet(ownContractions(rows, "baby"), rule, at, owner);

describe("the default rule", () => {
  it("is 5-1-1, and is how the app names it", () => {
    expect(defaultRule).toEqual({ apart_min: 5, long_min: 1, hours: 1 });
    expect([ruleName(defaultRule), ruleLine(defaultRule)]).toEqual(["5-1-1", "When to go: 5-1-1"]);
    expect(ruleOf(null)).toEqual(defaultRule);
    expect(ruleOf({ details: { sex: "girl" } })).toEqual(defaultRule);
    expect(ruleSaved({ details: { sex: "girl" } })).toBe(false);
  });
  it("is met by an hour of contractions 5 minutes apart and a minute long, and carries when and which contraction it was met at", () => {
    const result = met(every(300, 13))!;
    expect(result).toEqual({ at: new Date(T).toISOString(), anchorId: "c0", author: "", chainStart: T - 3600_000 });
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
  it("judges against her own length: 2 minutes less 10 seconds each for a 5-2-1", () => {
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
    for (const words of [matchWords(defaultRule), matchWords(defaultRule, "neutral"), matchWords(defaultRule, { name: "Kami" }), matchLockScreen(), matchLockScreen("neutral"), matchLockScreen({ name: "Kami" })])
      expect(words).not.toMatch(/not yet|too early|too soon|wait|not time|isn’t|okay|fine|normal/i);
    for (const words of [matchLockScreen(), matchLockScreen("neutral"), matchLockScreen({ name: "Kami" })]) expect(words).not.toMatch(/\d|Kami/);
    // On her partner's phone it isn't "your".
    expect(matchLockScreen({ name: "Kami" })).toBe("Contractions match the plan. Open Håfa Baby.");
    expect(matchLockScreen()).toBe("Your contractions match your plan. Open Håfa Baby.");
    expect(matchHeadline(defaultRule) + " " + matchAction()).toBe(matchWords(defaultRule));
  });
});

describe("the banner's words once contractions stop (QA build 73 P7)", () => {
  const now = new Date("2026-12-10T08:00:00Z"), ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  it("is past once nothing is timing and none has started for the longest gap the rule's run allows", () => {
    // 2.5 times 5 minutes and its 10% tolerance: 13.75 minutes.
    expect(longestGap(defaultRule)).toBe(13.75 * 60_000);
    expect(matchPast(defaultRule, ago(13), false, now)).toBe(false);
    expect(matchPast(defaultRule, ago(14), false, now)).toBe(true);
    expect(matchPast(defaultRule, ago(34), true, now)).toBe(false);
    expect(matchPast({ apart_min: 3, long_min: 1, hours: 1 }, ago(9), false, now)).toBe(true);
    expect(matchPast(defaultRule, undefined, false, now)).toBe(true);
  });
  it("never waits longer than half the rule's window, as the rule itself doesn't (#1060 review)", () => {
    const slow = { apart_min: 15, long_min: 1, hours: 1 };
    // 2.5 × 16.5 is 41.25 minutes, but a run of 15-1-1 is broken by a gap over 30, so the banner is past by then.
    expect(longestGap(slow)).toBe(30 * 60_000);
    expect(matchPast(slow, ago(29), false, now)).toBe(false);
    expect(matchPast(slow, ago(31), false, now)).toBe(true);
    // With a 2-hour window the cap is the spacing's again.
    expect(longestGap({ apart_min: 15, long_min: 1, hours: 2 })).toBe(41.25 * 60_000);
  });
  it("says the same match, in the past, in each voice, with no last hour and nothing new", () => {
    expect(matchedHeadline(defaultRule)).toBe("Your contractions matched your 5-1-1 plan.");
    expect(matchedHeadline(defaultRule, "neutral")).toBe("The contractions matched the 5-1-1 plan.");
    expect(matchedHeadline(defaultRule, { name: "Kami" })).toBe("Kami’s contractions matched her 5-1-1 plan.");
  });
});

describe("before 37 weeks", () => {
  it("the app's own rule isn't used (the preterm notice says don't wait) or without a known week, but her saved one always is", () => {
    expect(activeRule(null, 36)).toBeNull();
    expect(activeRule(null, 37)).toEqual(defaultRule);
    // No week, no default: the same as the preterm wording, which shows no 5-1-1 without a week either.
    expect(activeRule(null, undefined)).toBeNull();
    expect(activeRule({ details: { labor_rule: { apart_min: 4, long_min: 1, hours: 1 } } }, 34)).toEqual({ apart_min: 4, long_min: 1, hours: 1 });
  });
});

describe("two phones timing one contraction", () => {
  /** The same contractions, saved again by the other phone a few seconds off, as the other parent's phone does. */
  const twinned = (rows: BabyRecord[], offset = 12) => [...rows, ...rows.map((r, k) => row(`t${k}`, Number(((new Date(T).getTime() - new Date(r.occurred_at).getTime()) / 1000).toFixed(0)) + offset, 55))];
  it("counts them once: an hour 9 minutes apart saved on both phones doesn't match 5-1-1", () => {
    const hour = every(540, 7);
    expect(met(hour)).toBeNull();
    expect(met(twinned(hour))).toBeNull();
    expect(met(twinned(every(500, 8), 4))).toBeNull();
  });
  it("still matches a real 5-1-1 saved on both phones", () => {
    expect(met(twinned(every(300, 13)))).not.toBeNull();
  });
  it("treats starts within a minute as one, and a minute and a second as two", () => {
    const pair = (apart: number) => oneEach(ownContractions([row("a", 0, 60), row("b", apart, 60)], "baby"));
    expect(pair(60)).toHaveLength(1);
    expect(pair(61)).toHaveLength(2);
  });
  it("keeps the stopped one, or the longer one", () => {
    const kept = (rows: BabyRecord[]) => oneEach(ownContractions(rows, "baby")).map((r) => r.id);
    expect(kept([row("open", 0), row("stopped", 20, 50)])).toEqual(["stopped"]);
    expect(kept([row("stopped", 0, 50), row("open", 20)])).toEqual(["stopped"]);
    expect(kept([row("short", 0, 30), row("long", 10, 60)])).toEqual(["long"]);
  });
});

describe("one unbroken session, and no hole in the hour", () => {
  it("a contraction at the top of the hour, a 28 minute quiet stretch, then a dense burst isn't 5-1-1", () => {
    const burst = Array.from({ length: 15 }, (_, k) => row(`b${k}`, k * 120, 60));
    expect(met([...burst, row("top", 3600, 60)])).toBeNull();
  });
  it("lets a gap be 2.5 × 5:30 (13:45) and not a second more", () => {
    const burst = Array.from({ length: 15 }, (_, k) => row(`b${k}`, k * 120, 60)), last = 14 * 120,
      spaced = (gap: number) => [...burst, row("m1", last + gap, 60), row("m2", last + 2 * gap, 60), row("top", 3600, 60)];
    expect(met(spaced(825))).not.toBeNull();
    expect(met(spaced(826))).toBeNull();
  });
  it("never lets a gap be over half the hour, whatever the spacing: a 15-1-1's longest is 30 minutes", () => {
    const rule = { apart_min: 15, long_min: 1, hours: 1 }, cluster = [0, 200, 400, 600, 800, 1000].map((before, k) => row(`k${k}`, before, 60)),
      rows = (gap: number) => [...cluster, row("x", 1000 + gap, 60), row("top", 3600, 60)];
    expect(met(rows(1800), rule)).not.toBeNull();
    expect(met(rows(1801), rule)).toBeNull();
  });
  it("still passes with one missed tap: a gap of 10 minutes in a 5-minute hour", () => {
    expect(met(every(300, 13).filter((r) => r.id !== "c6"))).not.toBeNull();
    // Three in a row is a 20 minute hole, and the average is gone too.
    expect(met(every(300, 13).filter((r) => !["c5", "c6", "c7"].includes(r.id)))).toBeNull();
  });
  it("on a 4 hour rule, contractions from an earlier session across a break of over 2 hours don't count", () => {
    const rule = { apart_min: 5, long_min: 1, hours: 4 }, recent = every(300, 13), earlier = (gap: number) => Array.from({ length: 37 }, (_, k) => row(`e${k}`, 3600 + gap + k * 100, 60));
    expect(met([...recent, ...earlier(7201)], rule)).toBeNull();
    // A break of exactly 2 hours is still one session, though the hole in it is no longer an hour a good one.
    expect(met([...recent, ...earlier(7200)], rule)).toBeNull();
  });
  it("on a 4 hour rule, four unbroken hours of 5-minute contractions match, and three and a half don't", () => {
    const rule = { apart_min: 5, long_min: 1, hours: 4 };
    expect(met(every(300, 49), rule)).not.toBeNull();
    expect(met(every(300, 43), rule)).toBeNull();
  });
});

describe("remembering an alert by time, not by a contraction's id", () => {
  const first = met(every(300, 13))!, held: LaborAlert = { at: first.at, anchorId: first.anchorId, rule: defaultRule };
  it("is the same session after an older contraction syncs late, the oldest is deleted, or more come after", () => {
    const hour = every(300, 13), later = met([...hour, row("late", 3900, 60), row("late2", 4200, 60)])!, deleted = met(hour.filter((r) => r.id !== "c12"))!;
    expect(sameAlert(held, defaultRule, later)).toBe(true);
    expect(sameAlert(held, defaultRule, deleted)).toBe(true);
    const next = met([row("n", -300, 60), ...hour].map((r) => r), defaultRule, new Date(now.getTime() + 5 * 60_000))!;
    expect(next.at).not.toBe(first.at);
    expect(sameAlert(held, defaultRule, next)).toBe(true);
  });
  it("is another session after a break of over 2 hours", () => {
    const evening = T + 4 * 3600_000, again = every(300, 13, 60, evening).map((r) => ({ ...r, id: `n${r.id}` })),
      next = ruleMet(ownContractions([...every(300, 13), ...again], "baby"), defaultRule, new Date(evening + 600_000))!;
    expect(next.anchorId).toBe("nc0");
    expect(sameAlert(held, defaultRule, next)).toBe(false);
  });
  it("is another alert when the rule is another, and none when nothing is held", () => {
    expect(sameAlert(held, { apart_min: 4, long_min: 1, hours: 1 }, first)).toBe(false);
    expect(sameAlert(undefined, defaultRule, first)).toBe(false);
  });
});

describe("the alert's own moment", () => {
  const hour = every(300, 13), anchor = met(hour)!, held: LaborAlert = { at: anchor.at, anchorId: anchor.anchorId, rule: defaultRule };
  it("stands while the contraction it matched at is stopped, and slowing down afterwards never takes it back", () => {
    expect(anchorGone(hour, held)).toBe(false);
    expect(anchorGone(ownContractions([...hour, row("n", 0, 60, T + 1500_000)], "baby"), held)).toBe(false);
  });
  it("is gone when its stop is undone (reopened) or its contraction is deleted", () => {
    expect(anchorGone(hour.map((r) => r.id === "c0" ? row("c0", 0) : r), held)).toBe(true);
    expect(anchorGone(hour.filter((r) => r.id !== "c0"), held)).toBe(true);
  });
  it("is found by time when the other phone's copy of it is the one kept", () => {
    expect(anchorGone(hour.map((r) => r.id === "c0" ? row("twin", -4, 61) : r), held)).toBe(false);
  });
  it("is over once nothing has been timed for 2 hours after it", () => {
    expect(alertOver(hour, held, new Date(T + 2 * 3600_000))).toBe(false);
    expect(alertOver(hour, held, new Date(T + 2 * 3600_000 + 1000))).toBe(true);
    expect(alertOver([...hour, row("n", -3600, 60, T + 3600_000)], held, new Date(T + 4 * 3600_000))).toBe(false);
  });
  it("is still over when a new session starts hours later: yesterday's alert isn't brought back by contraction #1", () => {
    const yesterday: LaborAlert = { ...held, at: new Date(T - 9 * 3600_000).toISOString() }, rows = hour.map((r) => row(r.id, Number((new Date(T).getTime() - new Date(r.occurred_at).getTime()) / 1000) + 9 * 3600, 60));
    const start = row("new", 0, undefined, now.getTime() - 30_000);
    expect(alertOver([...rows, start], yesterday, now)).toBe(true);
    // An unbroken run from the alert, even one that goes on for hours, keeps it alive.
    const run = Array.from({ length: 40 }, (_, k) => row(`r${k}`, k * 600, 60, T + 6 * 3600_000));
    expect(alertOver([...hour, ...run], held, new Date(T + 6 * 3600_000 + 600_000))).toBe(false);
  });
});

describe("one cluster of saves", () => {
  it("a run of saves each within a minute of the one before is one contraction, whichever of them is kept (merging can only lower the count)", () => {
    const run = ownContractions([row("a", 0, 30), row("b", 40, 30), row("c", 80, 30), row("d", 120, 30)], "baby");
    expect(oneEach(run).map((r) => r.id)).toEqual(["a"]);
    // But what is in it is counted by what's provably different: a and c (80 s apart, not running into each other) are two short contractions.
    const hour = Array.from({ length: 13 }, (_, k) => row(`c${k}`, k * 300, 60)),
      chained = (k: number) => [row(`x${k}`, k * 300 + 40, 20), row(`m${k}`, k * 300 + 90, 60), row(`y${k}`, k * 300 + 140, 20)];
    expect(met(hour)).not.toBeNull();
    // Three of them hold two short contractions each (x and y are 100 s apart): ten of sixteen.
    expect(met([...hour, ...[2, 5, 8].flatMap(chained)])).toBeNull();
    // With one short each (x alone), it's ten of thirteen.
    expect(met([...hour, ...[2, 5, 8].map((k) => row(`x${k}`, k * 300 + 40, 20))])).not.toBeNull();
  });
});

describe("what to do about an alert (one decider, one set of rows)", () => {
  const hour = every(300, 13), anchor = met(hour)!, held: LaborAlert = { at: anchor.at, anchorId: anchor.anchorId, rule: defaultRule };
  /** Applies a decision to what's held, as the watcher does. */
  const apply = (decision: ReturnType<typeof decideAlert>, was: LaborAlert | undefined): LaborAlert | undefined =>
    !decision ? was : decision.kind === "retract" ? { ...was!, retracted: true } : decision.kind === "move" ? { ...was!, at: decision.met.at, anchorId: decision.met.anchorId } : { at: decision.met.at, anchorId: decision.met.anchorId, rule: defaultRule };
  const decide = (rows: BabyRecord[], was?: LaborAlert, rule: LaborRule | null = defaultRule, at = now) => decideAlert(ownContractions(rows, "baby"), rule, at, was);
  it("raises the first time, and then says nothing on the same rows", () => {
    const first = decide(hour);
    expect(first).toMatchObject({ kind: "raise" });
    expect(decide(hour, apply(first, undefined))).toBeNull();
  });
  it("settles in one pass whichever list it's given: deleting the anchor moves or retracts, then nothing more", () => {
    const without = hour.filter((r) => !["c0", "c1", "c2"].includes(r.id)), gone = decide(without, held);
    // Without it the hour doesn't hold: withdrawn once, and then nothing, on any number of looks.
    expect(gone).toEqual({ kind: "retract" });
    const tomb = apply(gone, held);
    for (let n = 0; n < 5; n++) expect(decide(without, tomb)).toBeNull();
    // Delete the anchor of an alert made at the second-newest contraction while the newest keeps the rule: it moves, quietly, then nothing.
    const all = every(300, 14), second: LaborAlert = { at: all[1].occurred_at, anchorId: "c1", rule: defaultRule }, rest = all.filter((r) => r.id !== "c1"), moved = decide(rest, second);
    expect(moved).toMatchObject({ kind: "move", met: { anchorId: "c0" } });
    const after = apply(moved, second);
    expect(after).toMatchObject({ anchorId: "c0", rule: defaultRule });
    for (let n = 0; n < 5; n++) expect(decide(rest, after)).toBeNull();
  });
  it("keeps a dismissal when the anchor is deleted while the rule still holds, and doesn't raise", () => {
    const all = every(300, 14), dismissed: LaborAlert = { at: all[1].occurred_at, anchorId: "c1", rule: defaultRule, dismissed: true }, decision = decide(all.filter((r) => r.id !== "c1"), dismissed);
    expect(decision).toMatchObject({ kind: "move" });
    expect(apply(decision, dismissed)).toMatchObject({ dismissed: true, anchorId: "c0" });
  });
  it("raises again after a withdrawal when a new match comes (undo Stop, then Stop again)", () => {
    const reopened = hour.map((r) => r.id === "c0" ? row("c0", 0) : r).filter((r) => !["c1", "c2", "c3"].includes(r.id)), gone = decide(reopened, held);
    expect(gone).toEqual({ kind: "retract" });
    const tomb = apply(gone, held)!, again = decide([row("c0b", -20, 60), ...hour.filter((r) => r.id !== "c0")], tomb, defaultRule, new Date(T + 5 * 60_000));
    expect(again).toMatchObject({ kind: "raise" });
  });
  it("stays quiet through a 3 hour unbroken session, dismissed or not", () => {
    const long = Array.from({ length: 37 }, (_, k) => row(`l${k}`, k * 300, 60, T + 3 * 3600_000)), dismissed: LaborAlert = { ...held, dismissed: true };
    // Judged at each hour of an unbroken labor.
    for (const hours of [1, 2, 3]) {
      const at = new Date(T + hours * 3600_000 + 600_000), rows = [...hour, ...long.filter((r) => new Date(r.occurred_at).getTime() <= at.getTime())];
      expect(decide(rows, dismissed, defaultRule, at)).toBeNull();
      expect(decide(rows, held, defaultRule, at)).toBeNull();
    }
  });
  it("raises a new session only after a break of over 2 hours", () => {
    const next = every(300, 13, 60, T + 4 * 3600_000).map((r) => ({ ...r, id: `n${r.id}` }));
    expect(decide([...hour, ...next], held, defaultRule, new Date(T + 4 * 3600_000 + 600_000))).toMatchObject({ kind: "raise" });
  });
  it("raises a different rule met in the same session, even after a dismissal, and not when no rule applies", () => {
    const three = { apart_min: 3, long_min: 1, hours: 1 }, close = every(180, 21);
    expect(decide(close, { ...held, dismissed: true }, three)).toMatchObject({ kind: "raise" });
    expect(decide(hour, held, null)).toBeNull();
    // No rule applies now, but its own rule still held a contraction before: it follows that one.
    expect(decide(hour.filter((r) => r.id !== "c0"), held, null)).toMatchObject({ kind: "move", met: { anchorId: "c1" } });
    expect(decide(hour.filter((r) => !["c0", "c1", "c2"].includes(r.id)), held, null)).toEqual({ kind: "retract" });
  });
});

describe("a missed tap is absorbed by the 10% tolerance alone", () => {
  const without = (rows: BabyRecord[], ...ids: string[]) => rows.filter((r) => !ids.includes(r.id));
  it.each([[276, 14], [300, 13]])("5-1-1 passes at %i seconds apart (%i contractions) with one tap missed", (gap, count) => {
    expect(met(without(every(gap, count), "c5"))).not.toBeNull();
  });
  it("4-1-1 and 3-1-1 pass at their nominal pace with one tap missed", () => {
    expect(met(without(every(240, 16), "c5"), { apart_min: 4, long_min: 1, hours: 1 })).not.toBeNull();
    expect(met(without(every(180, 21), "c8"), { apart_min: 3, long_min: 1, hours: 1 })).not.toBeNull();
  });
  it("a slower hour with a missed tap alerts later, not earlier: it doesn't pass at 5:10 or slower, and two in a row never do", () => {
    expect(met(without(every(310, 12), "c5"))).toBeNull();
    expect(met(without(every(340, 11), "c5"))).toBeNull();
    expect(met(without(every(330, 13), "c5", "c6"))).toBeNull();
    // Steady 5:00 spacing against a 3-1-1 never matches.
    expect(met(every(300, 13), { apart_min: 3, long_min: 1, hours: 1 })).toBeNull();
  });
});

describe("following an alert whose contraction was deleted (#979 round 3)", () => {
  const all = every(300, 13), anchor0 = met(all)!, held: LaborAlert = { at: anchor0.at, anchorId: "c0", rule: defaultRule };
  const decide = (rows: BabyRecord[], was: LaborAlert | undefined, at = now) => decideAlert(ownContractions(rows, "baby"), defaultRule, at, was);
  it("moves to the newest earlier contraction where its rule still held when labor has slowed since", () => {
    const slow = [row("s1", -1500, 60), row("s2", -3000, 60)], rows = all.filter((r) => r.id !== "c1").concat(slow), anchorIsC1: LaborAlert = { ...held, at: all[1].occurred_at, anchorId: "c1" };
    // The newest two (25 and 50 minutes on) are too far apart to match, and c1 is gone; c0 still ends an hour of 5-1-1.
    expect(decide(rows, anchorIsC1, new Date(T + 3100_000))).toMatchObject({ kind: "move", met: { anchorId: "c0" } });
  });
  it("retracts only when no contraction near it holds the rule", () => {
    expect(decide(all.filter((r) => !["c0", "c1", "c2", "c3"].includes(r.id)), held)).toEqual({ kind: "retract" });
  });
  it("raises a real new session within 2 hours of an old alert whose session was deleted on the other phone", () => {
    const old: LaborAlert = { ...held, at: new Date(T - 90 * 60_000).toISOString(), anchorId: "old", dismissed: true };
    expect(decide(all, old)).toMatchObject({ kind: "raise", met: { anchorId: "c0" } });
    // But the deleted contraction right beside this run, inside it, is followed quietly.
    const inside: LaborAlert = { ...held, at: new Date(T - 120_000).toISOString(), anchorId: "gone", dismissed: true };
    expect(decide(all.filter((r) => r.id !== "c0"), inside, new Date(T + 6 * 60_000))).toMatchObject({ kind: "move" });
  });
  it("doesn't call an alert's contraction gone when the cache may only have been cut short: older than every one of 500", () => {
    const longLabor = Array.from({ length: 500 }, (_, k) => row(`l${k}`, k * 60, 60)), older: LaborAlert = { ...held, at: new Date(T - 600 * 60_000).toISOString(), anchorId: "gone" };
    expect(anchorGone(ownContractions(longLabor, "baby"), older)).toBe(false);
    // The same alert with a short list is simply gone.
    expect(anchorGone(ownContractions(longLabor.slice(0, 40), "baby"), older)).toBe(true);
  });
});

describe("the alert may be late, never early (#979 round 5)", () => {
  /** Contractions whose starts are `gaps` seconds apart, newest first from the anchor. */
  const fromGaps = (gaps: number[]) => { let before = 0; return [row("g0", 0, 60), ...gaps.map((gap, k) => row(`g${k + 1}`, (before += gap), 60))]; };
  const many = (gap: number, count: number) => Array.from({ length: count }, () => gap);
  const twice = (a: number, b: number, count: number) => Array.from({ length: count }, (_, k) => (k % 2 ? b : a));
  const rule = (apart_min: number, hours = 1): LaborRule => ({ apart_min, long_min: 1, hours });
  it.each([
    ["5:00 and 7:31 alternating (true average 6:07)", twice(300, 451, 9), rule(5)],
    ["4:40 and 7:01 alternating (true average 5:36)", twice(280, 421, 10), rule(5)],
    ["2:50 and 10:10 coupled (true average 6:05)", twice(170, 610, 9), rule(5)],
    ["21 minutes of 4-minute contractions inside a slow hour", [240, 240, 240, 240, 240, 700, 700, 700], rule(5)],
    ["a fading labor, each gap 30 seconds longer", [250, 280, 310, 340, 370, 400, 430, 460, 490], rule(5)],
    ["every gap longer than 5:30 (8 × 5:45 and 8:40)", [...many(345, 8), 520], rule(5)],
    ["5 × 4:00 then 4 × 8:45 (true average 6:07)", [...many(240, 5), ...many(525, 4)], rule(5)],
    ["6 × 5:30, 3 × 5:53 and 9:21 (true average 6:00)", [...many(330, 6), ...many(353, 3), 561], rule(5)],
    ["a 4-1-1 hour that's half stalled (10 × 4:00, then 2 × 8:00)", [...many(240, 10), 480, 480], rule(4)],
    ["a 3-1-1 hour that's half stalled (12 × 2:30, then 5 × 5:30)", [...many(150, 12), ...many(330, 5)], rule(3)],
    ["a 5-1-2 hour of 9 × 3:40, 5:30, 7 × 8:15 and 2 × 9:21 (true average 6:03)", [...many(220, 9), 330, ...many(495, 7), ...many(561, 2)], rule(5, 2)],
    ["a 5-1-2 with 18 × 5:12 and 2 × 13:00 at the newest end", [780, 780, ...many(312, 18)], rule(5, 2)],
    ["a 2-hour rule with a fast first hour (every 2:30) and a slow newest hour (every 7:30)", [...many(450, 8), ...many(150, 24)], rule(5, 2)],
    ["a 2-hour rule with a first hour of 4:00 and a newest hour of 6:30", [...many(390, 9), ...many(240, 15)], rule(5, 2)],
  ])("is not met by %s", (_name, gaps, theRule) => {
    expect(met(fromGaps(gaps), theRule)).toBeNull();
  });
  it("is met by the same 2-hour shapes when the newest hour holds on its own", () => {
    expect(met(fromGaps([...many(300, 12), ...many(300, 12)]), rule(5, 2))).not.toBeNull();
    // A slow older hour with a fast newest one is fine: the whole two hours still average 5:30 or under.
    expect(met(fromGaps([...many(200, 18), ...many(400, 9)]), rule(5, 2))).not.toBeNull();
  });
});

describe("one contraction saved by both phones, the second starting late (#979 round 5)", () => {
  /** A real hour with each contraction lasting 90 seconds, and the partner phone's copy starting `late` seconds after. */
  const real = (gap: number, count: number) => Array.from({ length: count }, (_, k) => row(`c${k}`, k * gap, 90)),
    partner = (gap: number, count: number, late: number) => Array.from({ length: count }, (_, k) => row(`p${k}`, k * gap - late, 90));
  it("6:04 spacing with every partner row starting 65 seconds late is still 6:04, not 3:02", () => {
    const rows = [...real(364, 10), ...partner(364, 10, 65)];
    expect(met(real(364, 10))).toBeNull();
    expect(met(rows)).toBeNull();
    expect(oneEach(ownContractions(rows, "baby"))).toHaveLength(10);
  });
  it("8:00 spacing with partner rows 65 seconds late is not 4:00 either", () => {
    const rows = [...real(480, 8), ...partner(480, 8, 65)];
    expect(met(rows)).toBeNull();
    expect(oneEach(ownContractions(rows, "baby"))).toHaveLength(8);
  });
  it("two that don't overlap stay two, however close: a contraction ends before the next begins", () => {
    expect(oneEach(ownContractions([row("a", 0, 60), row("b", 70, 60)], "baby"))).toHaveLength(2);
  });
});

describe("one contraction, however many rows (#979 round 6)", () => {
  const by = (r: BabyRecord, who: string): BabyRecord => ({ ...r, created_by: who });
  const later = new Date(T + 40 * 60_000);
  it("a longer row that replaces the one kept carries the overlap with it: CodeRabbit's A, B and C are one contraction", () => {
    // A 12:00–12:01; B 11:59:30–12:01 (replaces A); C 11:58:20–11:59:40 overlaps B, not A; then eleven minutes of 5-minute contractions with two 10-minute gaps. A and C may be two contractions, but merging only lowers the count, so the hour is late, never early.
    const base = [300, 600, 900, 1200, 1500, 2100, 2400, 2700, 3000, 3600].map((before, k) => row(`r${k}`, before, 60)),
      rows = [row("A", 0, 60), row("B", 30, 90), row("C", 100, 80), ...base];
    expect(oneEach(ownContractions(rows, "baby")).map((r) => r.id)).toEqual(["B", ...base.map((r) => r.id)]);
    expect(met(rows)).toBeNull();
  });
  describe("a row that ran long never swallows real contractions", () => {
    /** An 11-contraction hour at exactly 5:30, which matches, with row c3 (and c4) stopped late. */
    const hour = (long: Record<string, number>) => every(330, 11).map((r) => long[r.id] ? row(r.id, Number((T - new Date(r.occurred_at).getTime()) / 1000), long[r.id]) : r);
    it.each([["left running and stopped 6 minutes late", { c3: 360 }], ["stopped 25 minutes late", { c3: 1500 }], ["an end hours in the future", { c3: 3 * 3600 }]])("%s", (_name, long) => {
      expect(met(every(330, 11))).not.toBeNull();
      expect(met(hour(long))).not.toBeNull();
      expect(oneEach(ownContractions(hour(long), "baby"))).toHaveLength(11);
    });
    it("two rows stopped at the same late moment stay two", () => {
      const stopped = every(330, 11).map((r) => r.id === "c3" || r.id === "c4" ? row(r.id, Number((T - new Date(r.occurred_at).getTime()) / 1000), r.id === "c3" ? 540 : 540 + 330) : r);
      expect(met(stopped)).not.toBeNull();
    });
  });
  it("a 2-1-1 run whose Stop is a few seconds late isn't merged pair by pair", () => {
    // A minute and 5 seconds each, every 2 minutes: the lag never reaches the next one.
    const rule = { apart_min: 2, long_min: 1, hours: 1 }, run = Array.from({ length: 31 }, (_, k) => row(`c${k}`, k * 120, 65));
    expect(met(run, rule)).not.toBeNull();
    expect(oneEach(ownContractions(run, "baby"))).toHaveLength(31);
  });
});

describe("each person's own timing (#979 final)", () => {
  const by = (r: BabyRecord, who: string): BabyRecord => ({ ...r, created_by: who });
  const hourOf = (who: string, gap: number, count: number, offset = 0, seconds = 60, ended = true) =>
    Array.from({ length: count }, (_, k) => { const r = by(row(`${who}${k}`, k * gap - offset, seconds), who); return ended ? r : { ...r, data: {} }; });
  const later = new Date(T + 40 * 60_000);
  const kami = (rows: BabyRecord[], rule: LaborRule = defaultRule, at = now) => met(rows, rule, at, "kami");
  it("one person timing an on-pace hour fires, whoever's phone this is", () => {
    expect(kami(hourOf("leon", 300, 13))).not.toBeNull();
    expect(kami(hourOf("kami", 300, 13))).not.toBeNull();
  });
  describe("two people timing the same contractions never fire earlier than one alone", () => {
    it.each([
      ["with ends, 65 s apart, overlapping (90 s long)", 90, true, 65],
      ["with ends, 65 s apart, not overlapping (60 s long)", 60, true, 65],
      ["her row with no end, the partner's started 65 s late", 60, false, 65],
      ["with ends, 100 s apart", 60, true, 100],
      ["with ends, 20 s apart", 60, true, 20],
    ])("6:04 spacing, %s", (_name, seconds, ended, offset) => {
      const both = [...hourOf("kami", 364, 10, 0, seconds, ended), ...hourOf("leon", 364, 10, -offset, 60)];
      expect(kami(hourOf("kami", 364, 10, 0, seconds, ended))).toBeNull();
      expect(kami(both, defaultRule, later)).toBeNull();
    });
    it("8:00 spacing, with each person's rows 65 seconds apart", () => {
      expect(kami([...hourOf("kami", 480, 8), ...hourOf("leon", 480, 8, -65)])).toBeNull();
    });
    it("two phones on a good hour fire exactly when one of them would", () => {
      expect(kami([...hourOf("kami", 300, 13), ...hourOf("leon", 300, 13, -65)])).not.toBeNull();
    });
  });
  it("two people taking turns, each half-on-pace, don't fire: the alert waits until one of them has an hour of their own", () => {
    const rows = Array.from({ length: 13 }, (_, k) => by(row(`t${k}`, k * 300, 60), k % 2 ? "leon" : "kami"));
    expect(kami(rows)).toBeNull();
    // One of them timing the hour through does.
    expect(kami(Array.from({ length: 13 }, (_, k) => by(row(`t${k}`, k * 300, 60), "kami")))).not.toBeNull();
  });
  it("a row still queued on this phone (no author) is its person's, so queued and synced rows of one person are one person's timing", () => {
    const mixed = Array.from({ length: 13 }, (_, k) => k % 2 ? by(row(`m${k}`, k * 300, 60), "kami") : row(`m${k}`, k * 300, 60));
    expect(met(mixed, defaultRule, now, "kami")).not.toBeNull();
    // On another person's phone the unsigned half is theirs, and neither half is an hour.
    expect(met(mixed, defaultRule, now, "leon")).toBeNull();
  });
  it("no author at all, two phones on one account: rows are one person's, merged by start and overlap only", () => {
    const hour = (offset: number, seconds: number) => Array.from({ length: 10 }, (_, k) => row(`x${offset}-${k}`, k * 364 - offset, seconds));
    // Overlapping (90 s long, 65 s apart) or within a minute: counted once, so 6:04 stays 6:04.
    expect(met([...hour(0, 90), ...hour(-65, 90)], defaultRule, now, "kami")).toBeNull();
    expect(met([...hour(0, 60), ...hour(-40, 60)], defaultRule, now, "kami")).toBeNull();
  });
  it("any overlap at all merges rows of one person: 1 to 9 seconds too", () => {
    expect(oneEach(ownContractions([row("a", 0, 60), row("b", 61, 66)], "baby"))).toHaveLength(1);
    expect(oneEach(ownContractions([row("a", 0, 30), row("b", 100, 105)], "baby"))).toHaveLength(1);
    expect(oneEach(ownContractions([row("a", 0, 30), row("b", 100, 99)], "baby"))).toHaveLength(2);
  });
  it("a merge keeps the better save whole, unchanged, and notes the earliest start and the shortest length on the side", () => {
    const rows = ownContractions([row("A", 0, 60), row("B", 30, 90)], "baby"), kept = oneEach(rows), [cluster] = clusterRows(rows);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toBe(rows[1]);
    expect(kept[0].occurred_at).toBe(new Date(T - 30_000).toISOString());
    expect(kept[0].data.end_at).toBe(new Date(T + 60_000).toISOString());
    expect(cluster).toMatchObject({ earliest: T - 30_000, latest: T });
    expect(cluster.saves.map((save) => (save.end! - save.start) / 1000)).toEqual([60, 90]);
  });
  describe("which alert is which when the person matching changes", () => {
    const hour = (who: string, offset = 0) => hourOf(who, 300, 13, offset), asKami = (rows: BabyRecord[], held?: LaborAlert) => decideAlert(ownContractions(rows, "baby"), defaultRule, now, held, "kami");
    it("is the same session: Kami matched, then Leon's own timing of the same labor matches too, and nothing raises again", () => {
      const first = asKami(hour("kami")), held: LaborAlert = { at: (first as any).met.at, anchorId: (first as any).met.anchorId, rule: defaultRule, notice: (first as any).met.at };
      expect(first).toMatchObject({ kind: "raise" });
      expect(asKami([...hour("kami"), ...hour("leon", -65)], held)).toBeNull();
      // And the other way: Leon's match first, then Kami's.
      const second = asKami(hour("leon")), heldByLeon: LaborAlert = { at: (second as any).met.at, anchorId: (second as any).met.anchorId, rule: defaultRule, notice: (second as any).met.at };
      expect(asKami([...hour("leon"), ...hour("kami", -65)], heldByLeon)).toBeNull();
    });
  });
});

describe("the last round (#979)", () => {
  const by = (r: BabyRecord, who: string | null): BabyRecord => ({ ...r, created_by: who });
  const five = defaultRule;
  describe("a cluster's earliest save sets where the hour began", () => {
    it("2-1-1: a same-person second row 59 seconds into the oldest contraction can't shorten the hour", () => {
      const rule = { apart_min: 2, long_min: 1, hours: 1 }, run = Array.from({ length: 27 }, (_, k) => row(`c${k}`, k * 130, 60));
      // The oldest began 3569 s before the anchor (true average 132.2 s, over 132); a second row starts 59 s into it, at 3510 (placed average 130).
      const oldest = row("old", 3569, 60), second = row("c27", 3510, 60);
      expect(met([...run, oldest], rule)).toBeNull();
      expect(met([...run, oldest, second], rule)).toBeNull();
      expect(oneEach(ownContractions([oldest, second], "baby"))).toHaveLength(1);
    });
    it("5-1-1: an oldest row 175 s long, re-tapped 170 s in, can't shorten it either", () => {
      const run = Array.from({ length: 10 }, (_, k) => row(`c${k}`, k * 344, 60)), oldest = row("old", 3440, 175), retap = row("retap", 3270, 60);
      expect(met([...run, oldest])).toBeNull();
      expect(met([...run, oldest, retap])).toBeNull();
      expect(oneEach(ownContractions([oldest, retap], "baby"))).toHaveLength(1);
    });
    it("still fires when the hour really is on pace with the same re-taps", () => {
      const run = Array.from({ length: 11 }, (_, k) => row(`c${k}`, k * 300, 60)), oldest = row("old", 3440, 175), retap = row("retap", 3270, 60);
      expect(met([...run, oldest, retap])).not.toBeNull();
    });
  });

  describe("a hand-over between people is one session", () => {
    const hour = (who: string, at: number) => Array.from({ length: 13 }, (_, k) => by(row(`${who}${k}`, k * 300, 60, at), who));
    const hours = (n: number) => n * 3600_000, asKami = (rows: BabyRecord[], held?: LaborAlert, at = now) => decideAlert(ownContractions(rows, "baby"), five, at, held, "kami");
    const leonsAlert: LaborAlert = { at: new Date(T).toISOString(), anchorId: "leon0", rule: five, notice: new Date(T).toISOString(), author: "leon" };
    it("Kami takes over from Leon more than 2 hours later with no gap in the combined rows: no re-raise, and a dismissal stays", () => {
      const rows = [...hour("leon", T), by(row("leon-late", 0, 60, T + hours(1.5)), "leon"), ...hour("kami", T + hours(3.5))], at = new Date(T + hours(3.5) + 600_000);
      expect(asKami(rows, leonsAlert, at)).toBeNull();
      expect(asKami(rows, { ...leonsAlert, dismissed: true }, at)).toBeNull();
      // On their own, Kami's rows start more than 2 hours after the alert; combined, they follow on.
      expect(decideAlert(ownContractions(hour("kami", T + hours(3.5)), "baby"), five, at, leonsAlert, "kami")).toMatchObject({ kind: "raise" });
    });
    it("Kami takes over 2.5 minutes after Leon, then Leon deletes his anchor: the alert moves, it isn't a new session", () => {
      const kami = Array.from({ length: 13 }, (_, k) => by(row(`kami${k}`, (12 - k) * 300 - 150, 60, T + 3600_000 + 150_000 - 150_000 + 0), "kami")).map((r) => r),
        rows = [...hour("leon", T).filter((r) => r.id !== "leon0"), ...Array.from({ length: 13 }, (_, k) => by(row(`kami${k}`, k * 300, 60, T + 150_000 + 3600_000), "kami"))],
        at = new Date(T + 150_000 + 3600_000 + 600_000);
      expect(kami).toHaveLength(13);
      expect(asKami(rows, leonsAlert, at)).toMatchObject({ kind: "move", met: { anchorId: "kami0", author: "kami" } });
    });
    it("a real gap of 3 hours between them still raises", () => {
      const rows = [...hour("leon", T), ...hour("kami", T + hours(4))], at = new Date(T + hours(4) + 600_000);
      expect(asKami(rows, leonsAlert, at)).toMatchObject({ kind: "raise" });
    });
  });

  it("a former member's rows are nobody's current person's: 6:04 spacing with Kami's rows and a former member's 65 seconds later doesn't fire", () => {
    const kami = Array.from({ length: 10 }, (_, k) => by(row(`k${k}`, k * 364, 60), "kami")), former = Array.from({ length: 10 }, (_, k) => by(row(`f${k}`, k * 364 - 65, 60), null));
    expect(met([...kami, ...former], five, now, "kami")).toBeNull();
    // Their own on-pace timing is still theirs, and counts for what it is.
    expect(met(Array.from({ length: 13 }, (_, k) => by(row(`f${k}`, k * 300, 60), null)), five, now, "kami")).not.toBeNull();
  });

  describe("an alert's contraction is the same only for the same person's other save", () => {
    const rows = [by(row("other", -20, 60), "leon")], held: LaborAlert = { at: new Date(T).toISOString(), anchorId: "k0", rule: five, author: "kami" };
    it("another person's row within a minute doesn't keep a withdrawn alert up", () => {
      expect(anchorGone(ownContractions(rows, "baby"), held, "kami")).toBe(true);
    });
    it("her own other save does, the row with its own id always does, and an alert from before authors were recorded accepts any", () => {
      expect(anchorGone(ownContractions([by(row("twin", -20, 60), "kami")], "baby"), held, "kami")).toBe(false);
      expect(anchorGone(ownContractions([by(row("k0", 500, 60), "leon")], "baby"), held, "kami")).toBe(false);
      expect(anchorGone(ownContractions(rows, "baby"), { ...held, author: undefined }, "kami")).toBe(false);
      // A row still queued here is hers when this phone is hers.
      expect(anchorGone(ownContractions([row("queued", -20, 60)], "baby"), held, "kami")).toBe(false);
    });
  });
});

describe("merging inside one person's saves, measured late and never early (#979 final)", () => {
  const rule2 = { apart_min: 2, long_min: 1, hours: 1 }, rule22 = { apart_min: 2, long_min: 1, hours: 2 };
  it("the pair of saves is the better one whole: a short newer save and a longer older one don't combine into a pass neither would", () => {
    // 5-1-1: twelve singles from now back 3200 s (3 at 40 s, 9 at 65 s), and the oldest contraction saved twice: a1 (30 s, 3590 before) and a2 (70 s, 3640 before: older than the hour).
    const singles = Array.from({ length: 12 }, (_, k) => row(`s${k}`, Math.round(k * 3200 / 11), k < 3 ? 40 : 65)), a1 = row("a1", 3590, 30), a2 = row("a2", 3640, 70);
    expect(met([...singles, a1])).toBeNull();   // a1 is short
    expect(met([...singles, a2])).toBeNull();   // a2 began before the hour: the singles alone don't cover it
    expect(met([...singles, a1, a2])).toBeNull(); // joined, a1's place with a2's length would pass; the better save whole doesn't
    // The same hour with a single, long save at a1's place does fire.
    expect(met([...singles, row("only", 3590, 70)])).not.toBeNull();
  });
  it("tracks no state on the caller's rows: the same rows with and without a deleted duplicate give what fresh clones give", () => {
    // A valid 2-1-1 run, 130 s apart, and a duplicate save 59 s before its oldest that would stretch the hour past what's allowed.
    const run = Array.from({ length: 28 }, (_, k) => row(`c${k}`, k * 130, 60)), dup = row("dup", 27 * 130 + 59, 60), clone = (rows: BabyRecord[]) => rows.map((r) => ({ ...r, data: { ...r.data } }));
    expect(met([...run, dup], rule2)).toBeNull();
    // Now the duplicate is deleted: the surviving objects are the very same ones.
    expect(met(run, rule2)).not.toBeNull();
    expect(met(clone(run), rule2)).not.toBeNull();
  });
  it("a gap is measured from the older cluster's earliest start: a re-tapped contraction can't hide a hole", () => {
    // Dense every 150 s to 1800, then a gap of 800 to N (kept: longer, ended 100 s) whose earlier save R began 55 s before it (855 s from the one before), then 2900, 3200, 3500.
    const dense = Array.from({ length: 13 }, (_, k) => row(`d${k}`, k * 150, 60)), tail = [2900, 3200, 3500].map((before, k) => row(`t${k}`, before, 60)),
      n = row("n", 2600, 100), r = row("r", 2655, 60);
    expect(met([...dense, n, ...tail])).not.toBeNull();
    expect(met([...dense, n, r, ...tail])).toBeNull();
  });
  it("the span is checked against the anchor's earliest start, so a re-tapped anchor can't shorten it (2-1-1)", () => {
    const run = Array.from({ length: 30 }, (_, k) => row(`c${k}`, k * 120, k === 0 ? 100 : 60)), early = row("early", 60, 60);
    expect(met(run, rule2)).not.toBeNull();
    expect(met([...run, early], rule2)).toBeNull();
  });
  it("and the same on a 2-hour rule (2-1-2)", () => {
    const run = Array.from({ length: 60 }, (_, k) => row(`c${k}`, k * 120, k === 0 ? 100 : 60)), early = row("early", 60, 60);
    expect(met(run, rule22)).not.toBeNull();
    expect(met([...run, early], rule22)).toBeNull();
  });
  it("a cluster is as long as its shortest ended save: a repeated Start chaining two real contractions on a 2-1-1 can't hide the short one", () => {
    // Real contractions Y (40 s, at 0) and X (70 s, 120 before); a longer repeated Start X2 (90 s, 55 before) is within a minute of Y and overlaps X: all three are one cluster, kept as X2.
    const y = row("Y", 0, 40), x2 = row("X2", 55, 90), x = row("X", 120, 70), clusters = clusterRows(ownContractions([y, x2, x], "baby"));
    expect(clusters).toHaveLength(1);
    expect(clusters[0]).toMatchObject({ earliest: T - 120_000, latest: T });
    expect(clusters[0].row).toBe(x2);
    // On a 2-1-1 hour where every pair of real contractions is chained like this, the short ones count as short: it doesn't fire.
    const triples = Array.from({ length: 15 }, (_, k) => [row(`y${k}`, k * 240, 40), row(`r${k}`, k * 240 + 55, 90), row(`x${k}`, k * 240 + 120, 70)]).flat();
    expect(met(triples, rule2)).toBeNull();
  });
});

describe("a duplicate save can't move any check toward a match (#979 round 7)", () => {
  const rule321 = { apart_min: 3, long_min: 2, hours: 1 }, rule431 = { apart_min: 4, long_min: 3, hours: 1 };
  const fives = (count: number, seconds = 60, list: Record<number, number> = {}) => Array.from({ length: count }, (_, k) => row(`c${k}`, k * 300, list[k] ?? seconds));
  it("a stale reference can't split a cluster: re-taps around c5 stay one contraction, and clustering twice is the same as once", () => {
    // 5-1-1, eleven contractions every 350 s (3500 s: 5:50 apart, not met), with c5 (1750) re-tapped 40 s after it (20 s long) and 40 s before it (35 s long).
    const run = Array.from({ length: 11 }, (_, k) => row(`c${k}`, k * 350, 65)), retaps = [row("early", 1710, 20), row("late", 1790, 35)], rows = [...run, ...retaps];
    expect(met(run)).toBeNull();
    expect(met(rows)).toBeNull();
    const once = oneEach(ownContractions(rows, "baby"));
    expect(once).toHaveLength(11);
    expect(oneEach(once).map((r) => r.id)).toEqual(once.map((r) => r.id));
  });
  it("two distinct short contractions aren't chained into one by a repeated Start: 3-2-1, 15 of 21 long is not 15 of 20", () => {
    // Every 175 s from the anchor to 3500 (21 of them): fifteen of 125 s and six of 109 s (under the 110 s bar); the shorts at 700 (Y) and 865 (X) are 165 s apart.
    const starts = Array.from({ length: 21 }, (_, k) => k === 5 ? 865 : k * 175), shorts = new Set([4, 5, 9, 12, 15, 18]),
      run = starts.map((before, k) => row(`c${k}`, before, shorts.has(k) ? 109 : 125));
    expect(met(run, rule321)).toBeNull();
    // A 120 s repeated Start 60 s before Y: it is Y's (within a minute), and X ended before Y began.
    const rows = [...run, row("again", 760, 120)];
    expect(met(rows, rule321)).toBeNull();
    // The same hour with X and Y long, with the repeated Start too, is 17 of 21 long and fires.
    expect(met([...run.filter((r) => !["c4", "c5"].includes(r.id)), row("a", 700, 125), row("b", 865, 125), row("again", 760, 120)], rule321)).not.toBeNull();
  });
  it("and 4-3-1: 12 of 17 long is not 12 of 16", () => {
    // Every 210 s (17 of them): twelve of 180 s and five of 169 s (under the 170 s bar); the shorts at 840 (Y) and 1015 (X) are 175 s apart.
    const starts = Array.from({ length: 17 }, (_, k) => k === 5 ? 1015 : k * 210), shorts = new Set([4, 5, 8, 11, 14]),
      run = starts.map((before, k) => row(`c${k}`, before, shorts.has(k) ? 169 : 180));
    expect(met(run, rule431)).toBeNull();
    expect(met([...run, row("again", 900, 175)], rule431)).toBeNull();
  });
  it("a duplicate anchor can't admit an older row into the hour: a longer copy 60 s before the anchor doesn't move the window back", () => {
    // 5-1-1: one-minute contractions at 0, 300, ... 3000, then 3200 and 3660: the last is outside the hour and the rest don't span it.
    const base = [...Array.from({ length: 11 }, (_, k) => k * 300), 3200, 3660].map((before, k) => row(`c${k}`, before, 60));
    expect(met(base)).toBeNull();
    expect(met([...base, row("dup", 60, 100)])).toBeNull();
    // A complete, on-pace hour still fires with the same copy.
    const hour = Array.from({ length: 13 }, (_, k) => row(`c${k}`, k * 300, 60));
    expect(met(hour)).not.toBeNull();
    expect(met([...hour, row("dup", 60, 100)])).not.toBeNull();
  });
  it("a duplicate saved after the anchor can't move the window forward past the oldest short contraction", () => {
    // 5-1-1, 13 contractions every 300 s, the four oldest 40 s long: 9 of 13 meet 50 s, so it doesn't fire. A longer copy of the anchor 30 s after it moves where the hour opens past the oldest.
    const hour = fives(13, 60, { 9: 40, 10: 40, 11: 40, 12: 40 });
    expect(met(hour)).toBeNull();
    expect(met([...hour, row("dup", -30, 90)])).toBeNull();
  });
  it("a longer copy of the newer contraction can't hide a hole: 850 s between starts stays 850", () => {
    // 5-1-1: dense to 1800, then 850 s to 2650 (over the 825 s a hole can be), then dense to 3600; a longer copy of the 1800 contraction began 40 s earlier.
    const starts = [0, 225, 450, 675, 900, 1125, 1350, 1575, 1800, 2650, 2850, 3050, 3250, 3450, 3600], run = starts.map((before, k) => row(`c${k}`, before, 60));
    expect(met(run)).toBeNull();
    expect(met([...run, row("long", 1840, 100)])).toBeNull();
  });
  it("a copy that moves the oldest short contraction outside the hour keeps its short length in the evidence", () => {
    // Thirteen every 300 s, the four oldest 40 s (9 of 13 is not 3 in 4): a longer copy of the oldest began 40 s before it, outside the hour, so only 12 are in it.
    const hour = fives(13, 60, { 9: 40, 10: 40, 11: 40, 12: 40 });
    expect(met(hour)).toBeNull();
    expect(met([...hour, row("copy", 3640, 80)])).toBeNull();
  });
  it("CodeRabbit's 5-1-1 trigger: a short 49 s save a minute and a half before a short 40 s contraction doesn't merge in through a longer repeated Start", () => {
    // Starts 0, 300, 600, ... 3600 (the ones at 300, 600 and 900 are 40 s, the other ten 60 s); a 49 s start at 995, and a repeated Start at 947 (50 s).
    const base = Array.from({ length: 13 }, (_, k) => row(`c${k}`, k * 300, k >= 1 && k <= 3 ? 40 : 60));
    expect(met(base)).not.toBeNull();   // ten of thirteen
    expect(met([...base, row("s", 995, 49)])).toBeNull();   // the 49 s one is a fourteenth contraction: ten of fourteen
    expect(met([...base, row("s", 995, 49), row("again", 947, 50)])).toBeNull();   // the repeated Start chains it onto the 900 one; both are still counted
  });
  it("a short duplicate counts: four interior contractions of an hour that matches each re-tapped short leave 9 of 13", () => {
    const hour = fives(13);
    expect(met(hour)).not.toBeNull();
    const retaps = [2, 4, 6, 8].map((k) => row(`retap${k}`, k * 300 - 10, 20));
    expect(met([...hour, ...retaps])).toBeNull();
    // Starts alone qualify; only the lengths fail.
    expect(oneEach(ownContractions([...hour, ...retaps], "baby"))).toHaveLength(13);
  });
  it("a cluster whose save was left running isn't surely ended: an unended copy on seven of thirteen fails the half-ended check", () => {
    // (Older than the half hour a Start is still being timed.)
    const old = T - 40 * 60_000, hour = Array.from({ length: 13 }, (_, k) => row(`c${k}`, k * 300, 60, old));
    expect(met(hour)).not.toBeNull();
    const open = [1, 2, 3, 4, 5, 6, 7].map((k) => row(`open${k}`, k * 300 + 15, undefined, old));
    expect(met([...hour, ...open])).toBeNull();
  });
});

describe("a save left running, the 2 hour cutoff, and a short save outside the hour (#979 round 8)", () => {
  const after = (seconds: number) => new Date(T + seconds * 1000);
  const sixty = (every: number) => Array.from({ length: 12 }, (_, k) => row(`c${k}`, k * every, 60));
  it("a newest contraction with a copy that was never stopped needs the hour to hold one contraction earlier too (CodeRabbit 805, 785)", () => {
    // Twelve 60 s contractions 310 s apart, judged 40 minutes after the newest (no longer being timed): met. The newest also has a copy that was never stopped.
    const hour = sixty(310);
    expect(met(hour, defaultRule, after(2400))).not.toBeNull();
    expect(met([...hour, row("never-stopped", 0)], defaultRule, after(2400))).toBeNull();
    // If that copy is the real contraction, the newest stopped one is the one before it, and eleven in 3100 s is no hour.
    expect(met([row("never-stopped", 0), ...hour.slice(1)], defaultRule, after(2400))).toBeNull();
    // At 300 s apart as well.
    expect(met(sixty(300), defaultRule, after(2400))).not.toBeNull();
    expect(met([...sixty(300), row("never-stopped", 0)], defaultRule, after(2400))).toBeNull();
  });
  it("and the earlier anchor's own session has to be within 2 hours of now", () => {
    // The hour is met at the newest, whose copy was never stopped; the one before it began 2 hours and 5 minutes ago: no session left to be met in.
    const hour = sixty(300);
    expect(met([...hour, row("never-stopped", 0)], defaultRule, after(7200 - 290))).toBeNull();
    expect(met(hour, defaultRule, after(7200 - 290))).not.toBeNull();
  });
  it("the 2 hour cutoff is measured from the newest contraction's earliest save, not the longer copy that is kept (CodeRabbit 769)", () => {
    const hour = [...sixty(300), row("longer", -50, 70)];
    expect(met(hour, defaultRule, after(7190))).not.toBeNull();
    expect(met(hour, defaultRule, after(7220))).toBeNull();
    expect(met(sixty(300), defaultRule, after(7220))).toBeNull();
  });
  it("a short save that began before the hour can't count against it (CodeRabbit 822)", () => {
    // Twelve every 300 s (three of them 40 s) and one at 3540: a 40 s copy of the one at 3630 began before the widest hour, so it's no part of it; one at 3590 is.
    const hour = [...Array.from({ length: 12 }, (_, k) => row(`c${k}`, k * 300, [3, 6, 9].includes(k) ? 40 : 60)), row("x", 3540, 60)];
    expect(met(hour, defaultRule, after(300))).not.toBeNull();
    expect(met([...hour, row("y", 3590, 60), row("z", 3630, 40)], defaultRule, after(300))).not.toBeNull();
  });
});

describe("one contraction saved three ways that overlap only transitively is one contraction (#979 round 14)", () => {
  const rule431 = { apart_min: 4, long_min: 3, hours: 1 };
  it("4-3-1: re-taps of c7 (a middle one that ended before its latest save began, and an earliest one that ran across it) don't make it two", () => {
    // Fourteen contractions 275 s apart, 175 s each: 4:35 apart, over the 4:24 allowed, so not met.
    const run = Array.from({ length: 14 }, (_, k) => row(`c${k}`, k * 275, 175));
    expect(met(run, rule431)).toBeNull();
    // c7 began 1925 s before the anchor. A 20 s save at 1885 and a 60 s one at 1800 are its re-taps: with c7, the last is within a minute of the middle one, and c7 runs across the 20 s one.
    const rows = [...run, row("rt1", 1885, 20), row("rt2", 1800, 60)];
    expect(clusterRows(ownContractions(rows, "baby"))).toHaveLength(14);
    expect(met(rows, rule431)).toBeNull();
  });
  it("5-1-1: a 180 s save across a contraction and a middle save of it, on an hour that is too slow", () => {
    // Eleven 342 s apart (5:42, over 5:30). c5 is the latest save (60 s, 1710 before); a 20 s middle save 90 s before it, which ended before it began; and a 180 s earliest save,
    // 50 s before the middle one, which ran across c5's start.
    const run = Array.from({ length: 11 }, (_, k) => row(`c${k}`, k * 342, 60));
    expect(met(run)).toBeNull();
    const rows = [...run, row("middle", 1800, 20), row("earliest", 1850, 180)];
    expect(clusterRows(ownContractions(rows, "baby"))).toHaveLength(11);
    expect(met(rows)).toBeNull();
  });
  it("the merged cluster keeps the better save and spans all three", () => {
    const rows = ownContractions([row("latest", 0, 60), row("middle", 90, 20), row("earliest", 140, 180)], "baby"), [cluster] = clusterRows(rows);
    expect(clusterRows(rows)).toHaveLength(1);
    expect(cluster).toMatchObject({ earliest: T - 140_000, latest: T });
    expect(cluster.row.id).toBe("earliest");
  });
});

describe("a dismissal survives another parent's hour within the same session (CodeRabbit 4830475864)", () => {
  // Parent A matched and dismissed at 12:00, Parent B's matching hour runs 14:05 to 15:05 (T is 15:05): 125 minutes after the alert.
  const by = (r: BabyRecord, who: string): BabyRecord => ({ ...r, created_by: who });
  const hourB = Array.from({ length: 13 }, (_, k) => by(row(`b${k}`, k * 300, 60), "B")), alertAt = row("a-alert", 11100, 60), held: LaborAlert = { at: alertAt.occurred_at, anchorId: "a-alert", rule: defaultRule, dismissed: true, author: "A" };
  it("with Parent A's contraction at 13:30 bridging the two (no break over 2 hours), the same session: the dismissed alert stays and nothing raises", () => {
    const rows = ownContractions([...hourB, by(row("a-bridge", 5700, 60), "A"), by(alertAt, "A")], "baby");
    expect(decideAlert(rows, defaultRule, now, held, "B")).toBeNull();
  });
  it("without it (a break of 125 minutes), it is a new session: it raises", () => {
    const rows = ownContractions([...hourB, by(alertAt, "A")], "baby");
    expect(decideAlert(rows, defaultRule, now, held, "B")).toMatchObject({ kind: "raise" });
  });
});
