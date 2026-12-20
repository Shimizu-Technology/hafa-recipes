import { describe, expect, it, vi } from "vitest";
import { isBirthStep } from "./hospital-visit";
vi.mock("expo-crypto", () => ({ randomUUID: () => "new" }));
import type { BabyRecord, Child } from "./models";
import {
  aboutWords,
  activeVisit,
  birthDayDetail,
  birthDayDue,
  birthDayLines,
  birthSteps,
  bornAt,
  bornMeasures,
  checkWords,
  chooseDilation,
  chooseDilationRange,
  chooseEffacement,
  chooseStation,
  convertWeightInput,
  dilationWords,
  editWeightDraft,
  groupBirthTimeline,
  hospitalCallSheetLines,
  hospitalSummaryLines,
  initWeightDraft,
  isSentHomeStep,
  laborSuggestion,
  latestCheck,
  latestCheckLine,
  repeatedSteps,
  sentHomeReasonWords,
  stepTitle,
  stepWrite,
  switchWeightDraftUnit,
  toggleSentHomeReason,
} from "./birth-day";
import { savedDetails } from "./saved-details";
import { selectableHospitalLines, summaryHtml } from "./doctor-summary";
import { callSheet, callSheetText } from "./contractions";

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
  it("is the birth's own growth entry, as she typed it, with the metric worked out beside it", () => {
    const growth = row("g", "2026-11-02T02:45:00Z", { weight: 7.5, weight_unit: "lb", length: 20, length_unit: "in", head: 13.5, head_unit: "in" }, "growth");
    expect(bornMeasures([growth], child("2026-11-02", "12:45"), "Pacific/Guam")).toEqual(["7 lb 8 oz · about 3,400 g", "20 in · about 50.8 cm", "Head 13.5 in · about 34.3 cm"]);
  });
  it("keeps a metric entry's own numbers, pounds and inches still first", () => {
    const growth = row("g", "2026-11-02T02:45:00Z", { weight: 3.4, weight_unit: "kg", length: 50, length_unit: "cm", head: 34, head_unit: "cm" }, "growth");
    expect(bornMeasures([growth], child("2026-11-02", "12:45"), "Pacific/Guam")).toEqual(["About 7 lb 8 oz · 3,400 g", "About 19.7 in · 50 cm", "Head about 13.4 in · 34 cm"]);
  });
  it("or the baby's details when there's no entry, in both systems whatever her bottles use (#1023)", () => {
    const both = ["About 7 lb 8 oz · 3,402 g", "About 20 in · 50.8 cm"], bottle = row("b", "2026-11-03T02:00:00Z", { method: "bottle", amount: 60, unit: "ml" }, "feeding");
    expect(bornMeasures([], child("2026-11-02", undefined, { weight_at_birth_g: 3402, length_at_birth_cm: 50.8 }), "Pacific/Guam")).toEqual(both);
    expect(bornMeasures([bottle], child("2026-11-02", undefined, { weight_at_birth_g: 3402, length_at_birth_cm: 50.8 }), "Pacific/Guam")).toEqual(both);
  });
  it("says only what was measured", () => {
    const head = row("g", "2026-11-02T02:45:00Z", { head: 34.5, head_unit: "cm" }, "growth");
    const length = row("length", "2026-11-02T02:46:00Z", { length: 50, length_unit: "cm" }, "growth");
    const profile = child("2026-11-02", "12:45", { weight_at_birth_g: 3402, length_at_birth_cm: 51 });
    expect(bornMeasures([head, length], profile, "Pacific/Guam")).toEqual([
      "About 7 lb 8 oz · 3,402 g", "About 19.7 in · 50 cm", "Head about 13.6 in · 34.5 cm",
    ]);
    expect(bornMeasures([head], child("2026-11-02", "12:45"), "Pacific/Guam")).toEqual(["Head about 13.6 in · 34.5 cm"]);
    expect(bornMeasures([], child("2026-11-02", undefined, { weight_at_birth_g: 2950 }), "Pacific/Guam")).toEqual(["About 6 lb 8 oz · 2,950 g"]);
    expect(bornMeasures([], child("2026-11-02"), "Pacific/Guam")).toEqual([]);
  });
});

