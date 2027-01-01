import { describe, expect, it, vi } from "vitest";
import { ageQuestion, ageWords, bornLine, checkupWhen, latestFacts, nextCheckup, pageLink } from "./age-card";
import type { BabyRecord, Child } from "./models";

const juniper = { id: "juniper", name: "Juniper", revision: 1, birth_date: "2026-12-04", due_date: null } as unknown as Child;
const today = new Date(2026, 11, 25), todayKey = "2026-12-25", zone = "Pacific/Guam";
const now = new Date("2026-12-25T06:00:00+10:00");
const row = (id: string, kind: BabyRecord["kind"], occurred_at: string, data: BabyRecord["data"] = {}, child_id = "juniper", title = ""): BabyRecord =>
  ({ id, kind, title, body: "", child_id, occurred_at, data, revision: 1, created_at: occurred_at, updated_at: occurred_at }) as BabyRecord;
const visit = (id: string, title: string, day: string) =>
  row(id, "event", `${day}T00:00:00+10:00`, { all_day: true, timezone: zone, category: "appointment", attendees: [] }, "juniper", title);

describe("the age in words", () => {
  it("says her actual age, and the question Ask opens with", () => {
    expect(ageWords(juniper, today)).toBe("3 weeks");
    expect(ageQuestion(juniper, today)).toBe("What’s common at 3 weeks for Juniper?");
    expect(ageQuestion({ ...juniper, name: "  " }, today)).toBe("What’s common at 3 weeks?");
    expect(ageQuestion({ ...juniper, birth_date: "2026-12-25" }, today)).toBe("What’s common on the first day for Juniper?");
    expect(pageLink("baby", "3 weeks")).toBe("What’s common at 3 weeks");
    expect(pageLink("school", "7 years")).toBe("Checkups and safety at 7 years");
  });
  it("names her and her birth date, with her age from the due date when she was born early", () => {
    expect(bornLine(juniper, today)).toBe("Juniper · born Dec 4");
    expect(bornLine({ ...juniper, name: "" }, today)).toBe("Born Dec 4");
    expect(bornLine({ ...juniper, birth_date: "2025-12-04" }, today)).toBe("Juniper · born Dec 4, 2025");
    const early = { ...juniper, birth_date: "2026-10-30", details: { weeks_at_birth: 34 } } as unknown as Child;
    expect(bornLine(early, today)).toMatch(/^Juniper · born Oct 30 · \d+ weeks from due date$/);
    // Before the due date, "born" is said once.
    const before = { ...juniper, details: { weeks_at_birth: 34 } } as unknown as Child;
    expect(bornLine(before, today)).toBe("Juniper · born Dec 4, 6 weeks early · due Jan 15");
    expect(bornLine({ ...before, name: "" }, today)).toBe("Born Dec 4, 6 weeks early · due Jan 15");
  });
});

