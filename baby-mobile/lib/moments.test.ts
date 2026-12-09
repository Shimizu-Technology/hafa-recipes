import { describe, expect, it } from "vitest";
import type { BabyRecord, Bootstrap, EditorDraft } from "./models";
import { entryLabel, holdsPhotos, photoWords } from "./concerns";
import { isCustomFirst, isMoment, offersCaregivers } from "./moments";
import { choiceFor } from "./spaces";
import { customFirsts, keepsakes } from "./milestones";

const row = (over: Partial<BabyRecord>): BabyRecord => ({ id: "r", kind: "journal", title: "", body: "", child_id: "kid", occurred_at: "2027-02-01T02:00:00Z", data: {}, revision: 1, created_at: "", updated_at: "", ...over });
const boot = (role: "parent" | "caregiver" | null): Bootstrap => ({
  generation: 1, active: true, personal_space_id: "me", children: [{ id: "kid", name: "Isla", space_id: role ? "fam" : "me" }],
  spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1 }, ...(role ? [{ id: "fam", kind: "family", role, generation: 1 }] : [])],
} as unknown as Bootstrap);
const draft = (over: Partial<EditorDraft>): EditorDraft => ({ ...row({}), files: [], ...over } as EditorDraft);

describe("a moment (#988)", () => {
  it("is a journal entry marked moment, never a concern, and goes by its name with no words of its own", () => {
    expect(isMoment(row({ data: { moment: true } }))).toBe(true);
    expect(isMoment(row({ kind: "milestone", data: { moment: true } }))).toBe(false);
    expect(entryLabel(row({ data: { moment: true } }))).toBe("Moment");
    expect(entryLabel(row({ data: { concern: true } }))).toBe("Something I’m worried about");
    expect(entryLabel(row({}))).toBe("");
  });
  it("starts shared with both parents, as a concern does, and Just me stays a choice", () => {
    expect(choiceFor(boot("parent"), draft({ data: { moment: true } }))).toMatchObject({ shared: true, space_id: "fam" });
    expect(choiceFor(boot("parent"), draft({ data: { moment: true }, shared: false }))).toMatchObject({ shared: false, space_id: "me" });
    // Any other new journal entry starts shared too (#989).
    expect(choiceFor(boot("parent"), draft({}))).toMatchObject({ shared: true, space_id: "fam" });
  });
  it("asks about caregivers only a family's parent, for an entry going to the family", () => {
    const moment = draft({ data: { moment: true } });
    expect(offersCaregivers(boot("parent"), moment)).toBe(true);
    expect(offersCaregivers(boot("parent"), { ...moment, shared: false })).toBe(false);
    expect(offersCaregivers(boot("caregiver"), moment)).toBe(false);
    expect(offersCaregivers(boot(null), moment)).toBe(false);
    expect(offersCaregivers(boot("parent"), draft({}))).toBe(false);
    expect(offersCaregivers(boot("parent"), draft({ data: { concern: true } }))).toBe(false);
    // A saved entry is where its row is.
    expect(offersCaregivers(boot("parent"), { ...moment, existing: true }, { space_id: "me" })).toBe(false);
    expect(offersCaregivers(boot("parent"), { ...moment, existing: true }, { space_id: "fam" })).toBe(true);
  });
});

describe("milestones with photos, and her own firsts (#988)", () => {
  it("asks about caregivers on a family baby's milestone, which follows its baby", () => {
    expect(offersCaregivers(boot("parent"), draft({ kind: "milestone" }))).toBe(true);
    expect(offersCaregivers(boot(null), draft({ kind: "milestone" }))).toBe(false);
  });
  it("counts a milestone's photos, as a diaper's, and a moment's once their type is known", () => {
    const milestone = row({ kind: "milestone", data: { milestone_id: "x", attachment_ids: ["a", "b"] } });
    expect(holdsPhotos(milestone)).toBe(true);
    expect(photoWords(milestone)).toBe("2 photos");
    expect(holdsPhotos(row({ data: { moment: true } }))).toBe(true);
    expect(photoWords(row({ data: { moment: true } }), [{ mime_type: "image/jpeg" }])).toBe("1 photo");
  });
  it("keeps a first she named beside CDC's lines, newest first, for this baby only", () => {
    const cdc = row({ id: "c", kind: "milestone", data: { milestone_id: "x" }, occurred_at: "2027-01-01T02:00:00Z" });
    const bath = row({ id: "b", kind: "milestone", title: "First bath", occurred_at: "2027-03-01T02:00:00Z" });
    const other = row({ id: "o", kind: "milestone", title: "First tooth", child_id: "twin" });
    expect(isCustomFirst(bath)).toBe(true);
    expect(isCustomFirst(cdc)).toBe(false);
    const firsts = customFirsts([cdc, bath, other], "kid");
    expect(firsts.map((first) => first.id)).toEqual(["b"]);
    expect(keepsakes(new Map([["x", [cdc]]]), firsts).map((kept) => kept.id)).toEqual(["b", "c"]);
  });
});