describe("hospital checks, outcomes and multi-visit grouping (Leon & Kami, Dec 12)", () => {
  const step = (id: string, at: string, title: string, data: BabyRecord["data"], body = ""): BabyRecord =>
    ({ id, kind: "journal", title, body, child_id: "c", occurred_at: at, data, revision: 1, created_at: at, updated_at: at });

  it("formats a check with single or range dilation, effacement, station and weight with units", () => {
    let check = chooseDilationRange(undefined, 2, 3);
    expect(dilationWords(check)).toBe("2–3 cm");
    check = chooseEffacement(check, 60);
    check = chooseStation(check, -1);
    check = { ...check, weight: 189, weight_unit: "lb" };
    expect(checkWords(check)).toBe("2–3 cm · 60% effaced · -1 station · 189.0 lb");
    expect(savedDetails({ birth_step: "check", check })).toEqual(["Birth step: check", "Check: 2–3 cm · 60% effaced · -1 station · 189.0 lb"]);

    // Switching to a half-cm single value clears the upper range bound; tapping again clears it.
    const half = chooseDilation(check, 3.5);
    expect(dilationWords(half)).toBe("3.5 cm");
    expect(dilationWords(chooseDilation(half, 3.5))).toBe("");
    // Metric weight formats in kg, and unit conversion rounds to one decimal.
    expect(checkWords({ dilation_cm: 4, station: 2, weight: 85.7, weight_unit: "kg" })).toBe("4 cm · +2 station · 85.7 kg");
    expect(convertWeightInput("189", "lb", "kg")).toBe("85.7");
    expect(convertWeightInput("85.7", "kg", "lb")).toBe("188.9");
    expect(convertWeightInput("86", "kg", "lb")).toBe("189.6");
    expect(convertWeightInput("", "lb", "kg")).toBe("");
  });

  it("preserves the original typed weight across repeated toggles, edits and clearing (#1109)", () => {
    let draft = initWeightDraft("", "lb");
    draft = editWeightDraft(draft, "189");
    draft = switchWeightDraftUnit(draft, "kg");
    expect(draft).toMatchObject({ input: "85.7", unit: "kg" });
    draft = switchWeightDraftUnit(draft, "lb");
    expect(draft).toMatchObject({ input: "189", unit: "lb" });
    draft = switchWeightDraftUnit(draft, "kg");
    expect(draft).toMatchObject({ input: "85.7", unit: "kg" });
    draft = switchWeightDraftUnit(draft, "lb");
    expect(draft).toMatchObject({ input: "189", unit: "lb" });

    // Preserves exact typed precision while returning to the origin unit.
    let precise = editWeightDraft(initWeightDraft("", "lb"), "189.0");
    precise = switchWeightDraftUnit(precise, "kg");
    expect(precise.input).toBe("85.7");
    precise = switchWeightDraftUnit(precise, "lb");
    expect(precise.input).toBe("189.0");

    // Editing the converted value establishes a new original in the active unit.
    let edited = switchWeightDraftUnit(draft, "kg");
    edited = editWeightDraft(edited, "86");
    edited = switchWeightDraftUnit(edited, "lb");
    expect(edited).toMatchObject({ input: "189.6", unit: "lb" });
    edited = switchWeightDraftUnit(edited, "kg");
    expect(edited).toMatchObject({ input: "86", unit: "kg" });

    // Clearing stays empty even when toggling units back and forth.
    let cleared = editWeightDraft(edited, "");
    cleared = switchWeightDraftUnit(cleared, "lb");
    expect(cleared).toMatchObject({ input: "", unit: "lb" });
    cleared = switchWeightDraftUnit(cleared, "kg");
    expect(cleared).toMatchObject({ input: "", unit: "kg" });
  });

  it("toggles sent-home reasons in canonical order and formats them cleanly", () => {
    let sent = toggleSentHomeReason(undefined, "contractions_slowed");
    sent = toggleSentHomeReason(sent, "not_dilated_enough");
    expect(sent.reasons).toEqual(["not_dilated_enough", "contractions_slowed"]);
    expect(sentHomeReasonWords(sent.reasons)).toBe("Not dilated enough, contractions slowed");
    expect(sentHomeReasonWords(sent.reasons, false)).toBe("not dilated enough, contractions slowed");
    sent = toggleSentHomeReason(sent, "contractions_slowed");
    expect(sent.reasons).toEqual(["not_dilated_enough"]);
    expect(savedDetails({ birth_step: "sent_home", sent_home: { ...sent, instructions: "Come back when 5-1-1 or water breaks" } })).toEqual([
      "Birth step: sent_home",
      "Sent home: Not dilated enough · Come back when 5-1-1 or water breaks",
    ]);
  });

  it("groups two visits including an existing 'Going home' other-step, and resets activeVisit after sent home", () => {
    const steps = birthSteps([
      step("left1", "2026-12-12T12:40:00Z", "Left for the hospital", { birth_step: "left_home" }),
      step("in1", "2026-12-12T13:00:00Z", "Checked in", { birth_step: "checked_in" }),
      step("chk1", "2026-12-12T13:05:00Z", "Check", { birth_step: "check", check: { dilation_cm: 2, dilation_to_cm: 3 } }),
      step("home1", "2026-12-12T14:15:00Z", "Going home", { birth_step: "other" }),
      step("between", "2026-12-12T17:00:00Z", "Note", { birth_step: "other" }, "Contractions picking back up"),
      step("left2", "2026-12-12T19:30:00Z", "Left for the hospital", { birth_step: "left_home" }),
      step("in2", "2026-12-12T19:50:00Z", "Checked in", { birth_step: "checked_in" }),
      step("chk2", "2026-12-12T20:00:00Z", "Check", { birth_step: "check", check: { dilation_cm: 5, effacement_pct: 80, station: -1 } }),
      step("stay2", "2026-12-12T20:15:00Z", "Staying (admitted)", { birth_step: "admitted" }),
    ], "c");

    expect(isSentHomeStep(steps[3])).toBe(true);
    // After Going home alone, no visit is active so she can log Left for hospital again.
    expect(activeVisit(steps.slice(0, 4))).toBeNull();
    // During Visit 2 (staying), Visit 2 is active.
    expect(activeVisit(steps)?.number).toBe(2);

    const grouped = groupBirthTimeline(steps);
    expect(grouped.map((item) => (item.kind === "visit" ? `Visit ${item.number} (${item.outcome}): ${item.steps.length}` : `Step: ${item.row.id}`))).toEqual([
      "Visit 1 (sent_home): 4",
      "Step: between",
      "Visit 2 (admitted): 4",
    ]);
  });

  it("opens a visit on Check -> Sent home, merges duplicate Sent home from two phones, and keeps a real Visit 2", () => {
    const tz = "Pacific/Guam";
    // Check -> Sent home with no Left/Checked in is one visit with its dilation.
    const checkThenHome = birthSteps([
      step("chk", "2026-12-12T13:00:00Z", "Check", { birth_step: "check", check: { dilation_cm: 2, dilation_to_cm: 3 } }),
      step("out", "2026-12-12T14:15:00Z", "Sent home", { birth_step: "sent_home", sent_home: { reasons: ["not_dilated_enough"] } }),
    ], "c");
    expect(groupBirthTimeline(checkThenHome).map((item) => (item.kind === "visit" ? `Visit ${item.number}:${item.steps.length}` : item.row.id))).toEqual(["Visit 1:2"]);
    expect(hospitalSummaryLines(checkThenHome, tz, undefined, { mode: "doctor_summary" }).visits).toEqual([
      "Hospital visit 1: 2–3 cm, sent home Sun 12:15 AM (not dilated enough)",
    ]);

    // Duplicate Sent home from the other phone (with no steps in between, or within 10 minutes even after a note) joins Visit 1.
    const dupHome = birthSteps([
      step("in1", "2026-12-12T13:00:00Z", "Checked in", { birth_step: "checked_in" }),
      step("chk1", "2026-12-12T13:05:00Z", "Check", { birth_step: "check", check: { dilation_cm: 2, dilation_to_cm: 3 } }),
      step("out1", "2026-12-12T14:15:00Z", "Sent home", { birth_step: "sent_home", sent_home: {} }),
      step("note", "2026-12-12T14:18:00Z", "Note", { birth_step: "other" }, "Walking to car"),
      step("out2", "2026-12-12T14:20:00Z", "Sent home", { birth_step: "sent_home", sent_home: { reasons: ["not_dilated_enough"] } }),
      // A real second trip still becomes Visit 2.
      step("left2", "2026-12-12T19:00:00Z", "Left for the hospital", { birth_step: "left_home" }),
      step("stay2", "2026-12-12T19:30:00Z", "Staying (admitted)", { birth_step: "admitted" }),
    ], "c");
    const grouped = groupBirthTimeline(dupHome);
    expect(grouped.map((item) => (item.kind === "visit" ? `Visit ${item.number} (${item.outcome}): ${item.steps.length}` : `Step: ${item.row.id}`))).toEqual([
      "Visit 1 (sent_home): 4",
      "Step: note",
      "Visit 2 (admitted): 2",
    ]);
    expect(hospitalSummaryLines(dupHome, tz, undefined, { mode: "doctor_summary" }).visits).toEqual([
      "Hospital visit 1: checked in 11:00 PM, 2–3 cm, sent home Sun 12:15 AM (not dilated enough)",
      "Hospital visit 2: left for hospital Sun 5:00 AM, staying (admitted) Sun 5:30 AM",
    ]);
  });

  it("ignores an empty latest check when an earlier check has details, and omits bare empty checks from visit lines", () => {
    const tz = "Pacific/Guam";
    const steps = birthSteps([
      step("in1", "2026-12-12T10:00:00Z", "Checked in", { birth_step: "checked_in" }),
      step("chk1", "2026-12-12T10:15:00Z", "Check", { birth_step: "check", check: { dilation_cm: 2, dilation_to_cm: 3, weight: 189, weight_unit: "lb" } }),
      step("empty", "2026-12-12T11:00:00Z", "Check", { birth_step: "check", check: {} }),
    ], "c");
    expect(latestCheck(steps)?.id).toBe("chk1");
    expect(latestCheckLine(steps, tz)).toBe("Last check: 2–3 cm at 8:15 PM");
    const summary = hospitalSummaryLines(steps, tz);
    expect(summary.visits).toEqual(["Hospital visit 1: checked in 8:00 PM, 2–3 cm, 189.0 lb"]);
    expect(summary.visits[0]).not.toContain("check 9:00 PM");

    // Falls back to the empty check only when no check has details, and omits empty visit lines.
    const onlyEmpty = birthSteps([step("only", "2026-12-12T11:00:00Z", "Check", { birth_step: "check", check: {} })], "c");
    expect(latestCheck(onlyEmpty)?.id).toBe("only");
    expect(hospitalSummaryLines(onlyEmpty, tz).visits).toEqual([]);
  });

  it("treats 'Going home' as Sent home only before the baby's birth instant, not after", () => {
    const born = new Date("2026-12-13T08:00:00Z");
    const beforeBirth = step("before", "2026-12-12T14:15:00Z", "Going home", { birth_step: "other" });
    const afterBirth = step("after", "2026-12-15T02:00:00Z", "Going home", { birth_step: "other" });
    expect(isSentHomeStep(beforeBirth, born)).toBe(true);
    expect(isSentHomeStep(afterBirth, born)).toBe(false);
    const steps = birthSteps([
      step("in", "2026-12-13T04:00:00Z", "Checked in", { birth_step: "checked_in" }),
      step("stay", "2026-12-13T05:00:00Z", "Staying (admitted)", { birth_step: "admitted" }),
      afterBirth,
    ], "c");
    const grouped = groupBirthTimeline(steps, born);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].kind === "visit" && grouped[0].outcome).toBe("admitted");
  });

  it("renders timeline, doctor summary and call sheet lines from Leon's real night with neutral wording", () => {
    // Pacific/Guam is UTC+10: Dec 12 (Sat) 11:00 PM = 2026-12-12T13:00:00Z; Dec 13 (Sun) 12:15 AM = 2026-12-12T14:15:00Z.
    const tz = "Pacific/Guam";
    const fixture = birthSteps([
      step("left1", "2026-12-12T12:40:00Z", "Left for the hospital", { birth_step: "left_home" }),
      step("in1", "2026-12-12T13:00:00Z", "Checked in", { birth_step: "checked_in" }),
      step(
        "chk1",
        "2026-12-12T13:01:00Z",
        "Check",
        { birth_step: "check", check: { dilation_cm: 2, dilation_to_cm: 3, weight: 189, weight_unit: "lb" } },
        "Still about 2-3cm dilated",
      ),
      step(
        "home1",
        "2026-12-12T14:15:00Z",
        "Sent home",
        { birth_step: "sent_home", sent_home: { reasons: ["not_dilated_enough"], instructions: "Come back when 5-1-1 or water breaks" } },
        "Told to rest and stay hydrated",
      ),
    ], "c");

    // Same-day clock for the prominent timeline line.
    const at11pm = new Date("2026-12-12T13:10:00Z");
    const chk1 = fixture.find((one) => one.id === "chk1")!;
    const home1 = fixture.find((one) => one.id === "home1")!;
    expect(latestCheckLine(fixture.slice(0, 3), tz, at11pm)).toBe("Last check: 2–3 cm at 11:01 PM");
    expect(stepTitle(chk1)).toBe("Check · 2–3 cm · 189.0 lb");
    expect(stepTitle(home1)).toBe("Sent home · Not dilated enough");

    // Doctor summary shows dilation and outcomes only (no her weight), with weekday when day differs from first step.
    const doctorSummary = hospitalSummaryLines(fixture, tz, undefined, { mode: "doctor_summary" });
    expect(doctorSummary.latestCheck).toBe("Last check: 2–3 cm at 11:01 PM");
    expect(doctorSummary.visits).toEqual([
      "Hospital visit 1: checked in 11:00 PM, 2–3 cm, sent home Sun 12:15 AM (not dilated enough). What they said to do: Come back when 5-1-1 or water breaks",
    ]);

    // Same-day steps omit weekday; next-day steps show short weekday (e.g. "Sat 1:10 AM").
    const overnight = hospitalSummaryLines([
      step("in", "2026-12-11T13:00:00Z", "Checked in", { birth_step: "checked_in" }), // Fri Dec 11 11:00 PM Guam
      step("chk", "2026-12-11T13:05:00Z", "Check", { birth_step: "check", check: { dilation_cm: 2, dilation_to_cm: 3 } }),
      step("out", "2026-12-11T15:10:00Z", "Sent home", { birth_step: "sent_home", sent_home: { reasons: ["not_dilated_enough"] } }), // Sat Dec 12 1:10 AM Guam
    ], tz, undefined, { mode: "doctor_summary" });
    expect(overnight.visits).toEqual([
      "Hospital visit 1: checked in 11:00 PM, 2–3 cm, sent home Sat 1:10 AM (not dilated enough)",
    ]);

    // Doctor summary HTML includes dilation + outcome, excludes her weight, and never judges numbers.
    const html = summaryHtml({
      stats: null,
      child: { name: "Baby", due_date: "2026-12-10" },
      timezone: tz,
      prepared: new Date("2026-12-12T14:30:00Z"),
      questions: [],
      notes: [],
      hospitalLines: selectableHospitalLines(fixture, { name: "Baby", due_date: "2026-12-10" }, tz, { active: true }),
    });
    expect(html).toContain("<h2>Hospital visits &amp; checks</h2>");
    expect(html).toContain("Last check: 2–3 cm at 11:01 PM");
    expect(html).toContain("Hospital visit 1: checked in 11:00 PM, 2–3 cm, sent home Sun 12:15 AM (not dilated enough). What they said to do: Come back when 5-1-1 or water breaks");
    expect(html).not.toContain("189.0 lb");
    expect(html).not.toMatch(/early labor|active labor|normal|abnormal|concerning|good progress|slow progress/i);

    // Call sheet keeps her weight alongside dilation + visit history.
    const callLines = hospitalCallSheetLines(fixture, "c", new Date("2026-12-12T14:30:00Z"), tz);
    expect(callLines[0]).toBe("Last check: 2–3 cm at Yesterday 11:01 PM (189.0 lb)");
    expect(callLines[1]).toContain("189.0 lb");
    const blankSheet = callSheet([], { week: 40, day: 2 }, new Date("2026-12-12T14:30:00Z"), tz);
    const text = callSheetText(blankSheet, "", undefined, callLines);
    expect(text).toContain("Pregnancy: 40 weeks 2 days");
    expect(text).toContain("Last check: 2–3 cm at Yesterday 11:01 PM (189.0 lb)");
    expect(text).toContain("Hospital visit 1:");
  });

  it("initializes check and sent_home defaults in stepWrite", () => {
    expect(stepWrite(child(null), "check", new Date("2026-12-12T13:00:00Z"), "Check").data).toEqual({ birth_step: "check", check: {} });
    expect(stepWrite(child(null), "sent_home", new Date("2026-12-12T14:15:00Z"), "Sent home").data).toEqual({ birth_step: "sent_home", sent_home: {} });
    expect(stepWrite(child(null), "admitted", new Date("2026-12-12T20:15:00Z"), "Staying (admitted)").data).toEqual({ birth_step: "admitted" });
  });

  it("classifies birth_step, water, check, and sent_home uniformly for null, empty, and non-journal rows", () => {
    for (const key of ["birth_step", "water", "check", "sent_home"] as const) {
      expect(isBirthStep({ kind: "journal", data: { [key]: undefined } as any })).toBe(false);
      expect(isBirthStep({ kind: "journal", data: { [key]: null } as any })).toBe(false);
      expect(isBirthStep({ kind: "journal", data: { [key]: "" } as any })).toBe(false);
    }
    expect(isBirthStep({ kind: "journal", data: {} })).toBe(false);
    expect(isBirthStep({ kind: "journal", data: { moment: true } })).toBe(false);
    expect(isBirthStep({ kind: "journal", data: { birth_step: "left_home" } })).toBe(true);
    expect(isBirthStep({ kind: "journal", data: { water: {} } })).toBe(true);
    expect(isBirthStep({ kind: "journal", data: { check: {} } })).toBe(true);
    expect(isBirthStep({ kind: "journal", data: { sent_home: {} } })).toBe(true);
    expect(isBirthStep({ kind: "source", data: { birth_step: "check", water: {}, check: {}, sent_home: {} } as any })).toBe(false);
    expect(isBirthStep({ kind: "question", data: { check: {} } as any })).toBe(false);
  });
});