describe("the next checkup", () => {
  it("is AAP's next age, suggested, until she books it", () => {
    const next = nextCheckup([], juniper, todayKey, zone);
    expect(next).toMatchObject({ title: "1-month well visit", day: "2027-01-04", onCalendar: false });
    expect(checkupWhen(next, todayKey)).toBe("Around Jan 4, 2027 · suggested by AAP");
  });
  it("is the checkup she booked, by its name, never a sick visit on a nearby date", () => {
    const booked = nextCheckup([visit("v1", "Ear check", "2026-12-28"), visit("v2", "1 month checkup", "2027-01-06")], juniper, todayKey, zone);
    expect(booked).toMatchObject({ title: "1 month checkup", day: "2027-01-06", onCalendar: true });
    expect(checkupWhen(booked, todayKey)).toBe("Booked · Jan 6, 2027");
    // Only the sick visit: the suggestion stands.
    expect(nextCheckup([visit("v1", "Ear check", "2026-12-28")], juniper, todayKey, zone).title).toBe("1-month well visit");
  });
  it("knows a suggestion already on the calendar, so it isn't offered twice", () => {
    expect(nextCheckup([visit("v3", "1-month well visit", "2027-01-04")], juniper, todayKey, zone).onCalendar).toBe(true);
  });
  it("finds the booking that is next, past an earlier one for another age", () => {
    // The first-week visit is booked after the 1-month suggestion's day, so it isn't next; the 1-month booking is.
    const next = nextCheckup([visit("v7", "First-week well visit", "2027-01-05"), visit("v8", "1-month well visit", "2027-01-06")], juniper, todayKey, zone);
    expect(next).toMatchObject({ title: "1-month well visit", day: "2027-01-06", onCalendar: true });
  });
  it("suggests nothing while the well-visit schedule isn't approved, as Well visits does", async () => {
    vi.resetModules();
    vi.doMock("./well-visits", async (load) => ({ ...(await load<typeof import("./well-visits")>()), visitsVisible: () => false }));
    try {
      const fresh = await import("./age-card");
      expect(fresh.nextCheckup([], juniper, todayKey, zone)).toEqual({ title: "Checkup with the baby’s doctor", day: null, onCalendar: false });
      expect(fresh.nextCheckup([visit("v9", "1-month well visit", "2027-01-06")], juniper, todayKey, zone).day).toBe("2027-01-06");
    } finally { vi.doUnmock("./well-visits"); vi.resetModules(); }
  });
  it("doesn't suggest a checkup she has already been to", () => {
    // The 1-month visit came early, on Dec 22: the next suggestion is the 2-month one.
    expect(nextCheckup([visit("v4", "1-month well visit", "2026-12-22")], juniper, todayKey, zone)).toMatchObject({ title: "2-month well visit", day: "2027-02-04" });
  });
  it("after the 5-year visit is the yearly checkup, with no date made up", () => {
    const seven = { ...juniper, birth_date: "2019-06-01" } as Child, yearly = nextCheckup([], seven, todayKey, zone);
    expect(yearly).toEqual({ title: "Yearly checkup", day: null, onCalendar: false });
    expect(checkupWhen(yearly, todayKey)).toBe("");
  });
  it("is a booked yearly checkup after 5, by its name", () => {
    const six = { ...juniper, birth_date: "2020-06-01" } as Child;
    expect(nextCheckup([visit("v5", "6 year checkup", "2027-01-12")], six, todayKey, zone)).toMatchObject({ title: "6 year checkup", day: "2027-01-12", onCalendar: true });
    expect(nextCheckup([visit("v6", "Dentist", "2027-01-12")], six, todayKey, zone).day).toBeNull();
  });
});

