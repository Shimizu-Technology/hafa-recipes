import { describe, expect, it } from "vitest";
import { optimisticRecord, type BabyRecord } from "./models";
import { ownContractions } from "./contractions";
import { decideAlert, defaultRule, type LaborAlert, type LaborRule } from "./labor-rule";

const now = new Date("2026-12-08T02:00:00.000Z"), T = now.getTime() - 10 * 60_000;
const row = (id: string, before: number, seconds = 60, at = T): BabyRecord => ({ ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby",
  occurred_at: new Date(at - before * 1000).toISOString(), data: { end_at: new Date(at - before * 1000 + seconds * 1000).toISOString() } }), revision: 1 });
const every = (gap: number, count: number, at = T, prefix = "c") => Array.from({ length: count }, (_, k) => row(`${prefix}${k}`, k * gap, 60, at));
const decide = (rows: BabyRecord[], held?: LaborAlert, rule: LaborRule | null = defaultRule, at = now) => decideAlert(ownContractions(rows, "baby"), rule, at, held);
const held: LaborAlert = { at: new Date(T).toISOString(), anchorId: "c0", rule: defaultRule };

describe("which alert is which: by time and rule, never by a contraction's id (#979)", () => {
  it("is the same alert after an older contraction syncs late, the oldest is deleted, or the cache is replaced by the full list", () => {
    const hour = every(300, 13);
    expect(decide([...hour, row("late", 3900), row("later", 4200)], held)).toBeNull();
    expect(decide(hour.filter((r) => r.id !== "c12"), held)).toBeNull();
    const full = [...hour, ...Array.from({ length: 30 }, (_, k) => row(`old${k}`, 3900 + k * 300))];
    expect(decide(hour.slice(0, 7), held)).toBeNull();
    expect(decide(full, held)).toBeNull();
    expect(decide(full.filter((r) => r.id !== "c12" && r.id !== "c11"), held)).toBeNull();
  });
  it("raises a different rule met later in the same session, even after the old alert was dismissed, and only that rule once", () => {
    const three: LaborRule = { apart_min: 3, long_min: 1, hours: 1 }, close = every(180, 21), dismissed = { ...held, dismissed: true };
    expect(decide(every(300, 13), dismissed)).toBeNull();
    expect(decide(close, dismissed, three)).toMatchObject({ kind: "raise", met: { at: held.at } });
    expect(decide(close, { ...dismissed, rule: three }, three)).toBeNull();
  });
  it("doesn't raise from rows that are only the newest few when the alert is held for the same session", () => {
    expect(decide(every(300, 13).slice(0, 12), { ...held, at: new Date(T - 3600_000).toISOString() })).toBeNull();
  });
});
