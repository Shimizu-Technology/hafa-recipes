import { afterEach, describe, expect, it, vi } from "vitest";
import type { BabyRecord } from "./models";
import { babyVisits, recordedShots, sameCheckup, staysWithBaby, visitDay, visitEvent, visitOnCalendar, visitsFrom, visitsVisible, wellVisits } from "./well-visits";

afterEach(() => vi.unstubAllGlobals());
const shot = (id: string, at: string, over: Partial<BabyRecord> = {}): BabyRecord =>
  ({ id, kind: "custom", title: "A shot", body: "", child_id: "kid", occurred_at: at, data: { label: "Shot" }, revision: 1, created_at: at, updated_at: at, ...over });

describe("the schedule as bundled", () => {
  it("has AAP's ages from the plan, in order", () => {
    expect(wellVisits.visits.map((visit) => visit.age)).toEqual(["3 to 5 days", "1 month", "2 months", "4 months", "6 months", "9 months", "12 months", "15 months", "18 months", "2 years", "2½ years", "3 years", "4 years", "5 years"]);
  });
  it("holds no vaccine schedule of its own, only links to both", () => {
    expect(wellVisits.vaccine_links.aap.url).toMatch(/^https:\/\/www\.healthychildren\.org\//);
    expect(wellVisits.vaccine_links.cdc.url).toMatch(/^https:\/\/www\.cdc\.gov\//);
    expect(JSON.stringify(wellVisits.visits)).not.toMatch(/vaccin|shot|hepatitis|mmr|dtap/i);
  });
  it("releases reviewed ages and keeps the unapproved gate in release and development", () => {
    expect(wellVisits.approved).toBe(true);
    expect(visitsVisible()).toBe(true);
    vi.stubGlobal("__DEV__", false);
    expect(visitsVisible(true, { approved: false })).toBe(false);
    vi.stubGlobal("__DEV__", true);
    expect(visitsVisible(false, { approved: false })).toBe(false);
    expect(visitsVisible(true, { approved: false })).toBe(true);
  });
});

describe("suggested days", () => {
  const visit = (id: string) => wellVisits.visits.find((one) => one.id === id)!;
  it("sorts the first-week window by its last day, and the rest by completed months", () => {
    expect(visitDay("2026-12-10", visit("3-5-days"))).toBe("2026-12-15");
    expect(visitDay("2026-12-30", visit("3-5-days"))).toBe("2027-01-04");
    expect(visitDay("2026-12-10", visit("2-months"))).toBe("2027-02-10");
    expect(visitDay("2026-12-10", visit("5-years"))).toBe("2031-12-10");
  });
  it("lands on a shorter month's last day", () => {
    expect(visitDay("2026-12-31", visit("2-months"))).toBe("2027-02-28");
    expect(visitDay("2026-10-31", visit("4-months"))).toBe("2027-02-28");
  });
  it("splits past from upcoming, with today upcoming", () => {
    const { upcoming, past } = visitsFrom("2026-12-10", "2027-02-10");
    expect(past.map((one) => one.visit.id)).toEqual(["3-5-days", "1-month"]);
    expect(upcoming[0].visit.id).toBe("2-months");
  });
  it("becomes an all-day appointment for this child, at that day's midnight", () => {
    expect(visitEvent(visit("2-months"), "kid", "2027-02-10", "Pacific/Guam")).toEqual({ title: "2-month well visit", child_id: "kid", occurred_at: new Date("2027-02-09T14:00:00.000Z"), data: { all_day: true, timezone: "Pacific/Guam", category: "appointment", attendees: [] } });
  });
  it("knows when this child's calendar already has it, and not another child's", () => {
    const added = { ...shot("v", "2027-02-09T14:00:00.000Z"), kind: "event" as const, title: "2-month well visit" };
    expect(visitOnCalendar([added], visit("2-months"), "kid")).toBe(true);
    expect(visitOnCalendar([added], visit("2-months"), "sister")).toBe(false);
    expect(visitOnCalendar([added], visit("4-months"), "kid")).toBe(false);
  });
});

it("keeps a milestone and a shot with their baby, and leaves other custom entries free to move", () => {
  expect(staysWithBaby({ kind: "milestone", data: {} })).toBe(true);
  expect(staysWithBaby({ kind: "custom", data: { label: "Shot" } })).toBe(true);
  expect(staysWithBaby({ kind: "custom", data: { label: "Bath" } })).toBe(false);
  expect(staysWithBaby({ kind: "journal", data: {} })).toBe(false);
});

describe("sameCheckup (#909 Q4)", () => {
  const two = { title: "2-month well visit" }, first = { title: "First-week well visit" };
  it("matches the same name, or the same age with a checkup's words", () => {
    expect(sameCheckup("2-month well visit", two)).toBe(true);
    expect(sameCheckup(" 2-MONTH well visit ", two)).toBe(true);
    expect(sameCheckup("2 month checkup", two)).toBe(true);
    expect(sameCheckup("Lani's 2 months check-up", two)).toBe(true);
    expect(sameCheckup("First week checkup", first)).toBe(true);
    expect(sameCheckup("Newborn check-up", first)).toBe(true);
    expect(sameCheckup("2.5 year checkup", { title: "2½-year well visit" })).toBe(true);
    expect(sameCheckup("2 1/2 year well child", { title: "2½-year well visit" })).toBe(true);
  });
  it("never matches by date or a nearby age alone", () => {
    expect(sameCheckup("Sick visit", two)).toBe(false);
    expect(sameCheckup("2-month shots", two)).toBe(false);
    expect(sameCheckup("4 month checkup", two)).toBe(false);
    expect(sameCheckup("12 month checkup", { title: "1-month well visit" })).toBe(false);
    expect(sameCheckup("2.5 year checkup", { title: "5-year well visit" })).toBe(false);
    expect(sameCheckup("2 month old not feeling well", two)).toBe(false);
    expect(sameCheckup("2,5 year checkup", { title: "5-year well visit" })).toBe(false);
  });
  it("matches a decimal comma as a half", () => {
    expect(sameCheckup("2,5 year checkup", { title: "2½-year well visit" })).toBe(true);
  });
  it("never calls a check of one thing, or a sick visit, the checkup", () => {
    const newborn = { title: "First-week well visit" };
    for (const title of ["Newborn weight check", "Newborn bilirubin check", "Newborn jaundice check", "Newborn jaundice checkup", "Newborn weight check-up"]) expect(sameCheckup(title, newborn)).toBe(false);
    for (const title of ["2 month ear check", "2 month fever check", "2 month sick checkup", "2 month checkup follow-up", "2 month cough check up", "2 month rash checkup", "2 month ill visit checkup"]) expect(sameCheckup(title, two)).toBe(false);
    expect(sameCheckup("2 month checkup", two)).toBe(true);
    expect(sameCheckup("2 month well check", two)).toBe(true);
  });
});

describe("babyVisits (#909 Q4)", () => {
  const event = (id: string, occurred_at: string, data: object = {}) => ({ id, kind: "event", title: id, body: "", child_id: "kid", occurred_at, data: { category: "appointment", timezone: "Pacific/Guam", ...data } }) as unknown as BabyRecord;
  it("lists a completed test today in history and keeps tomorrow’s booking", () => {
    const visits = babyVisits([event("test", "2027-03-10T01:00:00Z", { completed_test: true }), event("next", "2027-03-11T01:00:00Z")],
      "kid", "2027-01-20", "2027-03-10", "Pacific/Guam");
    expect(visits.done.map(item => item.event_id)).toEqual(["test"]);
    expect(visits.booked.map(item => item.event_id)).toEqual(["next"]);
  });
  it("counts a visit that doesn't repeat on its own date, however far off, and a repeating one over the next 400 days", () => {
    const visits = babyVisits([event("five-year", "2032-01-22T23:00:00Z"), event("monthly", "2027-03-20T23:00:00Z", { recurrence: { frequency: "monthly" } })], "kid", "2027-01-20", "2027-03-10", "Pacific/Guam");
    expect(visits.booked.filter((item) => item.event_id === "five-year")).toHaveLength(1);
    const monthly = visits.booked.filter((item) => item.event_id === "monthly");
    expect(monthly.length).toBeGreaterThanOrEqual(13);
    expect(monthly.length).toBeLessThanOrEqual(14);
  });
});
