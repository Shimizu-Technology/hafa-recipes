import { expect, it } from "vitest";
import { dots, birthMeasureLines, bothUnits, bottleIn, bottleNote, bottleTotal, bottleUnit, careSummary, defaultChild, duration, friendlyDate, friendlyTime, shortHours, timeAgo } from "./care-format";

const now = new Date(2026, 9, 20, 18, 30);
const at = (day: number, hour: number, min = 0) => new Date(2026, 9, day, hour, min).toISOString();

it("summarizes feeds with method, side, amount and duration and never shows empty values", () => {
  expect(careSummary("feeding", { method: "breast", side: "left", duration_minutes: 15 }, at(20, 18))).toBe(
    "Breastfeeding · Left side · 15\u00A0min"
  );
  expect(careSummary("feeding", { method: "bottle", amount: 4, unit: "oz", side: "left" }, at(20, 18))).toBe(
    "Bottle · 4\u00A0oz"
  );
  expect(careSummary("feeding", { method: "other", amount: null, duration_minutes: null }, at(20, 18))).toBe("Feeding");
  expect(careSummary("feeding", { method: "bottle", amount: 90 }, at(20, 18))).toBe("Bottle · 90\u00A0mL");
});

it("shows open sleep as happening now and finished sleep as a duration", () => {
  expect(careSummary("sleep", {}, at(20, 17, 48), now)).toBe("Sleeping now · 42\u00A0min");
  expect(careSummary("sleep", {}, at(20, 18, 31), now)).toBe("Sleeping now · just started");
  expect(careSummary("sleep", {}, at(20, 21), now)).toMatch(/^Sleep starts /);
  expect(careSummary("sleep", { end_at: at(20, 15, 20) }, at(20, 14), now)).toBe("Slept 1\u00A0h 20\u00A0min");
  expect(careSummary("sleep", {}, at(18, 9), now)).toMatch(/^Sleep not ended · started /);
  expect(careSummary("sleep", {}, "not a date", now)).toBe("Sleep in progress");
  expect(careSummary("sleep", { end_at: "bad" }, at(20, 14), now)).toBe("Sleep recorded");
  expect(duration(Number.NaN)).toBe("");
  expect(careSummary("diaper", { type: "both" }, at(20, 18))).toBe("Diaper · Pee and poo");
  expect(careSummary("diaper", { type: "dirty", color: "green" }, at(20, 18))).toBe("Diaper · Poo · Green");
  expect(careSummary("diaper", { type: "dirty", color: null }, at(20, 18))).toBe("Diaper · Poo");
  expect(careSummary("feeding", { method: "bottle", contents: "formula", amount: 3, unit: "oz" }, at(20, 18))).toBe("Bottle · Formula · 3\u00A0oz");
  expect(careSummary("diaper", {}, at(20, 18))).toBe("Diaper");
});

it("shows poo texture after colour and keeps an Other note in the care summary", () => {
  expect(careSummary("diaper", { type: "dirty", color: "yellow", texture: "seedy" }, at(20, 18))).toBe("Diaper · Poo · Yellow · Seedy");
  expect(careSummary("diaper", { type: "both", texture: "other", texture_note: "stringy" }, at(20, 18))).toBe("Diaper · Pee and poo · Other: stringy");
  expect(careSummary("diaper", { type: "dirty", texture: "other" }, at(20, 18))).toBe("Diaper · Poo · Other");
  expect(careSummary("diaper", { type: "wet", texture: "other", texture_note: "stringy" }, at(20, 18))).toBe("Diaper · Pee");
});

