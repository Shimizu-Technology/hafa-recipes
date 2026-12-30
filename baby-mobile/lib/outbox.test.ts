import { describe, it, expect } from "vitest";
import type { BabyRecord, Child, DeviceState } from "./models";
import { withFeedAction } from "./feed-reducer";
import {
  replaceRecord,
  careFirst,
  quickCare,
  rejectedAction,
  retryLater,
  addMutation,
  mutationRecordId,
  uploadedReferences,
  heldUntil,
  fencedState,
  pendingRecords,
  searchLocal,
  shouldRetry,
  waitingForEarlier,
  waitingForImport,
  retryMutation,
  inheritedFiles,
  advancePending,
  advanceAfterImport,
  birthStep,
  queueRemovedUploads,
  withPendingBirths,
  withPendingTracking,
  withoutTracking,
  withoutBirth,
  trackingStep,
  withSettled,
  withoutChain,
  StaleChildRead,
  withoutRefusedRetry,
  queuedChain,
  laterChangesNotice,
  feedEdit,
  baseOf,
  settledDraft,
  keepVisitInPersonal,
  rereadHeld,
  withoutFamily,
} from "./outbox";
import { emptyState, optimisticRecord, type Mutation } from "./models";
const row = optimisticRecord({
  id: "one",
  kind: "source",
  title: "Video",
  body: "Notes",
  child_id: null,
  occurred_at: "2026-10-20T00:00:00Z",
  data: { source_text: "A hidden tip about hospital bag packing", topics: ["Birth"] },
});
describe("offline care and source recovery", () => {
  it("keeps photo batches ordered when the server omits zero milliseconds", () => {
    const records = [".002Z", ".001Z", "Z"].reduce((all, suffix) =>
      replaceRecord(all, { ...row, id: suffix, occurred_at: "2026-10-20T00:00:00" + suffix }), [] as BabyRecord[]);
    expect(records.map(record => record.id)).toEqual([".002Z", ".001Z", "Z"]);
  });
  it("keeps a single mutation for a repeated durable submission", () => {
    const m: Mutation = { id: "retry", generation: 1, type: "save", record: row, files: [] };
    const first = addMutation(emptyState(), m);
    expect(addMutation(first, m).outbox).toHaveLength(1);
  });
  it("shows queued records and corrections before the connection returns", () => {
    const m: Mutation = {
      id: "correction",
      generation: 1,
      type: "save",
      record: { ...row, body: "Corrected note" },
      files: [],
    };
    expect(pendingRecords({ ...emptyState(), records: [row], outbox: [m] })[0].body).toBe("Corrected note");
  });
  it("keeps who logged an entry while her edit to it is queued, and a new one stays hers", () => {
    const theirs = { ...row, space_id: "f", created_by: "leon" }, gone = { ...row, id: "gone", space_id: "f", created_by: null };
    // What the editor queues is a write: it never carries who logged the entry.
    const edit = ({ created_by: _, ...record }: typeof row, id: string): Mutation => ({ id, generation: 1, type: "save", record: { ...record, body: "Edited" }, files: [] });
    const shown = pendingRecords({ ...emptyState(), records: [theirs, gone], outbox: [edit(theirs, "e1"), edit(gone, "e2"), edit({ ...row, id: "new" }, "e3")] });
    expect(shown.find((r) => r.id === "one")?.created_by).toBe("leon");
    expect(shown.find((r) => r.id === "gone")?.created_by).toBeNull();
    expect(shown.find((r) => r.id === "new")).not.toHaveProperty("created_by");
    const series = { ...row, id: "series", kind: "event" as const, created_by: "leon" }, split: Mutation = { id: "s", generation: 1, type: "event_split",
      series: { ...row, id: "series", kind: "event", title: "Until Friday" }, event: { ...row, id: "split", kind: "event" }, from_start: "2026-10-21T00:00:00Z", files: [] };
    const after = pendingRecords({ ...emptyState(), records: [series], outbox: [split] });
    expect(after.find((r) => r.id === "series")?.created_by).toBe("leon");
    expect(after.find((r) => r.id === "split")).not.toHaveProperty("created_by");
  });
  it("removes queued deletes from visible history", () =>
    expect(
      pendingRecords({
        ...emptyState(),
        records: [row],
        outbox: [{ id: "delete", generation: 1, type: "delete", record: row }],
      })
    ).toEqual([]));
  it("retires unfinished baby setup after deletion generation changes", () => {
    const state = { ...emptyState(), bootstrap: { generation: 1 }, childDrafts: { new: {} } } as unknown as DeviceState;
    expect(fencedState(state, 2).childDrafts).toBeUndefined();
    expect(fencedState(state, 1).childDrafts).toEqual({ new: {} });
  });
  it("drops unsaved contact numbers once her data was cleared", () => {
    const state = { ...emptyState(), bootstrap: { generation: 1 }, contactDraft: { generation: 1, edits: { doctor: { phone: "671" } } } } as unknown as DeviceState;
    expect(fencedState(state, 2).contactDraft).toBeUndefined();
    expect(fencedState(state, 1).contactDraft).toEqual(state.contactDraft);
  });
  it("retires all stale offline records, drafts, imports and selected child after deletion generation changes", () => {
    const state = {
      ...emptyState(),
      records: [row],
      selectedChild: "child",
      bootstrap: {
        generation: 2,
        children: [],
        ai_available: false,
        profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false },
      },
    };
    expect(fencedState(state, 3)).toMatchObject({
      records: [],
      drafts: {},
      outbox: [],
      imports: [],
      selectedChild: null,
    });
  });
  it("finds information inside an old transcript and topics", () => {
    expect(searchLocal(row, "hidden hospital")).toBe(true);
    expect(searchLocal(row, "birth")).toBe(true);
    expect(searchLocal(row, "missing")).toBe(false);
  });
  it("allows transient startup failures to recover the cached account", () => {
    expect([0, 408, 429, 503].every(shouldRetry)).toBe(true);
    expect([401, 403, 409, 410, 422].some(shouldRetry)).toBe(false);
  });
});

describe("offline attachment ancestry", () => {
  it("persists discarded upload cleanup without retiring another local revision's file", () => {
    const file = { id: "photo", uri: "file:///private/photo.jpg", name: "photo.jpg", mime_type: "image/jpeg" };
    const mutation: Mutation = { id: "save", generation: 1, type: "save", record: row, files: [file] };
    const before = { ...emptyState(), fileUploads: { photo: "uploaded" }, outbox: [mutation] };
    expect(queueRemovedUploads(before, { ...before, outbox: [] }).fileReleases).toEqual(["uploaded"]);
    const shared = { ...mutation, id: "another-revision" };
    expect(
      queueRemovedUploads({ ...before, outbox: [mutation, shared] }, { ...before, outbox: [shared] }).fileReleases
    ).toEqual([]);
    expect(
      fencedState({ ...before, fileReleases: ["uploaded"], bootstrap: { generation: 1 } as never }, 2).fileReleases
    ).toEqual([]);
  });
  it("remembers which family a removed upload belongs to, so it's let go there", () => {
    const file = (id: string, uploaded_id: string) => ({ id, uri: `file:///${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg", uploaded_id });
    const family: Mutation = { id: "fam", generation: 4, space_id: "f", type: "save", record: row, files: [file("a", "fam-up")] };
    const own: Mutation = { id: "own", generation: 1, type: "save", record: { ...row, id: "mine" }, files: [file("b", "own-up")] };
    const before = { ...emptyState(), outbox: [family, own] };
    const after = queueRemovedUploads(before, { ...before, outbox: [] });
    expect(after.fileReleases).toEqual(["fam-up", "own-up"]);
    expect(after.fileReleaseFences).toEqual({ "fam-up": { generation: 4, space_id: "f" } });
    expect(fencedState({ ...after, bootstrap: { generation: 1 } as never }, 2).fileReleaseFences).toBeUndefined();
  });
  it("fences a family draft's and a held family draft's removed uploads too", () => {
    const file = (id: string, uploaded_id: string) => ({ id, uri: `file:///${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg", uploaded_id });
    const bootstrap = { generation: 1, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1 }, { id: "f", kind: "family", role: "parent", generation: 3 }] } as never;
    const before = { ...emptyState(), bootstrap,
      drafts: { slot: { kind: "diaper", space_id: "f", files: [file("a", "draft-up")] } as never },
      heldDrafts: [{ id: "h", slot: "old", draft: { kind: "journal", space_id: "f", generation: 2, files: [file("b", "held-up")] } as never }] } as DeviceState;
    const after = queueRemovedUploads(before, { ...before, drafts: {}, heldDrafts: [] });
    expect(after.fileReleases).toEqual(["draft-up", "held-up"]);
    expect(after.fileReleaseFences).toEqual({ "draft-up": { generation: 3, space_id: "f" }, "held-up": { generation: 2, space_id: "f" } });
  });
  it("keeps a surviving family's pending release through her own reset, and drops a retired family's", () => {
    const f = { id: "f", kind: "family", role: "parent", generation: 1 }, g = { id: "g", kind: "family", role: "parent", generation: 1 };
    const state = { ...emptyState(), bootstrap: { generation: 1, personal_space_id: "p", spaces: [f, g] } as never,
      fileReleases: ["own-up", "f-up", "g-up"], fileReleaseFences: { "f-up": { generation: 1, space_id: "f" }, "g-up": { generation: 1, space_id: "g" } } } as DeviceState;
    const reset = fencedState(state, { generation: 2, spaces: [f, g] } as never);
    expect(reset.fileReleases).toEqual(["f-up", "g-up"]);
    expect(reset.fileReleaseFences).toEqual(state.fileReleaseFences);
    const retired = fencedState(state, { generation: 1, spaces: [f, { ...g, generation: 2 }] } as never);
    expect(retired.fileReleases).toEqual(["own-up", "f-up"]);
    expect(retired.fileReleaseFences).toEqual({ "f-up": { generation: 1, space_id: "f" } });
  });
  it("inherits pending photo files when reopening an unsynced journal and retains the completed upload ID", () => {
    const file = { id: "local-photo", uri: "file:///private/photo.jpg", name: "photo.jpg", mime_type: "image/jpeg" };
    const state = {
      ...emptyState(),
      outbox: [
        {
          id: "save-a",
          type: "save" as const,
          generation: 1,
          record: { ...row, kind: "journal" as const },
          files: [file],
        },
      ],
      fileUploads: { "local-photo": "server-attachment" },
    };
    expect(inheritedFiles(state, row.id)).toEqual([{ ...file, uploaded_id: "server-attachment" }]);
  });
  it("advances a queued correction and deletion to the successfully saved ancestor revision without losing files", () => {
    const saved = { ...row, revision: row.revision + 1, data: { attachment_ids: ["server-attachment"] } },
      file = { id: "local-photo", uri: "file:///private/photo.jpg", name: "photo.jpg", mime_type: "image/jpeg" };
    const correction: Mutation = {
      id: "save-b",
      type: "save",
      generation: 1,
      record: { ...row, body: "edited while offline" },
      files: [file],
    };
    const landed: Mutation = { id: "save-a", type: "save", generation: 1, record: row, files: [] };
    expect(advancePending(correction, landed, saved)).toMatchObject({
      record: { revision: row.revision + 1, body: "edited while offline" },
      files: [file],
    });
    expect(advancePending({ id: "delete", type: "delete", generation: 1, record: row }, landed, saved)).toMatchObject({
      record: { revision: row.revision + 1 },
    });
  });
});


