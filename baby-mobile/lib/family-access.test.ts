import { describe, expect, it } from "vitest";
import { photoWords } from "./concerns";
import { accessFence, backupState, sanitizeFamilyAccess } from "./family-access";
import { selectAuthorizedLaborAssociations } from "./labor-association";
import { emptyState, optimisticRecord, type BabyRecord, type Bootstrap, type DeviceState, type ImportJob, type LaborAssociation, type Mutation } from "./models";
import { fencedState, pendingRecords, retargeted, withoutFamily } from "./outbox";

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
const alert = { at: "2026-11-04T01:00:00Z", anchorId: "c", rule: { apart_min: 5, long_min: 1, hours: 1 } };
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
  laborAlerts: { mine: alert, "family-child": alert },
  contactDraft: { generation: 1, to, edits: { doctor: { name: "Family doctor" } } },
  peopleDraft: { generation: 1, to, base: { call_sheet: [], entries: [] }, people: { call_sheet: [], entries: [] } },
});

it.each([
  ["family removed", { active: true, spaces: [personal] }],
  ["family generation changed", { active: true, spaces: [personal, { ...family, generation: 3 }] }],
  ["inactive with confirmed empty spaces", { active: false, spaces: [] }],
] as const)(
  "removes every unheld family field on confirmed loss (%s)", (_label, patch) => {
    const base = phone(patch.spaces && [...patch.spaces]);
    const result = sanitizeFamilyAccess({ ...base, bootstrap: { ...base.bootstrap!, active: patch.active } });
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
    expect(result.laborAlerts).toEqual({ mine: alert });
    expect(result.contactDraft).toBeUndefined();
    expect(result.peopleDraft).toBeUndefined();
    expect(sanitizeFamilyAccess(result)).toEqual(result);
  },
);

it("keeps everything on offline cold start with cached spaces", () => {
  const cached = phone([personal, family]);
  const result = sanitizeFamilyAccess(cached);
  expect(result.records).toEqual([own, theirs]);
  expect(result.bootstrap?.children).toEqual([ownChild, familyChild]);
  expect(result.bootstrap?.care_contacts).toEqual(care);
  expect(result.drafts).toEqual({ own: ownDraft, family: familyDraft });
  expect(result.heldDrafts).toEqual([{ id: "o", draft: ownDraft }, { id: "f", draft: familyDraft }]);
  expect(result.childDrafts).toEqual(cached.childDrafts);
  expect(result.imports).toEqual(cached.imports);
  expect(result.outbox).toEqual(cached.outbox);
  expect(result.visitDefaults).toEqual(cached.visitDefaults);
  expect(result.medicineChecks).toEqual(cached.medicineChecks);
  expect(result.pendingNews).toEqual(cached.pendingNews);
  expect(result.feedTimer).toEqual(cached.feedTimer);
  expect(result.laborAlerts).toEqual(cached.laborAlerts);
  expect(result.contactDraft).toEqual(cached.contactDraft);
  expect(result.peopleDraft).toEqual(cached.peopleDraft);
});

it("keeps everything untouched when spaces is undefined (flag off or API rollback)", () => {
  const rolledBack = phone(undefined);
  const result = sanitizeFamilyAccess(rolledBack);
  expect(result).toBe(rolledBack);
  expect(result.bootstrap?.care_contacts).toEqual(care);
  expect(result.contactDraft).toEqual(rolledBack.contactDraft);
  expect(result.peopleDraft).toEqual(rolledBack.peopleDraft);
});

it("keeps personal items carrying space_id when bootstrap is missing", () => {
  const noBootstrap: DeviceState = {
    ...emptyState(),
    records: [own, theirs],
    drafts: { own: ownDraft },
    outbox: [mutation("own", own)],
    imports: [job],
  };
  const result = sanitizeFamilyAccess(noBootstrap);
  expect(result).toBe(noBootstrap);
  expect(result.records).toEqual([own, theirs]);
  expect(result.drafts).toEqual({ own: ownDraft });
  expect(result.outbox).toEqual([mutation("own", own)]);
});

it.each([true, undefined] as const)(
  "keeps everything untouched when spaces is empty and active is %s", (active) => {
    const base = phone([]);
    const input: DeviceState = { ...base, bootstrap: { ...base.bootstrap!, active } };
    const result = sanitizeFamilyAccess(input);
    expect(result).toBe(input);
    expect(result.records).toEqual([own, theirs]);
    expect(result.bootstrap?.care_contacts).toEqual(care);
    expect(result.contactDraft).toEqual(input.contactDraft);
    expect(result.peopleDraft).toEqual(input.peopleDraft);
  },
);

it.each([
  ["spaces undefined", phone(undefined)],
  ["spaces empty with active true", phone([])],
  ["missing bootstrap", { ...phone([personal, family]), bootstrap: undefined }],
] as const)("excludes family data in backupState strict mode when access is unknown (%s)", (_label, input) => {
  const result = backupState(input);
  expect(result.records).not.toContainEqual(theirs);
  expect(result.drafts).not.toHaveProperty("family");
  expect(result.heldDrafts?.some((h) => h.id === "f")).toBeFalsy();
  expect(result.outbox.some((m) => m.id === "family")).toBe(false);
  expect(result.contactDraft).toBeUndefined();
  expect(result.peopleDraft).toBeUndefined();
  expect(result.bootstrap?.care_contacts).toBeUndefined();
});

it("keeps a queued save retargeted from family gen 2 to personal gen 1, including after leaving family", () => {
  const familySave = mutation("fam-to-personal", { ...theirs, revision: 1 });
  const start: DeviceState = {
    ...emptyState(),
    bootstrap: phone([personal, family]).bootstrap,
    records: [{ ...theirs, revision: 1 }],
    outbox: [familySave],
  };
  const movedRow = { ...theirs, revision: 2, space_id: "p", generation: 1, data: { just_me: true } };
  const afterRetarget = retargeted(start, familySave, { space_id: "p", generation: 1, revision: 2, record: movedRow }, () => "u");
  expect(afterRetarget.outbox[0]).toMatchObject({ space_id: "p", generation: 1, record: { space_id: "p", generation: 1, revision: 2 } });

  const sanitizedWhileInFamily = sanitizeFamilyAccess(afterRetarget, { previous: start });
  expect(sanitizedWhileInFamily.outbox.map((m) => m.id)).toEqual(["fam-to-personal"]);

  const afterLeaving = sanitizeFamilyAccess({
    ...afterRetarget,
    bootstrap: { ...afterRetarget.bootstrap!, spaces: [personal] },
  }, { previous: afterRetarget });
  expect(afterLeaving.outbox.map((m) => m.id)).toEqual(["fam-to-personal"]);
});

it("retargets carried series and event on event_split and only applies m.generation when row.space_id matches", () => {
  const series = { ...record("series", "f", 2), kind: "event" as const, revision: 1 };
  const splitEvent = { ...record("split-ev", "f", 2), kind: "event" as const };
  const split: Mutation = {
    id: "split", type: "event_split", generation: 2, space_id: "f",
    series, event: splitEvent, from_start: "2026-11-10T00:00:00Z", files: [],
  };
  const start: DeviceState = {
    ...emptyState(),
    bootstrap: phone([personal, family]).bootstrap,
    records: [series],
    outbox: [split],
  };
  const movedSeries = { ...series, revision: 2, space_id: "p", generation: 1 };
  const afterRetarget = retargeted(start, split, { space_id: "p", generation: 1, revision: 2, record: movedSeries }, () => "u");
  expect(afterRetarget.outbox[0]).toMatchObject({
    space_id: "p", generation: 1,
    series: { space_id: "p", generation: 1, revision: 2 },
    event: { space_id: "p", generation: 1 },
  });
  expect(sanitizeFamilyAccess(afterRetarget, { previous: start }).outbox.map((m) => m.id)).toEqual(["split"]);

  // Even an older retargeted save whose carried record still names held family gen 2 is not dropped by personal gen 1.
  const crossGen: Mutation = { id: "cross", type: "save", space_id: "p", generation: 1, record: theirs, files: [] };
  const kept = sanitizeFamilyAccess({ ...emptyState(), bootstrap: phone([personal, family]).bootstrap, outbox: [crossGen] });
  expect(kept.outbox.map((m) => m.id)).toEqual(["cross"]);
});

