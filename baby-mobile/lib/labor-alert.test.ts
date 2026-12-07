import { describe, expect, it } from "vitest";
import { optimisticRecord, type BabyRecord } from "./models";
import { ownContractions } from "./contractions";
import { defaultRule, toRaise, type LaborAlert, type LaborRule } from "./labor-rule";

const now = new Date("2026-12-08T02:00:00.000Z"), T = now.getTime() - 10 * 60_000;
const row = (id: string, before: number, seconds = 60, at = T): BabyRecord => ({ ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby",
  occurred_at: new Date(at - before * 1000).toISOString(), data: { end_at: new Date(at - before * 1000 + seconds * 1000).toISOString() } }), revision: 1 });
const every = (gap: number, count: number, at = T, prefix = "c") => Array.from({ length: count }, (_, k) => row(`${prefix}${k}`, k * gap, 60, at));
const raise = (rows: BabyRecord[], held?: LaborAlert, read = true, rule: LaborRule = defaultRule, at = now) => toRaise(ownContractions(rows, "baby"), rule, at, held, read);
const held: LaborAlert = { at: new Date(T).toISOString(), anchorId: "c0", rule: defaultRule };

describe("when the rule has newly been met (#979)", () => {
  it("raises it the first time, and not again once the phone has it", () => {
    expect(raise(every(300, 13))).toMatchObject({ at: held.at, anchorId: "c0" });
    expect(raise(every(300, 13), held)).toBeNull();
    // Not while it isn't met.
    expect(raise(every(300, 5))).toBeNull();
  });
  it("is the same alert after an older contraction syncs late, the oldest is deleted, or the cache is replaced by the full list", () => {
    const hour = every(300, 13);
    // A contraction from the other phone arrives late, older than all of these.
    expect(raise([...hour, row("late", 3900), row("later", 4200)], held)).toBeNull();
    // The oldest one is deleted.
    expect(raise(hour.filter((r) => r.id !== "c12"), held)).toBeNull();
    // The cached few, then the 500 the API sent: a different set of ids, the same hour.
    const full = [...hour, ...Array.from({ length: 30 }, (_, k) => row(`old${k}`, 3900 + k * 300))];
    expect(raise(hour.slice(0, 7), held, false)).toBeNull();
    expect(raise(full, held, true)).toBeNull();
    // And with the oldest of all gone and a newer id leading: still the one session, not a new alert.
    expect(raise(full.filter((r) => r.id !== "c12" && r.id !== "c11"), held, true)).toBeNull();
  });
  it("is the same alert as the session goes on, and a new one once the break is over 2 hours (read or not)", () => {
    const hour = every(300, 13), next = every(300, 13, T + 4 * 3600_000, "n"), later = new Date(T + 4 * 3600_000 + 600_000);
    expect(raise([...hour, row("more", -600)], held)).toBeNull();
    expect(raise([...hour, ...next], held, true, defaultRule, later)).toMatchObject({ anchorId: "n0" });
    // Rows that may be only what this phone had still see a break of that size.
    expect(raise([...hour, ...next], held, false, defaultRule, later)).toMatchObject({ anchorId: "n0" });
  });
  it("doesn't raise from rows that may be partial when an alert is held for this session", () => {
    expect(raise(every(300, 13), held, false)).toBeNull();
    // Nor from a chain that looks broken only because older rows aren't here yet.
    expect(raise(every(300, 13).slice(0, 12), { ...held, at: new Date(T - 3600_000).toISOString() }, false)).toBeNull();
  });
  it("raises a new rule met later in the same session, even if the old alert was dismissed, and keys it by rule", () => {
    const dismissed: LaborAlert = { ...held, dismissed: true }, three: LaborRule = { apart_min: 3, long_min: 1, hours: 1 };
    expect(raise(every(300, 13), dismissed)).toBeNull();
    const close = every(180, 21);
    expect(raise(close, dismissed, true, three)).toMatchObject({ at: held.at });
    expect(raise(close, { ...dismissed, rule: three }, true, three)).toBeNull();
    // Changing back to the first rule, which already raised: a rule held for the other one is the one kept, so it raises again.
    expect(raise(every(300, 13), { ...dismissed, rule: three })).not.toBeNull();
  });
});
