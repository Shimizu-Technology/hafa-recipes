import { expect, it } from "vitest";
import { discardable, keepDraft } from "./draft-content";
import type { BabyRecord, EditorDraft } from "./models";
const empty: EditorDraft = { id: "draft", kind: "source", title: "", body: "", child_id: null,
  occurred_at: "2026-10-21T00:00:00Z", data: { topics: [], status: "saved" }, files: [] };
it("does not turn an untouched or cleared composer into a task", () => {
  expect(keepDraft(empty)).toBe(false);
  expect(keepDraft({ ...empty, body: " \n " }, true)).toBe(false);
  expect(keepDraft({ ...empty, kind: "feeding", data: { method: "breast", side: "both" } })).toBe(false);
});
it("keeps actual content, files and deliberately changed care entries", () => {
  expect(keepDraft({ ...empty, data: { url: "https://example.test/post" } })).toBe(true);
  expect(keepDraft({ ...empty, kind: "journal", body: "One thing from today" })).toBe(true);
  expect(keepDraft({ ...empty, kind: "collection", data: { record_ids: ["old-source"] } })).toBe(true);
  expect(keepDraft({ ...empty, kind: "sleep" }, true)).toBe(true);
});
it("offers Discard on a saved entry only while its draft differs from what's saved, a staged photo alone included (#1236)", () => {
  const saved: BabyRecord = { id: "feed", kind: "feeding", title: "Bottle", body: "", child_id: "baby", occurred_at: "2026-10-21T00:00:00Z",
    data: { method: "bottle", amount_ml: 90 }, revision: 3, created_at: "", updated_at: "" };
  const opened: EditorDraft = { ...saved, existing: true, files: [], data: { amount_ml: 90, method: "bottle", side: undefined } };
  const photo = { id: "photo", uri: "file:///photo.jpg", name: "photo.jpg", mime_type: "image/jpeg" };
  // Reopened as it was, keys in another order and an empty one left out: nothing to lose.
  expect(discardable(opened, saved)).toBe(false);
  expect(discardable({ ...opened, revision: 4 }, saved)).toBe(false);
  expect(discardable({ ...opened, body: "Changed formula" }, saved)).toBe(true);
  expect(discardable({ ...opened, data: { ...opened.data, amount_ml: 120 } }, saved)).toBe(true);
  expect(discardable({ ...opened, child_id: "twin" }, saved)).toBe(true);
  expect(discardable({ ...opened, occurred_at: "2026-10-21T01:00:00Z" }, saved)).toBe(true);
  // A photo staged here is a change; one the entry already carries on its way up isn't, and taking it off is.
  expect(discardable({ ...opened, files: [photo] }, saved)).toBe(true);
  expect(discardable({ ...opened, files: [photo] }, saved, [photo])).toBe(false);
  expect(discardable(opened, saved, [photo])).toBe(true);
  // A saved entry this phone can't find to compare keeps Discard, so a stale draft can always be let go.
  expect(discardable(opened, undefined)).toBe(true);
  // A new entry has what keepDraft keeps, never more.
  expect(discardable({ ...empty, kind: "diaper" }, undefined)).toBe(false);
  expect(discardable({ ...empty, kind: "diaper", files: [photo] }, undefined)).toBe(true);
});

it("treats Not set as the original missing bottle contents without hiding a real change", () => {
  const saved: BabyRecord = { ...empty, kind: "feeding", data: { method: "bottle" }, revision: 1, created_at: "", updated_at: "" };
  const draft: EditorDraft = { ...saved, existing: true, files: [], data: { ...saved.data, contents: null } };
  expect(discardable(draft, saved)).toBe(false);
  expect(discardable(draft, { ...saved, data: { ...saved.data, contents: "formula" } })).toBe(true);
});

it("ignores trimmed source fields in a partial cache but still sees editable notes", () => {
  const saved: BabyRecord = { ...empty, cache_partial: true, revision: 1, created_at: "", updated_at: "" };
  const draft: EditorDraft = { ...saved, existing: true, files: [], data: { ...saved.data, source_text: "Full post", evidence: [] } };
  expect(discardable(draft, saved)).toBe(false);
  expect(discardable({ ...draft, body: "Note" }, saved)).toBe(true);
});
it("ignores equivalent timestamps and reverted visibility flags", () => {
  const saved: BabyRecord = { ...empty, kind: "journal", data: {}, revision: 1, created_at: "", updated_at: "" };
  const draft = { ...saved, existing: true, files: [], occurred_at: "2026-10-21T00:00:00.000+00:00",
    data: { caregivers: false, concern: false } };
  expect(discardable(draft, saved)).toBe(false);
  expect(discardable(draft, { ...saved, data: { caregivers: true } })).toBe(true);
  expect(discardable(draft, { ...saved, data: { concern: true } })).toBe(true);
  expect(discardable({ ...draft, kind: "milestone", data: { caregivers: false } }, { ...saved, kind: "milestone" })).toBe(false);
});
