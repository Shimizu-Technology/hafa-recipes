import { describe, expect, it } from "vitest";
import { optimisticRecord, type BabyRecord, type Child, type Relevance } from "./models";
import {
  asksWeeksAtBirth,
  ageLine, babyAgeCard, babyAgeWeeks, bornEarlyLine, byStart, careChild, developmentDate, careLogsStarted, dueLine, matchesTiming, pregnancyProgress, profileToday, relevanceFromForm, timingChild, timingContext, timingForm,
  timingLabel, tipTopic, todayStage,
} from "./timing";
import { babyAge, glanceChild } from "./care-glance";

const today = new Date(2026, 10, 1, 9, 30);
const tip = (id: string, relevance?: Relevance | null, extra = {}): BabyRecord => optimisticRecord({
  id, kind: "source", title: id, body: "", child_id: null, occurred_at: "2026-10-20T00:00:00Z", data: { relevance, ...extra },
});

describe("pregnancy progress", () => {
  it("counts Kami's week and days to go the way the API does", () => {
    expect(pregnancyProgress("2026-12-10", today)).toEqual({ week: 34, day: 3, daysLeft: 39 });
    expect(dueLine("2026-12-10", today)).toBe("Due Dec 10 · 39 days to go");
    expect(dueLine("2026-11-02", today)).toBe("Due Nov 2 · 1 day to go");
    expect(dueLine("2026-11-01", today)).toBe("Due today · Nov 1");
    expect(dueLine("2026-10-30", today)).toBe("Due Oct 30 · 2 days past due");
    expect(pregnancyProgress("2027-08-30", today)).toMatchObject({ week: 0, day: 0 });
    expect(pregnancyProgress("not a date", today)).toBeNull();
  });
  it("is pregnant until a birth date on or before today", () => {
    expect(todayStage({ due_date: "2026-12-10" }, today)).toBe("pregnancy");
    expect(todayStage({ due_date: "2026-12-10", birth_date: "2026-11-02" }, today)).toBe("pregnancy");
    expect(todayStage({ due_date: "2026-12-10", birth_date: "2026-11-01" }, today)).toBe("baby");
    expect(todayStage({}, today)).toBe("none");
    expect(todayStage(null, today)).toBe("none");
    expect(timingContext({ due_date: "2026-12-10" }, today)).toEqual({ stage: "pregnancy", value: 34 });
    expect(timingContext({ birth_date: "2026-09-01" }, today)).toEqual({ stage: "baby", value: 8 });
    expect(babyAgeWeeks("2026-10-31", today)).toBe(0);
  });
});