import { createStockShareScope } from "./stock-share-scope";
it("quarantines ownerless stock shares and fences account and generation changes", () => {
  const scope = createStockShareScope(), anonymous = {}, signedIn = {};
  scope.observe(anonymous, null);
  scope.observe(anonymous, "issuer:account-A");
  expect(scope.allow(anonymous, "stable-A", 1)).toBe(false);
  scope.observe(signedIn, "issuer:account-A");
  expect(scope.allow(signedIn, "stable-A", 1)).toBe(true);
  expect(scope.allow(signedIn, "stable-A", 2)).toBe(false);
  scope.observe(signedIn, "issuer:account-B");
  expect(scope.allow(signedIn, "stable-B", 1)).toBe(false);
});

it("a bottle found to be the rest of another waits for the feed already linked to it, unless that one stopped", () => {
  const feed = (id: string, from_bottle: string | null, more = {}): Mutation => ({ id: `m-${id}`, type: "save", generation: 1, files: [], ...more,
    record: { id, kind: "feeding", title: "Feeding", body: "", child_id: "baby", occurred_at: "2026-11-04T02:00:00.000Z", data: { method: "bottle", amount: 10, unit: "ml", contents: "formula", from_bottle } } });
  const last = feed("last", "middle"), middle = feed("middle", "first");
  expect(waitingForEarlier([last, middle], middle)).toBe(true);
  expect(waitingForEarlier([last, middle], last)).toBe(false);
  for (const stopped of [{ error: "Not sent." }, { conflict: true }, { localOnly: true }]) expect(waitingForEarlier([feed("last", "middle", stopped), middle], middle)).toBe(false);
  // Stuck behind a stopped change to its own feed, it would never go: this one doesn't wait with it.
  const stuck = { ...feed("last", null, { error: "Not sent." }), id: "m-last-0" }, queue = [stuck, last, middle];
  expect(queue.map((m) => waitingForEarlier(queue, m))).toEqual([false, true, false]);
  // Its amount alone changes nothing they rely on.
  expect(waitingForEarlier([last, feed("middle", null)], feed("middle", null))).toBe(false);
});
it("holds later saves, imports and deletes behind any unresolved operation on the same record", () => {
  const failed: Mutation = { id: "failed", type: "save", generation: 1, record: row, files: [], error: "Upload failed" };
  const edit: Mutation = { ...failed, id: "edit", error: undefined };
  const imported: Mutation = { id: "import", type: "import", generation: 1, record_id: row.id, files: [] };
  const deleted: Mutation = { id: "delete", type: "delete", generation: 1, record: row };
  const unrelated: Mutation = { ...edit, id: "other", record: { ...row, id: "different" } };
  const queue = [failed, edit, imported, deleted, unrelated];
  expect(queue.map(m => waitingForEarlier(queue, m))).toEqual([false, true, true, true, false]);
  expect(waitingForEarlier([imported, edit], edit)).toBe(true);
});
it("retains failed and phone-only originals through relaunch, including files and latest visible edits", () => {
  const failed: Mutation = { id: "failed", type: "save", generation: 1, record: row,
    files: [{ id: "photo", uri: "file:///photo.jpg", name: "photo.jpg", mime_type: "image/jpeg" }],
    error: "Upload failed", localOnly: true };
  const edit: Mutation = { ...failed, id: "edit", record: { ...row, body: "Later edit" }, localOnly: undefined, error: undefined };
  const restored = JSON.parse(JSON.stringify({ ...emptyState(), outbox: [failed, edit] }));
  expect(restored.outbox[0]).toEqual(failed);
  expect(waitingForEarlier(restored.outbox, restored.outbox[1])).toBe(true);
  expect(pendingRecords(restored)[0].body).toBe("Later edit");
  expect(retryMutation(failed)).toMatchObject({ localOnly: false, error: undefined, conflict: false, files: failed.files });
});

it("holds saves for active imports but lets deletion cancel the import", () => {
  const save: Mutation = { id: "save", type: "save", generation: 1, record: row, files: [] };
  const jobs = [{ id: "job", record_id: row.id, status: "processing" }];
  expect(waitingForImport(jobs, save)).toBe(true);
  expect(waitingForImport(jobs, { ...save, record: { ...row, id: "other" } })).toBe(false);
  expect(waitingForImport(jobs, { id: "delete", type: "delete", generation: 1, record: row })).toBe(false);
  expect(waitingForImport([{ ...jobs[0], status: "ready" }], save)).toBe(true);
  expect(waitingForImport([{ ...jobs[0], status: "ready", reconciled: true }], save)).toBe(false);
  // A deferred native receipt saved only an original; no worker owns the record.
  expect(waitingForImport([{ ...jobs[0], status: "deferred" }], save)).toBe(false);
});

it("keeps import metadata while applying the later user's editable source fields", () => {
  const edit: Mutation = { id: "edit", type: "save", generation: 1, files: [],
    record: { ...row, body: "My note", title: "My title", data: { source_text: "My original", topics: ["My topic"], status: "queued" } } };
  const terminal = { ...row, revision: row.revision + 2, data: { summary: "Organized", status: "ready", creator: "Example creator", source_text: "Acquired text" } };
  const job = { id: "job", status: "ready", baseline: row };
  expect(advanceAfterImport(edit, terminal, job)).toMatchObject({ record: { revision: terminal.revision, title: "My title", body: "My note",
    data: { source_text: "My original", topics: ["My topic"], summary: "Organized", status: "ready", creator: "Example creator" } } });
  expect(advanceAfterImport({ ...edit, record: { ...edit.record, title: "Saved source" } }, terminal,
    { ...job, baseline: { ...row, title: "Saved source" } }))
    .toMatchObject({ record: { title: terminal.title } });
  expect(advanceAfterImport({ ...edit, record: { ...edit.record, data: row.data } }, terminal, job))
    .toMatchObject({ record: { data: { source_text: "Acquired text" } } });
  expect(advanceAfterImport(edit, terminal)).toMatchObject({ conflict: true, record: { revision: row.revision } });
});

it("applies the edit's attachment additions and removals to the terminal import list", () => {
  const baseline = { ...row, data: { attachment_ids: ["keep", "remove"] } };
  const edit: Mutation = { id: "edit", type: "save", generation: 1, files: [],
    record: { ...baseline, data: { attachment_ids: ["keep", "local-addition"] } } };
  const result = { ...baseline, revision: baseline.revision + 2,
    data: { attachment_ids: ["keep", "remove", "import-addition"] } };
  expect(advanceAfterImport(edit, result, { id: "job", status: "ready", baseline }))
    .toMatchObject({ record: { data: { attachment_ids: ["keep", "import-addition", "local-addition"] } } });
});

