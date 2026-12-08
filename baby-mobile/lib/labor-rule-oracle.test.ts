import { describe, expect, it } from "vitest";
import { optimisticRecord, type BabyRecord } from "./models";
import { ownContractions } from "./contractions";
import { oneEach, ruleMet, type LaborRule } from "./labor-rule";

/**
 * A brute-force oracle for "the alert may be late, never early" (#979). The ground truth is the generator's own list of real
 * contractions, before any duplicates are added. A real contraction can end up saved more than once (a tap saved twice, a
 * Start repeated, a longer save that ran into it, a save left running), and which save stands for it isn't known. So whenever
 * `ruleMet` fires on all the saves, it has to fire on the clean data for EVERY way of picking one save per real contraction.
 */
const seeds = Number(process.env.ORACLE_SEEDS) || 1500, hour = 60 * 60_000, anchor = Date.parse("2026-12-08T03:20:00.000Z");

/** A small seeded generator, so a failure is the same failure next time. */
function seeded(seed: number) {
  let state = seed >>> 0;
  const next = () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (low: number, high: number) => low + Math.floor(next() * (high - low + 1)), pick: <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)] };
}
type Save = { start: number; seconds?: number };
const rows = (saves: Save[][]): BabyRecord[] => saves.flatMap((one, index) => one.map((save, k) => ({ ...optimisticRecord({ id: `c${index}-${k}`, kind: "contraction", title: "Contraction", body: "", child_id: "baby",
  occurred_at: new Date(save.start).toISOString(), data: save.seconds === undefined ? {} : { end_at: new Date(save.start + save.seconds * 1000).toISOString() } }), revision: 1 })));
/** Two saves a minute apart or less, or one running into the next, are duplicates of each other: they can't be saves of two different contractions. */
const conflict = (a: Save, b: Save) => { const [older, newer] = a.start <= b.start ? [a, b] : [b, a]; return newer.start - older.start <= 60_000 || (older.seconds !== undefined && older.seconds <= 180 && older.start + older.seconds * 1000 > newer.start); };
/** Every way of picking one save per real contraction that gives a clean list: no two picks duplicates of each other (the picks of two real contractions never are). */
function* selections(saves: Save[][], now: Date): Generator<Save[]> {
  const pick: Save[] = [];
  // A save still being timed (never stopped, under 30 minutes old) isn't a contraction yet, so it isn't a clean reading of one: a real contraction with a stopped copy is counted from that copy (a known limit, in the ROADMAP).
  const timing = (save: Save) => save.seconds === undefined && now.getTime() - save.start < 30 * 60_000;
  function* go(index: number): Generator<Save[]> {
    if (index === saves.length) { yield [...pick]; return; }
    for (const save of saves[index]) { if (timing(save) || pick.slice(0, index).some((other) => conflict(other, save))) continue; pick[index] = save; yield* go(index + 1); }
  }
  yield* go(0);
}

/** For a failure: each contraction that has duplicates (seconds before the anchor / length), and the pick that fails. */
const describeInstance = (real: Save[][], picked: Save[]) => real.flatMap((one, index) => one.length < 2 ? [] : [`  ${index}: ${one.map((x) => `${Math.round((anchor - x.start) / 1000)}/${x.seconds ?? "open"}${x === picked[index] ? "*" : ""}`).join(" ")}  (neighbours ${index > 0 ? Math.round((anchor - real[index - 1][0].start) / 1000) : "-"} ${index < real.length - 1 ? Math.round((anchor - real[index + 1][0].start) / 1000) : "-"})`]).join("\n");

const rules: LaborRule[] = [{ apart_min: 5, long_min: 1, hours: 1 }, { apart_min: 2, long_min: 1, hours: 1 }, { apart_min: 3, long_min: 2, hours: 1 }, { apart_min: 4, long_min: 3, hours: 1 }, { apart_min: 5, long_min: 1, hours: 2 }, { apart_min: 3, long_min: 1, hours: 2 }];

