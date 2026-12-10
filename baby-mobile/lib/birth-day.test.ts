import { describe, expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => ({ randomUUID: () => "new" }));
import type { BabyRecord, Child } from "./models";
import { aboutWords, birthDayDetail, birthDayDue, birthDayLines, birthSteps, bornAt, bornMeasures, laborSuggestion, repeatedSteps, stepWrite } from "./birth-day";

const row = (id: string, at: string, data: BabyRecord["data"], kind: BabyRecord["kind"] = "journal", title = "Step", child = "c"): BabyRecord =>
  ({ id, kind, title, body: "", child_id: child, occurred_at: at, data, revision: 1, created_at: at, updated_at: at });
const child = (birth_date: string | null, birth_time?: string, details: Child["details"] = {}) =>
  ({ id: "c", name: "Mia", space_id: "fam", birth_date, details: { ...details, ...(birth_time ? { birth_time } : {}) } }) as unknown as Child;

describe("the birth day's steps", () => {
  it("are this baby's journal steps, in the order they happened, whichever phone logged them", () => {
    const rows = [row("b", "2026-11-02T03:00:00Z", { birth_step: "checked_in" }), row("a", "2026-11-01T22:00:00Z", { birth_step: "left_home" }),
      row("note", "2026-11-01T23:00:00Z", {}), row("other-baby", "2026-11-01T21:00:00Z", { birth_step: "left_home" }, "journal", "Step", "d"),
      row("a2", "2026-11-01T22:00:00Z", { birth_step: "left_home" })];
    expect(birthSteps(rows, "c").map((one) => one.id)).toEqual(["a", "a2", "b"]);
  });
  it("go by the instant, whatever offset each phone wrote (#1023)", () => {
    // 11 PM in New York is 4 AM the next day in UTC: after 1 AM UTC, though its text sorts first.
    const rows = [row("utc", "2026-11-02T01:00:00Z", { birth_step: "left_home" }), row("ny", "2026-11-01T23:00:00-04:00", { birth_step: "checked_in" })];
    expect(birthSteps(rows, "c").map((one) => one.id)).toEqual(["utc", "ny"]);
  });
  it("list a fixed step logged again by the other parent, and never the first or her own (#1023)", () => {
    const steps = birthSteps([row("in", "2026-11-01T13:30:00Z", { birth_step: "checked_in" }), row("in2", "2026-11-01T13:31:00Z", { birth_step: "checked_in" }),
      row("w", "2026-11-01T13:00:00Z", { birth_step: "other" }), row("w2", "2026-11-01T13:40:00Z", { birth_step: "other" })], "c");
    expect(repeatedSteps(steps).map((one) => one.id)).toEqual(["in2"]);
  });
  it("go in the baby's space, so the other parent sees them, as a journal entry titled with the step", () => {
    expect(stepWrite(child(null), "left_home", new Date("2026-12-09T12:30:00Z"), " Left for the hospital ")).toEqual({ id: "new", kind: "journal", title: "Left for the hospital",
      body: "", child_id: "c", occurred_at: "2026-12-09T12:30:00.000Z", data: { birth_step: "left_home" }, space_id: "fam" });
  });
  it("show from 37 weeks while she's expecting, and after the birth", () => {
    expect([birthDayDue(child(null), 36), birthDayDue(child(null), 37), birthDayDue(child(null), undefined), birthDayDue(child("2026-11-01"), undefined), birthDayDue(null, 39)])
      .toEqual([false, true, false, true, false]);
  });
  it("say Today's line from the latest one", () => {
    const now = new Date("2026-12-09T13:00:00Z");
    expect(birthDayDetail([], now, "Pacific/Guam")).toBe("Log when you leave, check in and more");
    expect(birthDayDetail([row("a", "2026-12-09T12:30:00Z", { birth_step: "left_home" }, "journal", "Left for the hospital")], now, "Pacific/Guam")).toBe("Left for the hospital · 10:30 PM");
  });
});