describe("a change waiting behind its record", () => {
  const start = { id: "s", action: "start" as const, at: "2026-11-04T12:00:00.000Z", side: "left" as const },
    end = { id: "e", action: "finish" as const, at: "2026-11-04T12:01:01.500Z" },
    feedRow = (revision: number, data: BabyRecord["data"] = { method: "breast", side: "left", state: "running", actions: [start] }): BabyRecord =>
      ({ id: "feed", kind: "feeding", title: "Feeding", body: "", child_id: "baby", occurred_at: start.at, data, revision, created_at: "", updated_at: "" }),
    accepted = (revision: number, made = revision) => feedRow(revision, { method: "breast", side: "left", state: "finished", actions: [start, { ...end, revision: made }], end_at: end.at, duration_minutes: 1.02 }),
    edit = (revision: number, data: BabyRecord["data"]): Mutation => ({ id: "edit", generation: 1, type: "save", files: [], record: { ...feedRow(revision), body: "note", data } }),
    tap: Mutation = { id: "e", generation: 1, type: "feed_action", record_id: "feed", action: end },
    saved = (revision?: number): Mutation => ({ id: "s", generation: 1, type: "save", files: [], record: { ...feedRow(revision ?? 0), revision } }),
    gone = (revision: number): Mutation => ({ id: "d", generation: 1, type: "delete", record: feedRow(revision) });
  it("keeps offline taps ahead of a note visible as each earlier tap syncs", () => {
    const pause = { id: "p", action: "pause" as const, at: "2026-11-04T12:00:10Z" },
      resume = { id: "r", action: "resume" as const, at: "2026-11-04T12:00:40Z" },
      paused = feedRow(2, withFeedAction(feedRow(1).data, { ...pause, revision: 2 })),
      finished = withFeedAction(withFeedAction(paused.data, resume), end),
      note = advancePending(edit(1, finished), { ...tap, id: pause.id, action: pause }, paused),
      back = { ...tap, id: resume.id, action: resume };
    const shown = (outbox: Mutation[]) => pendingRecords({ ...emptyState(), records: [paused], outbox })[0];
    for (const taps of [[back, tap], [tap, back, back]]) {
      expect(shown([...taps, note])).toMatchObject({ body: "note", data: { state: "finished", duration_minutes: 0.53, end_at: end.at } });
    }
    expect(shown([back, tap, edit(2, { ...finished, duration_minutes: 15 })]).data.duration_minutes).toBe(15);
  });
  it("follows one step, this phone's own write", () => {
    expect(advancePending(edit(1, { method: "breast" }), saved(1), feedRow(2))).toMatchObject({ record: { revision: 2 } });
    expect(advancePending(gone(1), saved(1), feedRow(2))).toMatchObject({ record: { revision: 2 } });
    expect(advancePending(edit(0, { method: "breast" }), saved(), feedRow(1))).toMatchObject({ record: { revision: 1 } });
  });
  it("stays put past another phone's edit, so the API raises the conflict: nothing overwritten, nothing deleted", () => {
    expect(advancePending(edit(1, { method: "breast" }), tap, accepted(3))).toMatchObject({ record: { revision: 1, data: { method: "breast" } } });
    expect(advancePending(gone(1), tap, accepted(3))).toMatchObject({ record: { revision: 1 } });
  });
  it("stays put on a replay it has already seen", () => {
    expect(advancePending(edit(2, { method: "breast" }), tap, accepted(2))).toMatchObject({ record: { revision: 2 } });
  });
  it("never moves an edit past another phone's write when a lost tap is replayed", () => {
    // The tap made 5 and its answer was lost. Polling saw 5, so the edit says 5. Another phone wrote 6. The replay answers 6.
    expect(advancePending(edit(5, { method: "breast" }), tap, accepted(6, 5))).toMatchObject({ record: { revision: 5 } });
    expect(advancePending(gone(5), tap, accepted(6, 5))).toMatchObject({ record: { revision: 5 } });
    // Built before the tap: it follows to 5 and no further, and takes nothing from the write it never saw. The API refuses it.
    const behind = advancePending(edit(4, withFeedAction(feedRow(1).data, end)), tap, { ...accepted(6, 5), data: { ...accepted(6, 5).data, duration_minutes: 9 } });
    expect(behind).toMatchObject({ record: { revision: 5, data: { duration_minutes: 1.02 } } });
  });
  it("treats a replayed create the same way: it made revision 1, wherever the row is now", () => {
    expect(advancePending(edit(1, { method: "breast" }), saved(), feedRow(2))).toMatchObject({ record: { revision: 1 } });
    expect(advancePending(edit(0, { method: "breast" }), saved(), feedRow(2))).toMatchObject({ record: { revision: 1 } });
  });
  it("doesn't guess when the API gives no proof", () => {
    const unproven = feedRow(5, { method: "breast", state: "finished", actions: [start, end] });
    expect(advancePending(edit(4, { method: "breast" }), tap, unproven)).toMatchObject({ record: { revision: 4 } });
  });
  it("follows a session's tap by the same proof", () => {
    const beat = { id: "t", action: "tap" as const, at: end.at },
      done: Mutation = { id: "t", generation: 1, type: "session_action", record_id: "feed", action: beat },
      row = (revision: number, made: number) => feedRow(revision, { session_actions: [{ ...beat, revision: made }] });
    expect(advancePending(edit(1, {}), done, row(2, 2))).toMatchObject({ record: { revision: 2 } });
    expect(advancePending(edit(2, {}), done, row(3, 2))).toMatchObject({ record: { revision: 2 } });
  });
  it("takes the API's duration when an editor opened with Done queued left it alone, so it isn't read as a correction", () => {
    const opened = withFeedAction(feedRow(1).data, end);
    expect(opened.duration_minutes).toBe(1.02);
    const stale = { ...opened, duration_minutes: 1.03 };
    // The editor captured what the phone worked out. The API's answer replaces it, and the actions come too.
    const rebased = advancePending(edit(1, opened), tap, accepted(2));
    expect(rebased).toMatchObject({ record: { revision: 2, body: "note", data: { duration_minutes: 1.02, side: "left", state: "finished", end_at: end.at, actions: [start, end] } } });
    // A value the actions don't explain was typed by a person, and stays.
    expect(advancePending(edit(1, stale), tap, accepted(2))).toMatchObject({ record: { data: { duration_minutes: 1.03 } } });
  });
  it("takes the finish when an editor opened before Done, so its empty duration isn't read as a correction", () => {
    expect(advancePending(edit(1, feedRow(1).data), tap, accepted(2))).toMatchObject({ record: { revision: 2, data: { duration_minutes: 1.02, state: "finished", end_at: end.at, actions: [start, end] } } });
  });
  it("keeps a side or duration she corrected by hand", () => {
    const corrected = { ...withFeedAction(feedRow(1).data, end), side: "right" as const };
    expect(advancePending(edit(1, corrected), tap, accepted(2))).toMatchObject({ record: { revision: 2, data: { side: "right" } } });
  });
  it("leaves records without actions alone, and ordinary saves don't rebase", () => {
    const opened = withFeedAction(feedRow(1).data, end);
    expect((advancePending(edit(1, opened), saved(1), { ...accepted(2), data: { ...accepted(2).data, duration_minutes: 9 } }) as any).record.data.duration_minutes).toBe(1.02);
  });
});

describe("a switch waiting on this phone", () => {
  const baby = { id: "baby", name: "Mia", revision: 3, details: { sex: "girl" as const, tracking: { kicks: true } } },
    bootstrap = { generation: 1, active: true, ai_available: false, children: [baby], profile: { display_name: "", timezone: "UTC", ai_consent: false } },
    off = { id: "t", generation: 1, type: "child_tracking" as const, child_id: "baby", tracking: { diaper: false }, previous: { diaper: null } };
  it("shows through a fresh bootstrap, on top of what the API says, keeping the other details", () => {
    expect(withPendingTracking({ ...emptyState(), bootstrap, outbox: [off] }).bootstrap!.children[0].details).toEqual({ sex: "girl", tracking: { kicks: true, diaper: false } });
  });
  it("follows the last change, and is the same state with nothing to show", () => {
    const back = { ...off, id: "u", tracking: { diaper: true } };
    expect(withPendingTracking({ ...emptyState(), bootstrap, outbox: [off, back] }).bootstrap!.children[0].details!.tracking).toEqual({ kicks: true, diaper: true });
    const none = { ...emptyState(), bootstrap }, same = withPendingTracking({ ...emptyState(), bootstrap, outbox: [off] });
    expect(withPendingTracking(none)).toBe(none);
    expect(withPendingTracking(same)).toBe(same);
  });
  it("copes with a baby with no details, as an older API sends", () => {
    const plain = { ...bootstrap, children: [{ id: "baby", name: "Mia", revision: 3 }] };
    expect(withPendingTracking({ ...emptyState(), bootstrap: plain, outbox: [off] }).bootstrap!.children[0].details).toEqual({ tracking: { diaper: false } });
  });
  it("goes back to what the API said, or else what it saw, when it's discarded", () => {
    const shown = withPendingTracking({ ...emptyState(), bootstrap, outbox: [off] });
    expect(withoutTracking(shown, off).bootstrap!.children[0].details!.tracking).toEqual({ kicks: true });
    const fresh = { ...baby, revision: 9 };
    expect(withoutTracking(shown, off, fresh).bootstrap!.children[0]).toBe(fresh);
    const was = { ...off, tracking: { kicks: false }, previous: { kicks: true } };
    expect(withoutTracking(withPendingTracking({ ...emptyState(), bootstrap, outbox: [was] }), was).bootstrap!.children[0].details!.tracking).toEqual({ kicks: true });
  });
  it("is decided by the switches: nothing to send once the API has them", () => {
    expect(trackingStep(undefined, off)).toBe("gone");
    expect(trackingStep(baby, off)).toBe("send");
    expect(trackingStep({ ...baby, revision: 8, details: { tracking: { kicks: true, diaper: false } } }, off)).toBe("done");
  });
});

