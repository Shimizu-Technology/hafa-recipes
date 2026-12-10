import { expect, it } from "vitest";
import { careSummary, defaultChild, duration, friendlyDate, friendlyTime, timeAgo } from "./care-format";

const now = new Date(2026, 9, 20, 18, 30);
const at = (day: number, hour: number, min = 0) => new Date(2026, 9, day, hour, min).toISOString();

it("summarizes feeds with method, side, amount and duration and never shows empty values", () => {
  expect(careSummary("feeding", { method: "breast", side: "left", duration_minutes: 15 }, at(20, 18))).toBe(
    "Breastfeeding · Left side · 15 min"
  );
  expect(careSummary("feeding", { method: "bottle", amount: 4, unit: "oz", side: "left" }, at(20, 18))).toBe(
    "Bottle · 4 oz"
  );
  expect(careSummary("feeding", { method: "other", amount: null, duration_minutes: null }, at(20, 18))).toBe("Feeding");
  expect(careSummary("feeding", { method: "bottle", amount: 90 }, at(20, 18))).toBe("Bottle · 90 mL");
});

it("shows open sleep as happening now and finished sleep as a duration", () => {
  expect(careSummary("sleep", {}, at(20, 17, 48), now)).toBe("Sleeping now · 42 min");
  expect(careSummary("sleep", {}, at(20, 18, 31), now)).toBe("Sleeping now · just started");
  expect(careSummary("sleep", {}, at(20, 21), now)).toMatch(/^Sleep starts /);
  expect(careSummary("sleep", { end_at: at(20, 15, 20) }, at(20, 14), now)).toBe("Slept 1 h 20 min");
  expect(careSummary("sleep", {}, at(18, 9), now)).toMatch(/^Sleep not ended · started /);
  expect(careSummary("sleep", {}, "not a date", now)).toBe("Sleep in progress");
  expect(careSummary("sleep", { end_at: "bad" }, at(20, 14), now)).toBe("Sleep recorded");
  expect(duration(Number.NaN)).toBe("");
  expect(careSummary("diaper", { type: "both" }, at(20, 18))).toBe("Diaper · Pee and poo");
  expect(careSummary("diaper", { type: "dirty", color: "green" }, at(20, 18))).toBe("Diaper · Poo · Green");
  expect(careSummary("diaper", { type: "dirty", color: null }, at(20, 18))).toBe("Diaper · Poo");
  expect(careSummary("feeding", { method: "bottle", contents: "formula", amount: 3, unit: "oz" }, at(20, 18))).toBe("Bottle · Formula · 3 oz");
  expect(careSummary("diaper", {}, at(20, 18))).toBe("Diaper");
});

it("shows poo texture after colour and keeps an Other note in the care summary", () => {
  expect(careSummary("diaper", { type: "dirty", color: "yellow", texture: "seedy" }, at(20, 18))).toBe("Diaper · Poo · Yellow · Seedy");
  expect(careSummary("diaper", { type: "both", texture: "other", texture_note: "stringy" }, at(20, 18))).toBe("Diaper · Pee and poo · Other: stringy");
  expect(careSummary("diaper", { type: "dirty", texture: "other" }, at(20, 18))).toBe("Diaper · Poo · Other");
  expect(careSummary("diaper", { type: "wet", texture: "other", texture_note: "stringy" }, at(20, 18))).toBe("Diaper · Pee");
});

it("formats durations, relative and calendar times for quick scanning", () => {
  expect(duration(-3)).toBe("0 min");
  expect(duration(60)).toBe("1 h");
  expect(duration(0.4)).toBe("under 1 min");
  expect(timeAgo(at(20, 16, 20), now)).toBe("2 h 10 min ago");
  expect(timeAgo(at(20, 18, 30), now)).toBe("just now");
  // Compare against the host locale's own formatting so the tests pass in any locale.
  const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  expect(friendlyTime(at(20, 6), now)).toBe(time(at(20, 6)));
  expect(friendlyTime(at(19, 23, 40), now)).toBe(`Yesterday ${time(at(19, 23, 40))}`);
  const day = new Date(at(18, 9, 15)).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  expect(friendlyTime(at(18, 9, 15), now)).toBe(`${day}, ${time(at(18, 9, 15))}`);
  expect(friendlyTime("2025-01-02T10:00:00.000Z", now)).toContain("2025");
  expect(friendlyDate("2026-10-20")).toBe(
    new Date(2026, 9, 20).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })
  );
});

