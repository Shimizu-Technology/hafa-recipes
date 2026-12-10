import { describe, expect, it, vi } from "vitest";
import { byDay, dataText, readMatches, searchKinds, searchRows, textMatches } from "./search";
import type { BabyRecord, RecordData, RecordPage } from "./models";

const row = (id: string, kind: BabyRecord["kind"], data: RecordData = {}, more: Partial<BabyRecord> = {}): BabyRecord => ({
  id, kind, title: "", body: "", child_id: "mia", occurred_at: "2026-12-01T20:00:00Z", data,
  revision: 1, created_at: "", updated_at: "", space_id: "fam", ...more,
});
const page = (items: BabyRecord[], has_more: boolean): RecordPage => ({ items, total: 99, has_more });

describe("one search (D6)", () => {
  it("asks for notes, questions, visits, logs, firsts and shots, but not Saved tips", () => {
    for (const kind of ["journal", "question", "event", "milestone", "custom", "feeding", "diaper", "sleep", "growth", "medicine"] as const) expect(searchKinds).toContain(kind);
    for (const kind of ["source", "collection", "routine"] as const) expect(searchKinds).not.toContain(kind);
  });

  it("drops a row the API found only by a key, a flag or the app's own values", () => {
    const moment = row("m", "journal", { moment: true, caregivers: true, provenance: "caregiver_observation" }, { title: "Bath time" }),
      visit = row("v", "event", { category: "appointment", timezone: "Pacific/Guam", attachment_ids: ["0d5b4c1e-8f6a-4b1c-9a1e-2f3a4b5c6d7e"] }, { title: "Two-month checkup" });
    for (const word of ["moment", "true", "caregiver_observation", "caregivers", "timezone", "guam", "0d5b4c1e"]) {
      expect(textMatches(moment, word) || textMatches(visit, word), word).toBe(false);
    }
    expect(textMatches(moment, "bath")).toBe(true);
    expect(textMatches(visit, "Checkup")).toBe(true);
  });

  it("keeps a row whose words are in a text field, the way the API matched them", () => {
    const visit = row("v", "event", { doctor: "Dr. Cruz", results: "Thursday's paper came back fine", timezone: "Pacific/Guam" }, { title: "Visit" }),
      shot = row("s", "custom", { label: "Shot" }, { title: "Hep B" }),
      bp = row("bp", "custom", { label: "Blood pressure", value: 118 }),
      list = row("l", "event", { items: [{ id: "a1", label: "Bring the car seat", done: false }] });
    expect(textMatches(visit, "thursday's paper")).toBe(true);
    expect(textMatches(visit, "cruz")).toBe(true);
    expect(textMatches(shot, "hep b")).toBe(true);
    expect(textMatches(bp, "blood pressure")).toBe(true);
    expect(textMatches(bp, "118")).toBe(false);
    expect(textMatches(list, "car seat")).toBe(true);
    expect(dataText("journal", { birth_step: "left_home", child_id: "x" })).toEqual([]);
  });

  it("finds typed words with a slash or underscore, and none of the app's single-word values (#1039)", () => {
    const visit = row("v", "event", { doctor: "OB/GYN", results: "BP 120/80, sugar 90 mg/dL", category: "appointment", result_status: "received", timezone: "Pacific/Guam" }, { title: "Visit" }),
      dose = row("d", "medicine", { name: "Tylenol", dose: "2.5ml/kg" }),
      feed = row("f", "feeding", { method: "bottle", unit: "ml", state: "running", contents: "breast_milk" }, { title: "Bottle" });
    for (const word of ["ob/gyn", "120/80", "mg/dl"]) expect(textMatches(visit, word), word).toBe(true);
    expect(textMatches(dose, "2.5ml/kg")).toBe(true);
    for (const word of ["appointment", "received", "pacific"]) expect(textMatches(visit, word), word).toBe(false);
    for (const word of ["running", "breast_milk", "ml"]) expect(textMatches(feed, word), word).toBe(false);
  });

  it("merges what's waiting to sync over the API's rows and keeps a deleted one gone", () => {
    const read = [row("a", "journal", {}, { title: "Rash on cheek", revision: 2 }), row("b", "journal", {}, { title: "Rash cream" })],
      local = [row("a", "journal", {}, { title: "Rash on cheek, better", revision: 2 }), row("c", "question", {}, { title: "Ask about the rash", occurred_at: "2026-12-03T01:00:00Z" }),
        row("saved", "source", {}, { title: "Rash tips" })];
    const found = searchRows(read, local, new Set(["b"]), "rash");
    expect(found.map((one) => [one.id, one.title])).toEqual([["c", "Ask about the rash"], ["a", "Rash on cheek, better"]]);
  });

  it("passes a caregiver's rows through as the API gave them, so nothing it left out comes back", () => {
    // The API strips a visit's private fields for a caregiver and searches only what's left (queries.py).
    const asRead = row("v", "event", { category: "appointment", timezone: "Pacific/Guam" }, { title: "Checkup" });
    expect(searchRows([asRead], [], new Set(), "checkup")).toEqual([asRead]);
    // Their phone holds the same stripped copy, so offline the doctor's words can't be found either.
    expect(searchRows([], [asRead], new Set(), "cruz")).toEqual([]);
  });

  it("groups by day, newest first, a visit on its own clock", () => {
    const rows = searchRows([
      row("early", "feeding", {}, { title: "Bottle", occurred_at: "2026-12-01T10:00:00Z" }),
      row("late", "feeding", {}, { title: "Bottle", occurred_at: "2026-12-02T13:30:00Z" }),
      // Dec 2 on Guam's clock, but the evening of Dec 1 where the visit is.
      row("visit", "event", { timezone: "America/Los_Angeles" }, { title: "Bottle check", occurred_at: "2026-12-02T05:00:00Z" }),
    ], [], new Set(), "bottle");
    expect(byDay(rows, "Pacific/Guam").map(({ day, rows: on }) => [day, on.map((one) => one.id)])).toEqual([
      ["2026-12-02", ["late"]], ["2026-12-01", ["visit", "early"]],
    ]);
  });

  it("lists each day once when a visit on another clock sorts between two rows of one day (#1039)", () => {
    const rows = searchRows([
      row("dec2-late", "feeding", {}, { title: "Bottle", occurred_at: "2026-12-02T08:00:00Z" }),
      // Dec 2 on Guam's clock, Dec 1 in Los Angeles: it sorts between two Guam Dec 2 rows.
      row("visit", "event", { timezone: "America/Los_Angeles" }, { title: "Bottle check", occurred_at: "2026-12-02T05:00:00Z" }),
      row("dec2-early", "feeding", {}, { title: "Bottle", occurred_at: "2026-12-01T20:00:00Z" }),
    ], [], new Set(), "bottle");
    const days = byDay(rows, "Pacific/Guam");
    expect(days.map(({ day, rows: on }) => [day, on.map((one) => one.id)])).toEqual([
      ["2026-12-02", ["dec2-late", "dec2-early"]], ["2026-12-01", ["visit"]],
    ]);
    expect(new Set(days.map(({ day }) => day)).size).toBe(days.length);
  });

  it("keeps loading while a page comes back short and the API has more, and never treats a short page as the end", async () => {
    const flag = (id: string) => row(id, "journal", { moment: true }, { title: "Photo" });
    const hit = (id: string) => row(id, "journal", {}, { title: "Moment by the window" });
    const pages = [
      page([flag("f1"), flag("f2"), hit("h1")], true),
      page([flag("f3"), flag("f4"), flag("f5")], true),
      page([hit("h2"), hit("h3")], false),
    ];
    const load = vi.fn(async (offset: number) => pages[offset / 3]!);
    const result = await readMatches(load, "moment", 0, 3);
    expect(load.mock.calls.map(([offset]) => offset)).toEqual([0, 3, 6]);
    expect(result.offset).toBe(8);
    expect(result.more).toBe(false);
    expect(searchRows(result.rows, [], new Set(), "moment").map((one) => one.id).sort()).toEqual(["h1", "h2", "h3"]);
  });

  it("stops at a screenful when the API still has more, for Load more to carry on from", async () => {
    const load = vi.fn(async (offset: number) => page(Array.from({ length: 3 }, (_, n) => row(`r${offset + n}`, "journal", {}, { title: "Fever" })), true));
    const result = await readMatches(load, "fever", 0, 5);
    expect(load).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ offset: 6, more: true });
    const next = await readMatches(load, "fever", result.offset, 5);
    expect(load.mock.calls.at(-1)![0]).toBe(9);
    expect(next.offset).toBe(12);
  });

  it("stops before the next page once the screen has moved on (#1039)", async () => {
    let active = true;
    const load = vi.fn(async () => { active = false; return page([row("f", "journal", { moment: true }, { title: "Photo" })], true); });
    await readMatches(load, "moment", 0, undefined, () => active);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("can't load forever on a run of flag-only pages", async () => {
    const load = vi.fn(async () => page([row("f", "journal", { moment: true }, { title: "Photo" })], true));
    const result = await readMatches(load, "moment", 0);
    expect(load.mock.calls.length).toBeLessThan(10);
    expect(result.more).toBe(true);
  });
});