describe("a birth date waiting on this phone", () => {
  const bootstrap = { generation: 1, active: true, ai_available: false, children: [{ id: "baby", name: "Mia", revision: 3, due_date: "2026-12-10", birth_date: null }],
      profile: { display_name: "", timezone: "UTC", ai_consent: false } },
    born: Mutation = { id: "b", generation: 1, type: "child_birth", child_id: "baby", birth_date: "2026-11-05", previous: null };
  it("shows through a fresh bootstrap, and takes only the date", () => {
    const shown = withPendingBirths({ ...emptyState(), bootstrap, outbox: [born] }).bootstrap!.children[0];
    expect(shown).toEqual({ id: "baby", name: "Mia", revision: 3, due_date: "2026-12-10", birth_date: "2026-11-05" });
  });
  it("follows the last change, and changes nothing with none queued", () => {
    const back: Mutation = { ...(born as any), id: "u", birth_date: null, previous: "2026-11-05" };
    expect(withPendingBirths({ ...emptyState(), bootstrap, outbox: [born, back] }).bootstrap!.children[0].birth_date).toBeNull();
    const state = { ...emptyState(), bootstrap };
    expect(withPendingBirths(state)).toBe(state);
  });
  it("is decided by the date, never by the revision", () => {
    const child = (birth_date: string | null) => ({ ...bootstrap.children[0], birth_date, revision: 9 }), step = born as Extract<Mutation, { type: "child_birth" }>;
    expect(birthStep(child(null), step)).toBe("send");
    expect(birthStep(child("2026-11-05"), step)).toBe("done");
    expect(birthStep(child("2026-11-04"), step)).toBe("different");
    expect(birthStep(undefined, step)).toBe("gone");
  });
  it("orders behind its own child's changes only, and holds no files", () => {
    expect(mutationRecordId(born)).toBe("baby");
    expect([...uploadedReferences({ ...emptyState(), outbox: [born] })]).toEqual([]);
    expect(pendingRecords({ ...emptyState(), outbox: [born] })).toEqual([]);
  });
});

describe("what a rejected tap means", () => {
  const end = { id: "e", action: "finish" as const, at: "2026-11-04T12:01:00.000Z" }, base = { id: "feed", kind: "feeding" as const, title: "", body: "", child_id: null, occurred_at: end.at, revision: 2, created_at: "", updated_at: "" };
  it("drops only for a record known gone or deliberately untimed", () => {
    expect(rejectedAction(null, end)).toBe("removed");
    expect(rejectedAction({ ...base, data: { method: "breast", state: "finished" } }, end)).toBe("plain");
    expect(rejectedAction({ ...base, data: { method: "bottle" } }, end)).toBe("plain");
  });
  it("counts a tap the record already holds, and keeps anything still timed", () => {
    expect(rejectedAction({ ...base, data: { method: "breast", actions: [end] } }, end)).toBe("applied");
    expect(rejectedAction({ ...base, data: { method: "breast", actions: [{ id: "s", action: "start", at: end.at, side: "left" }] } }, end)).toBe("unresolved");
    expect(rejectedAction({ ...base, data: { method: "breast", state: "unknown_end" } }, end)).toBe("unresolved");
  });
  it("backs off further each try, and no further than five minutes", () => {
    const tap: Extract<Mutation, { type: "feed_action" }> = { id: "e", generation: 1, type: "feed_action", record_id: "feed", action: end }, now = Date.parse(end.at);
    const once = retryLater(tap, now), twice = retryLater(once, now), many = retryLater({ ...tap, attempts: 30 }, now);
    expect(Date.parse(once.hold_until!) - now).toBe(5000);
    expect(Date.parse(twice.hold_until!) - now).toBe(10_000);
    expect(Date.parse(many.hold_until!) - now).toBe(300_000);
    expect(once.id).toBe("e");
  });
});

describe("feed actions in the outbox", () => {
  const action = (id: string, kind: "switch" | "finish", at: string): Extract<Mutation, { type: "feed_action" }> =>
    ({ id, generation: 1, type: "feed_action", record_id: "feed", action: { id, action: kind, at, ...(kind === "switch" ? { side: "right" } : {}) } });
  const create: Mutation = { id: "create", generation: 1, type: "save", files: [], record: { id: "feed", kind: "feeding", title: "Feeding", body: "", child_id: "baby", occurred_at: "2026-11-04T12:00:00.000Z",
    data: { method: "breast", side: "left", state: "running", actions: [{ id: "start", action: "start", at: "2026-11-04T12:00:00.000Z", side: "left" }] } } };
  it("waits behind its record's create, and each action behind the one before", () => {
    const first = action("a", "switch", "2026-11-04T12:05:00.000Z"), second = action("b", "finish", "2026-11-04T12:09:00.000Z"), outbox = [create, first, second];
    expect(mutationRecordId(first)).toBe("feed");
    expect(waitingForEarlier(outbox, first)).toBe(true);
    expect(waitingForEarlier([first, second], first)).toBe(false);
    expect(waitingForEarlier([first, second], second)).toBe(true);
    const other: Mutation = { ...create, id: "other", record: { ...create.record, id: "other-record" } };
    expect(waitingForEarlier([create, other], other)).toBe(false);
  });
  it("shows on the record while queued, offline, and leaves when the record is removed", () => {
    const state = { ...emptyState(), outbox: [create, action("a", "switch", "2026-11-04T12:05:00.000Z"), action("b", "finish", "2026-11-04T12:09:00.000Z")] };
    expect(pendingRecords(state)[0].data).toMatchObject({ state: "finished", side: "both", duration_minutes: 9 });
    const gone: Mutation = { id: "gone", generation: 1, type: "delete", record: { ...create.record, revision: 0, created_at: "", updated_at: "" } };
    expect(pendingRecords({ ...state, outbox: [...state.outbox, gone] })).toEqual([]);
  });
  it("is not changed by a record landing, and does not count as files or a routine", () => {
    const queued = action("a", "finish", "2026-11-04T12:09:00.000Z");
    expect(advancePending(queued, create, { ...create.record, revision: 3, created_at: "", updated_at: "" })).toBe(queued);
    expect([...uploadedReferences({ ...emptyState(), outbox: [queued] })]).toEqual([]);
  });
  it("holds until its Undo window ends, and only then", () => {
    const held = { ...action("a", "finish", "2026-11-04T12:09:00.000Z"), hold_until: "2026-11-04T12:09:06.500Z" }, at = (s: string) => new Date(s).getTime();
    expect(heldUntil(held, at("2026-11-04T12:09:06.000Z"))).toBe(at("2026-11-04T12:09:06.500Z"));
    expect(heldUntil(held, at("2026-11-04T12:09:06.500Z"))).toBe(0);
    expect(heldUntil(action("b", "finish", "2026-11-04T12:09:00.000Z"))).toBe(0);
    expect(heldUntil(create)).toBe(0);
  });
});

