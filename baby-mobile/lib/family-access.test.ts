import { expect, it } from "vitest";
import { backupState, sanitizeFamilyAccess } from "./family-access";
import { emptyState, optimisticRecord, type Bootstrap, type DeviceState, type Mutation } from "./models";

const personal = { id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 } as const;
const family = { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 } as const;
const record = (id: string, space_id: string, generation: number) => ({
  ...optimisticRecord({ id, kind: "journal", title: id, body: id, child_id: null, occurred_at: "2026-11-04T00:00:00Z", data: {} }),
  space_id, generation,
});
const own = record("own", "p", 1), theirs = record("theirs", "f", 2);
const child = (id: string, space_id: string, generation: number) => ({ id, name: id, revision: 1, space_id, generation });
const ownChild = child("mine", "p", 1), familyChild = child("family-child", "f", 2);
const mutation = (id: string, row: typeof own): Mutation => ({
  id, type: "save", generation: row.generation, space_id: row.space_id, record: row, files: [],
});
const ownDraft = { ...own, files: [] }, familyDraft = { ...theirs, files: [] };
const check = (child_id: string) => ({ child_id, name: "Medicine" });
const pending = (child_id: string) => ({ id: child_id, child_id, news: "birth" as const, to: [], queued_at: "2026-11-04" });
const childDraft = { creation_id: "edit", generation: 1 } as NonNullable<DeviceState["childDrafts"]>[string];
const to = { kind: "family" as const, space_id: "f", space_generation: 2, revision: 1, epoch: null };
const care = { space_id: "f", space_generation: 2, revision: 1, shared: true };
const job = { id: "job", status: "queued", space_id: "p", generation: 1 };
const phone = (spaces: Bootstrap["spaces"]): DeviceState => ({
  ...emptyState(),
  bootstrap: { generation: 1, personal_space_id: "p", spaces, active: true, ai_available: false,
    profile: { display_name: "", timezone: "UTC", ai_consent: false }, children: [ownChild, familyChild], care_contacts: care },
  records: [own, theirs],
  drafts: { own: ownDraft, family: familyDraft },
  heldDrafts: [{ id: "o", draft: ownDraft }, { id: "f", draft: familyDraft }],
  childDrafts: { mine: childDraft, "family-child": { ...childDraft, space_generation: 2 } },
  imports: [job, { ...job, id: "baseline", baseline: theirs }, { ...job, id: "family", space_id: "f", generation: 2 }],
  outbox: [mutation("own", own), mutation("family", theirs),
    { ...mutation("follow", { ...theirs, space_id: "p" }), base: { after: ["family"] } } as Mutation],
  visitDefaults: { "p:1": null, "f:2": { doctor: "Family doctor", location: null } },
  medicineChecks: [check("mine"), check("family-child")],
  pendingNews: [pending("mine"), pending("family-child")],
  feedTimer: { child_id: "family-child", generation: 2, started_at: "2026-11-04", segments: [] },
  contactDraft: { generation: 1, to, edits: { doctor: { name: "Family doctor" } } },
  peopleDraft: { generation: 1, to, base: { call_sheet: [], entries: [] }, people: { call_sheet: [], entries: [] } },
});

it.each([[undefined], [[]], [[personal, { ...family, generation: 3 }]]] as const)(
  "removes every unheld family field and keeps personal entries (%j)", (spaces) => {
    const result = sanitizeFamilyAccess(phone(spaces && [...spaces]));
    expect(result.bootstrap?.children).toEqual([ownChild]);
    expect(result.bootstrap?.care_contacts).toBeUndefined();
    expect(result.records).toEqual([own]);
    expect(result.drafts).toEqual({ own: ownDraft });
    expect(result.heldDrafts).toEqual([{ id: "o", draft: ownDraft }]);
    expect(result.childDrafts).toEqual({ mine: childDraft });
    expect(result.imports).toEqual([job]);
    expect(result.outbox).toEqual([mutation("own", own)]);
    expect(result.visitDefaults).toEqual({ "p:1": null });
    expect(result.medicineChecks).toEqual([check("mine")]);
    expect(result.pendingNews).toEqual([pending("mine")]);
    expect(result.feedTimer).toBeUndefined();
    expect(result.contactDraft).toBeUndefined();
    expect(result.peopleDraft).toBeUndefined();
    expect(sanitizeFamilyAccess(result)).toEqual(result);
  },
);

it("includes only allowed backup fields and omits family contacts for a caregiver", () => {
  const input = { ...phone([personal, { ...family, role: "caregiver" }]),
    unknownFutureField: "secret", fileUploads: { a: "upload-id" } };
  const result = backupState(input);
  expect(JSON.parse(JSON.stringify(result))).not.toHaveProperty("unknownFutureField");
  expect(result).not.toHaveProperty("fileUploads");
  expect(result.records).toContainEqual(theirs);
  expect(result.bootstrap?.care_contacts).toBeUndefined();
  expect(result.contactDraft).toBeUndefined();
  expect(result.peopleDraft).toBeUndefined();
});
