import { describe, expect, it } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type Child, type Mutation } from "./models";
import { addMutation, diaperPhotoLimit, diaperWithoutPhotos, pendingRecords, waitingForEarlier } from "./outbox";
import { caregiverCanWrite } from "./spaces";
import { matchesStat } from "./stat-details";
import { clockIn, dayTotals, zonedInstant } from "./tracker";
import { inAdd, trackerById, trackerOnForChild, spitUpRoute } from "./trackers";
import { countSpitUps, feedsBeforeSpitUp, spitUpCall, spitUpCountsLine, spitUpFeedId, validSpitUpTime, linkedToFeed, spitUpWindow } from "./spit-up";

const at = "2026-12-20T11:30:00.000Z";
const row = (id: string, kind: BabyRecord["kind"], occurred_at = at, child_id = "juniper", data: BabyRecord["data"] = {}) =>
  optimisticRecord({ id, kind, title: "", body: "", child_id, occurred_at, data });
const event = row("event", "spit_up", at, "juniper", { type: "vomit", size: "most" });

describe("a spit-up entry", () => {
  it("defaults to the latest same-child feed up to two hours earlier, with explicit older and no-feed choices", () => {
    const feeds = [
      row("old", "feeding", "2026-12-20T09:29:00Z"),
      row("match", "feeding", "2026-12-20T09:30:00Z"),
      row("other", "feeding", "2026-12-20T11:28:00Z", "sibling"),
      row("latest", "feeding", "2026-12-20T11:20:00Z"),
      row("later", "feeding", "2026-12-20T11:31:00Z"),
    ];
    expect(feedsBeforeSpitUp(feeds, event).map(feed => feed.id)).toEqual(["latest", "match", "old"]);
    expect(spitUpFeedId(event, feeds)).toBe("latest");
    expect(spitUpFeedId(event, feeds.filter(feed => feed.id !== "latest"))).toBe("match");
    expect(spitUpFeedId(event, [feeds[0]])).toBeNull();
    expect(spitUpFeedId({ ...event, data: { feed_id: "old" } }, feeds)).toBe("old");
    expect(spitUpFeedId({ ...event, data: { feed_id: null } }, feeds)).toBeNull();
    expect(spitUpFeedId(event, feeds, true)).toBeNull();
    expect(spitUpRoute("juniper", undefined, "old").params).toMatchObject({ kind: "spit_up", child: "juniper", feed: "old" });
  });

  it("uses the backdated 9:30 PM observation on the child's clock and recomputes its automatic feed", () => {
    const observed = zonedInstant("2026-12-20", 21, 30, "Pacific/Guam");
    expect(observed.toISOString()).toBe(at);
    expect(spitUpWindow(at, 24)).toEqual({ occurred_from: "2026-12-19T11:30:00.000Z", occurred_to: "2026-12-20T11:30:00.001Z" });
    expect(clockIn(observed, "Pacific/Guam")).toBe("9:30 PM");
    expect(validSpitUpTime(at, Date.parse("2026-12-21T00:00:00Z"))).toBe(true);
    expect(validSpitUpTime(at, Date.parse("2026-12-20T10:00:00Z"))).toBe(false);
    const before = row("before", "feeding", "2026-12-20T11:10:00Z"), after = row("after", "feeding", "2026-12-20T12:15:00Z");
    expect(spitUpFeedId({ ...event, occurred_at: "2026-12-20T12:30:00Z" }, [before, after])).toBe("after");
    expect(spitUpFeedId(event, [before, after])).toBe("before");
  });

  it("calls attention to either flag or the third forceful vomit within 24 hours for that child", () => {
    expect(spitUpCall({ ...event, data: { blood: true } }, [])).toBe("blood");
    expect(spitUpCall({ ...event, data: { bile: true } }, [])).toBe("bile");
    const first = row("first", "spit_up", "2026-12-19T11:30:01Z", "juniper", { type: "vomit" });
    const second = row("second", "spit_up", "2026-12-20T10:00:00Z", "juniper", { type: "vomit" });
    expect(spitUpCall(event, [first, second, event])).toBe("vomits");
    expect(spitUpCall(first, [second, event])).toBe("vomits");
    expect(spitUpCall(second, [first, { ...event, occurred_at: "2026-12-21T08:00:00Z" }])).toBe(null);
    expect(spitUpCall(event, [first, first, event])).toBe(null);
    expect(spitUpCall(event, [first, { ...second, child_id: "sibling" }])).toBe(null);
    expect(spitUpCall(event, [first, { ...second, occurred_at: "2026-12-19T11:30:00Z" }])).toBe(null);
    expect(spitUpCall({ ...event, data: { type: "spit_up" } }, [first, second])).toBe(null);
  });

  it("switches off at the first birthday, remains addable, and respects a parent's choice", () => {
    const child: Child = { id: "juniper", name: "Juniper", birth_date: "2025-12-20", revision: 1 };
    const tracker = trackerById("spit_up")!;
    expect(trackerOnForChild(tracker, "born", child, new Date(2026, 11, 19))).toBe(true);
    expect(trackerOnForChild(tracker, "born", child, new Date(2026, 11, 20))).toBe(false);
    expect(trackerOnForChild(tracker, "born", { ...child, details: { tracking: { spit_up: true } } }, new Date(2026, 11, 20))).toBe(true);
    expect(trackerOnForChild(tracker, "expecting", child, new Date(2026, 11, 19))).toBe(false);
    expect(inAdd(tracker)).toBe(true);
    expect(caregiverCanWrite("spit_up")).toBe(true);
  });

  it("queues the event and photo separately from the feed while offline, and waits for the referenced feed", () => {
    const feed = row("bottle", "feeding", "2026-12-20T11:12:00Z", "juniper", { amount: 90, unit: "ml", method: "bottle" });
    const saveFeed: Mutation = { id: "save-feed", type: "save", generation: 1, record: feed, files: [] };
    const saveEvent: Mutation = { id: "save-event", type: "save", generation: 1, record: { ...event, data: { ...event.data, feed_id: feed.id, bile: true } },
      files: [{ id: "photo", name: "photo.jpg", mime_type: "image/jpeg", uri: "file:///photo.jpg", size: 12 }] };
    const state = addMutation(addMutation(emptyState(), saveFeed), saveEvent);
    expect(waitingForEarlier(state.outbox, saveEvent)).toBe(true);
    expect(waitingForEarlier([saveEvent], saveEvent)).toBe(false);
    expect(state.outbox.find(change => change.id === saveEvent.id)).toMatchObject({ files: [{ id: "photo" }], record: { occurred_at: at } });
    const rows = pendingRecords(state);
    const saved = rows.find(record => record.id === event.id)!;
    expect(linkedToFeed(saved, feed)).toBe(true);
    expect(linkedToFeed(saved, { ...feed, child_id: "sibling" })).toBe(false);
    expect(dayTotals(rows, "2026-12-20", "Pacific/Guam").feeding.count).toBe(1);
    expect(rows.find(record => record.id === feed.id)?.data.amount).toBe(90);
  });

  it("counts forceful events and flags once and filters stats details by child and selected range", () => {
    const rows = [event, row("small", "spit_up", at, "juniper", { size: "small", blood: true, bile: true }), row("other", "spit_up", at, "sibling")];
    const range = { from: Date.parse("2026-12-20T00:00:00Z"), to: Date.parse("2026-12-21T00:00:00Z") };
    const counts = countSpitUps(rows.filter(record => matchesStat(record, "spit_up", "juniper", "owner", range, "All")));
    expect(counts).toEqual({ count: 2, vomits: 1, most: 1, flagged: 1 });
    expect(spitUpCountsLine(counts)).toBe("1 spit-up · 1 vomit · 1 most of a feed · 1 with blood or green/yellow");
    expect(spitUpCountsLine()).toBe("");
  });
});

