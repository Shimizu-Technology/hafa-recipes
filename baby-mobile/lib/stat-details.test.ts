import { describe, expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
import { filterLabel, statDays, statFilters, statRows, statWindow } from "./stat-details";
import type { BabyRecord } from "./models";

const start = "2026-10-01T00:00:00Z", end = "2026-10-02T00:00:00Z";
const range = statWindow({ start, end })!;
function row(kind: BabyRecord["kind"], data: BabyRecord["data"], child: string | null = "a", at = start) {
  return { kind, data, child_id: child, occurred_at: at } as BabyRecord;
}

it("clips a rolling window to the tapped day in the profile zone", () => {
  const part = statWindow({ start, end }, "2026-10-02", "Pacific/Guam");
  expect(part).toEqual({ from: Date.parse("2026-10-01T14:00:00Z"), to: Date.parse(end) });
  expect(statWindow({ start: end, end: start })).toBeNull();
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
  const days = (limit?: number) => statDays(feeds, "feeding", "2026-12-10", "Pacific/Guam", limit).map(d => [d.title, d.count, d.rows.length]);
  it("heads each of the family's days with its count: Today, Yesterday, then the date", () => {
    expect(days()).toEqual([["Today", "3 feeds", 3], ["Yesterday", "1 feed", 1], [expect.stringMatching(/^Mon.*Dec 7/), "1 feed", 1]]);
  });
  it("lists only the rows shown so far, and a day cut short still says its whole count", () => {
    expect(days(2)).toEqual([["Today", "3 feeds", 2]]);
    expect(days(4)).toEqual([["Today", "3 feeds", 3], ["Yesterday", "1 feed", 1]]);
  });
});
