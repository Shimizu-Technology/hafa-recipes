import { expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
import { statRows, statWindow } from "./stat-details";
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
