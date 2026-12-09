import { describe, expect, it } from "vitest";
import type { Bootstrap, EditorDraft } from "./models";
import { firstHeld, firstProblem, firstsWhere, placedAtSave, savedShape, settleKind, slotMode, startingAbout } from "./entry-shape";
import { stampedDraft } from "./spaces";

const born = { id: "mia", name: "Mia", revision: 1, space_id: "fam", birth_date: "2026-12-01" },
  expecting = { id: "bump", name: "Bump", revision: 1, space_id: "fam", birth_date: null, due_date: "2027-03-01" },
  solo = { id: "ana", name: "Ana", revision: 1, space_id: "me", birth_date: "2026-11-01" };
const boot = (role: "parent" | "caregiver" | null, children: object[] = [born], spaces = role ? [{ id: "fam", kind: "family", role, generation: 3 }] : []) => ({
  bootstrap: { generation: 1, active: true, personal_space_id: "me", children,
    spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1 }, ...spaces],
    profile: { timezone: "Pacific/Guam" } } as unknown as Bootstrap,
});
const photo = (over: Partial<EditorDraft> = {}): EditorDraft => ({ id: "p", kind: "journal", title: "First smile", body: "", child_id: "mia",
  occurred_at: "2026-12-09T09:30:00.000Z", data: { moment: true, caregivers: false }, files: [{ id: "f1", uri: "file:///f1.jpg", name: "f1.jpg", mime_type: "image/jpeg", size: 1 }], ...over });

describe("settleKind", () => {
  it("sends a first as a milestone she named, kept by its day, with its photos and caregiver choice and nothing of the moment's", () => {
    const first = settleKind(photo({ first: true, title: " First smile ", shared: false, data: { moment: true, caregivers: true, attachment_ids: ["a"], just_me: true } }), "Pacific/Guam");
    expect(first).toMatchObject({ kind: "milestone", title: "First smile", body: "", child_id: "mia", files: [{ id: "f1" }], data: { attachment_ids: ["a"], caregivers: true } });
    expect(first.data).not.toHaveProperty("moment");
    expect(first.data).not.toHaveProperty("just_me");
    expect(first.shared).toBeUndefined();
    expect("first" in first).toBe(false);
    // Noon in Guam on the day she took it.
    expect(first.occurred_at).toBe("2026-12-09T02:00:00.000Z");
  });
  it("keeps a moment, a note and a worry as the journal entries they are", () => {
    expect(settleKind(photo())).toMatchObject({ kind: "journal", data: { moment: true } });
    expect(settleKind(photo({ first: false }))).toMatchObject({ kind: "journal", data: { moment: true } });
    expect(settleKind(photo({ data: { concern: true }, files: [] }))).toMatchObject({ kind: "journal", data: { concern: true } });
  });
  it("never makes a milestone without its baby", () => {
    expect(settleKind(photo({ first: true, child_id: null }))).toMatchObject({ kind: "journal", child_id: null, data: { moment: true } });
    const state = boot("parent");
    expect(placedAtSave(state, undefined, photo({ first: true, child_id: null }))?.kind).toBe("journal");
  });
  it("keeps a born baby who's only hers on a first, whatever the moment's sharing said", () => {
    const { bootstrap } = boot("parent", [born, solo]);
    expect(savedShape(bootstrap, photo({ first: true, child_id: "ana", shared: true, space_id: "fam" }))).toMatchObject({ kind: "milestone", space_id: undefined, shared: undefined });
    expect(savedShape(bootstrap, photo({ first: true, child_id: "bump", shared: true }))).toMatchObject({ kind: "journal", shared: true });
    expect(firstHeld(bootstrap, photo({ first: true, child_id: null }))).toBe(false);
  });
  it("knows a Photo's and a Note's draft by its slot alone", () => {
    expect([slotMode("new:photo-mode"), slotMode("new:photo-mode:born"), slotMode("new:note"), slotMode("new:photo"), slotMode("new:journal")]).toEqual(["photo", "photo", "note", undefined, undefined]);
  });
  it("never changes a saved entry's kind", () => {
    expect(settleKind(photo({ first: true, existing: true })).kind).toBe("journal");
  });
});