describe("what a save was built on", () => {
  const start = { id: "s", action: "start" as const, at: "2026-11-04T12:00:00.000Z", side: "left" as const },
    swap = { id: "swap", generation: 1, type: "feed_action" as const, record_id: "feed", action: { id: "swap", action: "switch" as const, at: "2026-11-04T12:05:00.000Z", side: "right" as const } },
    feed = { ...optimisticRecord({ id: "feed", kind: "feeding", title: "Feeding", body: "", child_id: null, occurred_at: start.at, data: { method: "breast" as const, side: "left" as const, state: "running" as const, actions: [start] } }), revision: 1 },
    state = { ...emptyState(), records: [feed] };
  const queuedNote = (from: typeof state, id = "note") => {
    const shown = pendingRecords(from).find((r) => r.id === "feed")!;
    return addMutation(from, { id, generation: 1, type: "save", files: [], record: { ...shown, body: id } });
  };
  it("records the queued changes it already shows", () => {
    expect(queuedNote(addMutation(state, swap)).outbox[1]).toMatchObject({ base: { after: ["swap"] } });
  });
  it("records Save intent for a new entry without inventing earlier changes", () => {
    expect(addMutation(emptyState(), { id: "new", generation: 1, type: "save", files: [], record: feed }).outbox[0]).toHaveProperty("base", { after: [] });
  });
  it("follows only a request it saw", () => {
    const seen = queuedNote(addMutation(state, swap)).outbox[1];
    const unseen = { ...seen, base: { after: [] } };
    const made = { ...feed, revision: 2, data: { ...feed.data, actions: [start, { ...swap.action, revision: 2 }] } };
    expect(advancePending(seen, swap, made)).toMatchObject({ record: { revision: 2 }, base: { after: [] } });
    expect(advancePending(unseen, swap, made)).toBe(unseen);
  });
  it("forgets old outcomes unless a kept draft still needs one, and a new space starts with none", () => {
    let kept = { ...state, drafts: { open: { ...feed, files: [], existing: true, base: { after: ["oldest"] } } } } as any;
    kept = withSettled(kept, "oldest", { made: 2 });
    for (let at = 0; at < 60; at++) kept = withSettled(kept, "change-" + at, { made: at });
    expect(kept.settled.oldest).toEqual({ made: 2 });
    expect(kept.settled["change-0"]).toBeUndefined();
    expect(Object.keys(kept.settled)).toHaveLength(51);
    expect(fencedState({ ...kept, bootstrap: { generation: 1 } }, 2)).not.toHaveProperty("settled");
  });
  describe("discarding a queued change", () => {
    const file = (id: string) => ({ id, uri: id, name: id, mime_type: "image/jpeg", uploaded_id: "up-" + id });
    const save = (id: string, body: string, files: ReturnType<typeof file>[] = [], recordId = "feed") =>
      ({ id, generation: 1, type: "save" as const, files, record: { ...feed, id: recordId, body } });
    const queue = (...changes: any[]) => changes.reduce((at, change) => addMutation(at, change), state as any) as typeof state & { outbox: any[] };
    const ids = (s: { outbox: { id: string }[] }) => s.outbox.map((m) => m.id);
    it("takes every later change to that record with it, feed actions too, and leaves the rest in order", () => {
      const other = save("other", "Another entry", [], "elsewhere"), again = { ...swap, id: "again", action: { ...swap.action, id: "again" } };
      const queued = queue(save("first", "one"), other, swap, save("note", "two"), again);
      expect(queuedChain(queued.outbox, queued.outbox[2]).map((m) => m.id)).toEqual(["swap", "note", "again"]);
      const left = withoutChain(queued, queued.outbox[2]);
      expect(ids(left)).toEqual(["first", "other"]);
      expect(left.settled).toEqual({ swap: { discarded: true }, note: { discarded: true }, again: { discarded: true } });
    });
    it("takes only itself when nothing follows it, and says nothing extra", () => {
      const queued = queue(save("first", "one"), swap);
      expect(ids(withoutChain(queued, queued.outbox[1]))).toEqual(["first"]);
      expect(queuedChain(queued.outbox, queued.outbox[1])).toHaveLength(1);
      expect(laterChangesNotice(0)).toBe("");
      expect(laterChangesNotice(1)).toBe("This also removes 1 later change to this entry.");
      expect(laterChangesNotice(2)).toBe("This also removes 2 later changes to this entry.");
    });
    it("leaves the row exactly as last synced", () => {
      const queued = queuedNote(addMutation(state, swap));
      const left = withoutChain(queued, queued.outbox[0]);
      expect(left.records).toEqual([feed]);
      expect(pendingRecords(left)).toEqual([feed]);
    });
    it("keeps a photo an earlier save still has: A adds X, B and C inherit it, and discarding B leaves A", () => {
      const x = file("x"), queued = queue(save("a", "A", [x]), save("b", "B", [x]), save("c", "C", [x]));
      const left = withoutChain(queued, queued.outbox[1]);
      expect(ids(left)).toEqual(["a"]);
      expect((left.outbox[0] as any).files).toEqual([x]);
      expect(left.fileReleases).toEqual([]);
    });
    it("releases what only the discarded changes referred to, and keeps what a draft or an earlier save does", () => {
      const x = file("x"), y = file("y"), z = file("z");
      const queued = { ...queue(save("a", "A", [x]), save("b", "B", [x, y, z])), drafts: { kept: { ...feed, files: [z], existing: true } } };
      expect(withoutChain(queued, queued.outbox[1]).fileReleases).toEqual(["up-y"]);
      const none = withoutChain({ ...queued, drafts: {} }, queued.outbox[0]);
      expect(none.outbox).toEqual([]);
      expect(none.fileReleases?.sort()).toEqual(["up-x", "up-y", "up-z"]);
    });
    it("can't bring discarded text back, however many times she discards", () => {
      let queued = queue(save("a", "A"), save("b", "A then B"), save("c", "A then B then C"));
      queued = withoutChain(queued, queued.outbox[2]) as typeof queued;
      expect(pendingRecords(queued)[0].body).toBe("A then B");
      queued = withoutChain(queued, queued.outbox[1]) as typeof queued;
      expect(pendingRecords(queued)[0].body).toBe("A");
      queued = withoutChain(queued, queued.outbox[0]) as typeof queued;
      expect(pendingRecords(queued)).toEqual([feed]);
      expect(queued.outbox).toEqual([]);
    });
    it("leaves nothing behind that waits on what went", () => {
      const queued = queue(save("a", "A"), save("b", "B"), save("c", "C")), left = withoutChain(queued, queued.outbox[1]);
      expect(waitingForEarlier(left.outbox, left.outbox[0])).toBe(false);
      const after = addMutation(left, save("new", "Written after"));
      expect(ids(after)).toEqual(["a", "new"]);
      expect(ids(withoutChain(after, after.outbox[0]))).toEqual([]);
    });
    it("proves the revision of a sent tap that turns out to have landed, and forgets the row of one that's gone", () => {
      const queued = queuedNote(addMutation(state, { ...swap, sent: true }));
      const landed = { ...feed, revision: 2, data: { ...feed.data, side: "both" as const, actions: [start, { ...swap.action, revision: 2 }] } };
      const left = withoutChain(queued, queued.outbox[0], landed);
      expect(left.outbox).toEqual([]);
      expect(left.records).toEqual([landed]);
      expect(left.settled).toEqual({ swap: { made: 2 }, note: { discarded: true } });
      expect(withoutChain(queued, queued.outbox[0], null).records).toEqual([]);
      expect(withoutChain(queued, queued.outbox[0], feed).settled?.swap).toEqual({ discarded: true });
    });
    it("still works on a save or draft kept with the longer form an earlier test build wrote", () => {
      const old = { ...save("old", "Kept"), base: { record: feed, after: ["swap"], files: ["x"] } };
      const queued = { ...state, outbox: [swap, old] } as any;
      expect(ids(withoutChain(queued, swap))).toEqual([]);
      const draft = { ...feed, body: "Typing", files: [], existing: true, base: { record: feed, after: ["swap"], files: [] } };
      expect(settledDraft(draft, { ...state, outbox: [], settled: { swap: { files: ["x"] } } } as any)).toMatchObject({ revision: 1, body: "Typing", base: { after: [] } });
      const landed = { ...old, base: { ...old.base, after: ["swap"] } };
      expect(advancePending(landed as any, swap, { ...feed, revision: 2, data: { ...feed.data, actions: [start, { ...swap.action, revision: 2 }] } })).toMatchObject({ record: { revision: 2 } });
    });
    it("loads a save from build 32 with no base at all", () => {
      const old = save("old", "Kept"), queued = { ...state, outbox: [old, swap] } as any;
      expect(ids(withoutChain(queued, old))).toEqual([]);
      expect(ids(withoutChain(queued, swap))).toEqual(["old"]);
    });
  });
  describe("a draft built on a change that has left", () => {
    const draftOn = (from: DeviceState, over: object = {}) => {
      const shown = pendingRecords(from).find((r) => r.id === "feed")!;
      return { ...shown, files: [], existing: true, base: baseOf(from, "feed"), body: "Typing", title: "Mine", ...over };
    };
    it("is left alone until one has", () => {
      const queued = addMutation(state, swap), draft = draftOn(queued);
      expect(settledDraft(draft, queued)).toBe(draft);
    });
    it("moves one revision for a change it saw land, and keeps everything she wrote", () => {
      const queued = addMutation(state, swap), draft = draftOn(queued);
      const settled = settledDraft(draft, withSettled({ ...state, outbox: [], records: [{ ...feed, revision: 2 }] }, "swap", { made: 2 }));
      expect(settled).toEqual({ ...draft, revision: 2, base: { after: [] } });
    });
    it("doesn't move for the row, or for a revision that isn't the next one", () => {
      const queued = addMutation(state, swap), draft = draftOn(queued);
      const skipped = withSettled({ ...state, outbox: [], records: [{ ...feed, revision: 7 }] }, "swap", { made: 5 });
      expect(settledDraft(draft, skipped).revision).toBe(1);
      expect(settledDraft(draft, { ...state, outbox: [], records: [{ ...feed, revision: 7 }] }).revision).toBe(1);
    });
    it("keeps every word and photo when the change is discarded, and only its revision and list move", () => {
      const x = { id: "x", uri: "x", name: "x", mime_type: "image/jpeg" };
      const queued = addMutation(state, swap), draft = { ...draftOn(queued), files: [x] };
      const settled = settledDraft(draft, withoutChain(queued, queued.outbox[0]));
      expect(settled).toEqual({ ...draft, revision: 1, base: { after: [] } });
    });
    it("goes back to the saved row's revision, and never up to one it hasn't seen", () => {
      const queued = addMutation(state, swap), draft = { ...draftOn(queued), revision: 4 };
      expect(settledDraft(draft, withoutChain(queued, queued.outbox[0])).revision).toBe(1);
      const moved = withoutChain(queued, queued.outbox[0], { ...feed, revision: 6, body: "From the other phone" });
      expect(settledDraft(draftOn(queued), moved).revision).toBe(1);
    });
    it("becomes a plain new entry when what it was built on was the create", () => {
      const create = { id: "create", generation: 1, type: "save" as const, files: [], record: { ...feed, revision: undefined } };
      const queued = addMutation(emptyState(), create), draft = draftOn(queued as typeof state);
      const settled = settledDraft(draft, withoutChain(queued, queued.outbox[0]));
      expect(settled.revision).toBeFalsy();
      expect(settled).toMatchObject({ body: "Typing", base: { after: [] } });
    });
    it("follows what's left after the discarded part of its chain goes", () => {
      const queued = queuedNote(addMutation(state, swap)), draft = draftOn(queued);
      const left = withoutChain(queued, queued.outbox[1]), settled = settledDraft(draft, left);
      expect(settled).toMatchObject({ revision: 1, base: { after: ["swap"] } });
      const landed = withSettled({ ...left, outbox: [], records: [{ ...feed, revision: 2 }] }, "swap", { made: 2 });
      expect(settledDraft(settled, landed)).toMatchObject({ revision: 2, base: { after: [] } });
    });
  });
  describe("what an edit to a feed sends", () => {
    const swapped = pendingRecords(addMutation(state, swap)).find((r) => r.id === "feed")!;
    it("leaves out what only follows from its taps, so a discarded Switch can't finish the feed", () => {
      expect(swapped.data.side).toBe("both");
      const sent = feedEdit({ ...swapped, body: "Sleepy" });
      expect(sent).toMatchObject({ body: "Sleepy", revision: 1 });
      for (const key of ["actions", "state", "side", "duration_minutes", "end_at"]) expect(sent.data).not.toHaveProperty(key);
    });
    it("sends a side or duration she changed by hand", () => {
      const fixed = { ...swapped, data: { ...swapped.data, side: "right" as const } };
      expect(feedEdit(fixed)).toBe(fixed);
      const timed = { ...swapped, data: { ...swapped.data, duration_minutes: 12 } };
      expect(feedEdit(timed)).toBe(timed);
    });
    it("sends a new feed and anything else whole", () => {
      const created = { ...swapped, revision: undefined };
      expect(feedEdit(created)).toBe(created);
      const bottle = { ...feed, data: { method: "bottle" as const, amount: 3, unit: "oz" as const } };
      expect(feedEdit(bottle)).toBe(bottle);
    });
  });
});

