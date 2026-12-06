import { describe, expect, it } from "vitest";
import type { BabyRecord, Mutation } from "./models";
import { matchesDiaperEdit } from "./outbox";
import { savedDetails } from "./saved-details";

// The widget marks its own diapers (data.source "widget", #938). The API drops the mark from every app edit, so the app
// neither compares nor shows it.
const diaper = (data: BabyRecord["data"], revision?: number) => ({
  id: "d1", kind: "diaper", title: "Diaper", body: "", child_id: "c1", occurred_at: "2026-12-06T03:20:00Z", data, revision,
}) as BabyRecord;
const edit = (data: BabyRecord["data"]): Extract<Mutation, { type: "save" }> =>
  ({ id: "m1", type: "save", generation: 1, files: [], record: diaper(data, 1) }) as unknown as Extract<Mutation, { type: "save" }>;

describe("the widget's diaper mark", () => {
  it("doesn't stop an interrupted diaper edit matching the API's next revision", () => {
    expect(matchesDiaperEdit(edit({ type: "dirty", source: "widget" }), diaper({ type: "dirty" }, 2))).toBe(true);
    expect(matchesDiaperEdit(edit({ type: "dirty" }), diaper({ type: "dirty", source: "widget" }, 2))).toBe(true);
    expect(matchesDiaperEdit(edit({ type: "dirty", source: "widget" }), diaper({ type: "wet" }, 2))).toBe(false);
  });
  it("isn't shown in a conflict review", () => {
    expect(savedDetails({ type: "wet", source: "widget" })).toEqual(["Type: wet"]);
  });
});
