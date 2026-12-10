import { describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type DeviceState, type RecordData } from "./models";

const ids = vi.hoisted(() => ({ n: 0 }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `m${++ids.n}` }));
import { canDeleteEntry, canRemove, entriesToDelete, momentDeletion, releaseRemoval, removePhotos, undoRemoval } from "./album";
import { rememberAttachmentType } from "./concerns";
import { pendingRecords } from "./outbox";

const row = (id: string, data: RecordData, extra: Partial<BabyRecord> = {}): BabyRecord => ({ id, kind: "journal", title: id, body: "Her words", child_id: "mia",
  occurred_at: "2026-12-01T00:00:00Z", data, revision: 1, created_at: "", updated_at: "", space_id: "fam", ...extra });
const spaces = [{ id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }];
const walk = row("walk", { moment: true, attachment_ids: ["a", "b"] });
const item = (id: string, record: BabyRecord = walk) => ({ id, record, source: "moment" as const });

/** A phone holding `records`, with the API's own copies in `server`. */
function phone(records: BabyRecord[], server: BabyRecord[] = records) {
  const account: any = {
    state: { ...emptyState(), records, bootstrap: { generation: 1, active: true, personal_space_id: "mine", spaces: structuredClone(spaces), children: [] } } as unknown as DeviceState,
    latest: () => account.state, sync: vi.fn(async () => undefined),
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { account.state = change(account.state); }),
    api: { record: vi.fn(async (id: string) => server.find((one) => one.id === id)) },
  };
  return account;
}
const before = () => structuredClone(spaces) as any;

describe("Remove photo only takes off what it's sure of (Neon, #1038)", () => {
  it("never removes a file whose type isn't known yet, so a PDF that looks like a photo stays on its entry", async () => {
    // Nothing has read "doc" yet: offline, or before its thumbnail loaded. A paper read as a PDF isn't a photo either.
    rememberAttachmentType("a", "image/jpeg");
    rememberAttachmentType("pdf", "application/pdf");
    const entry = row("entry", { attachment_ids: ["doc", "pdf", "a"] }), b = phone([entry]);
    expect(canRemove(item("doc", entry), b.state.bootstrap, new Set())).toBe(false);
    expect(canRemove(item("pdf", entry), b.state.bootstrap, new Set())).toBe(false);
    expect(canRemove(item("a", entry), b.state.bootstrap, new Set())).toBe(true);
    expect(await removePhotos(b, [item("doc", entry)], 8000, before())).toBeNull();
    expect(b.state.outbox).toEqual([]);
  });
  it("builds the save from the whole entry, read from the API, when this phone holds only part of it", async () => {
    rememberAttachmentType("a", "image/jpeg");
    // A partial copy (from a feed, say) has no words; the API's copy has them.
    const partial = { ...walk, body: "", cache_partial: true }, b = phone([partial], [walk]);
    const saved = await removePhotos(b, [item("a")], 8000, before());
    expect(saved).toHaveLength(1);
    expect(b.api.record).toHaveBeenCalledWith("walk");
    const save = b.state.outbox[0];
    expect(save.record).toMatchObject({ body: "Her words", data: { moment: true, attachment_ids: ["b"] } });
    expect(save.record.cache_partial).toBeUndefined();
  });
  it("removes nothing from a partial copy with a change still queued for it", async () => {
    rememberAttachmentType("a", "image/jpeg");
    const partial = { ...walk, body: "", cache_partial: true }, b = phone([partial]);
    b.state.outbox = [{ id: "edit", generation: 1, type: "save", record: partial, files: [] }];
    expect(await removePhotos(b, [item("a")], 8000, before())).toBeNull();
    expect(b.state.outbox.map((m: any) => m.id)).toEqual(["edit"]);
  });
  it("removes nothing if her place in the family changed while she was asked", async () => {
    rememberAttachmentType("a", "image/jpeg");
    const b = phone([walk]), tapped = before();
    // Her access in the family moved while the confirm was open (a role change or a rejoin bumps it).
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, spaces: [spaces[0], { ...spaces[1], access_version: 2 }] } } as DeviceState;
    expect(await removePhotos(b, [item("a")], 8000, tapped)).toBeNull();
    expect(b.state.outbox).toEqual([]);
  });
});

