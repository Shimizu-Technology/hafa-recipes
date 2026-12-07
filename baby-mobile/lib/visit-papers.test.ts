import { describe, expect, it } from "vitest";
import { emptyState, optimisticRecord, type DeviceState, type Mutation } from "./models";
import { paperChange, paperLimit, visitPapers } from "./visit-papers";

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
});
