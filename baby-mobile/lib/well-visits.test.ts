import { afterEach, describe, expect, it, vi } from "vitest";
import type { BabyRecord } from "./models";
import { babyVisits, pregnancyVisits, recordedShots, sameCheckup, staysWithBaby, visitDay, visitEvent, visitOnCalendar, visitsFrom, visitsVisible, wellVisits } from "./well-visits";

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
  it("counts a visit that doesn't repeat on its own date, however far off, and a repeating one over the next 400 days", () => {
    const visits = babyVisits([event("five-year", "2032-01-22T23:00:00Z"), event("monthly", "2027-03-20T23:00:00Z", { recurrence: { frequency: "monthly" } })], "kid", "2027-01-20", "2027-03-10", "Pacific/Guam");
    expect(visits.booked.filter((item) => item.event_id === "five-year")).toHaveLength(1);
    const monthly = visits.booked.filter((item) => item.event_id === "monthly");
    expect(monthly.length).toBeGreaterThanOrEqual(13);
    expect(monthly.length).toBeLessThanOrEqual(14);
  });
});

describe("pregnancyVisits", () => {
  const event = (id: string, occurred_at: string, data: object = {}, child_id: string | null = "kid", created_by = "mom") => ({ id, kind: "event", title: id, body: "", child_id, created_by, occurred_at, data: { category: "appointment", timezone: "Pacific/Guam", ...data } }) as unknown as BabyRecord;
  const born = { id: "kid", name: "A", revision: 1, due_date: "2027-01-25", birth_date: "2027-01-20", details: {} };
  const ids = (items: ReturnType<typeof pregnancyVisits>) => items.map((item) => item.event_id);

  it("keeps a visit after the due date is corrected", () => {
    const visit = event("check", "2026-12-03T01:00:00Z", { due_date_snapshot: born.due_date }, null);
    expect(ids(pregnancyVisits([visit], { ...born, due_date: "2027-02-02" }, "2027-03-10", "mom"))).toEqual(["check"]);
  });
  it.each(["p", "f"])("keeps a corrected family pregnancy for a %s visit after adding a sibling", space_id => {
    const first = { ...born, space_id: "f", due_date: "2027-01-29" };
    const next = { ...first, id: "next", birth_date: null, due_date: "2028-01-25" };
    const visit = { ...event("check", "2027-01-10T01:00:00Z", { due_date_snapshot: born.due_date }, null), space_id };
    const list = (child: typeof first | typeof next) => ids(pregnancyVisits([visit], child, "2027-03-10", "mom", "Pacific/Guam", [first, next], "p"));
    expect(list(first)).toEqual(["check"]);
    expect(list(next)).toEqual([]);
  });
  it("checks the expecting parent before ranking corrections and prefers a local tie", () => {
    const visit = { ...event("scan", "2027-01-10T01:00:00Z", { due_date_snapshot: born.due_date }, null), space_id: "p" };
    const me = { ...born, space_id: "f", due_date: "2027-02-02" };
    const other = { ...me, id: "other", space_id: "g", due_date: "2027-01-26", details: { expecting_member: "dad", expecting_confirmed: true } };
    const local = { ...me, id: "local", space_id: "p" };
    const list = (one: typeof me, children: typeof me[]) => ids(pregnancyVisits([visit], one, "2027-03-10", "mom", "Pacific/Guam", children, "p"));
    expect(list(me, [me, other])).toEqual(["scan"]);
    expect(list(other, [me, other])).toEqual([]);
    expect(list(local, [local, me])).toEqual(["scan"]);
    expect(list(me, [local, me])).toEqual([]);
  });
  it("keeps backdated and detached earlier visits off a new pregnancy", () => {
    const next = { ...born, birth_date: null, due_date: "2027-11-30" };
    const rows = [event("old", "2027-01-10T01:00:00Z", { due_date_snapshot: born.due_date }, null),
      event("backdated", "2026-12-01T01:00:00Z", { due_date_snapshot: next.due_date }, null),
      event("linked", "2026-12-01T01:00:00Z"), event("different", "2027-04-15T01:00:00Z", { due_date_snapshot: "2027-06-01" }, null)];
    expect(pregnancyVisits(rows, next, "2027-05-01", "mom", "Pacific/Guam")).toEqual([]);
  });
  it("keeps a family visit off a personal pregnancy with the same due date", () => {
    const personal = { ...born, space_id: "p" }, family = { ...born, id: "other", space_id: "f" };
    const visit = { ...event("check", "2026-12-03T01:00:00Z", { due_date_snapshot: born.due_date }, null), space_id: "f" };
    const list = (child: typeof personal) => ids(pregnancyVisits([visit], child, "2027-03-10", "mom", "Pacific/Guam", [personal, family], "p"));
    expect(list(personal)).toEqual([]);
    expect(list(family)).toEqual(["check"]);
  });
  it("counts an overnight appointment only on the side of birth where it started", () => {
    const rows = [event("night", "2027-01-19T13:00:00Z", { end: "2027-01-19T18:00:00Z" })];
    expect(ids(pregnancyVisits(rows, born, "2027-03-10", "mom", "Pacific/Guam"))).toEqual(["night"]);
    expect(babyVisits(rows, born.id, born.birth_date, "2027-03-10", "Pacific/Guam").done).toEqual([]);
  });
  it("keeps the visits from before the birth after it, newest first, and leaves the baby's own checkups to Past visits", () => {
    const rows = [event("twelve-week", "2026-07-10T23:00:00Z"), event("thirty-six-week", "2027-01-02T23:00:00Z"), event("twenty-week", "2026-09-04T23:00:00Z"),
      event("newborn", "2027-01-23T23:00:00Z"), event("shower", "2026-12-10T23:00:00Z", { category: "family" }), event("twin", "2026-11-10T23:00:00Z", {}, "other")];
    expect(ids(pregnancyVisits(rows, born, "2027-03-10", "mom", "Pacific/Guam"))).toEqual(["thirty-six-week", "twenty-week", "twelve-week"]);
  });

  it("brings in her own visits for no baby saved with this pregnancy's due date, never the other parent's once the family says who's expecting", () => {
    const mine = event("mine", "2026-12-01T23:00:00Z", { due_date_snapshot: "2027-01-25" }, null, "mom"),
      his = event("his", "2026-12-02T23:00:00Z", { due_date_snapshot: "2027-01-25" }, null, "dad"),
      dentist = event("dentist", "2026-12-03T23:00:00Z", {}, null, "mom"),
      older = event("older", "2026-12-04T23:00:00Z", { due_date_snapshot: "2024-05-01" }, null, "mom");
    expect(ids(pregnancyVisits([mine, his, dentist, older], born, "2027-03-10", "mom", "Pacific/Guam"))).toEqual(["his", "mine"]);
    const stated = { ...born, details: { expecting_member: "mom", expecting_confirmed: true } };
    expect(ids(pregnancyVisits([mine, his, dentist, older], stated, "2027-03-10", "dad", "Pacific/Guam"))).toEqual(["mine"]);
  });

  it("lists the ones already past while she's still expecting, and none from today on", () => {
    const expecting = { id: "kid", name: "B", revision: 1, due_date: "2027-04-01", birth_date: null, details: {} };
    const rows = [event("done", "2027-02-01T23:00:00Z"), event("today", "2027-03-10T01:00:00Z"), event("next", "2027-03-20T23:00:00Z")];
    expect(ids(pregnancyVisits(rows, expecting, "2027-03-10", "mom", "Pacific/Guam"))).toEqual(["done"]);
  });

  it("counts each date of a repeating visit before the birth, and none after it", () => {
    const monthly = event("monthly", "2026-10-05T23:00:00Z", { recurrence: { frequency: "monthly" } });
    const days = pregnancyVisits([monthly], born, "2027-03-10", "mom", "Pacific/Guam").map((item) => item.occurrence_start.slice(0, 10));
    expect(days).toEqual(["2027-01-05", "2026-12-05", "2026-11-05", "2026-10-05"]);
  });
});