it("clearing a refused reread keeps later screenshot edits, originals and drafts", () => {
  const original = optimisticRecord({id:"source",kind:"source",title:"Saved",body:"",child_id:null,occurred_at:"2026-11-07T00:00:00Z",data:{attachment_ids:["original"]}});
  const state: DeviceState = {...emptyState(), records:[original], heldDrafts:[{
    id:"held-visit", draft:{...original,id:"unfinished-note",kind:"journal",title:"Private visit note",body:"Unfinished words",data:{},
      files:[{id:"held-shot",uri:"file:///held.png",name:"Held photo",mime_type:"image/png"}]},
  }], outbox:[
    {id:"refused",type:"import",record_id:original.id,generation:1,error:"Processing limit",files:[]},
    {id:"screenshot-edit",type:"save",generation:1,record:{...original,data:{attachment_ids:["original","new-shot"]}},files:[{id:"shot",uri:"file:///screenshot.png",name:"Screenshot",mime:"image/png"}] as any,base:{after:["refused"]}},
  ]};
  const cleared = withoutRefusedRetry(state, "refused");
  expect(cleared.outbox.map((item) => item.id)).toEqual(["screenshot-edit"]);
  expect(cleared.records).toEqual(state.records);
  expect(cleared.fileUploads).toEqual(state.fileUploads);
  expect(cleared.heldDrafts).toBe(state.heldDrafts);
  expect(cleared.fileReleases).toEqual(state.fileReleases);
  expect(cleared.settled?.refused).toEqual({discarded:true});
  expect(pendingRecords(cleared)[0].data.attachment_ids).toEqual(["original","new-shot"]);
});

describe("#920 CodeRabbit regression fixes", () => {
  const personal = "personal-space", famA = "family-a", famB = "family-b";
  const boot = (spaces = [
    { id: personal, kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 },
    { id: famB, kind: "family" as const, role: "parent" as const, generation: 1, access_version: 1 },
  ]) => ({
    generation: 1,
    active: true,
    ai_available: false,
    profile: { display_name: "", timezone: "UTC", ai_consent: false },
    personal_space_id: personal,
    spaces,
    children: [],
  });

  it("addMutation rejects saves targeting a former family space or stale generation", () => {
    const state: DeviceState = { ...emptyState(), bootstrap: boot() };
    const stale: Mutation = {
      id: "m1",
      generation: 1,
      space_id: famA,
      type: "save",
      files: [],
      record: { id: "visit", kind: "event", title: "Pediatrician", body: "", child_id: null, occurred_at: "2026-11-10T00:00:00Z", space_id: famA, generation: 1, data: {} },
    };
    expect(addMutation(state, stale)).toBe(state);
    const mismatchedRow: Mutation = {
      id: "m2",
      generation: 1,
      space_id: famB,
      type: "save",
      files: [],
      record: { id: "visit2", kind: "event", title: "Pediatrician", body: "", child_id: null, occurred_at: "2026-11-10T00:00:00Z", space_id: famA, generation: 1, data: {} },
    };
    expect(addMutation(state, mismatchedRow)).toBe(state);
    const wrongGen: Mutation = {
      id: "m3",
      generation: 1,
      space_id: famB,
      type: "save",
      files: [],
      record: { id: "visit3", kind: "event", title: "Pediatrician", body: "", child_id: null, occurred_at: "2026-11-10T00:00:00Z", space_id: famB, generation: 99, data: {} },
    };
    expect(addMutation(state, wrongGen)).toBe(state);
  });

  it("pendingRecords hides queued edits to events created by a blocked split while keeping unrelated edits visible", () => {
    const series = { id: "series-s", kind: "event" as const, title: "Series S", body: "", child_id: null, occurred_at: "2026-11-10T00:00:00Z", data: { timezone: "UTC" }, revision: 2 };
    const splitNew = { id: "event-e", kind: "event" as const, title: "Split E", body: "", child_id: null, occurred_at: "2026-11-17T00:00:00Z", data: { timezone: "UTC" } };
    const unrelated = { id: "event-u", kind: "event" as const, title: "Unrelated U", body: "", child_id: null, occurred_at: "2026-11-18T00:00:00Z", data: { timezone: "UTC" } };
    const state: DeviceState = {
      ...emptyState(),
      records: [],
      outbox: [
        { id: "m-gone", generation: 1, type: "save", gone: true, error: "Gone", files: [], record: series },
        { id: "m-split", generation: 1, type: "event_split", series, event: splitNew, from_start: "2026-11-17T00:00:00Z", files: [] },
        { id: "m-edit-e", generation: 1, type: "save", files: [], record: { ...splitNew, title: "Edited E" } },
        { id: "m-edit-u", generation: 1, type: "save", files: [], record: unrelated },
      ],
    };
    const visible = pendingRecords(state);
    expect(visible.map((r) => r.id)).toEqual(["event-u"]);
  });

  it("keepVisitInPersonal rejects the chain unchanged if any save in the chain fails personalRecovery", () => {
    const earlier: Mutation = {
      id: "m-earlier",
      generation: 1,
      space_id: personal,
      type: "save",
      files: [],
      record: { id: "note-1", kind: "question", title: "Q", body: "Earlier", child_id: null, occurred_at: "2026-11-10T00:00:00Z", space_id: famB, data: { event_id: "visit" } },
    };
    const later: Mutation = {
      id: "m-later",
      generation: 1,
      space_id: personal,
      type: "save",
      error: "Review link",
      files: [],
      record: { id: "note-1", kind: "question", title: "Q", body: "Later", child_id: null, occurred_at: "2026-11-10T00:00:00Z", space_id: personal, data: { event_id: "visit" } },
    };
    const state: DeviceState = { ...emptyState(), bootstrap: boot(), outbox: [earlier, later] };
    const next = keepVisitInPersonal(state, later, () => "uuid");
    expect(next).toBe(state);
    expect((next.outbox[0] as Extract<Mutation, { type: "save" }>).record.kind).toBe("question");
    expect((next.outbox[1] as Extract<Mutation, { type: "save" }>).record.kind).toBe("question");
  });

  it("rereadHeld checks heldAsBefore even when the reread returns null", () => {
    const beforeSpaces = [
      { id: personal, kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 },
      { id: famB, kind: "family" as const, role: "parent" as const, generation: 2, access_version: 1 },
    ];
    const tap: Mutation = {
      id: "tap-1",
      generation: 2,
      space_id: famB,
      type: "feed_action",
      record_id: "feed-1",
      action: { id: "a1", action: "finish", at: "2026-11-10T00:00:00Z" },
    };
    const unchanged: DeviceState = { ...emptyState(), bootstrap: boot(beforeSpaces), outbox: [tap] };
    expect(rereadHeld(unchanged, "tap-1", null, beforeSpaces)).toBe(true);

    const changedVersion: DeviceState = {
      ...emptyState(),
      bootstrap: boot([beforeSpaces[0], { ...beforeSpaces[1], access_version: 2 }]),
      outbox: [tap],
    };
    expect(rereadHeld(changedVersion, "tap-1", null, beforeSpaces)).toBe(false);

    const changedGen: DeviceState = {
      ...emptyState(),
      bootstrap: boot([beforeSpaces[0], { ...beforeSpaces[1], generation: 3 }]),
      outbox: [tap],
    };
    expect(rereadHeld(changedGen, "tap-1", null, beforeSpaces)).toBe(false);
  });
});