describe("Undo of Remove photo tells the truth (Neon, #1038)", () => {
  it("marks the held save as a photo removal, and Undo puts the photos back into a save queued on the entry since", async () => {
    rememberAttachmentType("a", "image/jpeg");
    rememberAttachmentType("b", "image/jpeg");
    const b = phone([walk]);
    const first = (await removePhotos(b, [item("a")], 8000, before()))!;
    expect(b.state.outbox[0]).toMatchObject({ photo_removal: ["a"] });
    // A second removal on the same entry is built on the copy without "a".
    const second = (await removePhotos(b, [item("b", pendingRecords(b.state)[0])], 8000, before()))!;
    expect(b.state.outbox[1].record.data.attachment_ids).toEqual([]);
    expect(await undoRemoval(b, first)).toBe(true);
    // "a" is back, and only "b" is still coming off.
    expect(b.state.outbox.map((m: any) => m.id)).toEqual(second);
    expect(b.state.outbox[0].record.data.attachment_ids).toEqual(["a"]);
    expect(pendingRecords(b.state)[0].data.attachment_ids).toEqual(["a"]);
  });
  it("goes as soon as Edit opens on the entry, so Undo then says it's too late instead of Undone", async () => {
    rememberAttachmentType("a", "image/jpeg");
    const b = phone([walk]);
    const saved = (await removePhotos(b, [item("a")], 8000, before()))!;
    expect(await releaseRemoval(b, "walk")).toBe(true);
    expect(b.sync).toHaveBeenCalled();
    expect(new Date(b.state.outbox[0].hold_until).getTime()).toBeLessThanOrEqual(Date.now());
    expect(await undoRemoval(b, saved)).toBe(false);
    expect(b.state.outbox.map((m: any) => m.id)).toEqual(saved);
    // Nothing held for another entry.
    expect(await releaseRemoval(b, "other")).toBe(false);
  });
  it("can't be taken back once its request has begun", async () => {
    rememberAttachmentType("a", "image/jpeg");
    const b = phone([walk]);
    const saved = (await removePhotos(b, [item("a")], 8000, before()))!;
    b.state = { ...b.state, outbox: b.state.outbox.map((m: any) => ({ ...m, sent: true })) };
    expect(await undoRemoval(b, saved)).toBe(false);
  });
});

describe("Delete moment too is offered only where it's safe (Kami, Dec 11)", () => {
  const typed = (...list: string[]) => list.forEach((id) => rememberAttachmentType(id, id.startsWith("pdf") ? "application/pdf" : "image/jpeg"));
  const bootstrap = (role: "parent" | "caregiver") => ({ spaces: [spaces[0], { ...spaces[1], role }] }) as any;
  it("only for a parent, on a whole entry holding nothing but photos this phone has read", () => {
    typed("d1", "d2", "pdf-d");
    const whole = row("whole", { moment: true, attachment_ids: ["d1", "d2"] });
    expect(canDeleteEntry(whole, bootstrap("parent"))).toBe(true);
    // A caregiver keeps what #1038 gave them, even on a milestone of their own.
    expect(canDeleteEntry({ ...whole, kind: "milestone" }, bootstrap("caregiver"))).toBe(false);
    // A paper would go with it, or a file not yet read might be one.
    expect(canDeleteEntry(row("paper", { attachment_ids: ["d1", "pdf-d"] }), bootstrap("parent"))).toBe(false);
    expect(canDeleteEntry(row("unread", { attachment_ids: ["d1", "never-read"] }), bootstrap("parent"))).toBe(false);
    expect(canDeleteEntry({ ...whole, cache_partial: true }, bootstrap("parent"))).toBe(false);
    expect(canDeleteEntry({ ...whole, kind: "event" }, bootstrap("parent"))).toBe(false);
  });
  it("counts the moments, notices photos she didn't pick, and knows when nothing would be left", () => {
    typed("e1", "e2", "f1", "g1");
    const empty = row("empty", { moment: true, attachment_ids: ["e1", "e2"] }, { title: "Journal entry", body: " " }),
      worded = row("worded", { moment: true, attachment_ids: ["f1"] }), first = row("first", { attachment_ids: ["g1"] }, { kind: "milestone", title: "", body: "" });
    const pick = (id: string, record: BabyRecord) => ({ id, record, source: "moment" as const });
    expect(momentDeletion([pick("e1", empty), pick("e2", empty)], bootstrap("parent"))).toEqual({ records: [empty], others: false, empty: true });
    // Another photo on it that she didn't pick goes too, so it isn't empty.
    expect(momentDeletion([pick("e1", empty)], bootstrap("parent"))).toMatchObject({ others: true, empty: false });
    expect(momentDeletion([pick("e1", empty), pick("e2", empty), pick("f1", worded)], bootstrap("parent"))).toMatchObject({ records: [empty, worded], empty: false });
    // A milestone is still a milestone without its photos.
    expect(momentDeletion([pick("g1", first)], bootstrap("parent"))).toMatchObject({ empty: false });
    expect(momentDeletion([pick("e1", empty)], bootstrap("caregiver"))).toBeNull();
  });
  it("deletes only what she was told about: never an entry that gained a photo, or one gone, since she was asked", () => {
    typed("h1", "h2");
    const entry = row("entry", { moment: true, attachment_ids: ["h1"] }), b = phone([entry]);
    expect(entriesToDelete(b.state, [entry])).toEqual([entry]);
    expect(entriesToDelete({ ...b.state, records: [{ ...entry, data: { ...entry.data, attachment_ids: ["h1", "h2"] } }] }, [entry])).toBeNull();
    expect(entriesToDelete({ ...b.state, records: [] }, [entry])).toBeNull();
    expect(entriesToDelete({ ...b.state, records: [{ ...entry, cache_partial: true }] }, [entry])).toBeNull();
  });
});