describe("how long it took", () => {
  it("says a length the way she would", () => {
    expect([45, 60, 89, 150, 14 * 60 + 10].map((minutes) => aboutWords(minutes * 60_000))).toEqual(["about 45 minutes", "about 1 hour", "about 1½ hours", "about 2½ hours", "about 14 hours"]);
  });
  it("never says about 0 minutes (#1023)", () => {
    expect([0, 20_000, 29_000].map(aboutWords)).toEqual(["less than a minute", "less than a minute", "less than a minute"]);
    expect(aboutWords(31_000)).toBe("about 1 minute");
  });
  it("counts across midnight on her profile's clock", () => {
    // Left 10:40 PM Nov 1, labor from 3:15 AM, born 12:45 PM Nov 2, all Guam time.
    const mia = child("2026-11-02", "12:45"), steps = [row("l", "2026-11-01T12:40:00Z", { birth_step: "left_home" }), row("s", "2026-11-01T17:15:00Z", { birth_step: "labor" })];
    expect(bornAt(mia, "Pacific/Guam")?.toISOString()).toBe("2026-11-02T02:45:00.000Z");
    expect(birthDayLines(steps, bornAt(mia, "Pacific/Guam"), "Mia")).toEqual(["About 14 hours from leaving home to meeting Mia", "Labor: about 9½ hours"]);
  });
  it("counts the real hours through a clock change, not the clock's", () => {
    // Fall back: 11 PM EDT to 5 AM EST is 7 hours though the clock says 6.
    const fall = child("2026-11-01", "05:00"), autumn = bornAt(fall, "America/New_York");
    expect(birthDayLines([row("s", "2026-11-01T03:00:00Z", { birth_step: "labor" })], autumn, "Mia")).toEqual(["Labor: about 7 hours"]);
    // Spring forward: 1 AM EST to 5 AM EDT is 3 hours.
    const spring = bornAt(child("2026-03-08", "05:00"), "America/New_York");
    expect(birthDayLines([row("s", "2026-03-08T06:00:00Z", { birth_step: "labor" })], spring, "")).toEqual(["Labor: about 3 hours"]);
  });
  it("says nothing without a birth time, or for a step logged after the birth", () => {
    const steps = [row("l", "2026-11-01T12:30:00Z", { birth_step: "left_home" })];
    expect(bornAt(child("2026-11-02"), "Pacific/Guam")).toBeNull();
    expect(birthDayLines(steps, null, "Mia")).toEqual([]);
    expect(birthDayLines(steps, new Date("2026-11-01T12:00:00Z"), "Mia")).toEqual([]);
  });
});

describe("labor's start, offered from the timer", () => {
  const contraction = (id: string, at: string) => row(id, at, {}, "contraction");
  it("is the first contraction of the latest session", () => {
    const rows = [contraction("old", "2026-12-08T01:00:00Z"), contraction("first", "2026-12-09T10:00:00Z"), contraction("next", "2026-12-09T10:08:00Z"), contraction("last", "2026-12-09T10:15:00Z")];
    expect(laborSuggestion(rows, "c", new Date("2026-12-09T13:00:00Z"))).toBe("2026-12-09T10:00:00Z");
  });
  it("isn't offered from a session over a day old, or with none", () => {
    expect(laborSuggestion([contraction("old", "2026-12-07T10:00:00Z")], "c", new Date("2026-12-09T13:00:00Z"))).toBeNull();
    expect(laborSuggestion([], "c")).toBeNull();
  });
});

describe("what the hospital measured", () => {
  it("is the birth's own growth entry, as she typed it", () => {
    const growth = row("g", "2026-11-02T02:45:00Z", { weight: 7.5, weight_unit: "lb", length: 20, length_unit: "in", head: 13.5, head_unit: "in" }, "growth");
    expect(bornMeasures([growth], child("2026-11-02", "12:45"), "Pacific/Guam")).toBe("7 lb 8 oz · 20 in · Head 13.5 in");
  });
  it("or the baby's details when there's no entry", () => {
    expect(bornMeasures([], child("2026-11-02", undefined, { weight_at_birth_g: 3402, length_at_birth_cm: 50.8 }), "Pacific/Guam")).toBe("7 lb 8 oz · 20 in");
  });
  it("in metric when that's what her bottles use (#1023)", () => {
    const bottle = row("b", "2026-11-03T02:00:00Z", { method: "bottle", amount: 60, unit: "ml" }, "feeding");
    expect(bornMeasures([bottle], child("2026-11-02", undefined, { weight_at_birth_g: 3402, length_at_birth_cm: 50.8 }), "Pacific/Guam")).toBe("3.4 kg · 50.8 cm");
  });
});