describe("First", () => {
  it("is refused while expecting and for Me, and a first with no name is refused", () => {
    const { bootstrap } = boot("parent", [born, expecting]);
    expect(firstProblem(bootstrap, photo({ first: true, child_id: "bump" }))).toBe("Firsts start once Bump is here");
    expect(firstProblem(bootstrap, photo({ first: true, child_id: null }))).toMatch(/^Firsts are Mia’s/);
    expect(firstProblem(boot(null, []).bootstrap, photo({ first: true, child_id: null }))).toBe("Firsts start once your baby is here");
    expect(firstProblem(bootstrap, photo({ first: true, title: "  " }))).toBe("What was the first?");
    expect(firstProblem(bootstrap, photo({ first: true }))).toBe("");
    expect(firstProblem(bootstrap, photo({ title: "" }))).toBe("");
  });
  it("says where a first goes: with the family's baby, or a baby who's only hers", () => {
    expect(firstsWhere(boot("parent"), photo())).toBe("Shared with family, like all of Mia’s firsts");
    expect(firstsWhere(boot("caregiver"), photo())).toBe("Shared with family, like all of Mia’s firsts");
    expect(firstsWhere(boot("parent", [solo]), photo({ child_id: "ana" }))).toBe("Just me, like all of Ana’s firsts");
  });
});

describe("About", () => {
  it("starts a photo on the baby, born or on the way, and a note on the baby only once born", () => {
    expect(startingAbout("photo", [expecting], null)).toBe("bump");
    expect(startingAbout("note", [expecting], null)).toBeNull();
    expect(startingAbout("note", [expecting, born], "mia")).toBe("mia");
    expect(startingAbout("note", [born], null)).toBe("mia");
    expect(startingAbout("photo", [], null)).toBeNull();
  });
});

describe("placedAtSave", () => {
  // As Save has it: the draft she saved most recently is held in its slot, stamped where it was going then.
  const held = (state: ReturnType<typeof boot>, draft: EditorDraft) => stampedDraft(state, undefined, draft)!;
  it("a Just me moment turned into a first goes to the baby's family space", () => {
    const state = boot("parent"), justMe = photo({ shared: false }), kept = held(state, justMe);
    expect(kept).toMatchObject({ space_id: "me", generation: 1 });
    // Kept with the held draft, as Save would without D1, it would stay personal and the API would refuse it.
    expect(stampedDraft(state, kept, settleKind({ ...justMe, first: true }))?.space_id).toBe("me");
    expect(placedAtSave(state, kept, { ...justMe, first: true, space_id: "me", generation: 1 })).toMatchObject({ kind: "milestone", space_id: "fam", generation: 3, child_id: "mia", files: [{ id: "f1" }] });
  });
  it("puts a caregiver's first in the family, where their own Photo stays theirs", () => {
    const state = boot("caregiver"), mine = photo(), kept = held(state, mine);
    expect(placedAtSave(state, kept, mine)).toMatchObject({ kind: "journal", space_id: "me" });
    expect(placedAtSave(state, kept, { ...mine, first: true })).toMatchObject({ kind: "milestone", space_id: "fam", generation: 3 });
  });
  it("keeps a first for a baby who's only hers in her own space", () => {
    const state = boot("parent", [born, solo]), draft = photo({ child_id: "ana" });
    expect(placedAtSave(state, held(state, draft), { ...draft, first: true })).toMatchObject({ kind: "milestone", space_id: "me", generation: 1 });
  });
  it("stops a draft for a family she has left, first or not", () => {
    const before = boot("parent"), draft = photo({ shared: true }), kept = held(before, draft), left = boot(null);
    expect(kept.space_id).toBe("fam");
    expect(placedAtSave(left, kept, { ...draft, first: true })).toBeNull();
    expect(placedAtSave(left, kept, draft)).toBeNull();
  });
  it("places an unchanged kind exactly as before", () => {
    const state = boot("parent"), draft = photo({ shared: false }), kept = held(state, draft);
    expect(placedAtSave(state, kept, { ...draft, first: false })).toEqual(stampedDraft(state, kept, draft));
  });
  it("sends a first with no family at all with no space", () => {
    const state = { bootstrap: { ...boot(null).bootstrap, spaces: undefined } };
    expect(placedAtSave(state, undefined, photo({ first: true }))).toMatchObject({ kind: "milestone" });
    expect(placedAtSave(state, undefined, photo({ first: true }))?.space_id).toBeUndefined();
  });
});