describe("a photo added to a diaper still waiting to sync (#977)", () => {
  it("queues behind the create, takes the revision it makes, and keeps its photo and its explicit list", () => {
    const diaper = { ...optimisticRecord({ id: "d", kind: "diaper", title: "Diaper", body: "", child_id: "baby", occurred_at: "2026-11-04T00:00:00.000Z", data: { type: "dirty" } }), revision: undefined },
      photo = { id: "p", uri: "file:///private/p.jpg", name: "p.jpg", mime_type: "image/jpeg" },
      create: Mutation = { id: "m1", type: "save", generation: 1, record: diaper, files: [] };
    let state = addMutation({ ...emptyState(), bootstrap: { generation: 1, active: true, ai_available: false, children: [], profile: { display_name: "", timezone: "UTC", ai_consent: false } } }, create);
    const edit: Mutation = { id: "m2", type: "save", generation: 1, record: { ...diaper, data: { type: "dirty", attachment_ids: [] } }, files: [photo], base: baseOf(state, "d") };
    state = addMutation(state, edit);
    expect(state.outbox.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(state.outbox[1]).toMatchObject({ files: [photo], base: { after: ["m1"] } });
    const landed = { ...diaper, revision: 1, created_at: "", updated_at: "" };
    const next = advancePending(state.outbox[1], create, landed);
    expect(next).toMatchObject({ record: { revision: 1, data: { type: "dirty", attachment_ids: [] } }, files: [photo], base: { after: [] } });
  });
});

describe("a photo added and taken off again offline (#977)", () => {
  it("is the entry's no more: the latest queued save says what it keeps, and the earlier one still holds it to deliver", () => {
    const diaper = { id: "d", kind: "diaper" as const, title: "Diaper", body: "", child_id: "baby", occurred_at: "2026-11-04T00:00:00.000Z", data: { type: "dirty" as const } },
      photo = { id: "p", uri: "file:///private/p.jpg", name: "p.jpg", mime_type: "image/jpeg" },
      added: Mutation = { id: "m1", type: "save", generation: 1, record: diaper, files: [photo] },
      removed: Mutation = { id: "m2", type: "save", generation: 1, record: { ...diaper, data: { type: "dirty", attachment_ids: [] } }, files: [] };
    expect(inheritedFiles({ ...emptyState(), outbox: [added] }, "d")).toEqual([photo]);
    const state = { ...emptyState(), outbox: [added, removed] };
    expect(inheritedFiles(state, "d")).toEqual([]);
    expect(state.outbox[0]).toMatchObject({ files: [photo] });
  });
});

it("clears only the selection belonging to the family that was removed", () => {
  const state = emptyState();
  state.bootstrap = { generation: 1, children: [{ id: "mia", name: "Mia", space_id: "f", revision: 1 }] } as DeviceState["bootstrap"];
  state.selectedChild = "mia";
  expect(withoutFamily(state, "other", () => "id").selectedChild).toBe("mia");
  expect(withoutFamily(state, "f", () => "id").selectedChild).toBeNull();
});

describe("a labor alert goes with the family it was raised for (#991)", () => {
  const alert = (space?: string) => ({ at: "2026-12-08T01:00:00.000Z", anchorId: "c", rule: { apart_min: 5, long_min: 1, hours: 1 }, ...(space ? { space_id: space, generation: 1 } : {}) });
  const space = (id: string, generation = 1) => ({ id, kind: (id === "p" ? "personal" : "family") as "personal" | "family", role: "parent" as const, generation, access_version: 1 });
  // Both babies' families are being sent again, so neither baby is in the snapshot.
  const state = () => ({ ...emptyState(), bootstrap: { generation: 1, personal_space_id: "p", spaces: [space("p"), space("f"), space("g")], children: [] },
    changes: { cursor: {}, access: {}, resync: ["g"] }, laborAlerts: { mia: alert("f"), ana: alert("g") } }) as unknown as DeviceState;
  it("leaves with a family reset at the account's new generation, even when its baby isn't in the snapshot", () => {
    const next = fencedState(state(), { generation: 2, spaces: [space("p", 2), space("f", 2), space("g")] } as never);
    expect(Object.keys(next.laborAlerts ?? {})).toEqual(["ana"]);
  });
  it("leaves with a family erased and begun again under the same id", () => {
    const next = fencedState(state(), { generation: 1, spaces: [space("p"), space("f", 2), space("g")] } as never);
    expect(Object.keys(next.laborAlerts ?? {})).toEqual(["ana"]);
  });
  it("leaves with the family she left, and an older alert still goes by its baby", () => {
    const left = withoutFamily(state(), "f", () => "id");
    expect(Object.keys(left.laborAlerts ?? {})).toEqual(["ana"]);
    const older = { ...state(), laborAlerts: { mia: alert() } } as DeviceState;
    expect(Object.keys(withoutFamily(older, "f", () => "id").laborAlerts ?? {})).toEqual(["mia"]);
  });
});

describe("call sheet symptoms drafts follow family leave and generation fences (#1113)", () => {
  const space = (id: string, generation = 1) => ({ id, kind: (id === "p" ? "personal" : "family") as "personal" | "family", role: "parent" as const, generation, access_version: 1 });
  const state = (): DeviceState => ({
    ...emptyState(),
    bootstrap: {
      generation: 1,
      active: true,
      ai_available: false,
      personal_space_id: "p",
      spaces: [space("p"), space("f"), space("g")],
      children: [
        { id: "own", name: "Own", revision: 1, due_date: "2026-12-20", space_id: "p" },
        { id: "mia", name: "Mia", revision: 1, due_date: "2026-12-20", space_id: "f" },
        { id: "ana", name: "Ana", revision: 1, due_date: "2026-12-20", space_id: "g" },
      ],
      profile: { display_name: "P", timezone: "UTC", ai_consent: false },
    },
    callSheetSymptoms: {
      "parent-a:own": { text: "Own draft", owner: "parent-a", child_id: "own", space_id: "p", generation: 1 },
      "parent-a:mia": { text: "F draft", owner: "parent-a", child_id: "mia", space_id: "f", generation: 1 },
      "parent-a:ana": { text: "G draft", owner: "parent-a", child_id: "ana", space_id: "g", generation: 1 },
    },
  });

  it("keeps a resyncing family draft across a personal reset only at the same generation", () => {
    const phone = state();
    phone.bootstrap!.children = [];
    phone.changes = { cursor: {}, access: {}, resync: ["f"] };
    const reset = (generation: number) => fencedState(phone, { generation: 2, spaces: [space("p", 2), space("f", generation), space("g")] } as never);
    expect(Object.keys(reset(1).callSheetSymptoms ?? {})).toEqual(["parent-a:mia"]);
    expect(reset(2).callSheetSymptoms).toBeUndefined();
  });

  it("purges left family drafts on withoutFamily and retired/reset drafts on fencedState", () => {
    expect(Object.keys(withoutFamily(state(), "f", () => "id").callSheetSymptoms ?? {}).sort()).toEqual(["parent-a:ana", "parent-a:own"]);
    expect(Object.keys(fencedState(state(), { generation: 1, spaces: [space("p"), space("f", 2), space("g")] } as never).callSheetSymptoms ?? {}).sort()).toEqual(["parent-a:ana", "parent-a:own"]);
    expect(Object.keys(fencedState(state(), { generation: 2, spaces: [space("p", 2), space("f", 2), space("g")] } as never).callSheetSymptoms ?? {})).toEqual(["parent-a:ana"]);
  });
});

describe("careFirst (Build 86)", () => {
  const rec = (id: string, kind: BabyRecord["kind"]) => ({ id, kind, title: id, body: "", child_id: null, occurred_at: "2026-11-04T12:00:00.000Z", data: {}, revision: 1 }) as BabyRecord,
    photo = { id: "p", generation: 1, type: "save" as const, record: rec("album", "journal"), files: [{ id: "f", uri: "file:///f.jpg", name: "f.jpg", mime_type: "image/jpeg" }] },
    feed = { id: "c", generation: 1, type: "save" as const, record: rec("feed", "feeding"), files: [] },
    feedPhoto = { ...feed, id: "cp", files: photo.files },
    tap = { id: "t", generation: 1, type: "feed_action" as const, record_id: "feed", action: { id: "a", action: "pause", at: "2026-11-04T12:01:00.000Z" } },
    note = { id: "n", generation: 1, type: "save" as const, record: rec("note", "journal"), files: [] };
  it("tries quick care first, then everything in the order it was made", () => {
    const order = careFirst([photo, note, feed, tap] as never).map((m) => m.id);
    expect(order).toEqual(["c", "t", "p", "n", "c", "t"]);
  });
  it("keeps even uploaded diaper photos behind older albums on every replay", () => {
    expect(quickCare(feedPhoto as never)).toBe(false);
    const diaper = { ...feedPhoto, record: rec("d", "diaper"), files: [{ ...photo.files[0], uploaded_id: "server-f" }] };
    expect(careFirst([photo, diaper] as never).map(m => m.id)).toEqual(["p", "cp"]);
    expect(quickCare(note as never)).toBe(false);
  });
});

describe("Discard, when a light pull took in a newer copy around its read (lib/change-pull.ts)", () => {
  const record = (revision: number, side = "left") => ({ ...optimisticRecord({ id: "feed", kind: "feeding", title: "Feed", body: "", child_id: null, occurred_at: "2026-11-04T12:00:00.000Z", data: { side } as never }), revision }),
    queued = { id: "q", generation: 1, type: "save", files: [], record: record(1, "right") } as unknown as Mutation,
    holding = (revision: number) => ({ ...emptyState(), records: [record(revision)], outbox: [queued] });
  it("keeps the newer record the pull took in between the read and the discard", () => {
    const pulled = holding(2), read = record(1);
    // The same record object: `optimisticRecord` stamps the clock, so a second `record(2)` can be a millisecond later.
    expect(withoutChain(pulled, queued, read).records).toEqual(pulled.records);
    expect(withoutChain(pulled, queued, read).outbox).toEqual([]);
  });
  it("takes the read when it came after the pull, so it's at least as new", () => {
    const read = { ...record(2), title: "Read" };
    expect(withoutChain(holding(2), queued, read).records).toEqual([read]);
    expect(withoutChain(holding(1), queued, read).records).toEqual([read]);
  });
  it("still takes a record the read says is gone off this phone", () => {
    expect(withoutChain(holding(2), queued, null).records).toEqual([]);
  });

  const baby = (revision: number, extra: object = {}) => ({ id: "baby", name: "Mia", revision, details: { sex: "girl" as const, tracking: { kicks: true } }, ...extra }),
    boot = (child: object) => ({ ...emptyState(), bootstrap: { generation: 1, active: true, ai_available: false, children: [child], profile: { display_name: "", timezone: "UTC", ai_consent: false } } }) as never,
    child = (state: ReturnType<typeof withoutTracking>) => state.bootstrap!.children[0],
    off = { id: "t", generation: 1, type: "child_tracking" as const, child_id: "baby", tracking: { diaper: false }, previous: { diaper: null } },
    birth = { id: "b", generation: 1, type: "child_birth" as const, child_id: "baby", birth_date: "2026-11-03", previous: null, name: "River", previous_name: "Mia", details: { weight_at_birth_g: 3200 }, previous_details: { weight_at_birth_g: null } };
  it("reads the baby again when the other phone changed the same switch after the read (CodeRabbit, #1281)", () => {
    // Discard read diaper on at revision 4. A pull then took in revision 5, where the other phone turned it off; the
    // queued switch also turns it off, so this phone's copy shows off either way, and can't say what revision 5 holds.
    const held = baby(5, { details: { sex: "girl", tracking: { kicks: true, diaper: false } } }),
      read = baby(4, { details: { sex: "girl", tracking: { kicks: true, diaper: true } } });
    expect(() => withoutTracking(boot(held), off, read)).toThrow(StaleChildRead);
    // Read again, revision 5 says what's true: off.
    const reread = baby(5, { details: { sex: "girl", tracking: { kicks: true, diaper: false } } });
    expect(child(withoutTracking(boot(held), off, reread))).toBe(reread);
  });
  it("reads the baby again for a birth the same way", () => {
    const held = baby(5, { name: "River", birth_date: "2026-11-03", details: { sex: "girl", weight_at_birth_g: 3200 } }),
      read = baby(4, { birth_date: null, details: { sex: "girl" } });
    expect(() => withoutBirth(boot(held), birth, read)).toThrow(StaleChildRead);
    const later = baby(5, { name: "River", birth_date: "2026-11-03", details: { sex: "girl", weight_at_birth_g: 3100 } });
    expect(child(withoutBirth(boot(held), birth, later))).toBe(later);
  });
  it("takes the read whole, hospital and all, once it's as new as this phone's copy", () => {
    const hospital = { id: "h", generation: 1, type: "child_birth" as const, child_id: "baby", birth_date: "2026-11-03", previous: "2026-11-03", details: { hospital: { apgar_1: 8 } } },
      held = baby(5, { birth_date: "2026-11-03", details: { sex: "girl", hospital: { place: "Guam Memorial", apgar_1: 8 } } }),
      read = baby(5, { birth_date: "2026-11-03", details: { sex: "girl", hospital: { place: "Guam Memorial" } } });
    expect(child(withoutBirth(boot(held), hospital, read))).toBe(read);
  });
  // Today's photos as a change from the feed keeps them (`mergeFeedChild`): only with Today shared, in the same space and generation.
  const shared = (child: object) => { const state = boot(child) as DeviceState; return { ...state, bootstrap: { ...state.bootstrap!, shared_today: true } } as DeviceState; };
  it("keeps today's newer photos when the baby's own revision is the same, adding no stray keys", () => {
    const held = baby(4, { today_photos: ["two", "one"], today_revision: 2 }), read = baby(4, { today_photos: ["one"], today_revision: 1 });
    expect(child(withoutTracking(shared(held), off, read))).toStrictEqual({ ...read, today_photos: ["two", "one"], today_revision: 2 });
  });
  it("lets today's photos go when the read has none: she's a caregiver now, or Today isn't shared", () => {
    const held = baby(4, { today_photos: ["two", "one"], today_revision: 2 }), read = baby(4);
    expect(child(withoutTracking(shared(held), off, read))).toStrictEqual(read);
    // Each has a list, but Today isn't shared: the list is her own, and the read's stands.
    const listed = baby(4, { today_photos: ["one"], today_revision: 1 });
    expect(child(withoutTracking(boot(held), off, listed))).toStrictEqual(listed);
  });
  it("never keeps today's photos across a generation or space change", () => {
    const held = baby(4, { space_id: "f", generation: 1, today_photos: ["two", "one"], today_revision: 2 });
    for (const moved of [{ generation: 2 }, { space_id: "g" }]) {
      const read = baby(4, { space_id: "f", generation: 1, today_photos: ["new"], today_revision: 1, ...moved });
      expect(child(withoutTracking(shared(held), off, read))).toStrictEqual(read);
    }
  });
  it("reads a missing revision and a null one the same way, on both sides", () => {
    for (const missing of [undefined, null]) {
      const read = { ...record(1), revision: missing } as unknown as BabyRecord;
      const pulled = holding(2);
      expect(withoutChain(pulled, queued, read).records).toEqual(pulled.records);
      const unread = { ...baby(4), revision: missing } as unknown as Child;
      expect(() => withoutTracking(boot(baby(5)), off, unread)).toThrow(StaleChildRead);
      const unknown = { ...baby(5), name: "Unknown", revision: missing } as unknown as Child;
      expect(child(withoutTracking(boot(unknown), off, baby(0))).name).toBe("Mia");
    }
  });
});