it("includes only allowed backup fields and excludes parent-only family content for a caregiver", () => {
  const familyCare = { ...record("fam-diaper", "f", 2), kind: "diaper" as const };
  const familyQuestion = { ...record("fam-q", "f", 2), kind: "question" as const };
  const familySource = { ...record("fam-src", "f", 2), kind: "source" as const };
  const familyCollection = { ...record("fam-col", "f", 2), kind: "collection" as const };
  const familyVisit = {
    ...record("fam-visit", "f", 2),
    kind: "event" as const,
    title: "OB checkup",
    body: "Private doctor notes",
    data: {
      category: "appointment" as const,
      location: "Clinic A",
      doctor: "Dr. Cruz",
      results: "Normal lab",
      result_status: "received" as const,
      follow_up: "Return in 2 weeks",
      paste_origin: { text: "Portal paste", start: 0, end: 12, original: true },
      clinician_age: "20w3d",
      due_date_snapshot: "2027-02-01",
      provider_default: true,
      provider_default_at: 1234567890,
    },
  };
  const personalVisit = {
    ...familyVisit,
    id: "own-visit",
    space_id: "p",
    generation: 1,
    body: "My own doctor notes",
  };
  const base = phone([personal, { ...family, role: "caregiver" }]);
  const input = {
    ...base,
    records: [own, theirs, familyCare, familyQuestion, familySource, familyCollection, familyVisit, personalVisit],
    drafts: {
      own: ownDraft,
      family: familyDraft,
      famVisit: { ...familyVisit, files: [] },
      famCare: { ...familyCare, files: [] },
    },
    heldDrafts: [
      { id: "o", draft: ownDraft },
      { id: "f", draft: familyDraft },
      { id: "fc", draft: { ...familyCare, files: [] } },
    ],
    childDrafts: {
      mine: childDraft,
      "family-child": { ...childDraft, space_generation: 2 },
      new: childDraft,
    },
    outbox: [
      mutation("own", own),
      mutation("family", theirs),
      mutation("fam-care", familyCare),
      mutation("fam-visit", familyVisit),
      { id: "fam-imp", type: "import", generation: 2, space_id: "f", record_id: "fam-src", files: [] } as Mutation,
    ],
    imports: [job, { id: "fam-job", status: "queued", space_id: "f", generation: 2, record_id: "fam-src" }],
    unknownFutureField: "secret",
    fileUploads: { a: "upload-id" },
  };
  const result = backupState(input);
  expect(JSON.parse(JSON.stringify(result))).not.toHaveProperty("unknownFutureField");
  expect(result).not.toHaveProperty("fileUploads");
  // Personal records and caregiver-allowed family care stay; parent-only family records are excluded.
  expect(result.records.map((r) => r.id).sort()).toEqual(["fam-diaper", "fam-visit", "own", "own-visit"]);
  // Private visit fields and body are redacted on the family visit, untouched on the personal visit.
  const backedFamilyVisit = result.records.find((r) => r.id === "fam-visit")!;
  expect(backedFamilyVisit.body).toBe("");
  expect(backedFamilyVisit.data).toEqual({ category: "appointment", location: "Clinic A" });
  expect(result.records.find((r) => r.id === "own-visit")).toEqual(personalVisit);
  // Drafts, heldDrafts, outbox, and imports follow the same caregiver boundary.
  expect(Object.keys(result.drafts).sort()).toEqual(["famCare", "famVisit", "own"]);
  expect(result.drafts.famVisit.body).toBe("");
  expect(result.drafts.famVisit.data).toEqual({ category: "appointment", location: "Clinic A" });
  expect(result.heldDrafts?.map((h) => h.id)).toEqual(["o", "fc"]);
  expect(result.outbox.map((m) => m.id)).toEqual(["own", "fam-care", "fam-visit"]);
  const backedOutboxVisit = result.outbox.find((m) => m.id === "fam-visit") as Extract<Mutation, { type: "save" }>;
  expect(backedOutboxVisit.record.body).toBe("");
  expect(backedOutboxVisit.record.data).toEqual({ category: "appointment", location: "Clinic A" });
  expect(result.imports).toEqual([job]);
  // Parent-only device sections for the caregiver family are excluded while personal ones stay.
  expect(result.visitDefaults).toEqual({ "p:1": null });
  expect(result.pendingNews).toEqual([pending("mine")]);
  expect(result.childDrafts).toEqual({ mine: childDraft });
  expect(result.bootstrap?.care_contacts).toBeUndefined();
  expect(result.contactDraft).toBeUndefined();
  expect(result.peopleDraft).toBeUndefined();
});

describe("a parent made a caregiver in the same family", () => {
  const caregiver = { ...family, role: "caregiver" } as const;
  const kinded = (id: string, kind: "diaper" | "question" | "source" | "collection") => ({ ...record(id, "f", 2), kind });
  const familyCare = kinded("fam-diaper", "diaper"), question = kinded("fam-q", "question"), source = kinded("fam-src", "source"), collection = kinded("fam-col", "collection");
  const visit = { ...record("fam-visit", "f", 2), kind: "event" as const, body: "Private doctor notes",
    data: { category: "appointment" as const, location: "Clinic A", doctor: "Dr. Cruz", results: "Normal lab", follow_up: "Return in 2 weeks" } };
  const ownVisit = { ...visit, id: "own-visit", space_id: "p", generation: 1 };
  const reminder = (id: string, kind: string, space_id: string) => ({ id, kind, space_id, text: id, due_at: "2026-11-04", delivery: "push", identity: id, data: {} });
  const upcoming = (id: string, kind: string, space_id: string) => ({ id, kind, space_id, identity: id, fire_at: "2026-11-04", text: id, time_sensitive: false, data: {} });
  const held = (spaces: Bootstrap["spaces"]): DeviceState => {
    const base = phone(spaces);
    return {
      ...base,
      records: [own, theirs, familyCare, question, source, collection, visit, ownVisit],
      drafts: { own: ownDraft, family: familyDraft, care: { ...familyCare, files: [] }, visit: { ...visit, files: [] }, question: { ...question, files: [] } },
      heldDrafts: [{ id: "o", draft: ownDraft }, { id: "f", draft: familyDraft }, { id: "c", draft: { ...familyCare, files: [] } }],
      outbox: [mutation("own", own), mutation("family", theirs), mutation("care", familyCare), mutation("visit", visit), mutation("question", question),
        { id: "fam-imp", type: "import", generation: 2, space_id: "f", record_id: "fam-src", files: [] } as Mutation,
        { ...mutation("moved", { ...question, space_id: "p", generation: 1 }), generation: 2, left_space: "f" } as Mutation,
        { ...mutation("after", { ...own, id: "after" }), base: { after: ["question"] } } as Mutation],
      imports: [job, { id: "fam-job", status: "queued", space_id: "f", generation: 2, record_id: "fam-src" }],
      dueReminders: [reminder("feed", "event", "f"), reminder("checkup", "visit", "f"), reminder("mine", "visit", "p")],
      upcomingReminders: [upcoming("timer", "running_timer", "f"), upcoming("question", "question", "f"), upcoming("mine", "question", "p")],
    };
  };

  it("strips her parent-only family content from live state", () => {
    const before = held([personal, family]);
    const result = sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: [personal, caregiver] } }, { previous: before });
    expect(result.records.map((row) => row.id).sort()).toEqual(["fam-diaper", "fam-visit", "own", "own-visit"]);
    const keptVisit = result.records.find((row) => row.id === "fam-visit")!;
    expect(keptVisit.body).toBe("");
    expect(keptVisit.data).toEqual({ category: "appointment", location: "Clinic A" });
    expect(result.records.find((row) => row.id === "own-visit")).toEqual(ownVisit);
    expect(Object.keys(result.drafts).sort()).toEqual(["care", "own", "visit"]);
    expect(result.drafts.visit.data).toEqual({ category: "appointment", location: "Clinic A" });
    expect(result.heldDrafts?.map((row) => row.id)).toEqual(["o", "c"]);
    expect(result.outbox.map((m) => m.id)).toEqual(["own", "care", "visit"]);
    expect((result.outbox[2] as Extract<Mutation, { type: "save" }>).record.body).toBe("");
    expect(result.imports).toEqual([job]);
    expect(result.visitDefaults).toEqual({ "p:1": null });
    expect(result.pendingNews).toEqual([pending("mine")]);
    expect(result.childDrafts).toEqual({ mine: childDraft });
    expect(result.dueReminders?.map((row) => row.id)).toEqual(["feed", "mine"]);
    expect(result.upcomingReminders?.map((row) => row.id)).toEqual(["timer", "mine"]);
  });

  it("still finds an import's family when the same commit demotes her and clears records", () => {
    const before = held([personal, family]);
    const loose = { id: "loose-job", status: "queued", generation: 2, record_id: "fam-src" } as ImportJob;
    const result = sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: [personal, caregiver] }, records: [], imports: [job, loose] },
      { previous: before });
    expect(result.imports).toEqual([job]);
  });

  it("touches nothing while her role is unknown", () => {
    const before = held([personal, family]);
    const unknown = { ...before, bootstrap: { ...before.bootstrap!, spaces: undefined } };
    expect(sanitizeFamilyAccess(unknown, { previous: before })).toBe(unknown);
  });

  it("keeps everything for a parent", () => {
    const state = held([personal, family]);
    const result = sanitizeFamilyAccess(state, { previous: state });
    expect(result.records).toEqual(state.records);
    expect(result.outbox).toEqual(state.outbox);
    expect(result.dueReminders).toEqual(state.dueReminders);
    expect(result.visitDefaults).toEqual(state.visitDefaults);
  });
});