describe("right now", () => {
  const rows = [
    row("f1", "feeding", "2026-12-25T01:40:00+10:00", { method: "breast", side: "left" }),
    row("f0", "feeding", "2026-12-24T22:00:00+10:00", { method: "breast", side: "right" }),
    row("d1", "diaper", "2026-12-25T02:00:00+10:00", { type: "wet" }),
    row("d0", "diaper", "2026-12-24T23:00:00+10:00", { type: "dirty" }),
    row("s1", "sleep", "2026-12-25T00:10:00+10:00", { end_at: "2026-12-25T01:30:00+10:00" }),
    row("g1", "growth", "2026-12-20T10:00:00+10:00", { weight: 8.125, weight_unit: "lb" }),
    // Her twin's, newer: never hers.
    row("f9", "feeding", "2026-12-25T05:00:00+10:00", { method: "bottle" }, "kai"),
    row("d9", "diaper", "2026-12-25T05:10:00+10:00", { type: "both" }, "kai"),
  ];
  const facts = latestFacts(rows, juniper, now, { timeZone: zone, todayKey });
  it("gives each latest fact once, with its time and its log, and never a total", () => {
    expect(facts.map((fact) => fact.key)).toEqual(["feed", "diaper", "sleep", "weight"]);
    expect(facts.map((fact) => fact.record?.id)).toEqual(["f1", "d1", "s1", "g1"]);
    expect(facts[0].title).toBe("Last feed 1:40 AM");
    expect(facts[2].title).toBe("Awake since 1:30 AM");
    expect(facts[3]).toMatchObject({ title: "Latest weight 8\u00A0lb\u00A02\u00A0oz", detail: "Dec 20" });
    const text = facts.map((fact) => `${fact.title} ${fact.detail}`).join(" ");
    expect(text).not.toMatch(/\b\d+ (feeds?|diapers?|pee|poo)\b|today|percentile|average|normal|on track|behind/i);
  });
  it("keeps each twin to their own logs", () => {
    const kai = latestFacts(rows, { ...juniper, id: "kai" }, now, { timeZone: zone, todayKey });
    expect(kai.map((fact) => fact.record?.id)).toEqual(["f9", "d9"]);
  });
  it("says a sleep still running is asleep, and leaves feeds, diapers and sleep out for an older child", () => {
    const asleep = latestFacts([...rows, row("s2", "sleep", "2026-12-25T05:30:00+10:00")], juniper, now, { timeZone: zone, todayKey });
    expect(asleep.find((fact) => fact.key === "sleep")!.title).toBe("Asleep since 5:30 AM");
    expect(latestFacts(rows, juniper, now, { timeZone: zone, todayKey, care: false }).map((fact) => fact.key)).toEqual(["weight"]);
    expect(latestFacts([], juniper, now, { timeZone: zone, todayKey })).toEqual([]);
  });
  it("keeps a completed visit's own day for its weight, in another time zone", () => {
    // Weighed at the clinic in Guam on the birth day; the profile is in Los Angeles, where that moment is still the day before.
    const weighed = { ...row("gv", "growth", "2026-12-04T00:00:00Z", { weight: 7.5, weight_unit: "lb", event_id: "clinic" }) };
    const clinic = { title: "Newborn check", child_id: "juniper", occurred_at: "2026-12-04T00:00:00Z", data: { completed_test: true, timezone: zone } };
    const options = { timeZone: "America/Los_Angeles", todayKey };
    expect(latestFacts([weighed], juniper, now, options).find((fact) => fact.key === "weight")).toBeUndefined();
    expect(latestFacts([weighed], juniper, now, { ...options, visitInfo: (id: string) => id === "clinic" ? clinic : undefined })
      .find((fact) => fact.key === "weight")).toMatchObject({ record: { id: "gv" } });
  });
  it("shows a weight already taken at a clinic where it's a day later than here", () => {
    const at = "2026-12-04T20:00:00Z", weighed = row("gv", "growth", at, { weight: 7.5, weight_unit: "lb", event_id: "clinic" }),
      clinic = { title: "Newborn check", child_id: "juniper", occurred_at: at, data: { completed_test: true, timezone: zone } };
    expect(latestFacts([weighed], juniper, new Date("2026-12-04T21:00:00Z"), { timeZone: "America/Los_Angeles", todayKey: "2026-12-04", visitInfo: () => clinic })
      .find((fact) => fact.key === "weight")).toMatchObject({ record: { id: "gv" } });
  });
  it("compares times as moments, counts what was just tapped, and skips a weight from before the birth or still to come", () => {
    const mixed = [row("da", "diaper", "2026-12-25T02:00:00+10:00", { type: "wet" }),
      // Written in another zone, and later as a moment, though it sorts earlier as text.
      row("db", "diaper", "2026-12-24T16:30:00Z", { type: "dirty" }),
      // Tapped 30 seconds after the minute clock's last tick.
      row("fa", "feeding", "2026-12-25T06:00:30+10:00", { method: "bottle" }),
      row("gx", "growth", "2026-11-20T10:00:00+10:00", { weight: 7, weight_unit: "lb" }),
      // Dated by mistake for later than now.
      row("gf", "growth", "2026-12-25T09:00:00+10:00", { weight: 9, weight_unit: "lb" })];
    const got = latestFacts(mixed, juniper, now, { timeZone: zone, todayKey });
    expect(got.find((fact) => fact.key === "diaper")!.record!.id).toBe("db");
    expect(got.find((fact) => fact.key === "feed")!.record!.id).toBe("fa");
    expect(got.find((fact) => fact.key === "weight")).toBeUndefined();
  });
});
