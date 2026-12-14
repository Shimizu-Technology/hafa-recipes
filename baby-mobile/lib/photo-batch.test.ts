import { describe, expect, it } from "vitest";
import type { EditorDraft } from "./models";
import { photoBatches, roomOnPhone, spareBytes, splitPhotoDraft } from "./photo-batch";

const file = (id: string) => ({ id, uri: `file:///${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg", size: 1 });
const draft = (count: number, over: Partial<EditorDraft> = {}): EditorDraft => ({ id: "first", kind: "journal", title: "Beach day", body: "", child_id: "mia",
  occurred_at: "2026-12-14T09:30:00.000Z", data: { moment: true }, files: Array.from({ length: count }, (_, i) => file(`p${i + 1}`)), on_today: true, ...over });

describe("photoBatches", () => {
  it("keeps her order in entries of ten, the last holding what's left", () => {
    expect(photoBatches(Array.from({ length: 32 }, (_, i) => i)).map((batch) => batch.length)).toEqual([10, 10, 10, 2]);
    expect(photoBatches([1, 2, 3])).toEqual([[1, 2, 3]]);
    expect(photoBatches([])).toEqual([]);
  });
  it("counts photos already saved on the draft toward the first entry", () => {
    expect(photoBatches(Array.from({ length: 12 }, (_, i) => i), 8).map((batch) => batch.length)).toEqual([2, 10]);
    expect(photoBatches([1, 2], 10)).toEqual([[], [1, 2]]);
  });
});

describe("splitPhotoDraft", () => {
  it("leaves one entry's worth as it is", () => {
    const one = draft(10);
    expect(splitPhotoDraft(one, ["a"], "Pacific/Guam")).toEqual([one]);
  });
  it("makes the rest new moments with their own ids, the same words, newest first a millisecond apart", () => {
    const parts = splitPhotoDraft(draft(25, { base: { after: ["m1"] }, data: { moment: true, attachment_ids: ["saved"] } }), ["b", "c"], "Pacific/Guam");
    expect(parts.map((part) => part.id)).toEqual(["first", "b", "c"]);
    expect(parts.map((part) => part.files.length)).toEqual([9, 10, 6]);
    expect(parts.map((part) => part.occurred_at)).toEqual(["2026-12-14T09:30:00.000Z", "2026-12-14T09:29:59.999Z", "2026-12-14T09:29:59.998Z"]);
    expect(parts[0].data.attachment_ids).toEqual(["saved"]);
    expect(parts[0].base).toEqual({ after: ["m1"] });
    for (const part of parts.slice(1)) expect(part).toMatchObject({ title: "Beach day", child_id: "mia", on_today: true, data: { moment: true }, base: undefined });
    expect(parts[1].data).not.toHaveProperty("attachment_ids");
  });
  it("stays on her day when the photos are at the very start of it", () => {
    // Midnight in Guam: a millisecond earlier would be the day before, so the entries go a millisecond later, still newest first.
    const parts = splitPhotoDraft(draft(21, { occurred_at: "2026-12-13T14:00:00.000Z" }), ["b", "c"], "Pacific/Guam");
    expect(parts.map((part) => part.occurred_at)).toEqual(["2026-12-13T14:00:00.002Z", "2026-12-13T14:00:00.001Z", "2026-12-13T14:00:00.000Z"]);
  });
});

describe("roomOnPhone", () => {
  it("leaves the app its spare room, and doesn't stop when the phone can't say", () => {
    expect(roomOnPhone(null)).toBe(Infinity);
    expect(roomOnPhone(spareBytes)).toBe(0);
    expect(roomOnPhone(spareBytes - 1)).toBe(0);
    expect(roomOnPhone(spareBytes + 9 * 1024 * 1024)).toBe(3);
  });
});
