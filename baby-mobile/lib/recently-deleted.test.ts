import { describe, expect, it } from "vitest";
import { daysLeft, goesToRecentlyDeleted, trashCaption } from "./recently-deleted";
import type { TrashItem } from "./models";

const item = (more: Partial<TrashItem> = {}, entry: Partial<TrashItem["entry"]> = {}): TrashItem => ({
  id: "t", kind: "entry", space_id: "fam", record_id: "r", deleted_at: "2026-12-11T00:00:00Z", purge_after: "2027-01-10T00:00:00Z",
  entry: { kind: "journal", occurred_at: "2026-12-09T02:00:00Z", child_id: null, title: "", moment: true, ...entry },
  files: [{ id: "f", name: "a.webp", mime_type: "image/webp" }], ...more,
});

describe("Recently Deleted", () => {
  it("counts whole days up, never down to none", () => {
    const now = Date.parse("2026-12-11T00:00:00Z");
    expect(daysLeft("2027-01-10T00:00:00Z", now)).toBe("30 days left");
    expect(daysLeft("2026-12-11T05:00:00Z", now)).toBe("1 day left");
    expect(daysLeft("2026-12-10T00:00:00Z", now)).toBe("1 day left");
  });
  it("says Recently Deleted only for kept kinds at an API that keeps them", () => {
    expect(goesToRecentlyDeleted({ recently_deleted: { days: 30 } }, ["journal", "milestone"])).toBe(true);
    expect(goesToRecentlyDeleted({ recently_deleted: { days: 30 } }, ["journal", "feeding"])).toBe(false);
    expect(goesToRecentlyDeleted({}, ["journal"])).toBe(false);
    expect(goesToRecentlyDeleted({ recently_deleted: { days: 30 } }, [])).toBe(false);
  });
  it("names what it was", () => {
    expect(trashCaption(item({}, { title: "First bath" }), "UTC")).toMatch(/^First bath, /);
    expect(trashCaption(item(), "UTC")).toMatch(/^Moment, /);
    expect(trashCaption(item({ kind: "file" }, { kind: "milestone", moment: false }), "UTC")).toMatch(/^Photo from milestone, /);
  });
});