describe("a stale due date, several children and the profile's day", () => {
  it("starts care logs once any child is born, not while every child is expected", () => {
    expect(careLogsStarted([{ due_date: "2026-12-10" }], today)).toBe(false);
    expect(careLogsStarted([{ due_date: "2025-12-10" }], today)).toBe(false);
    expect(careLogsStarted([{ due_date: "2026-12-10" }, { birth_date: "2019-05-01" }], today)).toBe(true);
    expect(careLogsStarted([{ due_date: "2026-12-10", birth_date: "2026-11-01" }], today)).toBe(true);
    expect(careLogsStarted([{}], today)).toBe(true);
    expect(careLogsStarted([], today)).toBe(true);
  });
  it("asks for the birth date past 44 weeks 6 days instead of showing a late week forever", () => {
    // Due 2026-09-21 → 280 + 41 = 321 days on 2026-11-01; 2026-09-28 → 314 days (44w6d), the last pregnant day.
    expect(todayStage({ due_date: "2026-09-28" }, today)).toBe("pregnancy");
    expect(pregnancyProgress("2026-09-28", today)).toMatchObject({ week: 44, day: 6 });
    expect(todayStage({ due_date: "2026-09-27" }, today)).toBe("needs_birth");
    expect(pregnancyProgress("2026-09-21", today)).toMatchObject({ week: 44, day: 6, daysLeft: -41 });
    expect(timingContext({ due_date: "2026-09-21" }, today)).toBeNull();
    expect(todayStage({ due_date: "2026-09-21", birth_date: "2026-09-20" }, today)).toBe("baby");
  });
  it("prefers the one ongoing pregnancy over older siblings, like the API, unless a child is selected", () => {
    const older: Child = { id: "ana", name: "Ana", birth_date: "2024-05-01", revision: 1 },
      isla: Child = { id: "isla", name: "Isla", due_date: "2026-12-10", revision: 1 },
      stale: Child = { id: "old", name: "Old", due_date: "2026-01-01", revision: 1 },
      state = (children: Child[], selectedChild: string | null = null) => ({ selectedChild,
        bootstrap: { generation: 1, ai_available: false, children, profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false } } });
    expect(timingChild(state([older, isla]), today)?.id).toBe("isla");
    expect(timingChild(state([older, isla], "ana"), today)?.id).toBe("ana");
    expect(timingChild(state([older, stale]), today)?.id).toBe("ana"); // ambiguous for the API: keep Today's child
    expect(timingChild(state([stale, { id: "none", name: "A", revision: 1 }]), today)?.id).toBe("old");
    expect(timingChild(state([]), today)).toBeNull();
  });
  it("logs care for the one born baby on Everything, while Today keeps the pregnancy, as the API does (#970)", () => {
    const state = (children: Child[], selectedChild: string | null = null) => ({ selectedChild,
        bootstrap: { generation: 1, ai_available: false, children, profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false } } }),
      mia: Child = { id: "mia", name: "Mia", birth_date: "2026-10-01", revision: 1 },
      lani: Child = { id: "lani", name: "Lani", due_date: "2026-12-10", revision: 1 },
      ana: Child = { id: "ana", name: "Ana", birth_date: "2024-05-01", revision: 1 };
    expect(timingChild(state([lani, mia]), today)?.id).toBe("lani");
    expect(careChild(state([lani, mia]), today)?.id).toBe("mia");
    // Choosing still wins, and with two born it's whose timing it is.
    expect(careChild(state([lani, mia], "lani"), today)?.id).toBe("lani");
    expect(careChild(state([ana, mia]), today)?.id).toBe("mia");
    expect(careChild(state([lani]), today)?.id).toBe("lani");
    expect(careChild(state([]), today)).toBeNull();
  });
  it("on Everything, picks the newborn when another baby is older, and otherwise keeps to the same rule", () => {
    const state = (children: Child[], selectedChild: string | null = null) => ({ selectedChild,
        bootstrap: { generation: 1, ai_available: false, children, profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false } } }),
      one = (id: string, birth_date: string): Child => ({ id, name: id, revision: 1, birth_date }),
      big = one("big", "2025-10-01"), bigger = one("bigger", "2024-03-01"), newborn = one("newborn", "2026-11-01"), twin = one("twin", "2026-11-01"), turned = one("turned", "2025-11-01");
    expect(timingChild(state([big, newborn]), today)?.id).toBe("newborn");
    expect(timingChild(state([newborn, big]), today)?.id).toBe("newborn");
    expect(timingChild(state([big, bigger, newborn]), today)?.id).toBe("newborn");
    // Choosing a baby still wins.
    expect(timingChild(state([big, newborn], "big"), today)?.id).toBe("big");
    // Neither is younger than the other in the way that matters: as Today shows them now.
    const asBefore = (children: Child[]) => glanceChild(state(children))?.id;
    expect(timingChild(state([big, bigger]), today)?.id).toBe(asBefore([big, bigger]));
    expect(timingChild(state([twin, newborn]), today)?.id).toBe(asBefore([twin, newborn]));
    // A first birthday today is 12 months: no longer under.
    expect(timingChild(state([big, turned]), today)?.id).toBe(asBefore([big, turned]));
    // One due still leads, as it did.
    expect(timingChild(state([big, newborn, { id: "due", name: "D", revision: 1, due_date: "2026-12-10" }]), today)?.id).toBe("due");
  });
  it("counts today in the profile's time zone, not the phone's", () => {
    // 2026-10-31 15:30 UTC is already Nov 1 in Guam (UTC+10) but still Oct 31 in Honolulu.
    const instant = new Date("2026-10-31T15:30:00Z");
    expect(profileToday(instant, "Pacific/Guam")).toEqual(new Date(2026, 10, 1));
    expect(profileToday(instant, "Pacific/Honolulu")).toEqual(new Date(2026, 9, 31));
    expect(pregnancyProgress("2026-12-10", profileToday(instant, "Pacific/Guam"))).toMatchObject({ week: 34, day: 3 });
    expect(profileToday(today, "Not/AZone")).toEqual(new Date(2026, 10, 1));
  });
});

