import { describe, expect, it } from "vitest";
import { optimisticRecord, type BabyRecord } from "./models";
import { ownContractions } from "./contractions";
import { activeRule, alertOver, defaultRule, matchAction, matchHeadline, matchLockScreen, matchWords, oneEach, readRule, ruleLine, ruleMet, ruleName, ruleOf, ruleSaved, anchorGone, decideAlert, sameAlert, type LaborAlert, type LaborRule } from "./labor-rule";

const now = new Date("2026-12-08T02:00:00.000Z"), T = now.getTime() - 10 * 60_000;
/** A contraction that began `before` seconds before the anchor T, lasting `seconds` (none: never stopped). */
const row = (id: string, before: number, seconds?: number, at = T): BabyRecord => ({ ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby",
  occurred_at: new Date(at - before * 1000).toISOString(), data: seconds === undefined ? {} : { end_at: new Date(at - before * 1000 + seconds * 1000).toISOString() } }), revision: 1 });
/** Contractions every `every` seconds back from the anchor, `count` of them, each `seconds` long. */
const every = (every: number, count: number, seconds = 60, at = T) => Array.from({ length: count }, (_, k) => row(`c${k}`, k * every, seconds, at));
const met = (rows: BabyRecord[], rule: LaborRule = defaultRule, at = now) => ruleMet(ownContractions(rows, "baby"), rule, at);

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
    expect(result).toEqual({ at: new Date(T).toISOString(), anchorId: "c0", chainStart: T - 3600_000 });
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
  it("compares with the cluster's first start, so a run of saves each 40 seconds apart isn't all one", () => {
    const run = ownContractions([row("a", 0), row("b", 40), row("c", 80), row("d", 120)], "baby");
    expect(oneEach(run).map((r) => r.id)).toEqual(["a", "c"]);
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

describe("one forgotten tap is forgiven, not just let past the hole check", () => {
  const without = (rows: BabyRecord[], ...ids: string[]) => rows.filter((r) => !ids.includes(r.id));
  it.each([[276, 14], [300, 13], [310, 12], [320, 12], [330, 12]])("passes at %i seconds apart (%i contractions) with one tap missed", (gap, count) => {
    // 4:36 to 5:30 apart, one missed in the middle: a gap of twice the spacing, counted as two intervals.
    expect(met(without(every(gap, count), "c5"))).not.toBeNull();
  });
  it("doesn't forgive a tap when the spacing is over, or two in a row, or steady slow spacing", () => {
    expect(met(without(every(340, 11), "c5"))).toBeNull();
    expect(met(without(every(330, 13), "c5", "c6"))).toBeNull();
    // Steady 5:00 spacing against a 3-1-1 isn't doubled just because each gap is over 1.5 × its allowed 3:18.
    expect(met(every(300, 13), { apart_min: 3, long_min: 1, hours: 1 })).toBeNull();
  });
  it("forgives one tap in a custom rule too: 3-1-1 at 3:10 apart", () => {
    const rule = { apart_min: 3, long_min: 1, hours: 1 };
    expect(met(without(every(190, 19), "c8"), rule)).not.toBeNull();
    expect(met(without(every(205, 18), "c8"), rule)).toBeNull();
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

describe("the alert may be late, never early: what a forgotten tap forgives (#979 round 4)", () => {
  /** Contractions whose starts are `gaps` seconds apart, newest first from the anchor. */
  const fromGaps = (gaps: number[]) => { let before = 0; return [row("g0", 0, 60), ...gaps.map((gap, k) => row(`g${k + 1}`, (before += gap), 60))]; };
  const twice = (a: number, b: number, count: number) => Array.from({ length: count }, (_, k) => (k % 2 ? b : a));
  it.each([
    ["5:00 and 7:31 alternating (true average 6:07)", twice(300, 451, 9)],
    ["4:40 and 7:01 alternating (true average 5:36)", twice(280, 421, 10)],
    ["2:50 and 10:10 coupled (true average 6:05)", twice(170, 610, 9)],
    ["21 minutes of 4-minute contractions inside a slow hour", [240, 240, 240, 240, 240, 700, 700, 700]],
    ["a fading labor, each gap 30 seconds longer", [250, 280, 310, 340, 370, 400, 430, 460, 490]],
    ["every gap longer than 5:30 (8 × 5:45 and 8:40)", [345, 345, 345, 345, 345, 345, 345, 345, 520]],
    ["5 × 4:00 then 4 × 8:45 (true average 6:07; one forgiven gap would have let it in)", [240, 240, 240, 240, 240, 525, 525, 525, 525]],
  ])("is not met by %s", (_name, gaps) => {
    expect(met(fromGaps(gaps))).toBeNull();
  });
  it("forgives a gap only from 1.7 times the usual one: 1.69 isn't a missed tap and 1.7 is", () => {
    // Nine usual gaps of 5:30 (the most allowed) and one odd gap. Unforgiven the average is over 5:30; forgiven it's under. (Over 2.5 times can't fit in a 1-hour window at this pace.)
    const odd = (gap: number) => fromGaps([330, 330, 330, 330, 330, 330, 330, 330, 330, gap]);
    expect(met(odd(561))).not.toBeNull(); // 1.7 × 330
    expect(met(odd(560))).toBeNull();     // 1.697 ×: counts once, average 353
  });
  it("forgives only when the hour is on pace: a median gap over the allowed spacing forgives nothing", () => {
    // Usual gap 5:40 (340, over 5:30) with a gap of twice that: every gap counts once.
    expect(met(fromGaps([340, 340, 340, 340, 340, 340, 340, 680]))).toBeNull();
  });
  it("forgives one tap per rule hour: two missed in a 1-hour 5:30 pace fails, one passes, and a 2-hour rule forgives two", () => {
    const without = (rows: BabyRecord[], ...ids: string[]) => rows.filter((r) => !ids.includes(r.id));
    expect(met(without(every(330, 12), "c5"))).not.toBeNull();
    expect(met(without(every(330, 12), "c3", "c7"))).toBeNull();
    const two = { apart_min: 5, long_min: 1, hours: 2 };
    expect(met(without(every(330, 22), "c5", "c12"), two)).not.toBeNull();
    expect(met(without(every(330, 22), "c4", "c9", "c14"), two)).toBeNull();
  });
  it("forgives nothing when long gaps aren't rare: more than one per rule hour over 1.5 times the usual gap, however long", () => {
    // Usual 4:00, forgiving one 8:00 gap would pass; a second long gap (even a short one over 1.5×) turns all forgiveness off.
    expect(met(fromGaps([240, 240, 240, 240, 240, 240, 240, 240, 480, 360]))).toBeNull();
    expect(met(fromGaps([300, 300, 300, 300, 300, 300, 300, 300, 300, 600]))).not.toBeNull();
  });
  it("still passes one real missed tap at 4:36 to 5:30", () => {
    for (const gap of [276, 300, 330]) expect(met(without1(every(gap, Math.floor(3600 / gap) + (gap === 330 ? 1 : 1)), "c5"))).not.toBeNull();
  });
});
function without1(rows: BabyRecord[], id: string) { return rows.filter((r) => r.id !== id); }