it("sanitizes organizeRun by held spaces (SF1)", () => {
  const theirsAttention = record("theirs-attention", "f", 2);
  const previous = { ...phone([personal, family]), records: [own, theirs, theirsAttention] };
  const withRun: DeviceState = {
    ...phone([personal]),
    organizeRun: {
      started_at: "2026-11-04T00:00:00Z",
      total: 5,
      organized: 0,
      waiting: [
        { record_id: "own", space_id: "p", child_id: null, topics: [] },
        { record_id: "theirs", space_id: "f", child_id: null, topics: [] },
      ],
      active: [
        { record_id: "own-active", import_id: "job" },
        { record_id: "fam-active", import_id: "family" },
      ],
      attention: ["theirs-attention"],
    },
  };
  const result = sanitizeFamilyAccess(withRun, { previous });
  expect(result.organizeRun).toMatchObject({
    total: 2,
    waiting: [{ record_id: "own", space_id: "p", child_id: null, topics: [] }],
    active: [{ record_id: "own-active", import_id: "job" }],
    attention: [],
  });

  // When only unheld family items were in organizeRun, the run is removed completely.
  const onlyFamily: DeviceState = {
    ...phone([personal]),
    organizeRun: {
      started_at: "2026-11-04T00:00:00Z",
      total: 1,
      organized: 0,
      waiting: [{ record_id: "theirs", space_id: "f", child_id: null, topics: [] }],
      active: [],
      attention: [],
    },
  };
  expect(sanitizeFamilyAccess(onlyFamily, { previous: phone([personal, family]) }).organizeRun).toBeUndefined();
});

it("uses previous.records so imports without space_id are dropped when their record belonged to a lost family (SF2)", () => {
  const before = phone([personal, family]);
  const after: DeviceState = {
    ...emptyState(),
    bootstrap: { ...before.bootstrap!, spaces: [personal], children: [ownChild] },
    records: [own],
    imports: [job, { id: "unscoped-receipt", status: "queued", record_id: "theirs" }],
  };
  const result = sanitizeFamilyAccess(after, { previous: before });
  expect(result.imports).toEqual([job]);
});

it("keeps a held family child's feedTimer even when feedTimer.generation is the personal generation (SF3)", () => {
  const held = phone([personal, family]);
  // feedTimer.generation is always bootstrap.generation (personal gen 1), while family-child is in family gen 2.
  const input: DeviceState = {
    ...held,
    feedTimer: { child_id: "family-child", generation: 1, started_at: "2026-11-04T00:00:00Z", segments: [] },
  };
  expect(sanitizeFamilyAccess(input).feedTimer).toEqual(input.feedTimer);
  const lost = sanitizeFamilyAccess({ ...input, bootstrap: { ...input.bootstrap!, spaces: [personal] } }, { previous: input });
  expect(lost.feedTimer).toBeUndefined();
});

it("purges family dueReminders and upcomingReminders when family generation changes (Nit 2)", () => {
  const before = phone([personal, family]);
  const dueOwn = { id: "d-own", kind: "event", space_id: "p", text: "Own", due_at: "2026-11-05", delivery: "push", identity: "1", data: {} };
  const dueFam = { id: "d-fam", kind: "event", space_id: "f", text: "Fam", due_at: "2026-11-05", delivery: "push", identity: "2", data: {} };
  const upOwn = { id: "u-own", kind: "event", space_id: "p", text: "Own", fire_at: "2026-11-05", time_sensitive: false, identity: "1", data: {} };
  const upFam = { id: "u-fam", kind: "event", space_id: "f", text: "Fam", fire_at: "2026-11-05", time_sensitive: false, identity: "2", data: {} };
  const next: DeviceState = {
    ...before,
    bootstrap: { ...before.bootstrap!, spaces: [personal, { ...family, generation: 3 }] },
    dueReminders: [dueOwn, dueFam],
    upcomingReminders: [upOwn, upFam],
  };
  const result = sanitizeFamilyAccess(next, { previous: before });
  expect(result.dueReminders).toEqual([dueOwn]);
  expect(result.upcomingReminders).toEqual([upOwn]);
});

it("tracks event_split series and event space in chainSpace so dependent mutations drop too (Nit 3)", () => {
  const famSeries = { ...record("series-1", "f", 2), kind: "event" as const };
  const famEvent = { ...record("event-2", "f", 2), kind: "event" as const };
  const unscopedSplit: Mutation = {
    id: "split-1", type: "event_split", generation: 1,
    series: famSeries, event: famEvent, from_start: "2026-11-10T00:00:00Z", files: [],
  };
  const laterOnEvent: Mutation = {
    id: "later-event", type: "save", generation: 3, space_id: "f",
    record: { ...famEvent, generation: 3 }, files: [],
  };
  const next: DeviceState = {
    ...emptyState(),
    bootstrap: phone([personal, { ...family, generation: 3 }]).bootstrap,
    outbox: [unscopedSplit, laterOnEvent],
  };
  const result = sanitizeFamilyAccess(next);
  expect(result.outbox).toEqual([]);
});

describe("the export access fence", () => {
  it("counts a change the screen hasn't drawn yet", () => {
    const shown = phone([personal, family]);
    const latest = { ...shown, bootstrap: { ...shown.bootstrap!, spaces: [personal, { ...family, role: "caregiver" as const }] } };
    expect(() => accessFence(() => latest, shown)()).toThrow("Access changed");
    expect(() => accessFence(() => latest)()).not.toThrow();
  });
});

describe("a baby's \"rule met\" alert goes with the baby or its family (#979)", () => {
  it("leaves with a family this phone left, and is kept for her own baby", () => {
    const left = withoutFamily(phone([personal, family]), "f", () => "id");
    expect(left.laborAlerts).toEqual({ mine: alert });
  });
  it("is dropped with a family erased and begun again under the same id, or when its access is lost", () => {
    const before = phone([personal, family]);
    const again = fencedState(before, { generation: 1, spaces: [personal, { ...family, generation: 9 }] });
    expect(again.laborAlerts).toEqual({ mine: alert });
    expect(sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: [personal] } }, { previous: before }).laborAlerts).toEqual({ mine: alert });
  });
  it("is kept across a fence for a baby that's only absent while a pass of changes still has pages (changes.more), and dropped once it hasn't", () => {
    const before = phone([personal, family]), mid: DeviceState = { ...before, bootstrap: { ...before.bootstrap!, children: [ownChild] }, changes: { cursor: {}, access: {}, more: true } };
    expect(fencedState(mid, { generation: 5, spaces: [personal, family] }).laborAlerts).toHaveProperty("family-child");
    expect(fencedState({ ...mid, changes: { cursor: {}, access: {} } }, { generation: 5, spaces: [personal, family] }).laborAlerts ?? {}).not.toHaveProperty("family-child");
  });
  it("goes with the family and generation it says it was raised for, whatever the snapshot holds of the baby (#991)", () => {
    const before = phone([personal, family]),
      stamped = { "family-child": { ...alert, space_id: "f", generation: 1 }, gone: { ...alert, space_id: "g", generation: 4 }, mine: { ...alert, space_id: "p", generation: 1 } },
      // A pass still has pages, so a baby that isn't in the snapshot would otherwise be kept.
      mid: DeviceState = { ...before, laborAlerts: stamped, changes: { cursor: {}, access: {}, more: true } };
    expect(Object.keys(sanitizeFamilyAccess(mid, { strict: true }).laborAlerts ?? {})).toEqual(["mine"]);
    const current = { ...mid, laborAlerts: { ...stamped, "family-child": { ...alert, space_id: "f", generation: 2 } } };
    expect(Object.keys(sanitizeFamilyAccess(current, { strict: true }).laborAlerts ?? {}).sort()).toEqual(["family-child", "mine"]);
  });
  it("is dropped, apart from a family baby's, when the account's generation changes", () => {
    const before = phone([personal, family]);
    expect(fencedState(before, { generation: 5, spaces: [personal, family] }).laborAlerts).toEqual({ "family-child": alert });
    expect("laborAlerts" in fencedState(before, 5)).toBe(false);
  });
});

