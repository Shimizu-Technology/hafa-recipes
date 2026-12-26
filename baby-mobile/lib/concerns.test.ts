import { beforeEach, describe, expect, it } from "vitest";
import { emptyState, type BabyRecord, type LocalFile, type Mutation } from "./models";
import { inAppWords, photoCount, photoWords, rememberAttachmentType, waitingFiles } from "./concerns";

const row = (kind: BabyRecord["kind"], data: BabyRecord["data"]) => ({ id: "r", kind, data });
const image = (id: string, uploaded_id?: string): LocalFile => ({ id, uri: `file:///${id}`, name: `${id}.jpg`, mime_type: "image/jpeg", ...(uploaded_id ? { uploaded_id } : {}) });
const pdf = (id: string): LocalFile => ({ id, uri: `file:///${id}`, name: `${id}.pdf`, mime_type: "application/pdf" });

describe("photo words (#977)", () => {
  it("counts by type where it's known: a diaper's are photos, a concern's waiting copies say what they are", () => {
    expect(photoWords(row("diaper", { type: "dirty", attachment_ids: ["a"] }))).toBe("1 photo");
    expect(photoWords(row("diaper", { type: "dirty", attachment_ids: ["a", "b"] }))).toBe("2 photos");
    expect(photoWords(row("journal", { concern: true }), [image("x"), image("y"), pdf("z")])).toBe("2 photos · 1 paper");
    expect(photoWords(row("journal", { concern: true }), [pdf("z")])).toBe("1 paper");
    // A concern's saved items can be either; until this phone reads one isn't an image it's a photo, as the album sorts it.
    expect(photoWords(row("journal", { concern: true, attachment_ids: ["a"] }))).toBe("1 photo");
    expect(photoWords(row("journal", { concern: true, attachment_ids: ["a"] }), [image("x")])).toBe("2 photos");
  });
  it("says nothing on any other row, or with nothing attached", () => {
    // Any journal entry can hold photos now (#989), so it says so.
    expect(photoWords(row("journal", { attachment_ids: ["a"] }))).toBe("1 photo");
    expect(photoWords(row("journal", {}))).toBe("");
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

describe("from the latest queued save (#977)", () => {
  const record = { id: "r", kind: "diaper" as const, title: "Diaper", body: "", child_id: "baby", occurred_at: "2026-11-04T00:00:00.000Z", data: { type: "dirty" as const } };
  const save = (id: string, files: LocalFile[]): Mutation => ({ id, generation: 1, type: "save", files, record });
  it("stops counting a photo added offline and taken off in a later saved edit", () => {
    const added = { ...emptyState(), outbox: [save("m1", [image("f1")])] };
    expect(photoWords(row("diaper", { type: "dirty" }), waitingFiles(added, row("diaper", { type: "dirty" })))).toBe("1 photo");
    const removed = { ...emptyState(), outbox: [save("m1", [image("f1")]), save("m2", [])] };
    expect(waitingFiles(removed, row("diaper", { type: "dirty" }))).toEqual([]);
    expect(photoWords(row("diaper", { type: "dirty" }), waitingFiles(removed, row("diaper", { type: "dirty" })))).toBe("");
    // A later edit that kept it still carries it, and it's counted once.
    const kept = { ...emptyState(), outbox: [save("m1", [image("f1")]), save("m2", [image("f1")])] };
    expect(waitingFiles(kept, row("diaper", { type: "dirty" }))).toHaveLength(1);
  });
});

describe("what the doctor summary says in place of files (#977)", () => {
  it("says Photos only when every one is a known image, and Attachments otherwise", () => {
    expect(inAppWords(row("diaper", { type: "dirty", attachment_ids: ["a"] }))).toBe("Photos in the app.");
    expect(inAppWords(row("journal", { concern: true }), [image("x")])).toBe("Photos in the app.");
    expect(inAppWords(row("journal", { concern: true }), [pdf("z")])).toBe("Attachments in the app.");
    expect(inAppWords(row("journal", { concern: true }), [image("x"), pdf("z")])).toBe("Attachments in the app.");
    expect(inAppWords(row("journal", { concern: true, attachment_ids: ["a"] }))).toBe("Attachments in the app.");
    expect(inAppWords(row("journal", { concern: true }))).toBe("");
  });
});

describe("a concern's saved items, once their type is known (#977 round 2)", () => {
  it("reads a saved photo as a photo, a saved PDF as a paper, and an unread one as a photo", () => {
    rememberAttachmentType("known-photo", "image/webp");
    rememberAttachmentType("known-pdf", "application/pdf");
    expect(photoWords(row("journal", { concern: true, attachment_ids: ["known-photo"] }))).toBe("1 photo");
    expect(photoWords(row("journal", { concern: true, attachment_ids: ["known-photo", "known-pdf", "unread"] }))).toBe("2 photos · 1 paper");
    expect(inAppWords(row("journal", { concern: true, attachment_ids: ["known-photo"] }))).toBe("Photos in the app.");
    expect(inAppWords(row("journal", { concern: true, attachment_ids: ["known-photo", "unread"] }))).toBe("Attachments in the app.");
  });
});

describe("a photo's type, from the upload that just returned (#977)", () => {
  it("keeps a concern's new photo reading as a photo once it's saved", () => {
    expect(photoWords(row("journal", { concern: true, attachment_ids: ["fresh-upload"] }))).toBe("1 photo");
    // What sync does when the upload answers (context.tsx).
    rememberAttachmentType("fresh-upload", "image/jpeg");
    expect(photoWords(row("journal", { concern: true, attachment_ids: ["fresh-upload"] }))).toBe("1 photo");
  });
});

describe("#988: a milestone's attachments", () => {
  it("counts a PDF the API put on it as a paper once its type is known, and the rest as photos", () => {
    rememberAttachmentType("milestone-pdf", "application/pdf");
    rememberAttachmentType("milestone-photo", "image/jpeg");
    expect(photoWords(row("milestone", { attachment_ids: ["milestone-pdf", "milestone-photo", "unread"] }))).toBe("2 photos · 1 paper");
  });
});

describe("a diaper's attachments, as a milestone's (#1060 review)", () => {
  it("counts a file the API put on a diaper as a paper once its type is known, as the album sorts it", () => {
    rememberAttachmentType("diaper-pdf", "application/pdf");
    rememberAttachmentType("diaper-photo", "image/jpeg");
    expect(photoWords(row("diaper", { type: "dirty", attachment_ids: ["diaper-pdf", "diaper-photo", "diaper-unread"] }))).toBe("2 photos · 1 paper");
  });
});

describe("one count for one entry wherever it's listed (QA build 73 P1)", () => {
  it("says the same of a five-photo moment whether this phone has read one photo's type or all five", () => {
    const moment = row("journal", { moment: true, attachment_ids: ["m1", "m2", "m3", "m4", "m5"] });
    // Journal's row reads the first photo's type for its thumbnail; Tracker's doesn't.
    rememberAttachmentType("m1", "image/jpeg");
    expect(photoWords(moment)).toBe("5 photos");
    for (const id of ["m2", "m3", "m4", "m5"]) rememberAttachmentType(id, "image/heic");
    expect(photoWords(moment)).toBe("5 photos");
  });
});

describe("an entry's videos", () => {
  const video = { mime_type: "video/quicktime" } as const;
  beforeEach(() => {
    rememberAttachmentType("clip", "video/quicktime");
    rememberAttachmentType("clip-2", "video/mp4");
    rememberAttachmentType("clip-pdf", "application/pdf");
    rememberAttachmentType("clip-photo", "image/webp");
  });
  it("says a video is a video, on its way or saved, never a paper or a photo", () => {
    expect(photoWords(row("journal", {}), [video])).toBe("1 video");
    expect(photoWords(row("milestone", {}), [image("x"), video, video])).toBe("1 photo · 2 videos");
    for (const kind of ["journal", "milestone"] as const) {
      expect(photoWords(row(kind, { attachment_ids: ["clip"] }))).toBe("1 video");
      expect(photoWords(row(kind, { attachment_ids: ["clip-photo", "clip", "clip-2", "clip-pdf"] }))).toBe("1 photo · 2 videos · 1 paper");
    }
  });
  it("doesn't call the unread ones beside a known video photos, since a list reads only the first", () => {
    for (const kind of ["journal", "milestone"] as const) {
      expect(photoWords(row(kind, { attachment_ids: ["clip", "clip-unread-1", "clip-unread-2"] }))).toBe("1 video · 2 more");
      expect(photoWords(row(kind, { attachment_ids: ["clip-photo", "clip", "clip-unread-1"] }), [image("x")])).toBe("2 photos · 1 video · 1 more");
    }
  });
  it("still counts them among what an entry holds", () => {
    expect(photoCount(row("journal", { attachment_ids: ["clip", "clip-unread-1"] }), [video])).toBe(3);
    // A milestone's unread item is taken for a photo, so this one is only an attachment because it's known to be a video.
    expect(inAppWords(row("milestone", { attachment_ids: ["clip"] }))).toBe("Attachments in the app.");
  });
});