it("accepts the same one-minute clock tolerance as other care logs", () => {
  expect(validSpitUpTime(at, Date.parse(at) - 60_000)).toBe(true);
  expect(validSpitUpTime(at, Date.parse(at) - 60_001)).toBe(false);
});

it("does not throw or make a time window from an unreadable timestamp", () => {
  expect(spitUpWindow("invalid", 24, 24)).toBeUndefined();
});

it("links legacy personal-space rows but keeps family spaces separate", () => {
  const feed = row("feed", "feeding"), linked = { ...event, data: { ...event.data, feed_id: feed.id } };
  expect(linkedToFeed(linked, { ...feed, space_id: "personal" }, "personal")).toBe(true);
  expect(linkedToFeed({ ...linked, space_id: "personal" }, feed, "personal")).toBe(true);
  expect(linkedToFeed(linked, { ...feed, space_id: "other" }, "personal")).toBe(false);
});

it("lets a parent send a flagged vomit without photos after storage fills up", () => {
  const save: Extract<Mutation, { type: "save" }> = { id: "save", type: "save", generation: 1, record: { ...event, revision: 0, data: { ...event.data, blood: true } },
    files: [{ id: "photo", name: "photo.jpg", mime_type: "image/jpeg", uri: "file:///photo.jpg", size: 12 }] };
  expect(diaperPhotoLimit(save, 429, "baby_storage_full")).toBe("baby_storage_full");
  const stopped = { ...save, error: "Storage is full", photo_limit: "baby_storage_full" as const };
  const state = { ...emptyState(), outbox: [stopped], bootstrap: {
    generation: 1, active: true, ai_available: false, children: [{ id: "juniper", name: "Juniper", revision: 1 }],
    profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false },
  } };
  const next = diaperWithoutPhotos(state, stopped);
  expect(next.outbox[0]).toMatchObject({ files: [], record: { data: { type: "vomit", blood: true } } });
  expect(next.outbox[0].error).toBeUndefined();
});