describe("an alert stays while its family's snapshot is being sent again (#979)", () => {
  it("is kept for a baby that's only absent mid-reset, and dropped once the reset is over and the baby is really not there", () => {
    const before = phone([personal, family]), mid: DeviceState = { ...before, bootstrap: { ...before.bootstrap!, children: [ownChild] }, changes: { cursor: {}, access: {}, resync: ["f"] } };
    expect(sanitizeFamilyAccess(mid, { previous: before }).laborAlerts).toEqual({ mine: alert, "family-child": alert });
    const over: DeviceState = { ...mid, changes: { cursor: {}, access: {} } };
    expect(sanitizeFamilyAccess(over, { previous: before }).laborAlerts).toEqual({ mine: alert });
  });
  it("is still dropped mid-reset when the family itself is no longer held", () => {
    const before = phone([personal, family]), gone: DeviceState = { ...before, bootstrap: { ...before.bootstrap!, spaces: [personal], children: [ownChild] }, changes: { cursor: {}, access: {}, resync: ["f"] } };
    expect(sanitizeFamilyAccess(gone, { previous: before }).laborAlerts).toEqual({ mine: alert });
  });
});

describe("the pages-to-come marks (#979 round 15)", () => {
  it("keeps only the families that are held, and keeps an empty list a list, so naming none isn't the older mark for every family", () => {
    const state: DeviceState = { ...phone([personal, family]), changes: { cursor: { f: 0 }, access: { f: 1 }, more: true, moreSpaces: ["f", "retired"] } };
    expect(sanitizeFamilyAccess(state).changes?.moreSpaces).toEqual(["f"]);
    expect(sanitizeFamilyAccess({ ...state, changes: { ...state.changes!, moreSpaces: ["retired"] } }).changes?.moreSpaces).toEqual([]);
    // The older mark, with no families named, stays that.
    const older = sanitizeFamilyAccess({ ...state, changes: { cursor: { f: 0 }, access: { f: 1 }, more: true } });
    expect(older.changes?.moreSpaces).toBeUndefined();
    expect(older.changes?.more).toBe(true);
  });
});

describe("the reset mark (#979 round 4)", () => {
  const other = { id: "g", kind: "family", role: "parent", generation: 3, access_version: 1 } as const;
  const marked = (): DeviceState => ({ ...phone([personal, family, other]), changes: { cursor: { f: 0, g: 0 }, access: { f: 1, g: 1 }, resync: ["f", "g"] } });
  it("is carried through another family's change, and through the account's, for the families still held", () => {
    const state = marked();
    const retired = fencedState(state, { generation: 1, spaces: [personal, family, { ...other, generation: 9 }] });
    expect(retired.changes?.resync).toEqual(["f"]);
    const regenerated = fencedState(state, { generation: 5, spaces: [personal, family] });
    expect(regenerated.changes?.resync).toEqual(["f"]);
  });
  it("is dropped with no spaces listed, so it can never stick", () => {
    const state: DeviceState = { ...marked(), bootstrap: { ...marked().bootstrap!, spaces: undefined } };
    expect(sanitizeFamilyAccess(state).changes?.resync).toBeUndefined();
  });
  it("only counts for a family that's held when it guards an alert", () => {
    const before = marked(), mid: DeviceState = { ...before, bootstrap: { ...before.bootstrap!, children: [ownChild], spaces: [personal, family] }, changes: { cursor: {}, access: {}, resync: ["g"] } };
    // "g" isn't held any more, so its mark protects nothing: the baby, absent, is dropped.
    expect(sanitizeFamilyAccess(mid, { previous: { ...before, bootstrap: { ...before.bootstrap!, children: [ownChild, { ...familyChild, space_id: "g", generation: 3 }] } } }).laborAlerts).toEqual({ mine: alert });
  });
  it("hands back only the marks of families that are held, so one that isn't can't pause anything", () => {
    const before = marked(), mid: DeviceState = { ...before, bootstrap: { ...before.bootstrap!, spaces: [personal, family] }, changes: { cursor: {}, access: {}, resync: ["f", "g"] } };
    expect(sanitizeFamilyAccess(mid, { previous: before }).changes?.resync).toEqual(["f"]);
    const none: DeviceState = { ...mid, changes: { cursor: {}, access: {}, resync: ["g"] } };
    expect(sanitizeFamilyAccess(none, { previous: before }).changes).toEqual({ cursor: {}, access: {} });
  });
  it("keeps a surviving family's alerts through a change of the account's generation, while that family's snapshot is coming back, but not its own born-away babies'", () => {
    const state = marked(), mid: DeviceState = { ...state, bootstrap: { ...state.bootstrap!, children: [ownChild] }, changes: { ...state.changes!, resync: ["f"] } };
    const kept = fencedState(mid, { generation: 5, spaces: [personal, family] });
    expect(kept.laborAlerts).toEqual({ "family-child": alert });
    // Without a reset mark, a baby that isn't here is gone.
    expect(fencedState({ ...mid, changes: { cursor: {}, access: {} } }, { generation: 5, spaces: [personal, family] }).laborAlerts).toBeUndefined();
  });
});

describe("the pass marker (#979)", () => {
  const other = { id: "g", kind: "family", role: "parent", generation: 3, access_version: 1 } as const;
  const marked = (): DeviceState => ({ ...phone([personal, family, other]), changes: { cursor: { f: 0, g: 0 }, access: { f: 1, g: 1 }, more: true, resync: ["f", "g"] } });
  it("is kept when a family is left, and through a change of another's generation or the account's, for the families still held", () => {
    expect(withoutFamily(marked(), "g", () => "id").changes).toEqual({ cursor: { f: 0 }, access: { f: 1 }, more: true, resync: ["f"] });
    expect(fencedState(marked(), { generation: 1, spaces: [personal, family, { ...other, generation: 9 }] }).changes?.more).toBe(true);
    expect(fencedState(marked(), { generation: 5, spaces: [personal, family] }).changes?.more).toBe(true);
  });
  it("keeps the alert of a legacy baby with no space (the personal one) while a pass has pages to come", () => {
    const before = phone([personal, family]), legacy = { id: "old", name: "old", revision: 1 } as never;
    const mid: DeviceState = { ...before, bootstrap: { ...before.bootstrap!, children: [ownChild] }, laborAlerts: { old: alert }, changes: { cursor: {}, access: {}, more: true } };
    expect(sanitizeFamilyAccess(mid, { previous: { ...before, bootstrap: { ...before.bootstrap!, children: [ownChild, legacy] } } }).laborAlerts).toEqual({ old: alert });
    expect(sanitizeFamilyAccess({ ...mid, changes: { cursor: {}, access: {} } }, { previous: { ...before, bootstrap: { ...before.bootstrap!, children: [ownChild, legacy] } } }).laborAlerts).toEqual({});
  });
});

