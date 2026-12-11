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

describe("Delete the empty moment too is offered only where it's safe (Kami, Dec 11; Leon, Dec 11)", () => {
  const typed = (...list: string[]) => list.forEach((id) => rememberAttachmentType(id, id.startsWith("pdf") ? "application/pdf" : "image/jpeg"));
  /** This phone holding `records`, as a parent or a caregiver in the family. */
  const held = (role: "parent" | "caregiver", records: BabyRecord[], extra: Partial<DeviceState> = {}) => {
    const b = phone(records);
    b.state.bootstrap.spaces[1].role = role;
    return { ...b.state, ...extra } as DeviceState;
  };
  it("only for a parent, on a whole entry holding nothing but photos this phone has read", () => {
    typed("d1", "d2", "pdf-d");
    const whole = row("whole", { moment: true, attachment_ids: ["d1", "d2"] });
    expect(canDeleteEntry(whole, held("parent", [whole]))).toBe(true);
    // A caregiver keeps what #1038 gave them, even on a milestone of their own.
    expect(canDeleteEntry({ ...whole, kind: "milestone" }, held("caregiver", [whole]))).toBe(false);
    // A paper would go with it, or a file not yet read might be one.
    expect(canDeleteEntry(row("paper", { attachment_ids: ["d1", "pdf-d"] }), held("parent", []))).toBe(false);
    expect(canDeleteEntry(row("unread", { attachment_ids: ["d1", "never-read"] }), held("parent", []))).toBe(false);
    expect(canDeleteEntry({ ...whole, cache_partial: true }, held("parent", [whole]))).toBe(false);
    expect(canDeleteEntry({ ...whole, kind: "event" }, held("parent", [whole]))).toBe(false);
  });
  it("never for a caregiver, or on a space this phone can't name as one she's a parent of", () => {
    typed("p1");
    const own = row("own", { moment: true, attachment_ids: ["p1"] }, { space_id: "mine" }), elsewhere = { ...own, space_id: "unknown" };
    // Her own space, as a parent.
    expect(canDeleteEntry(own, held("parent", [own]))).toBe(true);
    // A caregiver isn't offered it anywhere, their own space included.
    expect(canDeleteEntry(own, held("caregiver", [own]))).toBe(false);
    // A space this phone doesn't list, or no spaces listed at all: whose it is isn't known, so it isn't offered.
    expect(canDeleteEntry(elsewhere, held("parent", [elsewhere]))).toBe(false);
    expect(canDeleteEntry(own, { ...held("parent", [own]), bootstrap: { ...held("parent", [own]).bootstrap!, spaces: [] } })).toBe(false);
  });
  it("never while a photo is still on its way to the entry from this phone", () => {
    typed("q1");
    const entry = row("queued", { moment: true, attachment_ids: ["q1"] }), file = { id: "local-1", uri: "file:///a.jpg", name: "a.jpg", mime_type: "image/jpeg" } as any,
      save = { id: "s1", generation: 1, type: "save", record: entry, files: [file] } as any;
    expect(canDeleteEntry(entry, held("parent", [entry]))).toBe(true);
    expect(canDeleteEntry(entry, held("parent", [entry], { outbox: [save] }))).toBe(false);
    // Uploaded, and already on the entry as this phone shows it, but the save that puts it there hasn't reached the API.
    expect(canDeleteEntry(entry, held("parent", [entry], { outbox: [save], fileUploads: { "local-1": "q1" } }))).toBe(false);
    const pick = (id: string) => ({ id, record: entry, source: "moment" as const });
    expect(momentDeletion([pick("q1")], held("parent", [entry], { outbox: [save] }))).toBeNull();
  });
  it("only when every entry would be left with nothing: other photos, words or a milestone keep it photo only (Leon, Dec 11)", () => {
    typed("e1", "e2", "f1", "g1", "l1");
    const empty = row("empty", { moment: true, attachment_ids: ["e1", "e2"] }, { title: "Journal entry", body: " " }),
      lone = row("lone", { moment: true, attachment_ids: ["l1"] }, { title: "Journal entry", body: "" }),
      worded = row("worded", { moment: true, attachment_ids: ["f1"] }), first = row("first", { attachment_ids: ["g1"] }, { kind: "milestone", title: "", body: "" });
    const pick = (id: string, record: BabyRecord) => ({ id, record, source: "moment" as const }), parent = held("parent", [empty, lone, worded, first]);
    expect(momentDeletion([pick("l1", lone)], parent)).toEqual([lone]);
    expect(momentDeletion([pick("e1", empty), pick("e2", empty), pick("l1", lone)], parent)).toEqual([empty, lone]);
    // Another photo on it that she didn't pick: removing one photo never deletes the rest.
    expect(momentDeletion([pick("e1", empty)], parent)).toBeNull();
    // Words on it.
    expect(momentDeletion([pick("f1", worded)], parent)).toBeNull();
    // Across entries, one that would keep anything keeps them all photo only.
    expect(momentDeletion([pick("e1", empty), pick("e2", empty), pick("f1", worded)], parent)).toBeNull();
    // A milestone is still a milestone without its photos.
    expect(momentDeletion([pick("g1", first)], parent)).toBeNull();
    expect(momentDeletion([pick("l1", lone)], held("caregiver", [lone]))).toBeNull();
  });
  it("never for an entry that logs something or holds words, only a plain untitled journal entry or moment with all its photos picked", () => {
    typed("k1", "k2", "k3", "k4", "k5", "k6", "k7", "k8");
    const bare = { title: "Journal entry", body: "" }, entries = {
      journal: row("journal", { attachment_ids: ["k1"] }, bare),
      moment: row("moment", { moment: true, attachment_ids: ["k2"] }, bare),
      diaper: row("diaper", { attachment_ids: ["k3"] }, { kind: "diaper", title: "", body: "" }),
      concern: row("concern", { concern: true, attachment_ids: ["k4"] }, bare),
      milestone: row("milestone", { attachment_ids: ["k5"] }, { kind: "milestone", title: "", body: "" }),
      // A birth-day step is the day's own record (lib/birth-day.ts).
      birthStep: row("birthStep", { birth_step: "checked_in", attachment_ids: ["k6"] }, bare),
      // Pasted words show on its page as "Original words".
      pasted: row("pasted", { paste_origin: { text: "Week 20 scan, all fine", start: 0, end: 22, original: false }, attachment_ids: ["k7"] }, bare),
      twoPhotos: row("twoPhotos", { moment: true, attachment_ids: ["k8", "k1"] }, bare),
    };
    const state = held("parent", Object.values(entries)), offered = (record: BabyRecord, id = record.data.attachment_ids![0]) =>
      momentDeletion([{ id, record, source: "moment" as const }], state);
    expect(offered(entries.journal)).toEqual([entries.journal]);
    expect(offered(entries.moment)).toEqual([entries.moment]);
    for (const kept of [entries.diaper, entries.concern, entries.milestone, entries.birthStep, entries.pasted]) expect(offered(kept)).toBeNull();
    // One photo of two picked.
    expect(offered(entries.twoPhotos, "k8")).toBeNull();
  });
  it("only for moments this phone holds whole: an older one the album read from the API keeps photo only", () => {
    typed("o1", "n1");
    const older = row("older", { moment: true, attachment_ids: ["o1"] }, { title: "Journal entry", body: "" }), newer = row("newer", { moment: true, attachment_ids: ["n1"] }, { title: "Journal entry", body: "" });
    const pick = (id: string, record: BabyRecord) => ({ id, record, source: "moment" as const }), state = held("parent", [newer]);
    expect(momentDeletion([pick("n1", newer)], state)).toEqual([newer]);
    // Beyond the entries this phone keeps: the delete would have nothing to delete or undo, so it isn't offered.
    expect(momentDeletion([pick("o1", older)], state)).toBeNull();
    expect(momentDeletion([pick("n1", newer), pick("o1", older)], state)).toBeNull();
    expect(momentDeletion([pick("n1", newer)], held("parent", [{ ...newer, cache_partial: true }]))).toBeNull();
  });
  it("keeps photo only when the album read a newer copy than this phone holds, as when a partner added to it (Neon, Dec 11)", () => {
    typed("s1", "s2");
    const cached = row("shared", { moment: true, attachment_ids: ["s1"] }, { title: "Journal entry", body: "" }), state = held("parent", [cached]);
    const pick = (id: string, record: BabyRecord) => ({ id, record, source: "moment" as const });
    expect(momentDeletion([pick("s1", cached)], state)).toEqual([cached]);
    // The gallery's read is a revision ahead: a partner wrote on it, which this phone doesn't know yet.
    expect(momentDeletion([pick("s1", { ...cached, body: "Their words", revision: cached.revision + 1 })], state)).toBeNull();
    // Or the picked photo is one this phone's copy doesn't have on it at all.
    const added = { ...cached, data: { ...cached.data, attachment_ids: ["s1", "s2"] } };
    expect(momentDeletion([pick("s2", added)], state)).toBeNull();
  });
  it("deletes only what she was told about: never an entry that gained a photo, was edited, or is gone since she was asked", () => {
    typed("h1", "h2");
    const entry = row("entry", { moment: true, attachment_ids: ["h1"] }, { title: "Journal entry", body: "" }), b = phone([entry]);
    expect(entriesToDelete(b.state, [entry])).toEqual([entry]);
    expect(entriesToDelete({ ...b.state, records: [{ ...entry, data: { ...entry.data, attachment_ids: ["h1", "h2"] } }] }, [entry])).toBeNull();
    // A partner changed its words: same photos, a later revision.
    expect(entriesToDelete({ ...b.state, records: [{ ...entry, body: "Their words", revision: 2 }] }, [entry])).toBeNull();
    expect(entriesToDelete({ ...b.state, records: [] }, [entry])).toBeNull();
    expect(entriesToDelete({ ...b.state, records: [{ ...entry, cache_partial: true }] }, [entry])).toBeNull();
    // Its photo twice where she was told about two photos: the same length, not the same photos.
    const told = { ...entry, data: { ...entry.data, attachment_ids: ["h1", "h2"] } };
    expect(entriesToDelete({ ...b.state, records: [{ ...entry, data: { ...entry.data, attachment_ids: ["h1", "h1"] } }] }, [told])).toBeNull();
    // Words she queued on it here since she was asked keep its revision, and still stop it.
    const here = phone([entry]);
    here.state.outbox = [{ id: "words", generation: 1, type: "save", record: { ...entry, body: "First smile" }, files: [] }];
    expect(entriesToDelete(here.state, [entry])).toBeNull();
  });
});