describe("stated timing", () => {
  it("describes only what was stated, in the unit the source used", () => {
    expect(timingLabel({ stage: "pregnancy", pregnancy_week_min: 37, pregnancy_week_max: null })).toBe("From 37 weeks");
    expect(timingLabel({ pregnancy_week_min: 36, pregnancy_week_max: 38 })).toBe("36–38 weeks");
    expect(timingLabel({ pregnancy_week_min: 20, pregnancy_week_max: 20 })).toBe("Week 20");
    expect(timingLabel({ pregnancy_week_max: 13 })).toBe("Up to 13 weeks");
    expect(timingLabel({ stage: "postpartum", baby_age_min_weeks: 0, baby_age_max_weeks: 13, baby_age_unit: "months" })).toBe("0–3 months");
    expect(timingLabel({ stage: "baby", baby_age_min_weeks: 26, baby_age_unit: "months" })).toBe("From 6 months");
    expect(timingLabel({ stage: "baby", baby_age_min_weeks: 0, baby_age_max_weeks: 6, baby_age_unit: "weeks" })).toBe("0–6 weeks");
    expect(timingLabel({ stage: "pregnancy" })).toBe("During pregnancy");
    expect(timingLabel(null)).toBe("");
  });
  it("matches now and coming up with open bounds, and never mixes pregnancy and baby tips", () => {
    const now = { stage: "pregnancy" as const, value: 34 };
    const tips = [tip("tea", { pregnancy_week_min: 37 }), tip("bag", { pregnancy_week_min: 32, pregnancy_week_max: 36 }),
      tip("any", { stage: "pregnancy" }), tip("late", { pregnancy_week_min: 35 }), tip("newborn", { stage: "baby", baby_age_max_weeks: 13 }), tip("none")];
    expect(tips.filter((row) => matchesTiming(row, "now", now)).map((row) => row.id)).toEqual(["bag", "any"]);
    expect(tips.filter((row) => matchesTiming(row, "upcoming", now)).sort(byStart("pregnancy")).map((row) => row.id)).toEqual(["late", "tea"]);
    expect(tips.filter((row) => matchesTiming(row, "now", { stage: "baby", value: 2 })).map((row) => row.id)).toEqual(["newborn"]);
    expect(matchesTiming({ ...tips[1], kind: "journal" }, "now", now)).toBe(false);
  });
  it("labels a tip with her category first, then an extracted topic, never a pending AI suggestion", () => {
    const row = tip("bag", null, { topics: ["Packing"], suggested_category: { name: "Hospital bag", status: "pending" } });
    const folder = { ...tip("folder"), kind: "collection" as const, title: "Labor prep", data: { record_ids: ["bag"] } };
    expect(tipTopic(row, [folder])).toBe("Labor prep");
    expect(tipTopic(row, [])).toBe("Packing");
    expect(tipTopic({ ...row, data: { suggested_category: { name: "Hospital bag", status: "pending" } } }, [])).toBe("");
  });
});

describe("timing editor", () => {
  it("round-trips a stated range and keeps the source quote when nothing changed", () => {
    const stated: Relevance = { stage: "pregnancy", pregnancy_week_min: 37, pregnancy_week_max: null, quote: "When you get to 37 weeks", origin: "source" };
    expect(timingForm(stated)).toEqual({ stage: "pregnancy", from: "37", to: "", unit: "weeks" });
    expect(relevanceFromForm(timingForm(stated), stated)).toEqual({ relevance: expect.objectContaining({ pregnancy_week_min: 37, quote: "When you get to 37 weeks" }) });
    expect(relevanceFromForm({ ...timingForm(stated), from: "36" }, stated)).toEqual({ relevance: {
      stage: "pregnancy", pregnancy_week_min: 36, pregnancy_week_max: null, baby_age_min_weeks: null, baby_age_max_weeks: null, baby_age_unit: null, quote: null } });
  });
  it("stores baby months as weeks, keeps postpartum, clears with Any time, and explains bad input", () => {
    const months = relevanceFromForm({ stage: "baby", from: "0", to: "3", unit: "months" }, { stage: "postpartum" });
    expect(months).toEqual({ relevance: expect.objectContaining({ stage: "postpartum", baby_age_min_weeks: 0, baby_age_max_weeks: 13, baby_age_unit: "months" }) });
    expect(timingForm({ stage: "baby", baby_age_min_weeks: 0, baby_age_max_weeks: 13, baby_age_unit: "months" })).toEqual({ stage: "baby", from: "0", to: "3", unit: "months" });
    expect(relevanceFromForm({ stage: "pregnancy", from: "", to: "", unit: "weeks" })).toEqual({ relevance: expect.objectContaining({ stage: "pregnancy", pregnancy_week_min: null }) });
    expect(relevanceFromForm({ stage: "none", from: "", to: "", unit: "weeks" })).toEqual({ relevance: null });
    expect(relevanceFromForm({ stage: "pregnancy", from: "50", to: "", unit: "weeks" })).toEqual({ error: "Enter a week from 0 to 45." });
    expect(relevanceFromForm({ stage: "pregnancy", from: "3.5", to: "", unit: "weeks" })).toEqual({ error: "Enter a week from 0 to 45." });
    expect(relevanceFromForm({ stage: "baby", from: "6", to: "3", unit: "months" })).toEqual({ error: "The start needs to come before the end." });
    expect(timingForm(undefined)).toEqual({ stage: "none", from: "", to: "", unit: "months" });
  });
});

