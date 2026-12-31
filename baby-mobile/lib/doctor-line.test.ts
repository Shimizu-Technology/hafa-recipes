import { describe, expect, it } from "vitest";
import { doctorEntries, doctorLine, doctorFrom, doctorMark, stoolCall } from "./doctor-line";
import { stoolLine, stoolMark } from "./medical-wording";
import type { BabyRecord } from "./models";

const zone = "Pacific/Guam", bootstrap = { children: [{ id: "juniper", name: "Juniper", revision: 1, birth_date: "2026-10-01" }], profile: { timezone: zone } } as never;
const row = (id: string, kind: "diaper" | "temperature" | "feeding", occurred_at: string, data: object, child_id: string | null = "juniper") => ({ id, kind, occurred_at, data, child_id, title: "", body: "" }) as unknown as BabyRecord;
const white = { type: "dirty", color: "white" }, hot = { value: 100.4, unit: "f" };

describe("which entries carry the doctor line", () => {
  it("has the stool line for white or red poo only, and says nothing about any other", () => {
    expect((["white", "red"] as const).map((color) => stoolCall({ type: "both", color }))).toEqual([true, true]);
    for (const color of ["black", "green", "yellow", "brown", null, undefined] as const) expect(stoolCall({ type: "dirty", color })).toBe(false);
    // A colour left on a diaper since changed to pee is no poo.
    expect(stoolCall({ type: "wet", color: "white" })).toBe(false);
  });
  it("has the fever line by the reading's own rule, for the baby it belongs to", () => {
    const at = "2026-11-01T02:00:00Z";
    expect(doctorLine(row("t", "temperature", at, hot), bootstrap)).toBe("fever");
    expect(doctorLine(row("t", "temperature", at, { value: 100.3, unit: "f" }), bootstrap)).toBeNull();
    expect(doctorLine(row("t", "temperature", "2027-01-01T02:00:00Z", hot), bootstrap)).toBeNull();
    expect(doctorLine(row("t", "temperature", at, hot, null), bootstrap)).toBeNull();
    expect(doctorLine(row("t", "temperature", "not a time", hot), bootstrap)).toBeNull();
    expect(doctorLine(row("f", "feeding", at, white), bootstrap)).toBeNull();
  });
  it("marks a row in the line's own words", () => {
    expect(stoolLine.toLowerCase()).toContain(stoolMark.toLowerCase());
    expect(doctorMark(row("d", "diaper", "2026-11-01T02:00:00Z", white), bootstrap)).toBe(stoolMark);
    expect(doctorMark(row("d", "diaper", "2026-11-01T02:00:00Z", { type: "dirty" }), bootstrap)).toBeUndefined();
  });
});

describe("what Today shows", () => {
  // November 10 in Guam runs from 14:00 UTC on the 9th.
  const from = doctorFrom("2026-11-10", zone), shown = (rows: BabyRecord[]) => doctorEntries(rows, from, bootstrap).map(({ line, record }) => [line, record.id]);
  it("keeps today's and yesterday's on the family's calendar, and no older one", () => {
    expect(from).toBe("2026-11-08T14:00:00.000Z");
    expect(shown([row("d", "diaper", "2026-11-08T14:00:00Z", white)])).toEqual([["stool", "d"]]);
    expect(shown([row("d", "diaper", "2026-11-08T13:59:00Z", white)])).toEqual([]);
    // Logged just after midnight, before this phone's day has turned over.
    expect(shown([row("d", "diaper", "2026-11-10T14:00:10Z", white)])).toEqual([["stool", "d"]]);
  });
  it("isn't taken away by a later normal diaper or reading, and names the newest of each", () => {
    expect(shown([
      row("old", "diaper", "2026-11-09T01:00:00Z", white), row("new", "diaper", "2026-11-09T05:00:00Z", { type: "both", color: "red" }), row("fine", "diaper", "2026-11-09T09:00:00Z", { type: "dirty", color: "yellow" }),
      row("hot", "temperature", "2026-11-09T06:00:00Z", hot), row("cool", "temperature", "2026-11-09T08:00:00Z", { value: 98.6, unit: "f" }),
    ])).toEqual([["fever", "hot"], ["stool", "new"]]);
  });
  it("goes once the colour is corrected, and has one with no baby on it", () => {
    expect(shown([row("d", "diaper", "2026-11-09T05:00:00Z", { type: "dirty", color: "yellow" }), row("s", "diaper", "2026-11-09T05:00:00Z", white, "gone")])).toEqual([]);
    expect(shown([row("n", "diaper", "2026-11-09T05:00:00Z", white, null)])).toEqual([["stool", "n"]]);
  });
});
