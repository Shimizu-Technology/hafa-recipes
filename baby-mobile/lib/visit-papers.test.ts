import { describe, expect, it } from "vitest";
import { emptyState, optimisticRecord, type DeviceState, type Mutation } from "./models";
import { keepTakenOff, paperChange, paperLimit, paperProblems, paperTooBig, stuckPaper, takeOffWaiting, visitPapers, withoutWaitingPaper } from "./visit-papers";

const boot = { generation: 1, active: true, personal_space_id: "mine", spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 7 }] };
const visit = (ids: string[] = []) => ({ ...optimisticRecord({ id: "visit", kind: "event", title: "2 month checkup", body: "", child_id: "mia", occurred_at: "2026-12-01T00:00:00Z", data: { category: "appointment", timezone: "Pacific/Guam", attachment_ids: ids } }), space_id: "fam", revision: 3 });
const file = (id: string, uploaded_id?: string) => ({ id, uri: `file:///${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg", ...(uploaded_id ? { uploaded_id } : {}) });
const state = (outbox: Mutation[] = []) => ({ ...emptyState(), bootstrap: boot, outbox }) as unknown as DeviceState;

describe("papers on a visit", () => {
  it("saves the visit again in its own space with the new paper, keeping its others", () => {
    const change = paperChange(state(), visit(["old"]), "m1", { add: [file("new")] });
    expect(change).toMatchObject({ id: "m1", type: "save", space_id: "fam", generation: 7, record: { id: "visit", revision: 3, data: { category: "appointment", attachment_ids: ["old"] } }, files: [file("new")] });
  });
  it("carries a paper an earlier save hasn't delivered yet, and shows it once as waiting", () => {
    const first = paperChange(state(), visit(), "m1", { add: [file("a")] }), queued = state([first]);
    const second = paperChange(queued, visit(), "m2", { add: [file("b")] });
    expect(second.type === "save" && second.files.map((f) => f.id)).toEqual(["a", "b"]);
    expect(visitPapers(queued, visit()).waiting.map((f) => f.id)).toEqual(["a"]);
    // Uploaded and saved on the visit: it's one paper, saved, not also waiting.
    const uploaded = { ...queued, fileUploads: { a: "server-a" } };
    expect(visitPapers(uploaded, visit(["server-a"]))).toEqual({ saved: ["server-a"], waiting: [] });
  });
  it("takes off a saved paper by its id, or a waiting one by its file", () => {
    const queued = state([paperChange(state(), visit(["kept", "gone"]), "m1", { add: [file("local")] })]);
    const saved = paperChange(queued, visit(["kept", "gone"]), "m2", { remove: "gone" });
    expect(saved).toMatchObject({ record: { data: { attachment_ids: ["kept"] } } });
    expect(saved.type === "save" && saved.files.map((f) => f.id)).toEqual(["local"]);
    const waiting = paperChange(queued, visit(["kept", "gone"]), "m3", { remove: "local" });
    expect(waiting.type === "save" && waiting.files).toEqual([]);
    expect(waiting).toMatchObject({ record: { data: { attachment_ids: ["kept", "gone"] } } });
  });
  it("says plainly when a visit is full", () => {
    const full = visit(Array.from({ length: paperLimit }, (_, i) => `p${i}`));
    expect(() => paperChange(state(), full, "m1", { add: [file("one-more")] })).toThrow(`A visit holds up to ${paperLimit} papers and photos`);
    expect(() => paperChange(state(), full, "m1", { remove: "p0" })).not.toThrow();
  });
  it("keeps a personal visit's papers in the personal space", () => {
    expect(paperChange(state(), { ...visit(), space_id: "mine" }, "m1", { add: [file("a")] })).toMatchObject({ space_id: "mine", generation: 1 });
  });
  it("refuses a PDF over 2 MB and a photo over 8 MB before they wait to sync", () => {
    const mb = 1024 * 1024;
    expect(paperTooBig({ mime_type: "application/pdf", size: 2 * mb })).toBeUndefined();
    expect(paperTooBig({ mime_type: "application/pdf", size: 3 * mb })).toBe("This PDF is over 2 MB, too big to save. Take a photo of the paper instead.");
    expect(paperTooBig({ mime_type: "image/jpeg", size: 8 * mb })).toBeUndefined();
    expect(paperTooBig({ mime_type: "image/heic", size: 9 * mb })).toBe("This photo is over 8 MB, too big to save. Choose a smaller photo, or take a new one.");
    expect(paperTooBig({ mime_type: "application/pdf" })).toBeUndefined();
  });
  it("says why a refused paper waits, and taking it off lets the visit's queue go on without it", () => {
    const refused = { ...paperChange(state(), visit(["kept"]), "m1", { add: [file("big")] }), error: "Choose a PDF up to 2 MiB" } as Mutation, queued = state([refused]);
    expect(paperProblems(queued, "visit")).toEqual({ big: "Choose a PDF up to 2 MiB" });
    expect(stuckPaper(queued, "visit")).toBe(true);
    const cleared = withoutWaitingPaper(queued, "visit", "big");
    expect(cleared.outbox[0]).toMatchObject({ id: "m1", error: undefined, files: [], record: { data: { attachment_ids: ["kept"] } } });
    expect(stuckPaper(cleared, "visit")).toBe(false);
    expect(visitPapers(cleared, visit(["kept"])).waiting).toEqual([]);
    // A new paper after that carries only itself, not the refused one.
    const next = paperChange(cleared, visit(["kept"]), "m2", { add: [file("small")] });
    expect(next.type === "save" && next.files.map((f) => f.id)).toEqual(["small"]);
  });
  it("doesn't call a refused save with no paper stuck, so adding isn't blocked by nothing to remove", () => {
    expect(stuckPaper(state([{ ...paperChange(state(), visit(["a"]), "m1", { remove: "a" }), error: "Baby data changed" } as Mutation]), "visit")).toBe(false);
  });
  it("shows a paper a refused earlier save still holds, so the card and the block always agree", () => {
    const refused = { ...paperChange(state(), visit(), "m1", { add: [file("bad")] }), error: "Choose a PDF up to 2 MiB" } as Mutation,
      later = { ...paperChange(state(), visit(), "m2", { add: [file("good")] }) } as Mutation, queued = state([refused, later]);
    expect(visitPapers(queued, visit()).waiting.map((f) => f.id)).toEqual(["bad", "good"]);
    expect(stuckPaper(queued, "visit")).toBe(true);
    const cleared = withoutWaitingPaper(queued, "visit", "bad");
    expect(cleared.outbox.map((m) => m.type === "save" && m.files.map((f) => f.id))).toEqual([[], ["good"]]);
    expect(stuckPaper(cleared, "visit")).toBe(false);
  });
  it("releases an upload nothing holds once its paper is taken off, and keeps a conflict for Sync", () => {
    const conflict = { ...paperChange(state(), visit(), "m1", { add: [file("a", "server-a"), file("b")] }), error: "Baby data changed", conflict: true } as Mutation;
    const cleared = withoutWaitingPaper({ ...state([conflict]), fileReleases: [] }, "visit", "a");
    expect(cleared.fileReleases).toEqual(["server-a"]);
    expect(cleared.outbox[0]).toMatchObject({ error: "Baby data changed", conflict: true });
    expect(cleared.outbox[0].type === "save" && cleared.outbox[0].files.map((f) => f.id)).toEqual(["b"]);
  });
  it("leaves a save stopped for another reason for Sync, taking only the paper out of it (#995)", () => {
    for (const stop of [{ conflict: true }, { left_space: "fam" }, { gone: true }, { localOnly: true }]) {
      const held = { ...paperChange(state(), visit(), "m1", { add: [file("a"), file("b")] }), error: "Stopped", ...stop } as Mutation;
      const cleared = withoutWaitingPaper(state([held]), "visit", "a");
      expect(cleared.outbox[0]).toMatchObject({ error: "Stopped", ...stop });
      expect(cleared.outbox[0].type === "save" && cleared.outbox[0].files.map((f) => f.id)).toEqual(["b"]);
    }
  });
  it("takes off a paper that finished saving while she was confirming, by saving the visit without it (#995)", () => {
    const saved = { ...state(), records: [visit(["kept", "server-a"])], fileUploads: { a: "server-a" } } as DeviceState;
    const next = takeOffWaiting(saved, "visit", "a", "m2");
    expect(next.outbox).toEqual([expect.objectContaining({ id: "m2", record: expect.objectContaining({ data: expect.objectContaining({ attachment_ids: ["kept"] }) }) })]);
    // Still waiting, it only comes out of the queued save.
    const waiting = state([paperChange(state(), visit(), "m1", { add: [file("a")] })]);
    expect(takeOffWaiting(waiting, "visit", "a", "m2").outbox).toEqual([expect.objectContaining({ id: "m1", files: [] })]);
  });
  it("takes a paper removed while its save was on its way off the visit again (#995)", () => {
    const sent = paperChange(state(), visit(["kept"]), "m1", { add: [file("a", "server-a"), file("b", "server-b")] }) as Extract<Mutation, { type: "save" }>;
    const result = { ...visit(["kept", "server-a", "server-b"]), revision: 4 };
    // Taken off after the request began: the held save no longer has it, but the API put it on the visit.
    const removed = state([{ ...sent, files: sent.files.filter((f) => f.id !== "a") }]);
    const next = keepTakenOff(removed, sent, sent.files, result, "m2");
    expect(next.outbox[1]).toMatchObject({ id: "m2", type: "save", space_id: "fam", files: [], record: { revision: 4, data: { attachment_ids: ["kept", "server-b"] } } });
    // A later queued save of the visit leaves it out instead of a new one.
    const later = paperChange(state(), visit(["kept"]), "m3", { add: [file("c")] });
    const withLater = keepTakenOff(state([...removed.outbox, later]), sent, sent.files, result, "m2");
    expect(withLater.outbox).toHaveLength(2);
    expect(withLater.outbox[1]).toMatchObject({ id: "m3", record: { data: { attachment_ids: ["kept"] } } });
    // Nothing taken off, nothing queued.
    const kept = state([sent]);
    expect(keepTakenOff(kept, sent, sent.files, result, "m2")).toBe(kept);
  });
});