it("puts a new event on the baby once born, and on the parent while expecting", () => {
  const born = { id: "mia", birth_date: "2026-12-10" }, bump = { id: "bump", birth_date: null };
  expect(defaultChild("event", null, [born])).toBe("mia");
  expect(defaultChild("event", "bump", [bump])).toBeNull();
  expect(defaultChild("event", null, [bump])).toBeNull();
  // Twins: the one selected, or she chooses.
  const twin = { id: "noa", birth_date: "2026-12-10" };
  expect(defaultChild("event", "noa", [born, twin])).toBe("noa");
  expect(defaultChild("event", null, [born, twin])).toBeNull();
  // An older one born and the next on the way, with the pregnancy selected: her own visit.
  expect(defaultChild("event", "bump", [born, bump])).toBeNull();
  // A birth date still ahead of the family's today isn't a born baby; on the day it is.
  expect(defaultChild("event", null, [born], "2026-12-09")).toBeNull();
  expect(defaultChild("event", null, [born], "2026-12-10")).toBe("mia");
});
it("under Everything with a baby and a pregnancy, files care under the one born (#970)", () => {
  const born = { id: "mia", birth_date: "2026-12-01" }, bump = { id: "bump", birth_date: null };
  for (const kind of ["feeding", "sleep", "diaper"] as const) expect(defaultChild(kind, null, [bump, born], "2026-12-10")).toBe("mia");
  // The pregnancy selected stays hers to choose; two born babies, or a birth date still ahead, are hers to choose too.
  expect(defaultChild("diaper", "bump", [bump, born], "2026-12-10")).toBe("bump");
  expect(defaultChild("diaper", null, [born, { id: "noa", birth_date: "2026-12-01" }, bump], "2026-12-10")).toBeNull();
  expect(defaultChild("diaper", null, [{ id: "soon", birth_date: "2026-12-20" }, bump], "2026-12-10")).toBeNull();
  // Not a journal entry: that stays general.
  expect(defaultChild("journal", null, [bump, born], "2026-12-10")).toBeNull();
});
it("files care under a baby by default while general notes stay general", () => {
  const kids = [{ id: "a" }, { id: "b" }];
  expect(defaultChild("feeding", null, [{ id: "a" }])).toBe("a");
  expect(defaultChild("sleep", "removed", [{ id: "a" }])).toBe("a");
  expect(defaultChild("diaper", "b", kids)).toBe("b");
  // With several babies and none selected, the parent chooses.
  expect(defaultChild("feeding", null, kids)).toBeNull();
  expect(defaultChild("journal", null, kids)).toBeNull();
  expect(defaultChild("journal", "b", kids)).toBe("b");
  expect(defaultChild("sleep", null, [])).toBeNull();
});

it("says times and days on the family's clock when it has one", () => {
  const moment = new Date("2026-11-04T03:00:00.000Z");
  expect(friendlyTime("2026-11-04T02:00:00.000Z", moment, "Asia/Tokyo")).toMatch(/^11:00.AM$/);
  // Still the 3rd in UTC and already the 4th in Tokyo.
  expect(friendlyTime("2026-11-03T15:30:00.000Z", new Date("2026-11-03T16:00:00.000Z"), "Asia/Tokyo")).toMatch(/^12:30.AM$/);
  expect(friendlyTime("2026-11-03T14:00:00.000Z", moment, "Asia/Tokyo")).toMatch(/^Yesterday 11:00.PM$/);
  expect(friendlyTime("2026-11-04T02:00:00.000Z", moment, "Not/AZone")).not.toBe("");
});
