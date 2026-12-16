import { friendlyDate } from "./care-format";
import { describe, expect, it } from "vitest";
import { daysLeft, goesToRecentlyDeleted, keepsPhotosApart, keptPhotosNote, placeLine, restoreQuestion, restoreSheet, trashCaption, trashNote, trashWhen } from "./recently-deleted";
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
  it("keeps a log's or visit's photos apart only at an API with Recently Deleted (#1241)", () => {
    expect(keepsPhotosApart({ recently_deleted: { days: 30 } }, "diaper")).toBe(false);
    expect(keepsPhotosApart({ recently_deleted: { days: 30, deleted_entry_photos: true } }, "diaper")).toBe(true);
    expect(keepsPhotosApart({ recently_deleted: { days: 30, deleted_entry_photos: true } }, "event")).toBe(true);
    expect(keepsPhotosApart({ recently_deleted: { days: 30, deleted_entry_photos: true } }, "journal")).toBe(false);
    expect(keepsPhotosApart({}, "diaper")).toBe(false);
  });
  it("explains what goes for good and what can be recovered, without changing papers", () => {
    expect(keptPhotosNote("diaper", 30, 0, 0, true)).toBe("");
    expect(keptPhotosNote("diaper", 30, 1, 1, false)).toBe("The diaper is deleted for good. Photos used elsewhere stay there. Birth day photos can only return to their original entry. You can recover photos saved only here from Recently Deleted for 30 days.");
    expect(keptPhotosNote("feeding", 30, 3, 3, true)).toBe("The feed is deleted for good. Photos used elsewhere stay there. Birth day photos can only return to their original entry. A parent can recover photos saved only here from Recently Deleted for 30 days.");
    expect(keptPhotosNote("event", 30, 2, 1, true)).toBe("The event is deleted for good. Photos used elsewhere stay there. Birth day photos can only return to their original entry. A parent can recover photos saved only here from Recently Deleted for 30 days. Other files are deleted with it.");
  });
  it("shows the deletion date and days left, and never who deleted it", () => {
    const now = Date.parse("2026-12-12T00:00:00Z"), diaper = item({ kind: "file", deleted_at: "2026-12-11T00:00:00Z",
      files: [{ id: "f", name: "a.webp", mime_type: "image/webp" }, { id: "g", name: "b.webp", mime_type: "image/webp" }] },
    { kind: "diaper", moment: false, deleted: true });
    const when = `Deleted ${friendlyDate("2026-12-11")} · 29 days left`;
    expect(trashWhen(diaper, now, "UTC")).toBe(when);
    expect(trashNote(diaper, now, "UTC")).toBe(`The diaper was deleted. You can still recover these photos as a private entry.\n${when}`);
    expect(trashNote(diaper, now, "UTC")).not.toMatch(/caregiver|parent|you deleted/i);
    expect(trashNote(item({ kind: "file" }, { kind: "milestone", moment: false }), now, "UTC")).toBe(when);
  });
  it("names what it was", () => {
    expect(trashCaption(item({}, { title: "First bath" }), "UTC")).toMatch(/^First bath, /);
    expect(trashCaption(item(), "UTC")).toMatch(/^Moment, /);
    expect(trashCaption(item({ kind: "file" }, { kind: "milestone", moment: false }), "UTC")).toMatch(/^Photo from milestone, /);
  });
  it("reads only a known question's own fields", () => {
    expect(restoreQuestion("restricted_only", { reason: "moved", where: "elsewhere" })).toEqual({ code: "restricted_only", reason: "moved" });
    const gone = restoreQuestion("restricted_only", { reason: "uncertain", child_unavailable: true });
    expect(restoreSheet(gone!, [], false)).toMatchObject({ confirm: null, message: expect.stringContaining("child profile") });
    expect(restoreQuestion("restricted_only", { reason: "anything" })).toBeNull();
    expect(restoreQuestion("confirm_destination", { reason: "subject", removed: {}, restore_to: {} })).toBeNull();
    expect(restoreQuestion("confirm_destination", { reason: "audience", confirm: "t", removed: { child_id: null, audience: "parents" },
      restore_to: { child_id: 3, audience: "everyone" } })).toEqual({ code: "confirm_destination", reason: "audience", confirm: "t",
      removed: { child_id: null, audience: "parents" }, restore_to: { child_id: null, audience: null } });
    expect(restoreQuestion("no_room", { reason: "deleted" })).toBeNull();
  });
  it("asks again without claiming the audience grew when the entry moved back", () => {
    const original = { child_id: "a", audience: "parents" };
    const question = restoreQuestion("confirm_destination", { reason: "changed", confirm: "fresh", removed: original, restore_to: original });
    expect(restoreSheet(question!, [{id: "a", name: "Mia"}], true, true).message).toContain("Check the destination again");
  });
  it("names each place without guessing a baby", () => {
    const children = [{ id: "a", name: "Mia" }, { id: "b", name: "Mia", birth_date: "2026-02-01" }];
    expect(placeLine({ child_id: null, audience: "parents" }, children)).toBe("No child assigned · Parents");
    expect(placeLine({ child_id: "b", audience: "caregivers" }, children)).toBe(`Mia, born ${friendlyDate("2026-02-01")} · Parents and caregivers`);
    expect(placeLine({ child_id: "z", audience: "owner" }, children)).toBe("Another child · Only you");
  });
  it("reads both dates when names differ only by case", () => {
    const children = [{ id: "a", name: "Mia", birth_date: "2026-01-01" }, { id: "b", name: "mia", birth_date: "2026-02-01" }];
    for (const child of children)
      expect(placeLine({ child_id: child.id, audience: "parents" }, children)).toContain(friendlyDate(child.birth_date));
  });
  it("withholds an ambiguous destination when children share both name and birth date", () => {
    const children = ["a", "b"].map(id => ({ id, name: "Mia", birth_date: "2026-02-01" }));
    const question = { code: "confirm_destination", reason: "subject", confirm: "t",
      removed: { child_id: "a", audience: "parents" }, restore_to: { child_id: "b", audience: "parents" } } as const;
    expect(restoreSheet(question, children, true).confirm).toBeNull();
  });
  it("says who a private photo is for, by its space", () => {
    const question = { code: "restricted_only", reason: "full" } as const;
    expect(restoreSheet(question, [], true)).toMatchObject({ confirm: null, apart: "Seen only by parents, with no child assigned." });
    expect(restoreSheet(question, [], false).apart).toBe("Seen only by you, with no child assigned.");
  });
});