it("formats durations, relative and calendar times for quick scanning", () => {
  expect(duration(-3)).toBe("0\u00A0min");
  expect(duration(60)).toBe("1\u00A0h");
  expect(duration(0.4)).toBe("under 1\u00A0min");
  expect(timeAgo(at(20, 16, 20), now)).toBe("2\u00A0h 10\u00A0min ago");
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

it("says a birth measurement in both systems, pounds and inches first, with the value she gave exactly as stored", () => {
  expect(birthMeasureLines({ weight: 7.5, weight_unit: "lb", length: 20, length_unit: "in", head: 13.5, head_unit: "in" }))
    .toEqual(["7 lb 8 oz · about 3,400 g", "20 in · about 50.8 cm", "Head 13.5 in · about 34.3 cm"]);
  // A tenth of an ounce, as she typed it, stays; the grams worked out from it go to the nearest 10.
  expect(bothUnits("weight", 7.99375, "lb")).toBe("7 lb 15.9 oz · about 3,630 g");
  expect(bothUnits("weight", 7.5025, "lb")).toBe("7 lb 8.04 oz · about 3,400 g");
  expect(bothUnits("weight", 7.9999, "lb")).toContain("7 lb 15.9984 oz");
  expect(bothUnits("weight", 8, "lb")).toContain("8 lb 0 oz");
  // Kilograms read back as the grams the hospital wrote, to the gram; the pounds beside them are whole ounces.
  expect(bothUnits("weight", 3.45674, "kg")).toContain("3,456.74 g");
  expect(bothUnits("weight", 4.015, "kg")).toContain("4,015 g");
  expect(bothUnits("weight", 3.456, "kg")).toBe("About 7 lb 10 oz · 3,456 g");
  expect(bothUnits("length", 50.5, "cm")).toBe("About 19.9 in · 50.5 cm");
});

it("carries a worked-out 16th ounce into the pound, never 7 lb 16 oz", () => {
  // 3.615 kg is 127.5 oz.
  expect(bothUnits("weight", 3.615, "kg")).toBe("About 8 lb 0 oz · 3,615 g");
  expect(bothUnits("weight", 3.6, "kg")).toBe("About 7 lb 15 oz · 3,600 g");
});

it("leaves out what wasn't measured, and works out nothing for a unit it doesn't know", () => {
  expect(birthMeasureLines({ length: 51, length_unit: "cm" })).toEqual(["About 20.1 in · 51 cm"]);
  expect(birthMeasureLines({ weight: 0, weight_unit: "lb", head: null })).toEqual([]);
  expect(bothUnits("head", 13, "mm")).toBe("Head 13 mm");
});

it("writes a bottle total in one unit, the one used most, with the other in brackets", () => {
  expect(bottleTotal({ ml: 2580, oz: 20 })).toEqual({ text: "about 3,180\u00A0mL (106\u00A0oz)", spoken: "about 3,180 milliliters, or 106 ounces", converted: true });
  expect(bottleTotal({ ml: 60, oz: 18 })).toEqual({ text: "about 20\u00A0oz (600\u00A0mL)", spoken: "about 20 ounces, or 600 milliliters", converted: true });
  expect(bottleUnit({ ml: 2580, oz: 20 })).toBe("mL");
  expect(bottleUnit({ ml: 60, oz: 18 })).toBe("oz");
  expect(bottleUnit({ ml: 30, oz: 1 })).toBe("mL");
});
it("keeps a newborn's tenth of a mL as logged, and ties mL and oz in whole tenths", () => {
  expect(bottleTotal({ ml: 2.5, oz: 0 })).toEqual({ text: "2.5\u00A0mL", spoken: "2.5 milliliters", converted: false });
  expect(bottleTotal({ ml: 0.4, oz: 0 })?.text).toBe("0.4\u00A0mL");
  expect(bottleTotal({ ml: 2.5, oz: 0 }, "oz")?.text).toBe("about 0.1\u00A0oz (2.5\u00A0mL)");
  expect(bottleTotal({ ml: 1234.5, oz: 0 })?.text).toBe("1,234.5\u00A0mL");
  // Converted mL stay whole.
  expect(bottleTotal({ ml: 0, oz: 3.3 }, "mL")?.text).toBe("about 99\u00A0mL (3.3\u00A0oz)");
  // Some milk never reads as 0 after converting.
  expect(bottleTotal({ ml: 1.4, oz: 0 }, "oz")?.text).toBe("about 0.1\u00A0oz (1.4\u00A0mL)");
  expect(bottleTotal({ ml: 0.1, oz: 0.01 }, "mL")?.text).toBe("about 1\u00A0mL (0.1\u00A0oz)");
  expect(bottleUnit({ ml: 249, oz: 8.3 })).toBe("mL");
  expect(bottleUnit({ ml: 9, oz: 0.1 + 0.2 })).toBe("mL");
});
it("keeps a bottle total logged in one unit exact, with nothing to bracket", () => {
  expect(bottleTotal({ ml: 2580, oz: 0 })).toEqual({ text: "2,580\u00A0mL", spoken: "2,580 milliliters", converted: false });
  expect(bottleTotal({ ml: 0, oz: 4.5 })).toEqual({ text: "4.5\u00A0oz", spoken: "4.5 ounces", converted: false });
  expect(bottleTotal({ ml: 0, oz: 1 })?.spoken).toBe("1 ounce");
  expect(bottleTotal({ ml: 0, oz: 0 })).toBeNull();
});
it("converts a total into a unit chosen for a wider range, keeping what was logged in brackets", () => {
  expect(bottleTotal({ ml: 0, oz: 18 }, "mL")).toEqual({ text: "about 540\u00A0mL (18\u00A0oz)", spoken: "about 540 milliliters, or 18 ounces", converted: true });
  expect(bottleNote).toBe("Some bottles were in oz and some in mL, so totals count 1\u00A0oz as about 30\u00A0mL.");
});

it("caps a bar with the same number its spoken total gives once a day mixes mL and oz", () => {
  const cap = (ml: number, oz: number, unit: "mL" | "oz") => bottleIn({ ml, oz }, unit).text;
  expect(bottleTotal({ ml: 70, oz: 10 }, "oz")!.text).toBe("about 12\u00A0oz (370\u00A0mL)");
  expect(cap(70, 10, "oz")).toBe("12");
  // Under 10 oz keeps its tenth, and so does what was logged in oz alone.
  expect(cap(70, 5, "oz")).toBe("7.3");
  expect(cap(0, 12.5, "oz")).toBe("12.5");
  // A day logged only in the other unit is converted too.
  expect(cap(400, 0, "oz")).toBe("13");
  expect(cap(2.5, 0, "mL")).toBe("2.5");
});

it("keeps a positive bar cap above zero, as a midnight sleep fragment", () => {
  expect([shortHours(0), shortHours(0.3), shortHours(0.9), shortHours(1), shortHours(40), shortHours(450)]).toEqual(["0m", "<1m", "<1m", "1m", "40m", "7.5h"]);
});

it("ties each number to its unit with a no-break space in durations and bottle amounts", () => {
  expect(duration(80)).toBe("1\u00A0h 20\u00A0min");
  expect(duration(45)).toBe("45\u00A0min");
  expect(duration(60)).toBe("1\u00A0h");
  expect(duration(0.4)).toBe("under 1\u00A0min");
  expect(bottleTotal({ ml: 0, oz: 3 })?.text).toBe("3\u00A0oz");
  expect(bottleTotal({ ml: 2580, oz: 20 })?.text).toBe("about 3,180\u00A0mL (106\u00A0oz)");
  expect(bottleIn({ ml: 2580, oz: 0 }, "mL").text).toBe("2,580");
  expect(careSummary("feeding", { method: "bottle", amount: 3, unit: "oz" }, at(20, 18))).toBe("Bottle · 3\u00A0oz");
  expect(careSummary("pumping", { amount: 90, unit: "ml", duration_minutes: 15 }, at(20, 18))).toBe("Pumping · 90\u00A0mL · 15\u00A0min");
});

it("keeps each dot on the end of its line, so a wrapped line never starts with one", () => {
  expect(dots("Diaper · Poo · White")).toBe("Diaper\u00a0· Poo\u00a0· White");
  expect(dots("No dots")).toBe("No dots");
});