/** One instance: real contractions around the rule's pace and length, duplicates on a few of them (the newest included, and some never stopped), and when it's judged. */
function instance(seed: number) {
  const g = seeded(seed), rule = g.pick(rules), apart = rule.apart_min * 60, bar = rule.long_min * 60, pace = apart * (0.92 + g.next() * 0.2), covered = rule.hours * 3600 * (0.96 + g.next() * 0.1);
  const real: Save[][] = [];
  let at = anchor;
  for (let k = 0; (anchor - at) / 1000 < covered + pace && k < 70; k++) {
    // A contraction about the rule's length, now and then a few seconds under or well short of it.
    const seconds = Math.max(20, bar + g.pick([0, 0, 0, 0, 0, -4, 6, -15, -30, 12]));
    real.push([{ start: at, seconds: k > 0 && g.next() < 0.03 ? undefined : seconds }]);
    at -= Math.max(100, Math.round(pace * (0.85 + g.next() * 0.3))) * 1000;
  }
  // Duplicates, each within a minute of its contraction's own start (so a contraction's saves can chain through it), and now and then a longer,
  // earlier one that runs into it. They may land next to the neighbouring contraction's saves: then which save is whose is ambiguous, and the
  // alert has to hold for every clean reading of it.
  const duplicated = new Set<number>();
  for (let tries = 0; tries < 40 && duplicated.size < 4; tries++) {
    const index = g.int(0, real.length - 1), [first] = real[index];
    if (real[index].length >= 3) continue;
    const early = g.next() < 0.3, offset = early ? -g.int(45, 120) : g.int(-59, 59), ends = early ? g.int(120, 180) : g.int(15, bar + 70);
    const dup: Save = { start: first.start + offset * 1000, seconds: !early && g.next() < 0.12 ? undefined : ends };
    if (early && dup.seconds !== undefined && dup.start + dup.seconds * 1000 <= first.start + 30_000) continue;
    real[index].push(dup); duplicated.add(index);
  }
  // And now and then one contraction saved three ways that only overlap transitively: its latest save, a middle re-tap more than a minute before it that ended
  // before it began, and an earliest save within a minute of the middle one that ran (3 minutes or less) across the latest one's start.
  if (g.next() < 0.2) {
    const index = g.int(0, real.length - 1), [first] = real[index];
    if (real[index].length === 1) {
      const middle: Save = { start: first.start - g.int(61, 90) * 1000, seconds: g.int(10, 55) }, earliest: Save = { start: middle.start - g.int(0, 50) * 1000, seconds: 0 };
      earliest.seconds = Math.min(180, Math.ceil((first.start - earliest.start) / 1000) + g.int(5, 40));
      if (earliest.seconds <= 180) real[index].push(middle, earliest);
    }
  }
  // When it's judged: well after the newest (any save left running is old by then), right up to and past the 2 hour cutoff from its earliest save, or
  // while the newest is fresh enough that a save left running is still being timed (so it isn't counted yet).
  const mode = g.next(), later = mode < 0.4 ? 40 * 60_000 : mode < 0.8 ? 2 * hour - g.int(-30, 70) * 1000 : g.int(3, 25) * 60_000;
  return { rule, real, now: new Date(anchor + later) };
}

describe("never early: the oracle (#979)", () => {
  it("fires on all the saves only if it fires on the clean data for every way of picking one save per contraction", () => {
    let fired = 0, withDuplicates = 0, checked = 0;
    const failures: string[] = [];
    for (let seed = 1; seed <= seeds; seed++) {
      const { rule, real, now } = instance(seed), all = ownContractions(rows(real), "baby");
      if (real.every((one) => one.length === 1)) continue;
      withDuplicates++;
      if (!ruleMet(all, rule, now)) continue;
      fired++;
      // Only a firing that has a clean reading says anything: with none, there's nothing to be early against.
      let readings = 0;
      for (const picked of selections(real, now)) {
        readings++;
        const clean = ownContractions(rows(picked.map((save) => [save])), "baby");
        if (oneEach(clean).length !== clean.length) throw new Error(`seed ${seed}: the clean data wasn't clean`);
        if (!ruleMet(clean, rule, now)) { failures.push(`seed ${seed} ${rule.apart_min}-${rule.long_min}-${rule.hours}${process.env.ORACLE_DEBUG ? `\n${describeInstance(real, picked)}` : ""}`); break; }
      }
      if (readings) checked++;
    }
    // The instances do exercise the rule: a good share fire, and a good share have duplicates.
    expect(withDuplicates).toBeGreaterThan(seeds * 0.6);
    expect(fired).toBeGreaterThan(seeds * 0.06);
    expect(checked).toBeGreaterThan(fired * 0.9);
    expect(failures).toEqual([]);
  }, 600_000);

  it("clustering the kept rows again changes nothing (idempotent) when no two contractions' saves are blurred together", () => {
    let checked = 0;
    for (let seed = 1; seed <= seeds; seed++) {
      const { real } = instance(seed), saves = real.flat();
      // Saves of two contractions next to each other are ambiguous; they're what the test above is for.
      if (real.some((one, index) => real.slice(index + 1).some((other) => one.some((a) => other.some((b) => conflict(a, b)))))) continue;
      const kept = oneEach(ownContractions(rows(real), "baby"));
      expect(kept).toHaveLength(real.length);
      expect(oneEach(kept).map((r) => r.id)).toEqual(kept.map((r) => r.id));
      checked += saves.length;
    }
    expect(checked).toBeGreaterThan(seeds * 4);
  });
});