describe("babyAgeCard", () => {
  const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 15);
  it("counts week 1 from the birth day, through week 12", () => {
    expect(babyAgeCard("2026-12-10", at(2026, 12, 10))).toEqual({ unit: "week", age: 1 });
    expect(babyAgeCard("2026-12-10", at(2026, 12, 16))).toEqual({ unit: "week", age: 1 });
    expect(babyAgeCard("2026-12-10", at(2026, 12, 17))).toEqual({ unit: "week", age: 2 });
    expect(babyAgeCard("2026-12-10", at(2027, 3, 3))).toEqual({ unit: "week", age: 12 }); // Day 83.
  });
  it("moves to month 3 after week 12, before three full months have passed, then counts completed months", () => {
    expect(babyAgeCard("2026-12-10", at(2027, 3, 4))).toEqual({ unit: "month", age: 3 }); // Day 84.
    expect(babyAgeCard("2026-12-10", at(2027, 4, 9))).toEqual({ unit: "month", age: 3 });
    expect(babyAgeCard("2026-12-10", at(2027, 4, 10))).toEqual({ unit: "month", age: 4 });
  });
  it("turns the month on the last day of a shorter month", () => {
    expect(babyAgeCard("2026-10-31", at(2027, 2, 27))).toEqual({ unit: "month", age: 3 });
    expect(babyAgeCard("2026-10-31", at(2027, 2, 28))).toEqual({ unit: "month", age: 4 });
  });
  it("stops after 24 months, and has nothing for a date in the future or no date", () => {
    expect(babyAgeCard("2026-12-10", at(2029, 1, 9))).toEqual({ unit: "month", age: 24 });
    expect(babyAgeCard("2026-12-10", at(2029, 1, 10))).toBeNull();
    expect(babyAgeCard("2026-12-10", at(2026, 12, 9))).toBeNull();
    expect(babyAgeCard("", at(2026, 12, 9))).toBeNull();
  });
});

