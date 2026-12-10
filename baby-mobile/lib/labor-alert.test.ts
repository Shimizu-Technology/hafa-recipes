import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/context", () => ({ useBaby: () => null }));
vi.mock("./labor-alert-effects", () => ({ alertEffects: {} }));
import { optimisticRecord, type BabyRecord } from "./models";
import { ownContractions } from "./contractions";
import { alertOver, decideAlert, defaultRule, type LaborAlert, type LaborRule } from "./labor-rule";
import { onlyLetGo, seenThrough, sessionEndOf, stillItsSession } from "./labor-alert";
import type { HeldLaborAlert } from "./models";
import { cachedContractionLimit } from "./labor-rule";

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

describe("a long labor the cache cut short (#991)", () => {
  // Every 5 minutes for 48 hours: more than the 500 a relaunch keeps. Her alert came in the first hour, and she dismissed it.
  const labor = every(300, 576), alerted = labor[labor.length - 13], dismissed: LaborAlert = { at: alerted.occurred_at, anchorId: alerted.id, rule: defaultRule, dismissed: true },
    kept = labor.slice(0, cachedContractionLimit);
  it("takes the history cut short for a new session without what the alert saw, and raises it again", () => {
    expect(decide(kept, dismissed)).toMatchObject({ kind: "raise" });
  });
  it("keeps the dismissed alert when its session was seen running into what's kept", () => {
    const through = seenThrough(labor, dismissed);
    expect(through).toBe(labor[0].occurred_at);
    expect(stillItsSession({ ...dismissed, through }, defaultRule, decide(kept, dismissed), kept, now)).toBe(true);
    // After a relaunch the kept rows carry it on, and never take it back.
    expect(seenThrough(kept, { ...dismissed, through })).toBe(through);
  });
  it("still raises after a real break of over 2 hours", () => {
    const later = every(300, 13, T + 5 * 3600_000, "n"), through = seenThrough(labor, dismissed);
    const decision = decide([...later, ...kept], dismissed, defaultRule, new Date(T + 5 * 3600_000 + 60_000));
    expect(decision).toMatchObject({ kind: "raise" });
    expect(stillItsSession({ ...dismissed, through }, defaultRule, decision, [...later, ...kept], new Date(T + 5 * 3600_000 + 60_000))).toBe(false);
  });
  it("raises the new session a deleted bridging contraction leaves behind, whatever `through` says (#991)", () => {
    // One run ends 5 hours ago, the next began an hour ago: the contraction that joined them was deleted, after `through` had moved on.
    const first = every(300, 13, T - 5 * 3600_000, "f"), second = every(300, 13, T, "n"), rows = [...second, ...first],
      held: HeldLaborAlert = { at: first[0].occurred_at, anchorId: first[0].id, rule: defaultRule, dismissed: true, through: second[0].occurred_at },
      decision = decide(rows, held);
    expect(decision).toMatchObject({ kind: "raise" });
    expect(stillItsSession(held, defaultRule, decision, rows, now)).toBe(false);
  });
});

describe("a dismissed alert in a labor longer than the cache keeps (#991)", () => {
  // Contractions every 5 minutes for 50 hours, past the 2 days the cache keeps, the alert from the first hour; then labor
  // slows to 15 minutes apart, so the rule no longer holds.
  const early = every(300, 600, T - 3 * 3600_000, "e"), slow = every(900, 12, T, "s"), alerted = early[early.length - 13],
    dismissed: LaborAlert = { at: alerted.occurred_at, anchorId: alerted.id, rule: defaultRule, dismissed: true },
    kept = [...slow, ...early.slice(0, 300)], through = seenThrough([...slow, ...early], dismissed);
  it("isn't withdrawn when its contraction is only older than what's kept, and its session ran on into it", () => {
    const decision = decide(kept, dismissed);
    expect(decision).toEqual({ kind: "retract" });
    expect(onlyLetGo({ ...dismissed, through }, kept, decision, now)).toBe(true);
    // The banner and its notice are timed from what's kept, which runs on to where the session was last seen, not from the alert let go.
    const end = sessionEndOf({ ...dismissed, through }, kept, now);
    expect(end.at).toBe(kept.at(-1)!.occurred_at);
    expect(alertOver(kept, end, now)).toBe(false);
  });
  it("ends the banner once what's kept ends, even when the last contraction it was seen to reach was deleted since (#1054)", () => {
    // Kept: the slow run's oldest hour. Where the session was last seen (the newest) was deleted, and so was everything after that hour.
    const left = kept.filter((row) => Date.parse(row.occurred_at) < Date.parse(slow[8].occurred_at) || early.includes(row)),
      later = new Date(Date.parse(slow[8].occurred_at) + 2 * 3600_000 + 60_000);
    expect(alertOver(left, { ...dismissed, at: through }, later)).toBe(false);
    expect(alertOver(left, sessionEndOf({ ...dismissed, through }, left, later), later)).toBe(true);
  });
  it("is still withdrawn when its contraction is inside what's kept and was deleted", () => {
    const inside = slow[0], held: LaborAlert = { at: inside.occurred_at, anchorId: inside.id, rule: defaultRule, dismissed: true },
      deleted = kept.filter((row) => row.id !== inside.id), decision = decide(deleted, held);
    expect(decision).toEqual({ kind: "retract" });
    expect(onlyLetGo({ ...held, through }, deleted, decision, now)).toBe(false);
  });
  it("is withdrawn when its contraction and the hour before it were deleted, leaving it older than what's left (#991)", () => {
    // Nothing the cache could have let go: two recent contractions, well short of 500.
    const rows = [row("a", 30 * 60), row("b", 15 * 60)],
      held: HeldLaborAlert = { at: new Date(T - 45 * 60_000).toISOString(), anchorId: "gone", rule: defaultRule, dismissed: true, through: rows[1].occurred_at },
      decision = decide(rows, held);
    expect(decision).toEqual({ kind: "retract" });
    expect(onlyLetGo(held, rows, decision, now)).toBe(false);
    expect(sessionEndOf(held, rows, now).at).toBe(held.at);
  });
});