describe("#988: moments and photos a caregiver holds", () => {
  const caregiving = [personal, { ...family, role: "caregiver" as const }];
  const row = (id: string, kind: "journal" | "milestone" | "diaper", data: Record<string, unknown>) =>
    ({ ...record(id, "f", 2), kind, data }) as ReturnType<typeof record>;
  it("keeps a moment a parent showed her in records, and nothing of it she could send", () => {
    const shown = row("shown", "journal", { moment: true, caregivers: true }), unshown = row("unshown", "journal", { moment: true });
    const state = { ...phone(caregiving), records: [shown, unshown], drafts: { shown: { ...shown, files: [] } }, outbox: [mutation("m", shown)] };
    const result = sanitizeFamilyAccess(state);
    expect(result.records.map((item) => item.id)).toEqual(["shown"]);
    expect(Object.keys(result.drafts)).toEqual([]);
    expect(result.outbox).toEqual([]);
  });
  it("takes the parents' photos off what she's shown, and leaves her drafts and queued saves as she made them", () => {
    const diaper = row("d", "diaper", { type: "wet", attachment_ids: ["parents-1"] }),
      milestone = row("m", "milestone", { attachment_ids: ["parents-2", "hers"] }),
      shown = row("s", "milestone", { attachment_ids: ["parents-3"], caregivers: true });
    const state = { ...phone(caregiving), fileUploads: { local: "hers" }, records: [diaper, milestone, shown],
      drafts: { m: { ...milestone, files: [] } }, heldDrafts: [{ id: "h", draft: { ...milestone, files: [] } }], outbox: [mutation("d", diaper)] };
    const result = sanitizeFamilyAccess(state);
    expect(result.records.map((item) => item.data.attachment_ids)).toEqual([undefined, undefined, ["parents-3"]]);
    // A save sends its whole list, so no photo comes off by mistake; an id alone opens nothing for her.
    expect(result.drafts.m.data.attachment_ids).toEqual(["parents-2", "hers"]);
    expect(result.heldDrafts![0].draft.data.attachment_ids).toEqual(["parents-2", "hers"]);
    expect(result.outbox.map((m) => m.type === "save" && m.record.data.attachment_ids)).toEqual([["parents-1"]]);
  });
  it("#1242: a bottle's photos leave the feed she has cached once she's a caregiver, and its photo count with them", () => {
    const feed = { ...record("b", "f", 2), kind: "feeding" as const, data: { method: "bottle", amount: 90, unit: "ml", attachment_ids: ["parents-1", "parents-2"] } } as ReturnType<typeof record>;
    const before = { ...phone([personal, family]), records: [feed] };
    expect(photoWords(sanitizeFamilyAccess(before).records[0])).toBe("2 photos");
    const demoted = sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: caregiving } }, { previous: before });
    expect(demoted.records.map((item) => item.id)).toEqual(["b"]);
    expect(demoted.records[0].data).toEqual({ method: "bottle", amount: 90, unit: "ml" });
    expect(photoWords(demoted.records[0])).toBe("");
  });
  it("leaves a parent's photos alone", () => {
    const milestone = row("m", "milestone", { attachment_ids: ["parents-2"] });
    expect(sanitizeFamilyAccess({ ...phone([personal, family]), records: [milestone] }).records[0].data.attachment_ids).toEqual(["parents-2"]);
  });
  it("on her other phone, keeps the photos the API says are hers, which that phone never uploaded", () => {
    const milestone = { ...row("m", "milestone", { attachment_ids: ["hers"] }), own_attachment_ids: ["hers"] };
    const stale = row("old", "milestone", { attachment_ids: ["parents"] });
    const result = sanitizeFamilyAccess({ ...phone(caregiving), fileUploads: {}, outbox: [], records: [milestone, stale], drafts: { m: { ...milestone, files: [] } } });
    expect(result.records.map((item) => item.data.attachment_ids)).toEqual([["hers"], undefined]);
    expect(result.drafts.m.data.attachment_ids).toEqual(["hers"]);
  });
  it("#996: shows a save queued before she stopped being a parent with only the photos she can open, and sends it as made", () => {
    const diaper = row("d", "diaper", { type: "wet" }), milestone = row("m", "milestone", {}), mine = row("mine", "milestone", {});
    const state = sanitizeFamilyAccess({ ...phone(caregiving), fileUploads: { local: "hers" }, records: [diaper, milestone, mine], outbox: [
      mutation("q1", { ...diaper, data: { type: "dirty", attachment_ids: ["parents-1"] } }),
      mutation("q2", { ...milestone, data: { attachment_ids: ["parents-2", "hers"] } }),
      mutation("q3", { ...mine, data: { attachment_ids: ["hers"] } })] });
    const shown = pendingRecords(state);
    expect(["d", "m", "mine"].map((id) => shown.find((item) => item.id === id)!.data.attachment_ids)).toEqual([undefined, undefined, ["hers"]]);
    expect(shown.find((item) => item.id === "d")!.data.type).toBe("dirty");
    expect(state.outbox.map((m) => m.type === "save" && m.record.data.attachment_ids)).toEqual([["parents-1"], ["parents-2", "hers"], ["hers"]]);
    // A parent sees every photo a queued save holds.
    expect(pendingRecords({ ...state, bootstrap: { ...state.bootstrap!, spaces: [personal, family] } }).find((item) => item.id === "d")!.data.attachment_ids).toEqual(["parents-1"]);
  });
});

describe("#988 round 5: a queued save sends the whole list it was made with", () => {
  const caregiving = [personal, { ...family, role: "caregiver" as const }];
  const milestone = (data: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    ({ ...record("m", "f", 2), kind: "milestone", revision: 3, data, ...extra }) as ReturnType<typeof record>;
  async function patchBody(state: DeviceState) {
    const { createBabyApi } = await import("./api");
    const sent: string[] = [];
    const transport = async (_url: RequestInfo | URL, init?: RequestInit) => { sent.push(String(init?.body)); return Response.json(milestone({})); };
    const api = createBabyApi("https://service.example", async () => "token", () => true, transport as typeof fetch);
    const save = state.outbox.find((m) => m.type === "save");
    if (save?.type !== "save") throw Error("no save queued");
    await api.save({ ...save.record, revision: 3 }, { generation: 2, space_id: "f" });
    return JSON.parse(sent[0]);
  }
  it("1: made a caregiver with an offline edit queued on her other phone, the edit still sends the list it had", async () => {
    const before = { ...phone([personal, family]), records: [milestone({ attachment_ids: ["P"] })], outbox: [mutation("edit", milestone({ attachment_ids: ["P"] }, { title: "Rolls over!" }))] };
    const after = sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: caregiving } }, { previous: before });
    expect((await patchBody(after)).data.attachment_ids).toEqual(["P"]);
  });
  it("2: a reset that clears records first leaves a queued edit's list alone", async () => {
    const state = { ...phone(caregiving), fileUploads: {}, records: [], drafts: { m: { ...milestone({ attachment_ids: ["C1"] }), files: [] } },
      outbox: [mutation("edit", milestone({ attachment_ids: ["C1"] }, { title: "Edited" }))] };
    const result = sanitizeFamilyAccess(state);
    expect(result.drafts.m.data.attachment_ids).toEqual(["C1"]);
    expect((await patchBody(result)).data.attachment_ids).toEqual(["C1"]);
  });
  it("3: a phone upgraded from build 60, with no marker, sends its queued list whole", async () => {
    const state = { ...phone(caregiving), fileUploads: { local: "C1" }, records: [milestone({ attachment_ids: ["C1", "C2"] })],
      outbox: [mutation("edit", milestone({ attachment_ids: ["C1", "C2", "P"] }, { title: "Edited" }))] };
    expect((await patchBody(sanitizeFamilyAccess(state))).data.attachment_ids).toEqual(["C1", "C2", "P"]);
  });
  it("a new photo joins the list the save kept: [P, C1] plus F2 sends [P, C1, C2]", async () => {
    const { withUploads } = await import("./moments");
    const read = async () => { throw Error("not read"); };
    expect((await withUploads({ id: "m", revision: 3, data: { attachment_ids: ["P", "C1"] } }, ["C2"], read)).attachment_ids).toEqual(["P", "C1", "C2"]);
  });
  it("an edit that kept no list adds new photos to the entry's list as the API has it, never in place of it", async () => {
    const { withUploads } = await import("./moments");
    const read = async () => ({ data: { attachment_ids: ["C1"] } });
    expect((await withUploads({ id: "m", revision: 3, data: { milestone_id: "x" } }, ["C2"], read)).attachment_ids).toEqual(["C1", "C2"]);
    // A new entry has nothing to read; nothing uploaded leaves the data as it was.
    expect((await withUploads({ id: "n", data: {} }, ["C2"], read)).attachment_ids).toEqual(["C2"]);
    expect(await withUploads({ id: "m", revision: 3, data: { milestone_id: "x" } }, [], read)).toEqual({ milestone_id: "x" });
  });
  it("a list key that holds undefined is no list: the upload still joins the API's list (Neon, #994)", async () => {
    const { withUploads } = await import("./moments");
    const read = async () => ({ data: { attachment_ids: ["P", "C1"] } });
    expect((await withUploads({ id: "m", revision: 4, data: { milestone_id: "x", attachment_ids: undefined } }, ["C3"], read)).attachment_ids).toEqual(["P", "C1", "C3"]);
  });
});

