import { expect, it } from "vitest";
import { feedInterval, prepareFeed, timingForEdit } from "./feed-timing";
import type { EditorDraft } from "./models";
import { feedEdit } from "./outbox";

const start = "2026-12-01T23:50:00.000Z", end = "2026-12-02T00:10:00.000Z", now = new Date("2026-12-02T00:30:00Z");
const timed: EditorDraft = { id: "feed", kind: "feeding", child_id: "baby", title: "", body: "note",
  existing: true, revision: 2, files: [], occurred_at: start,
  data: { method: "breast", state: "finished", side: "left", duration_minutes: 15, end_at: end, actions: [
    { id: "a", action: "start", at: start, side: "left" },
    { id: "b", action: "pause", at: "2026-12-01T23:55:00.000Z" },
    { id: "c", action: "resume", at: "2026-12-02T00:00:00.000Z" },
    { id: "d", action: "finish", at: end },
  ] } };

it("agrees across midnight in either direction", () => {
  expect(feedInterval({ start, end }, now)).toEqual({ start, end, length: 20, problem: "" });
  expect(feedInterval({ start, typed: "20" }, now)).toEqual({ start, end, length: 20, problem: "" });
});
it.each(["", start, "2026-12-01T23:49Z", "2026-12-02T00:31Z", "bad"])("rejects invalid ends (%s)", value => {
  expect(feedInterval({ start, end: value }, now).problem).toBeTruthy();
});
it("doesn't guess a missing start, or accept a day longer than 24 hours", () => {
  expect(feedInterval({ start: "", minutes: 15 }, now).problem).toBeTruthy();
  expect(feedInterval({ start: "2026-11-30T23:50Z", end }, now).problem).toContain("24 hours");
});
it("keeps pauses, notes and taps when editing a start, with the same duration offline and after sync", () => {
  expect(prepareFeed(timed, now)).toEqual(timed);
  const input = timingForEdit(timed);
  expect(feedInterval(input, now, undefined, undefined, timed.data).length).toBe(15);
  const moved = prepareFeed({ ...timed, feed_timing: { ...input, start: "2026-12-01T23:45Z" } }, now);
  expect(moved.data.duration_minutes).toBe(20);
  expect(moved.data.actions).toHaveLength(4);
  expect(feedEdit(moved).data).toEqual({ method: "breast" });
  expect(() => prepareFeed({ ...timed, feed_timing: { ...input, start: "2026-12-01T23:58Z" } }, now)).toThrow(/next timer tap/);
});
it("keeps manual corrections consistent and clears the previous timer end when length is removed", () => {
  const changed = prepareFeed({ ...timed, feed_timing: { start, typed: "12" } }, now);
  expect(changed.data.end_at).toBe("2026-12-02T00:02:00.000Z");
  expect(changed.data.actions).toBeUndefined();
  expect(prepareFeed({ ...timed, feed_timing: { start, typed: "" } }, now).data).toMatchObject({ end_at: null, duration_minutes: null });
});
