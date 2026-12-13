import { describe, expect, it, vi } from "vitest";
import { authorizedCallSheetSteps, callSheetSymptomsScope } from "./call-sheet";
import { birthSteps, groupBirthTimeline } from "./hospital-visit";
import type { LaborAssociation, LaborAssociationBootstrap, PendingLaborProjection } from "./labor-association";
import { laborDisplay, type LaborDisplayInput, type LaborDisplayVisit } from "./labor-display";
vi.mock("expo-crypto", () => ({ randomUUID: () => "arrival" }));
import { stepWrite } from "./birth-day";
import { emptyState, optimisticRecord, type BabyRecord } from "./models";
import { pendingRecords, withDeleteQuestion } from "./outbox";

const AUTHOR_A = "user-synth-parent-a";
const PARTNER_B = "user-synth-parent-b";
const PERSONAL_SPACE = "space-synth-personal-a";
const FAMILY_SPACE = "space-synth-family-1";
const FAMILY_CHILD = "child-synth-fam-1";
const PERSONAL_CHILD = "child-synth-pers-1";

function bootstrap(overrides?: { familyRole?: "parent" | "caregiver"; accessVersion?: number }): LaborAssociationBootstrap {
  return {
    active: true,
    generation: 3,
    personal_space_id: PERSONAL_SPACE,
    spaces: [
      { id: PERSONAL_SPACE, kind: "personal", role: "parent", generation: 3, access_version: 1 },
      {
        id: FAMILY_SPACE, kind: "family", role: overrides?.familyRole ?? "parent", generation: 7,
        access_version: overrides?.accessVersion ?? 2, parents: [AUTHOR_A, PARTNER_B],
      },
    ],
    children: [
      { id: FAMILY_CHILD, name: "Synthetic Baby A", due_date: "2026-12-20", revision: 1, space_id: FAMILY_SPACE, generation: 7 },
      { id: PERSONAL_CHILD, name: "Synthetic Personal", due_date: "2026-12-25", revision: 1, space_id: PERSONAL_SPACE, generation: 3 },
    ],
  };
}

const link = (visit_id: string | null, overrides?: Partial<LaborAssociation>): LaborAssociation => ({
  access_version: 2, revision: 1, child_id: FAMILY_CHILD, child_space_id: FAMILY_SPACE, child_generation: 7,
  visit_id, phase: "pre_delivery", time_precision: "exact", ...overrides,
});

function shared(id: string, step: string, at: string, overrides?: Partial<BabyRecord>): BabyRecord {
  return {
    id, kind: "journal", title: step, body: "", child_id: FAMILY_CHILD, occurred_at: at,
    data: { birth_step: step as never, ...(step === "sent_home" ? { sent_home: {} } : {}) },
    revision: 1, created_at: at, updated_at: at, space_id: FAMILY_SPACE, generation: 7, created_by: PARTNER_B,
    ...overrides,
  };
}

function privateCheck(id: string, at: string, visit: string | null, overrides?: Partial<BabyRecord>): BabyRecord {
  return {
    id, kind: "journal", title: "Check", body: "Synthetic check note", child_id: null, occurred_at: at,
    data: { birth_step: "check", check: { dilation_cm: 3 } },
    revision: 1, created_at: at, updated_at: at, space_id: PERSONAL_SPACE, generation: 3, created_by: AUTHOR_A,
    labor_association: link(visit), ...overrides,
  };
}

// Visit 1: left 20:00, checked in 21:00, sent home 23:00. Visit 2: left 04:00 next day, admitted 05:00.
const left1 = shared("arr-left-1", "left_home", "2026-12-12T20:00:00Z");
const in1 = shared("arr-in-1", "checked_in", "2026-12-12T21:00:00Z", { created_by: AUTHOR_A });
const home1 = shared("step-home-1", "sent_home", "2026-12-12T23:00:00Z");
const left2 = shared("arr-left-2", "left_home", "2026-12-13T04:00:00Z");
const admit2 = shared("arr-admit-2", "admitted", "2026-12-13T05:00:00Z");
const sharedRows = [left1, in1, home1, left2, admit2];