describe("whose visit it is, and the family's parents (D3b review)", () => {
  const caregiver = { ...family, role: "caregiver" } as const;
  const visit = { ...record("fam-visit", "f", 2), kind: "event" as const, data: { category: "appointment" as const, location: "Clinic A", for_member: "kami" } };
  const draft = { ...visit, files: [] };
  const held = (spaces: Bootstrap["spaces"]): DeviceState => ({ ...phone(spaces), records: [own, visit], drafts: { visit: draft }, heldDrafts: [{ id: "h", draft }],
    outbox: [mutation("visit", visit)], familyParents: { "f:2": [{ id: "kami", name: "Kami" }, { id: "leon", name: "Leon" }], "gone:1": [] } });
  it("drops completed test drafts and queued edits when a parent becomes a caregiver", () => {
    const before = held([personal, family]);
    const test = { ...draft, data: { ...draft.data, completed_test: true } };
    before.drafts.visit = test;
    before.heldDrafts = [{ id: "test", draft: test }];
    before.outbox = [mutation("test", test)];
    const result = sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: [personal, caregiver] } }, { previous: before });
    expect(result.drafts).toEqual({});
    expect(result.heldDrafts).toEqual([]);
    expect(result.outbox).toEqual([]);
  });
  it("takes for_member off a parent made a caregiver, everywhere a queued save could send it from", () => {
    const before = held([personal, family]);
    const result = sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: [personal, caregiver] } }, { previous: before });
    expect(result.records.find((row) => row.id === "fam-visit")!.data).toEqual({ category: "appointment", location: "Clinic A" });
    expect(result.drafts.visit.data).toEqual({ category: "appointment", location: "Clinic A" });
    expect(result.heldDrafts?.find((row) => row.id === "h")?.draft.data).toEqual({ category: "appointment", location: "Clinic A" });
    expect((result.outbox[0] as Extract<Mutation, { type: "save" }>).record.data).toEqual({ category: "appointment", location: "Clinic A" });
    expect(JSON.stringify(backupState(result))).not.toContain("for_member");
    // A parent's stay.
    expect(sanitizeFamilyAccess(before, { previous: before }).outbox[0]).toMatchObject({ record: { data: { for_member: "kami" } } });
  });
  it("keeps a family's parents only while she's a parent there, in the generation they were read in", () => {
    const before = held([personal, family]);
    expect(sanitizeFamilyAccess(before, { previous: before }).familyParents).toEqual({ "f:2": before.familyParents!["f:2"] });
    expect(sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: [personal, caregiver] } }, { previous: before }).familyParents).toEqual({});
    expect(sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: [personal, { ...family, generation: 3 }] } }, { previous: before }).familyParents).toEqual({});
    expect(withoutFamily(before, "f", () => "id").familyParents).toEqual({ "gone:1": [] });
    expect(fencedState(before, { generation: 1, spaces: [personal, { ...family, generation: 9 }] }).familyParents).toEqual({ "gone:1": [] });
    expect(fencedState(before, { generation: 5, spaces: [personal] }).familyParents).toEqual({});
    expect(backupState(before)).not.toHaveProperty("familyParents");
  });
});

it("takes for_member off a caregiver's copy of any event, as the API hides it from her, not only a medical visit's (D3b review)", () => {
  const caregiver = { ...family, role: "caregiver" } as const;
  const party = { ...record("party", "f", 2), kind: "event" as const, data: { category: "celebration" as const, location: "Home", for_member: "kami" } };
  const before = { ...phone([personal, family]), records: [own, party], drafts: { party: { ...party, files: [] } }, outbox: [mutation("party", party)] };
  const result = sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: [personal, caregiver] } }, { previous: before });
  expect(result.records.find((row) => row.id === "party")!.data).toEqual({ category: "celebration", location: "Home" });
  expect(result.drafts.party.data).toEqual({ category: "celebration", location: "Home" });
  expect((result.outbox.find((m) => m.id === "party") as Extract<Mutation, { type: "save" }>).record.data).toEqual({ category: "celebration", location: "Home" });
});

describe("call sheet symptoms local drafts (#1113)", () => {
  const caregiver = { ...family, role: "caregiver" } as const;
  const withDrafts = (spaces: Bootstrap["spaces"] = [personal, family]): DeviceState => ({
    ...phone(spaces),
    callSheetSymptoms: {
      "parent-a:mine": { text: "Personal symptoms", owner: "parent-a", child_id: "mine", space_id: "p", generation: 1 },
      "parent-a:family-child": { text: "Family symptoms", owner: "parent-a", child_id: "family-child", space_id: "f", generation: 2 },
      _default: "Unscoped legacy draft" as never,
    },
  });

  it("keeps a scoped draft through unknown access and reset pages until loss is confirmed", () => {
    const before = withDrafts();
    const bootstrap = { ...before.bootstrap!, children: [ownChild] };
    const key = "parent-a:family-child";
    const unknown = sanitizeFamilyAccess({ ...before, bootstrap: { ...bootstrap, spaces: undefined } });
    expect(unknown.callSheetSymptoms?.[key]).toEqual(before.callSheetSymptoms![key]);
    const page = { ...before, bootstrap, changes: { cursor: {}, access: {}, resync: ["f"], more: true } };
    const reset = sanitizeFamilyAccess(page, { previous: before });
    expect(reset.callSheetSymptoms?.[key]).toEqual(before.callSheetSymptoms![key]);
    expect(sanitizeFamilyAccess({ ...reset, changes: undefined }).callSheetSymptoms?.[key]).toBeUndefined();
    expect(sanitizeFamilyAccess({ ...page, bootstrap: { ...bootstrap, spaces: [personal, caregiver] } }).callSheetSymptoms?.[key]).toBeUndefined();
  });

  it("clears both local check units and symptom drafts for a departed family", () => {
    const before = { ...withDrafts(), checkDisplayUnits: { check: { unit: "kg" as const, space_id: "f", generation: 2 } } };
    const after = withoutFamily(before, "f", () => "id");
    expect(after.checkDisplayUnits).toBeUndefined();
    expect(Object.keys(after.callSheetSymptoms ?? {})).toEqual(["parent-a:mine"]);
  });

  it("excludes callSheetSymptoms from backupState", () => {
    expect(backupState(withDrafts())).not.toHaveProperty("callSheetSymptoms");
  });

  it("retains authorized unborn-child drafts and purges unscoped entries, demotion, removal, child lost or born, and generation resets", () => {
    const before = withDrafts();
    // Authorized parent keeps both scoped drafts and drops malformed unscoped fallback
    const clean = sanitizeFamilyAccess(before, { previous: before });
    expect(Object.keys(clean.callSheetSymptoms ?? {}).sort()).toEqual(["parent-a:family-child", "parent-a:mine"]);

    // Demotion to caregiver purges family symptoms draft
    const demoted = sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: [personal, caregiver] } }, { previous: before });
    expect(Object.keys(demoted.callSheetSymptoms ?? {})).toEqual(["parent-a:mine"]);

    // Removal from family purges family symptoms draft
    const removed = sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, spaces: [personal] } }, { previous: before });
    expect(Object.keys(removed.callSheetSymptoms ?? {})).toEqual(["parent-a:mine"]);

    // Child lost purges that child's draft
    const childLost = sanitizeFamilyAccess({ ...before, bootstrap: { ...before.bootstrap!, children: [ownChild] } }, { previous: before });
    expect(Object.keys(childLost.callSheetSymptoms ?? {})).toEqual(["parent-a:mine"]);

    // Child born purges that child's draft
    const childBorn = sanitizeFamilyAccess({
      ...before,
      bootstrap: { ...before.bootstrap!, children: [ownChild, { ...familyChild, birth_date: "2026-12-13" }] },
    }, { previous: before });
    expect(Object.keys(childBorn.callSheetSymptoms ?? {})).toEqual(["parent-a:mine"]);

    // Family generation reset purges family draft
    const famGenReset = sanitizeFamilyAccess({
      ...before,
      bootstrap: { ...before.bootstrap!, spaces: [personal, { ...family, generation: 3 }] },
    }, { previous: before });
    expect(Object.keys(famGenReset.callSheetSymptoms ?? {})).toEqual(["parent-a:mine"]);

    // Personal generation reset purges personal draft
    const persGenReset = sanitizeFamilyAccess({
      ...before,
      bootstrap: { ...before.bootstrap!, generation: 2, spaces: [{ ...personal, generation: 2 }, family] },
    }, { previous: before });
    expect(Object.keys(persGenReset.callSheetSymptoms ?? {})).toEqual(["parent-a:family-child"]);

    // Leave family (`withoutFamily`) and `fencedState` purge affected drafts
    expect(Object.keys(withoutFamily(before, "f", () => "id").callSheetSymptoms ?? {})).toEqual(["parent-a:mine"]);
    expect(Object.keys(fencedState(before, { generation: 1, spaces: [personal, { ...family, generation: 9 }] }).callSheetSymptoms ?? {})).toEqual(["parent-a:mine"]);
    expect(Object.keys(fencedState(before, { generation: 5, spaces: [personal, family] }).callSheetSymptoms ?? {})).toEqual(["parent-a:family-child"]);
  });
});

