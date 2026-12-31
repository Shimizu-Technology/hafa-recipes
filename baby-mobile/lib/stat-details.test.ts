import { describe, expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
import { filterLabel, statDays, statFilters, statRows, statTotals, statWindow } from "./stat-details";
import type { BabyRecord } from "./models";

const start = "2026-10-01T00:00:00Z", end = "2026-10-02T00:00:00Z";
const range = statWindow({ start, end })!;
function row(kind: BabyRecord["kind"], data: BabyRecord["data"], child: string | null = "a", at = start) {
  return { kind, data, child_id: child, occurred_at: at } as BabyRecord;
}

it("reads a window from its link, and refuses a backward or endless one", () => {
  expect(range).toEqual({ from: Date.parse(start), to: Date.parse(end) });
  expect(statWindow({ start: end, end: start })).toBeNull();
  expect(statWindow({ start: "2026-01-01T00:00:00Z", end })).toBeNull();
});
it("counts both once in each filter and never includes another child, unassigned log or excluded end", () => {
  const both = row("diaper", { type: "both", texture: "seedy", color: "yellow" });
  const dirty = row("diaper", { type: "dirty" });
  const rows = [both, dirty, row("diaper", both.data, "b"), row("diaper", both.data, null), row("diaper", both.data, "a", end)];
  expect(statRows(rows, "diaper", "a", "me", range, "Poo")).toEqual([both, dirty]);
  expect(statRows(rows, "diaper", "a", "me", range, "Pee")).toEqual([both]);
  expect(statRows(rows, "diaper", null, "me", range, "All")).toEqual([rows[3]]);
});
it("filters feeds and includes a sleep that crosses the start but not one ending there", () => {
  const breast = row("feeding", { method: "breast" }), bottle = row("feeding", { method: "bottle" });
  const sleep = row("sleep", { end_at: end }, "a", "2026-09-30T23:00:00Z");
  const rows = [bottle, breast, sleep, { ...sleep, data: { end_at: start } }];
  expect(statRows(rows, "feeding", "a", "me", range, "Breast")).toEqual([breast]);
  expect(statRows(rows, "feeding", "a", "me", range, "All")).toEqual([bottle, breast]);
  expect(statRows(rows, "sleep", "a", "me", range, "All")).toEqual([sleep]);
});
it("keeps personal totals separate from a partner's and a child's logs", () => {
  const mine = row("custom", { label: "My weight" }, null);
  const rows = [mine, { ...mine, created_by: "someone" }, { ...mine, child_id: "a" }, row("custom", { label: "Other" }, null)];
  expect(statRows(rows, "custom", "a", "me", range, "All")).toEqual([mine]);
});
it("tells nursing, breast-milk bottles and formula apart, and still takes an older link's Bottle", () => {
  const nursing = row("feeding", { method: "breast" }), milk = row("feeding", { method: "bottle", contents: "breast_milk" }),
    formula = row("feeding", { method: "bottle", contents: "formula" }), unmarked = row("feeding", { method: "bottle" }), other = row("feeding", { method: "other" });
  const rows = [nursing, milk, formula, unmarked, other], shown = (filter: string) => statRows(rows, "feeding", "a", "me", range, filter);
  expect(statFilters.feeding.map(filterLabel)).toEqual(["All", "Nursing", "Breast milk", "Formula"]);
  expect([shown("Breast"), shown("Breast milk"), shown("Formula")]).toEqual([[nursing], [milk], [formula]]);
  expect(shown("Bottle")).toEqual([milk, formula, unmarked]);
  expect(shown("Other")).toEqual([other]);
  // The API's other_count: anything not nursing or a bottle, a feed with no method included.
  const unknown = row("feeding", {});
  expect(statRows([nursing, milk, other, unknown], "feeding", "a", "me", range, "Other")).toEqual([other, unknown]);
  expect(shown("All")).toEqual(rows);
  expect([filterLabel("Bottle"), filterLabel("Poo")]).toEqual(["All bottles", "Poo"]);
});
describe("days on the logs page (#6)", () => {
  // Newest first, as the list comes. Guam is UTC+10, so 15:00Z is the next day there.
  const feeds = ["2026-12-10T01:00:00Z", "2026-12-09T23:00:00Z", "2026-12-09T15:00:00Z", "2026-12-09T13:00:00Z", "2026-12-07T02:00:00Z"]
    .map(at => row("feeding", { method: "breast" }, "a", at));
  const days = (limit?: number) => statDays(feeds, "feeding", "2026-12-10", "Pacific/Guam", limit).map(d => [d.title, d.total.text, d.rows.length]);
  it("heads each of the family's days with its count: Today, Yesterday, then the date", () => {
    expect(days()).toEqual([["Today", "3 feeds", 3], ["Yesterday", "1 feed", 1], [expect.stringMatching(/^Mon.*Dec 7/), "1 feed", 1]]);
  });
  it("lists only the rows shown so far, and a day cut short still says its whole count", () => {
    expect(days(2)).toEqual([["Today", "3 feeds", 2]]);
    expect(days(4)).toEqual([["Today", "3 feeds", 3], ["Yesterday", "1 feed", 1]]);
  });
});

describe("what a list adds up to", () => {
  let ids = 0;
  const bottle = (amount: unknown, unit = "ml", more = {}) => ({ ...row("feeding", { method: "bottle", amount, unit, ...more } as BabyRecord["data"]), id: `b${++ids}` });
  it("totals milk and nursing as Stats does, in one unit, leaving out what can't be read", () => {
    const rows = [bottle(120), bottle(150.5), bottle(null), bottle(-5), row("feeding", { method: "breast", duration_minutes: 20 }), row("feeding", { method: "breast", duration_minutes: 90, state: "unknown_end" } as BabyRecord["data"])];
    expect(statTotals(rows, "feeding")).toEqual({ text: "6 feeds · 270.5\u00A0mL in 4 bottles · 20\u00A0min nursing", spoken: "6 feeds, 270.5 milliliters in 4 bottles, 20\u00A0min nursing" });
    expect(statTotals([bottle(120), bottle(2, "oz")], "feeding").text).toBe("2 feeds · about 180\u00A0mL (6\u00A0oz) in 2 bottles");
    expect(statTotals([row("feeding", { method: "breast" })], "feeding").text).toBe("1 feed");
  });
  it("counts a bottle finished over two feeds once, as Stats does", () => {
    const formula = { contents: "formula" }, first = bottle(35, "ml", formula), rest = bottle(25, "ml", { ...formula, from_bottle: first.id }), last = bottle(5, "ml", { ...formula, from_bottle: first.id });
    expect(statTotals([first, rest, bottle(60, "ml", formula)], "feeding").text).toBe("3 feeds · 120\u00A0mL in 2 bottles");
    // Its first feed can be on the day before these: what's here is still from one bottle.
    expect(statTotals([rest, last], "feeding").text).toBe("2 feeds · 30\u00A0mL in 1 bottle");
  });
  it("counts a diaper with both in pee and poo", () => {
    expect(statTotals(["wet", "both", "dirty", "dry"].map((type) => row("diaper", { type } as BabyRecord["data"])), "diaper").text).toBe("4 diapers · 2 pee · 2 poo · 1 dry");
  });
  it("counts only the sleep inside the window, overlaps once, and one still going not yet", () => {
    const slept = [row("sleep", { end_at: "2026-10-01T02:00:00Z" }, "a", "2026-09-30T22:00:00Z"), row("sleep", { end_at: "2026-10-01T03:00:00Z" }, "a", "2026-10-01T01:00:00Z"), row("sleep", {}, "a", "2026-10-01T20:00:00Z")];
    expect(statTotals(slept, "sleep", range).text).toBe("3 sleeps · 3\u00A0h");
    expect(statTotals(slept, "sleep").text).toBe("3 sleeps");
  });
});