describe("a baby born early", () => {
  const at = (key: string) => new Date(`${key}T09:30:00`);
  const baby = (weeks?: number | null, due: string | null = null, birth = "2026-11-01") =>
    ({ birth_date: birth, due_date: due, details: weeks === undefined ? {} : { weeks_at_birth: weeks } });
  it("counts from the day she'd have been 40 weeks, under 37 whole weeks only", () => {
    expect(developmentDate(baby(34), at("2026-12-26"))).toBe("2026-12-13");
    expect(developmentDate(baby(36), at("2026-12-26"))).toBe("2026-11-29");
    expect(developmentDate(baby(37), at("2026-12-26"))).toBeNull();
    expect(developmentDate(baby(22), at("2026-12-26"))).toBe("2027-03-07");
  });
  it("uses the due date to the day when that's all there is: 36 weeks 6 days counts, 37 weeks doesn't", () => {
    expect(developmentDate(baby(undefined, "2026-11-23"), at("2026-12-26"))).toBe("2026-11-23");
    expect(developmentDate(baby(undefined, "2026-11-22"), at("2026-12-26"))).toBeNull();
    // Weeks decide, so 37 weeks stays term whatever the due date says.
    expect(developmentDate(baby(37, "2026-11-23"), at("2026-12-26"))).toBeNull();
  });
  it("takes the saved due date's day when it agrees with the weeks, and counts from birth when they disagree", () => {
    expect(developmentDate(baby(34, "2026-12-15"), at("2026-12-26"))).toBe("2026-12-15");
    expect(developmentDate(baby(34, "2026-11-05"), at("2026-12-26"))).toBeNull();
    expect(developmentDate(baby(34, "2026-10-20"), at("2026-12-26"))).toBeNull(); // Due before the birth.
    expect(developmentDate(baby(undefined, "2026-10-20"), at("2026-12-26"))).toBeNull();
  });
  it("holds the due date to the same limits as the weeks, and says how early by the date it shows", () => {
    expect(developmentDate(baby(22, "2027-03-21"), at("2026-12-26"))).toBeNull(); // 20 weeks by the due date.
    expect(developmentDate(baby(36, "2026-11-15"), at("2026-11-02"))).toBeNull(); // 38 weeks by the due date.
    expect(ageLine(baby(34, "2026-11-29"), at("2026-11-02"))).toBe("1 day old · born 4 weeks early · due Nov 29");
    expect(ageLine(baby(undefined, "2026-11-23"), at("2026-11-02"))).toBe("1 day old · born 3 weeks early · due Nov 23");
  });
  it("leaves out what can't be right or isn't there", () => {
    for (const child of [baby(21), baby(45), baby(33.5), baby(null), baby(undefined), baby(undefined, "2027-03-08"),
      { ...baby(34), birth_date: null }, { ...baby(34), birth_date: "2027-01-02" }, null])
      expect(developmentDate(child, at("2026-12-26"))).toBeNull();
  });
  it("reads as the age from the due date, and before that day as how early with the due date", () => {
    expect(ageLine(baby(34), at("2026-11-01"))).toBe("Born today, 6 weeks early · due Dec 13");
    expect(ageLine(baby(34), at("2026-12-01"))).toBe("4 weeks old · born 6 weeks early · due Dec 13");
    expect(ageLine(baby(34), at("2026-12-13"))).toBe("6 weeks old · due date today");
    expect(ageLine(baby(34), at("2026-12-14"))).toBe("6 weeks old · 1 day from due date");
    expect(ageLine(baby(34), at("2027-01-24"))).toBe("2 months old · 6 weeks from due date");
    expect(ageLine(baby(34), at("2027-06-01"))).toBe("7 months old · 5 months from due date");
  });
  it("stops on the second birthday, as the age under their name turns to years", () => {
    expect(bornEarlyLine(baby(30, null, "2025-01-10"), at("2027-01-09"))).toBe("21 months from due date");
    expect(bornEarlyLine(baby(30, null, "2025-01-10"), at("2027-01-10"))).toBe("");
    expect(ageLine(baby(30, null, "2025-01-10"), at("2027-01-10"))).toBe("2 years old");
    expect(developmentDate(baby(30, null, "2024-02-29"), at("2026-02-28"))).toBe("2024-05-09");
    expect(developmentDate(baby(30, null, "2024-02-29"), at("2026-03-01"))).toBeNull();
  });
  it("counts from the calendar day for a birth on the 31st, over a short month's end", () => {
    const end = baby(36, null, "2026-01-31");
    expect(developmentDate(end, at("2026-02-01"))).toBe("2026-02-28");
    expect(bornEarlyLine(end, at("2026-04-28"))).toBe("8 weeks from due date");
    expect(bornEarlyLine(end, at("2026-05-28"))).toBe("3 months from due date");
  });
  it("keeps calendar days over a clock change, on the family's day", () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const early = baby(30, null, "2026-02-20");
      expect(developmentDate(early, new Date(2026, 3, 30, 23, 30))).toBe("2026-05-01");
      expect(bornEarlyLine(early, new Date(2026, 4, 1, 0, 30))).toBe("due date today");
      // Already May 1 in Guam while it's still April 30 in New York.
      const guam = profileToday(new Date("2026-04-30T15:30:00Z"), "Pacific/Guam");
      expect(bornEarlyLine(early, new Date("2026-04-30T15:30:00Z"))).toBe("born 10 weeks early · due May 1");
      expect(bornEarlyLine(early, guam)).toBe("due date today");
    } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
  });
  it("is each twin's own", () => {
    const first = { ...baby(32), name: "Juniper" }, second = { ...baby(null), name: "Twin" };
    expect(ageLine(first, at("2027-01-01"))).toBe("2 months old · 5 days from due date");
    expect(ageLine(second, at("2027-01-01"))).toBe("2 months old");
  });
  it("changes nothing for a baby born at term", () => {
    for (const child of [baby(39), baby(37, "2026-11-10"), baby(undefined, "2026-11-05"), baby(undefined)])
      for (const day of ["2026-11-01", "2026-12-26", "2027-08-01"])
        expect(ageLine(child, at(day))).toBe(babyAge(child, at(day)));
  });
});

describe("asking for weeks at birth", () => {
  const born = { birth_date: "2026-12-04", due_date: null, details: {} } as unknown as Child, today = new Date(2026, 11, 25);
  it("asks only where the weeks would change something", () => {
    expect(asksWeeksAtBirth(born, today)).toBe(true);
    // A saved due date already says whether she came early, so the weeks add nothing for a term baby.
    expect(asksWeeksAtBirth({ ...born, due_date: "2026-12-06" }, today)).toBe(false);
    expect(asksWeeksAtBirth({ ...born, details: { weeks_at_birth: 39 } }, today)).toBe(false);
    expect(asksWeeksAtBirth({ ...born, birth_date: "2027-01-10" }, today)).toBe(false);
    expect(asksWeeksAtBirth({ ...born, birth_date: "2024-06-01" }, today)).toBe(false);
  });
});