it("keeps local units for pending checks and drops them on deletion or loss of access", () => {
  const base = phone([personal, family]);
  const check = { ...theirs, data: { birth_step: "check" as const } };
  const state = { ...base, records: [], outbox: [mutation("queued", check)],
    checkDisplayUnits: { [check.id]: { unit: "kg" as const, space_id: "f", generation: 2 } } };
  expect(sanitizeFamilyAccess(state).checkDisplayUnits).toEqual(state.checkDisplayUnits);
  const saved = { ...state, records: [check], outbox: [] };
  expect(sanitizeFamilyAccess(saved).checkDisplayUnits).toEqual(state.checkDisplayUnits);
  expect(sanitizeFamilyAccess({ ...saved, records: [] }).checkDisplayUnits).toBeUndefined();
  expect(sanitizeFamilyAccess({ ...saved, bootstrap: { ...base.bootstrap!, spaces: [personal] } }).checkDisplayUnits).toBeUndefined();
  expect(sanitizeFamilyAccess({ ...saved, outbox: [{ id: "remove", type: "delete", generation: 2,
    space_id: "f", record: check }] }).checkDisplayUnits).toBeUndefined();
});

describe("check display units during reconciliation", () => {
  const check = { ...theirs, data: { birth_step: "check" as const } };
  const units = { [check.id]: { unit: "lb" as const, space_id: "f", generation: 2 } };
  const state: DeviceState = { ...phone([personal, family]), records: [check], outbox: [], checkDisplayUnits: units };

  it("keeps the unit through Undo and a conflicting deletion", () => {
    for (const fields of [{ hold_until: "2030-01-01T00:00:00Z" }, { conflict: true, changed_elsewhere: true }]) {
      const held = sanitizeFamilyAccess({ ...state, outbox: [{ type: "delete", record: check, generation: 2,
        space_id: "f", id: "delete", ...fields }] });
      expect(sanitizeFamilyAccess({ ...held, outbox: [] }).checkDisplayUnits).toEqual(units);
    }
  });

  it("keeps units while pages arrive unless the family is lost", () => {
    for (const flags of [{ more: true }, { resync: ["f"] }]) {
      const mid = sanitizeFamilyAccess({ ...state, records: [], changes: { cursor: {}, access: {}, ...flags } });
      expect(mid.checkDisplayUnits).toEqual(units);
      expect(sanitizeFamilyAccess({ ...mid, changes: undefined }).checkDisplayUnits).toBeUndefined();
      expect(sanitizeFamilyAccess({ ...mid, bootstrap: { ...state.bootstrap!, spaces: [personal] } }).checkDisplayUnits).toBeUndefined();
      expect(withoutFamily(mid, "f", () => "test").checkDisplayUnits).toBeUndefined();
    }
  });

  it("does not resurrect a gone check from later saves", () => {
    const first = mutation("first", check);
    if (first.type !== "save") throw Error("Expected save");
    expect(sanitizeFamilyAccess({ ...state, outbox: [{ ...first, gone: true }, mutation("next", check)] }).checkDisplayUnits).toBeUndefined();
  });

  it("drops missing checks without spaces and fences regenerated spaces", () => {
    const offline = { ...state, bootstrap: { ...state.bootstrap!, spaces: undefined } };
    expect(sanitizeFamilyAccess({ ...offline, records: [] }).checkDisplayUnits).toBeUndefined();
    expect(fencedState(offline, 3).checkDisplayUnits).toBeUndefined();
    expect(fencedState(state, { generation: 1, spaces: [personal, { ...family, generation: 3 }] }).checkDisplayUnits).toBeUndefined();
    expect(fencedState(state, { generation: 3, spaces: [personal, family] }).checkDisplayUnits).toEqual(units);
  });
});