function display(overrides: Partial<LaborDisplayInput> & { records: BabyRecord[] }) {
  return laborDisplay({
    eligible: true, bootstrap: bootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD,
    visibleSteps: rows => birthSteps(rows, overrides.childId ?? FAMILY_CHILD),
    legacySteps: birthSteps(overrides.records, FAMILY_CHILD), ...overrides,
  });
}

const visits = (timeline: ReturnType<typeof laborDisplay>["timeline"]) =>
  timeline.filter((item): item is LaborDisplayVisit => item.kind === "visit");
const checkIds = (visit: LaborDisplayVisit) => visit.privateChecks.map((item) => item.id);

const pending = (record: BabyRecord, overrides?: Partial<PendingLaborProjection>): PendingLaborProjection => ({
  record, author_id: AUTHOR_A, child_id: FAMILY_CHILD, child_space_id: FAMILY_SPACE, child_generation: 7,
  access_version: 2, generation: record.space_id === PERSONAL_SPACE ? 3 : 7, ...overrides,
});

describe("laborDisplay: one read model for Birth day and the call sheet (#1114)", () => {
  it.each([in1.id, null])("puts untimed checks after timed checks for anchor %s", anchor => {
    const rows = [
      privateCheck("early", "2026-12-12T09:00:00Z", anchor),
      privateCheck("unknown", "2026-12-12T10:00:00Z", anchor, { labor_association: link(anchor, { time_precision: "unknown" }) }),
      privateCheck("range", "2026-12-12T10:30:00Z", anchor, { labor_association: link(anchor, { time_precision: "range" }) }),
      privateCheck("late", "2026-12-12T11:00:00Z", anchor),
    ];
    const result = display({ records: [in1, ...rows] });
    const items = anchor ? visits(result.timeline)[0].privateChecks : result.ungrouped;
    expect(items.map(item => item.id)).toEqual(["early", "late", "range", "unknown"]);
  });

  it("leaves legacy visits exactly as groupBirthTimeline gives them when nothing is projected", () => {
    const born = new Date("2026-12-13T09:00:00Z");
    const result = display({ records: sharedRows, born });
    expect(result.timeline.map(({ privateChecks: _p, ...rest }: any) => rest))
      .toEqual(groupBirthTimeline(birthSteps(sharedRows, FAMILY_CHILD), born));
    expect(visits(result.timeline).map((visit) => [visit.number, visit.outcome])).toEqual([[1, "sent_home"], [2, "admitted"]]);
    expect(visits(result.timeline)[0].steps[0]).toBe(left1);
    expect(result.ungrouped).toEqual([]);
  });

  it("shows the author's check under the visit of its arrival and to nobody else", () => {
    const check = privateCheck("chk-1", "2026-12-12T21:30:00Z", "arr-in-1");
    const records = [...sharedRows, check];
    const own = display({ records });
    expect(visits(own.timeline).map(checkIds)).toEqual([["chk-1"], []]);
    expect(visits(own.timeline)[0].steps.map((row) => row.id)).toEqual(["arr-left-1", "arr-in-1", "step-home-1"]);

    for (const viewer of [
      display({ records, currentUserId: PARTNER_B }),
      display({ records, bootstrap: bootstrap({ familyRole: "caregiver" }) }),
      display({ records, currentUserId: null }),
    ]) {
      expect(visits(viewer.timeline).flatMap(checkIds)).toEqual([]);
      expect(viewer.ungrouped).toEqual([]);
    }
  });

  it("hides the check after access changes and restores it only with a freshly authorized link", () => {
    const check = privateCheck("chk-1", "2026-12-12T21:30:00Z", "arr-in-1");
    const revoked = display({ records: [...sharedRows, check], bootstrap: bootstrap({ accessVersion: 3 }) });
    expect(visits(revoked.timeline).flatMap(checkIds)).toEqual([]);
    expect(revoked.ungrouped).toEqual([]);

    const fresh = { ...check, revision: 2, labor_association: link("arr-in-1", { access_version: 3, revision: 2 }) };
    const rejoined = display({ records: [...sharedRows, fresh], bootstrap: bootstrap({ accessVersion: 3 }) });
    expect(visits(rejoined.timeline).map(checkIds)).toEqual([["chk-1"], []]);
  });

  it("places a check by its arrival ID, not its time, through backdating and reordered pages", () => {
    // Saved during visit 1 but backdated to before anyone left, and another timed during visit 2.
    const backdated = privateCheck("chk-early", "2026-12-12T18:00:00Z", "arr-left-1");
    const late = privateCheck("chk-late", "2026-12-13T04:30:00Z", "arr-in-1");
    const records = [admit2, late, home1, backdated, left2, in1, left1];
    const result = display({ records });
    expect(visits(result.timeline).map(checkIds)).toEqual([["chk-early", "chk-late"], []]);
    expect(display({ records: [...records].reverse() })).toEqual(result);
    // An earlier arrival inserted later opens its own legacy visit; the check stays with its own anchor.
    const inserted = shared("arr-left-0", "left_home", "2026-12-12T10:00:00Z");
    const withInsert = display({ records: [inserted, ...records] });
    const anchorVisit = visits(withInsert.timeline).find((visit) => visit.steps.some((row) => row.id === "arr-left-1"))!;
    expect(checkIds(anchorVisit)).toEqual(["chk-early", "chk-late"]);
  });

  it("keeps a check private and ungrouped when its anchor is deleted, unloaded or not shown, and invents no visit", () => {
    const deleted = privateCheck("chk-deleted", "2026-12-12T21:30:00Z", "arr-in-1");
    const unloaded = privateCheck("chk-unloaded", "2026-12-13T04:30:00Z", "arr-not-loaded");
    const plain = privateCheck("chk-plain", "2026-12-13T05:30:00Z", null);
    const hidden = privateCheck("chk-hidden", "2026-12-13T05:40:00Z", "arr-admit-2");
    const records = [...sharedRows, deleted, unloaded, plain, hidden];
    const result = display({
      records, deletedRecordIds: ["arr-in-1"],
      // The screen chose not to show visit 2's admission (say, a filtered step); the check must not move elsewhere.
      legacySteps: birthSteps(records, FAMILY_CHILD).filter((row) => row.id !== "arr-admit-2"),
    });
    expect(visits(result.timeline).flatMap(checkIds)).toEqual([]);
    expect(visits(result.timeline).map((visit) => visit.steps.map((row) => row.id)))
      .toEqual([["arr-left-1", "step-home-1"], ["arr-left-2"]]);
    expect(result.ungrouped.map((item) => [item.id, item.visitStatus])).toEqual([
      ["chk-deleted", "anchor_missing"],
      ["chk-unloaded", "anchor_unresolved"],
      ["chk-plain", "ungrouped"],
      ["chk-hidden", "anchored"],
    ]);
  });

  it("merges pending checks, deletes and new arrivals by record ID", () => {
    const saved = privateCheck("chk-1", "2026-12-12T21:30:00Z", "arr-in-1");
    const goneSoon = privateCheck("chk-2", "2026-12-12T21:40:00Z", "arr-in-1");
    const queuedArrival = shared("arr-in-3", "checked_in", "2026-12-13T08:00:00Z", { created_by: AUTHOR_A });
    const queuedCheck = privateCheck("chk-3", "2026-12-13T08:20:00Z", "arr-in-3");
    const edit = { ...saved, revision: 2, body: "Edited", labor_association: link("arr-in-1", { revision: 2 }) };
    const home2 = shared("step-home-2", "sent_home", "2026-12-13T06:00:00Z");
    const records = [...sharedRows, home2, saved, goneSoon];
    const result = display({
      records,
      pending: [pending(edit), pending(goneSoon, { deleted: true }), pending(queuedArrival), pending(queuedCheck)],
    });
    const [first, second, third] = visits(result.timeline);
    expect(first.privateChecks.map((item) => [item.id, item.pending, item.record.body])).toEqual([["chk-1", true, "Edited"]]);
    expect(checkIds(second)).toEqual([]);
    expect(third.steps.map((row) => row.id)).toEqual(["arr-in-3"]);
    expect(third.privateChecks.map((item) => [item.id, item.pending])).toEqual([["chk-3", true]]);
    expect(result.timeline.flatMap((item) => item.kind === "visit" ? item.privateChecks : []).map((item) => item.id))
      .toEqual(["chk-1", "chk-3"]);
  });

  it("removes a queued arrival deletion from the timeline and leaves its check ungrouped", () => {
    const check = privateCheck("check", in1.occurred_at, in1.id);
    const result = display({ records: [in1, check], pending: [pending(in1, { deleted: true })] });
    expect(result.timeline).toEqual([]);
    expect(result.ungrouped.map(item => [item.id, item.visitStatus])).toEqual([["check", "anchor_missing"]]);
  });

  it("ignores an optimistic arrival time from a former grant on a revision tie", () => {
    const edit = { ...in1, occurred_at: "2026-12-13T04:45:00Z" };
    const check = privateCheck("check", in1.occurred_at, in1.id);
    const result = display({
      records: [...sharedRows, check], pending: [pending(edit, { access_version: 1 })],
      legacySteps: birthSteps([left1, edit, home1, left2, admit2], FAMILY_CHILD),
    });
    expect(visits(result.timeline).map(checkIds)).toEqual([["check"], []]);
    expect(visits(result.timeline)[0].steps).toContainEqual(in1);
  });

  it("excludes a legacy copy when only the pending envelope carries a rejected projection", () => {
    const check = privateCheck("personal", in1.occurred_at, null, { child_id: PERSONAL_CHILD, labor_association: undefined });
    const result = display({
      childId: PERSONAL_CHILD, records: [], legacySteps: [check],
      pending: [pending(check, { child_id: PERSONAL_CHILD, child_space_id: PERSONAL_SPACE, child_generation: 3,
        labor_association: link(null, { child_id: PERSONAL_CHILD, child_space_id: PERSONAL_SPACE, child_generation: 3 }) })],
    });
    expect(result.timeline).toEqual([]);
    expect(result.ungrouped).toEqual([]);
  });

  it.each(["revision", "grant"])("restores a visible arrival omitted by a delete with an outdated %s", (reason) => {
    const corrected = { ...in1, revision: reason === "revision" ? 2 : in1.revision, occurred_at: "2026-12-12T21:30:00Z" };
    const check = privateCheck("check", in1.occurred_at, in1.id);
    const result = display({
      records: [corrected, check], legacySteps: [],
      pending: [pending(in1, { deleted: true, access_version: reason === "grant" ? 1 : 2 })],
    });
    expect(visits(result.timeline).map(checkIds)).toEqual([["check"]]);
    expect(visits(result.timeline)[0].steps).toEqual([corrected]);
    expect(result.ungrouped).toEqual([]);
  });

  it.each(["revision", "grant", "new"])("respects the call sheet after birth even with a queued arrival (%s)", reason => {
    const child = { id: FAMILY_CHILD, birth_date: "2026-12-13", space_id: FAMILY_SPACE };
    const visibleSteps = (rows: readonly BabyRecord[]) => authorizedCallSheetSteps(rows, child, bootstrap(), AUTHOR_A);
    const records = reason === "new" ? [] : [{ ...in1, revision: reason === "revision" ? 2 : 1 }];
    const result = display({
      records: [...records, privateCheck("check", in1.occurred_at, in1.id)],
      eligible: !!callSheetSymptomsScope(bootstrap(), AUTHOR_A, child),
      legacySteps: visibleSteps(records), visibleSteps,
      pending: [pending(in1, { deleted: reason !== "new", access_version: reason === "grant" ? 1 : 2 })],
    });
    expect(result.timeline).toEqual([]);
    expect(result.ungrouped).toEqual([]);
    expect(result.pendingRecheck).toBe(false);
  });

  it.each([false, true])("keeps the corrected solo arrival and its check (delete confirmation shown: %s)", asked => {
    const own = { ...in1, child_id: PERSONAL_CHILD, space_id: PERSONAL_SPACE, generation: 3 };
    const corrected = { ...own, revision: 2, occurred_at: "2026-12-12T21:30:00Z" };
    const scope = { child_id: PERSONAL_CHILD, child_space_id: PERSONAL_SPACE, child_generation: 3, access_version: 1 };
    const check = privateCheck("check", in1.occurred_at, own.id, {
      child_id: PERSONAL_CHILD, labor_association: link(own.id, scope),
    });
    const change = { id: "delete", type: "delete" as const, generation: 3, space_id: PERSONAL_SPACE, record: own };
    const state = { ...emptyState(), records: [corrected, check], outbox: [change] };
    const optimistic = pendingRecords(asked ? withDeleteQuestion(state, change, corrected) : state);
    expect(optimistic.some(row => row.id === own.id)).toBe(asked);
    const result = display({
      childId: PERSONAL_CHILD, records: state.records, legacySteps: birthSteps(optimistic, PERSONAL_CHILD),
      pending: [pending(own, { deleted: true, ...scope })],
    });
    expect(visits(result.timeline)[0]?.steps).toEqual([corrected]);
    expect(visits(result.timeline).map(checkIds)).toEqual([["check"]]);
    expect(result.ungrouped).toEqual([]);
  });

  it.each([PERSONAL_CHILD, FAMILY_CHILD])("keeps Undo in effect after a lost arrival edit reply for %s", childId => {
    const solo = childId === PERSONAL_CHILD;
    const scope = solo ? { child_id: childId, child_space_id: PERSONAL_SPACE, child_generation: 3, access_version: 1 } : {};
    const edit = { ...in1, child_id: childId, ...(solo ? { space_id: PERSONAL_SPACE, generation: 3 } : {}),
      occurred_at: "2026-12-12T21:30:00Z" };
    const saved = { ...edit, revision: 2, occurred_at: "2026-12-12T21:30:00+00:00" };
    const check = privateCheck("check", in1.occurred_at, edit.id, {
      child_id: solo ? childId : null, labor_association: link(edit.id, scope),
    });
    const show = (reply: BabyRecord, save = pending(edit, { ...scope, awaitingSaveReply: true })) => display({
      childId, records: [reply, check], legacySteps: [],
      pending: [save, pending(edit, { ...scope, deleted: true })],
    });
    // Another parent can send identical content before our offline edit
    // even leaves the phone. created_by still names the original author.
    expect(visits(show(saved, pending(edit, scope)).timeline)[0]?.steps).toEqual([saved]);
    expect(show(saved).timeline).toEqual([]);
    expect(show(saved).ungrouped.map(item => item.id)).toEqual(["check"]);
    expect(visits(show({ ...saved, body: "Separate correction" }).timeline)[0].steps[0].body).toBe("Separate correction");
    expect(visits(show(saved, pending(edit, { ...scope, awaitingSaveReply: true, access_version: 9 })).timeline)[0].steps).toEqual([saved]);
  });

  it.each([0, 1])("recognizes a dispatched arrival at base %i after API normalization", revision => {
    const write = stepWrite({ id: FAMILY_CHILD, space_id: FAMILY_SPACE }, "checked_in", new Date(in1.occurred_at), "Checked in");
    const queued = optimisticRecord({ ...write, revision,
      data: revision ? { ...write.data, caregivers: false, event_id: null } : write.data });
    const saved = { ...queued, revision: revision + 1, created_by: revision ? PARTNER_B : AUTHOR_A,
      data: { ...write.data, attachment_ids: [], provenance: "caregiver_observation" as const } };
    const show = (row: BabyRecord) => display({ records: [row], legacySteps: [], pending: [
      pending(queued, { awaitingSaveReply: true }), pending(queued, { deleted: true }),
    ] });
    expect(show(saved).timeline).toEqual([]);
    expect(show({ ...saved, data: { ...saved.data, provenance: "clinician_instruction" } }).timeline).toHaveLength(1);
    if (!revision) expect(show({ ...saved, created_by: PARTNER_B }).timeline).toHaveLength(1);
  });

  it("uses the queued arrival time at the same base revision", () => {
    const edit = { ...in1, occurred_at: "2026-12-12T20:45:00Z" };
    const result = display({ records: [in1], pending: [pending(edit)] });
    expect(visits(result.timeline)[0].steps).toEqual([edit]);
  });

  it("moves a visit with a queued backdated arrival edit and keeps its check with it", () => {
    const check = privateCheck("chk-1", "2026-12-13T05:10:00Z", "arr-left-2");
    const backdated = { ...left2, revision: 2, occurred_at: "2026-12-13T03:00:00Z", created_by: AUTHOR_A };
    const result = display({ records: [...sharedRows, check], pending: [pending(backdated)] });
    const second = visits(result.timeline)[1];
    expect(second.steps[0]).toBe(backdated);
    expect(checkIds(second)).toEqual(["chk-1"]);
  });

  it("never shows a queued check from an older grant, and asks for a recheck", () => {
    const queued = privateCheck("chk-1", "2026-12-12T21:30:00Z", "arr-in-1", { labor_association: link("arr-in-1", { access_version: 1 }) });
    const result = display({ records: sharedRows, pending: [pending(queued, { access_version: 1 })] });
    expect(visits(result.timeline).flatMap(checkIds)).toEqual([]);
    expect(result.ungrouped).toEqual([]);
    expect(result.pendingRecheck).toBe(true);
  });

  it("shows a personal child's projected check once, under its arrival rather than by time", () => {
    const own = (row: BabyRecord): BabyRecord => ({ ...row, child_id: PERSONAL_CHILD, space_id: PERSONAL_SPACE, generation: 3, created_by: AUTHOR_A });
    const personalLink = link("arr-left-1", { child_id: PERSONAL_CHILD, child_space_id: PERSONAL_SPACE, child_generation: 3, access_version: 1 });
    const arrivals = [own(left1), own(home1), own(left2)];
    // Backdated into the gap after visit 1 closed: by time alone it would open a visit of its own.
    const check = privateCheck("chk-1", "2026-12-13T01:00:00Z", "arr-left-1", { child_id: PERSONAL_CHILD, labor_association: personalLink });
    const records = [...arrivals, check];
    const result = laborDisplay({
      eligible: true, visibleSteps: rows => birthSteps(rows, PERSONAL_CHILD),
      bootstrap: bootstrap(), currentUserId: AUTHOR_A, childId: PERSONAL_CHILD, records,
      legacySteps: birthSteps(records, PERSONAL_CHILD),
    });
    expect(visits(result.timeline)).toHaveLength(2);
    expect(visits(result.timeline).flatMap((visit) => visit.steps.map((row) => row.id))).not.toContain("chk-1");
    expect(visits(result.timeline).map(checkIds)).toEqual([["chk-1"], []]);
  });

  it("never falls back to grouping a rejected personal projection as a legacy visit", () => {
    const check = privateCheck("personal", in1.occurred_at, null, {
      child_id: PERSONAL_CHILD,
      labor_association: link(null, { child_id: PERSONAL_CHILD, child_space_id: PERSONAL_SPACE, child_generation: 3, access_version: 1 }),
    });
    const result = laborDisplay({
      eligible: true, visibleSteps: rows => birthSteps(rows, PERSONAL_CHILD),
      bootstrap: bootstrap(), currentUserId: null, childId: PERSONAL_CHILD, records: [check], legacySteps: [check],
    });
    expect(result.timeline).toEqual([]);
    expect(result.ungrouped).toEqual([]);
  });

  it("keeps each original untouched, including a family check's null child", () => {
    const check = privateCheck("chk-1", "2026-12-12T21:30:00Z", "arr-in-1");
    const records = [...sharedRows, check].map((row) => Object.freeze({ ...row, data: Object.freeze({ ...row.data }) }));
    const before = JSON.stringify(records);
    const result = display({ records });
    const [item] = visits(result.timeline)[0].privateChecks;
    expect(item.record).toBe(records.at(-1));
    expect(item.record.child_id).toBeNull();
    expect("labor_association" in item.record.data).toBe(false);
    expect(JSON.stringify(records)).toBe(before);
  });
});
