import { describe, expect, it } from "vitest";
import { emptyState, type BabyRecord, type LocalFile, type Mutation } from "./models";
import { photoCount, photoWords, waitingFiles } from "./concerns";

const row = (kind: BabyRecord["kind"], data: BabyRecord["data"]) => ({ id: "r", kind, data });
const image = (id: string, uploaded_id?: string): LocalFile => ({ id, uri: `file:///${id}`, name: `${id}.jpg`, mime_type: "image/jpeg", ...(uploaded_id ? { uploaded_id } : {}) });
const pdf = (id: string): LocalFile => ({ id, uri: `file:///${id}`, name: `${id}.pdf`, mime_type: "application/pdf" });

describe("photo words (#977)", () => {
  it("counts by type where it's known: a diaper's are photos, a concern's waiting copies say what they are", () => {
    expect(photoWords(row("diaper", { type: "dirty", attachment_ids: ["a"] }))).toBe("1 photo");
    expect(photoWords(row("diaper", { type: "dirty", attachment_ids: ["a", "b"] }))).toBe("2 photos");
    expect(photoWords(row("journal", { concern: true }), [image("x"), image("y"), pdf("z")])).toBe("2 photos · 1 file");
    expect(photoWords(row("journal", { concern: true }), [pdf("z")])).toBe("1 file");
    // A concern's saved items can be either, and only their metadata says which.
    expect(photoWords(row("journal", { concern: true, attachment_ids: ["a"] }))).toBe("1 attachment");
    expect(photoWords(row("journal", { concern: true, attachment_ids: ["a"] }), [image("x")])).toBe("1 photo · 1 attachment");
  });
  it("says nothing on any other row, or with nothing attached", () => {
    expect(photoWords(row("journal", { attachment_ids: ["a"] }))).toBe("");
    expect(photoWords(row("source", { attachment_ids: ["a"] }))).toBe("");
    expect(photoWords(row("diaper", { type: "wet" }))).toBe("");
    expect(photoWords(row("diaper", { type: "wet", attachment_ids: [] }))).toBe("");
  });
  it("counts a photo still waiting to upload once, and not again once it's on the row", () => {
    const save = (files: LocalFile[]): Mutation => ({ id: "m", generation: 1, type: "save", files,
      record: { id: "r", kind: "diaper", title: "Diaper", body: "", child_id: "baby", occurred_at: "2026-11-04T00:00:00.000Z", data: { type: "dirty" } } });
    const state = { ...emptyState(), outbox: [save([image("f1")])] };
    expect(waitingFiles(state, row("diaper", { type: "dirty" }))).toHaveLength(1);
    expect(photoCount(row("diaper", { type: "dirty" }), waitingFiles(state, row("diaper", { type: "dirty" })))).toBe(1);
    const landed = { ...emptyState(), outbox: [save([image("f1", "up1")])] };
    expect(waitingFiles(landed, row("diaper", { type: "dirty", attachment_ids: ["up1"] }))).toHaveLength(0);
    expect(waitingFiles({ ...emptyState(), outbox: [save([image("f1")])], fileUploads: { f1: "up1" } }, row("diaper", { type: "dirty", attachment_ids: ["up1"] }))).toHaveLength(0);
    expect(waitingFiles(undefined, row("diaper", { type: "dirty" }))).toEqual([]);
  });
});