describe("labor_association cache sanitization and device text backup (#1114)", () => {
  const authorId = "app-user-synth-parent-a";
  const otherParentId = "app-user-synth-parent-b";
  const familyAssociation: LaborAssociation = {
    child_id: "family-child",
    child_space_id: "f",
    child_generation: 2,
    access_version: 1,
    visit_id: "synth-arrival-1",
    phase: "pre_delivery",
    time_precision: "exact",
    revision: 1,
  };
  const personalAssociation: LaborAssociation = {
    child_id: "mine",
    child_space_id: "p",
    child_generation: 1,
    access_version: 1,
    visit_id: null,
    phase: "pre_delivery",
    time_precision: "approximate",
    revision: 1,
  };
  const privateCheck = (overrides: Partial<BabyRecord> = {}): BabyRecord => ({
    ...optimisticRecord({
      id: "synth-private-check-1",
      kind: "journal",
      title: "Synthetic check",
      body: "Private check notes",
      child_id: null,
      occurred_at: "2026-11-04T02:00:00Z",
      data: { birth_step: "check", just_me: true },
    }),
    space_id: "p",
    generation: 1,
    created_by: authorId,
    labor_association: familyAssociation,
    ...overrides,
  });
  const sharedArrival: BabyRecord = {
    ...optimisticRecord({
      id: "synth-arrival-1",
      kind: "journal",
      title: "Checked in",
      body: "",
      child_id: "family-child",
      occurred_at: "2026-11-04T01:00:00Z",
      data: { birth_step: "checked_in" },
    }),
    space_id: "f",
    generation: 2,
    created_by: authorId,
  };
  const stateWithCheck = (spaces: Bootstrap["spaces"] = [personal, family], checkRow = privateCheck()): DeviceState => {
    const base = phone(spaces);
    return {
      ...base,
      records: [own, theirs, sharedArrival, checkRow],
      imports: [
        ...base.imports,
        { id: "synth-imp-baseline", status: "queued", space_id: "p", generation: 1, baseline: checkRow },
      ],
      outbox: [
        ...base.outbox,
        { id: "synth-del", type: "delete", space_id: "p", generation: 1, record: checkRow },
        { id: "synth-imp-mut", type: "import", space_id: "p", generation: 1, files: [], baseline: checkRow },
      ],
      heldDrafts: [
        ...(base.heldDrafts ?? []),
        {
          id: "synth-held",
          draft: ownDraft,
          followups: [{ id: "synth-held-del", type: "delete", space_id: "p", generation: 1, record: checkRow }],
        },
      ],
    };
  };

  it("preserves authorized labor_association for the matching stable app user and active parent grant", () => {
    const personalCheck = privateCheck({
      id: "synth-personal-check-1",
      labor_association: personalAssociation,
    });
    const input = {
      ...stateWithCheck([personal, family]),
      records: [own, theirs, sharedArrival, privateCheck(), personalCheck],
    };
    const result = sanitizeFamilyAccess(input, { currentUserId: authorId });

    const keptFamilyCheck = result.records.find((r) => r.id === "synth-private-check-1");
    expect(keptFamilyCheck?.labor_association).toEqual(familyAssociation);
    expect(keptFamilyCheck?.child_id).toBeNull();

    const keptPersonalCheck = result.records.find((r) => r.id === "synth-personal-check-1");
    expect(keptPersonalCheck?.labor_association).toEqual(personalAssociation);

    const keptDelete = result.outbox.find((m) => m.id === "synth-del");
    expect(keptDelete?.type === "delete" ? keptDelete.record.labor_association : undefined).toEqual(familyAssociation);
    const keptImport = result.imports.find((j) => j.id === "synth-imp-baseline");
    expect(keptImport?.baseline?.labor_association).toEqual(familyAssociation);
    const keptHeld = result.heldDrafts?.find((h) => h.id === "synth-held");
    expect(keptHeld?.followups?.[0]?.type === "delete" ? keptHeld.followups[0].record.labor_association : undefined).toEqual(familyAssociation);

    // Ordinary non-labor records and family state stay intact.
    expect(result.records.find((r) => r.id === "own")).toEqual(own);
    expect(result.records.find((r) => r.id === "theirs")).toEqual(theirs);
    expect(result.drafts).toEqual(input.drafts);
  });

  it.each([
    { resync: ["f"] },
    { more: true, moreSpaces: ["f"] },
    { more: true },
  ])("keeps a hidden visit link across partial family sync and vault reopen %j", (paging) => {
    const before = stateWithCheck();
    const options = { currentUserId: authorId };
    const partial = sanitizeFamilyAccess({
      ...before, bootstrap: { ...before.bootstrap!, children: [ownChild] },
      changes: { cursor: {}, access: {}, ...paging },
    }, { ...options, previous: before });
    const reopened = sanitizeFamilyAccess(partial, options);
    const link = (s: DeviceState) => s.records.find((r) => r.id === "synth-private-check-1")?.labor_association;
    const visible = (s: DeviceState) => selectAuthorizedLaborAssociations({
      bootstrap: s.bootstrap, currentUserId: authorId, childId: "family-child", records: s.records,
    }).items;
    expect(link(reopened)).toEqual(familyAssociation);
    expect(reopened.imports.find((job) => job.id === "synth-imp-baseline")?.baseline?.labor_association).toEqual(familyAssociation);
    expect(visible(reopened)).toEqual([]);
    expect(JSON.stringify(backupState(reopened))).not.toContain("labor_association");
    expect(visible(sanitizeFamilyAccess({ ...reopened, bootstrap: before.bootstrap, changes: undefined }, options))).toHaveLength(1);
    expect(link(sanitizeFamilyAccess({ ...reopened, changes: undefined }, options))).toBeUndefined();
    expect(link(sanitizeFamilyAccess({ ...reopened, changes: { cursor: {}, access: {}, more: true, moreSpaces: ["p"] } }, options))).toBeUndefined();
    expect(link(sanitizeFamilyAccess(reopened, { currentUserId: otherParentId }))).toBeUndefined();
    for (const grant of [{ ...family, role: "caregiver" as const }, { ...family, access_version: 2 }, { ...family, generation: 3 }]) {
      expect(link(sanitizeFamilyAccess({ ...reopened, bootstrap: { ...reopened.bootstrap!, spaces: [personal, grant] } }, options))).toBeUndefined();
    }
  });

  it("strips stray top-level labor_association from generic save mutations and drafts", () => {
    const base = stateWithCheck([personal, family]);
    const leakySave: Mutation = {
      id: "synth-leaky-save",
      type: "save",
      space_id: "p",
      generation: 1,
      record: { ...privateCheck() } as unknown as Extract<Mutation, { type: "save" }>["record"],
      files: [],
    };
    const leakyDraft = { ...ownDraft, labor_association: familyAssociation } as unknown as DeviceState["drafts"][string];
    const result = sanitizeFamilyAccess(
      { ...base, outbox: [...base.outbox, leakySave], drafts: { ...base.drafts, leaky: leakyDraft } },
      { currentUserId: authorId },
    );
    const cleanedSave = result.outbox.find((m) => m.id === "synth-leaky-save");
    expect(cleanedSave?.type).toBe("save");
    expect("labor_association" in (cleanedSave as Extract<Mutation, { type: "save" }>).record).toBe(false);
    expect("labor_association" in result.drafts.leaky).toBe(false);
  });

  it.each([
    ["family removed", (s: DeviceState): DeviceState => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: [personal] } }), authorId],
    ["leave via withoutFamily", (s: DeviceState): DeviceState => withoutFamily(s, "f", () => "synth-uuid"), authorId],
    ["family generation changed", (s: DeviceState): DeviceState => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: [personal, { ...family, generation: 3 }] } }), authorId],
    ["family grant access_version changed", (s: DeviceState): DeviceState => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: [personal, { ...family, access_version: 2 }] } }), authorId],
    ["demoted to caregiver", (s: DeviceState): DeviceState => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: [personal, { ...family, role: "caregiver" as const }] } }), authorId],
    ["family child removed", (s: DeviceState): DeviceState => ({ ...s, bootstrap: { ...s.bootstrap!, children: [ownChild] } }), authorId],
    ["inactive account with confirmed empty spaces", (s: DeviceState): DeviceState => ({ ...s, bootstrap: { ...s.bootstrap!, active: false, spaces: [] } }), authorId],
    ["different stable app user id", (s: DeviceState): DeviceState => s, otherParentId],
    ["missing stable app user id (fail closed)", (s: DeviceState): DeviceState => s, undefined],
  ] as const)(
    "strips unauthorized labor_association without deleting personal originals (%s)",
    (_label, transition, viewerId) => {
      const before = stateWithCheck([personal, family]);
      const transitioned = transition(before);
      const result = sanitizeFamilyAccess(transitioned, { previous: before, currentUserId: viewerId });

      // Personal original stays intact without labor_association or family child_id.
      const original = result.records.find((r) => r.id === "synth-private-check-1");
      expect(original).toBeDefined();
      expect("labor_association" in original!).toBe(false);
      expect(original?.child_id).toBeNull();
      expect(original?.title).toBe("Synthetic check");
      expect(original?.body).toBe("Private check notes");
      expect(original?.data).toEqual({ birth_step: "check", just_me: true });
      expect(original?.space_id).toBe("p");
      expect(original?.created_by).toBe(authorId);

      // Embedded record snapshots in outbox, imports, and heldDrafts also lose labor_association.
      const del = result.outbox.find((m) => m.id === "synth-del");
      expect(del?.type === "delete" && "labor_association" in del.record).toBe(false);
      const impMut = result.outbox.find((m) => m.id === "synth-imp-mut");
      expect(impMut?.type === "import" && impMut.baseline && "labor_association" in impMut.baseline).toBe(false);
      const impJob = result.imports.find((j) => j.id === "synth-imp-baseline");
      expect(impJob?.baseline && "labor_association" in impJob.baseline).toBe(false);
      const held = result.heldDrafts?.find((h) => h.id === "synth-held");
      expect(held?.followups?.[0]?.type === "delete" && "labor_association" in held.followups[0].record).toBe(false);

      // Ordinary personal record and draft survive untouched.
      expect(result.records.find((r) => r.id === "own")).toEqual(own);
      expect(result.drafts.own).toEqual(ownDraft);
    },
  );

  it.each([
    ["spaces undefined", (s: DeviceState) => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: undefined } })],
    ["spaces empty with active true", (s: DeviceState) => ({ ...s, bootstrap: { ...s.bootstrap!, active: true, spaces: [] } })],
    ["missing bootstrap", (s: DeviceState) => ({ ...s, bootstrap: undefined })],
  ] as const)(
    "preserves offline state on transient unknown access (%s) while failing closed for exposure and backup",
    (_label, mutate) => {
      const input = mutate(stateWithCheck([personal, family]));
      const sanitized = sanitizeFamilyAccess(input, { currentUserId: authorId });
      expect(sanitized).toBe(input);
      expect(sanitized.records.find((r) => r.id === "synth-private-check-1")?.labor_association).toEqual(familyAssociation);

      // Exposure via the read selector fails closed.
      const selected = selectAuthorizedLaborAssociations({
        bootstrap: sanitized.bootstrap,
        currentUserId: authorId,
        childId: "family-child",
        records: sanitized.records,
      });
      expect(selected.items).toEqual([]);

      // Exposure via device text backup fails closed.
      const backup = backupState(sanitized);
      expect(JSON.stringify(backup)).not.toContain("labor_association");
      const backedUpCheck = backup.records.find((r) => r.id === "synth-private-check-1");
      if (sanitized.bootstrap?.personal_space_id) {
        expect(backedUpCheck).toBeDefined();
        expect("labor_association" in backedUpCheck!).toBe(false);
      } else {
        expect(backedUpCheck).toBeUndefined();
      }
    },
  );

  it("never exports labor_association identifiers in backupState even for an authorized parent reader", () => {
    const authorized = stateWithCheck([personal, family]);
    const backup = backupState(authorized);

    const backedUpCheck = backup.records.find((r) => r.id === "synth-private-check-1");
    expect(backedUpCheck).toBeDefined();
    expect("labor_association" in backedUpCheck!).toBe(false);
    expect(backedUpCheck?.child_id).toBeNull();
    expect(backedUpCheck?.title).toBe("Synthetic check");
    expect(backedUpCheck?.body).toBe("Private check notes");

    const del = backup.outbox.find((m) => m.id === "synth-del");
    expect(del?.type === "delete" && "labor_association" in del.record).toBe(false);
    const impMut = backup.outbox.find((m) => m.id === "synth-imp-mut");
    expect(impMut?.type === "import" && impMut.baseline && "labor_association" in impMut.baseline).toBe(false);
    const impJob = backup.imports.find((j) => j.id === "synth-imp-baseline");
    expect(impJob?.baseline && "labor_association" in impJob.baseline).toBe(false);
    const held = backup.heldDrafts?.find((h) => h.id === "synth-held");
    expect(held?.followups?.[0]?.type === "delete" && "labor_association" in held.followups[0].record).toBe(false);

    // Association field key never appears anywhere in serialized backup.
    expect(JSON.stringify(backup)).not.toContain("labor_association");
    // Ordinary non-labor state is preserved.
    expect(backup.records.find((r) => r.id === "own")).toEqual(own);
    expect(backup.drafts.own).toEqual(ownDraft);
  });
});
