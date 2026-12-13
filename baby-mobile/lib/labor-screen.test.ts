import { describe, expect, it } from "vitest";
import { groupBirthTimeline, birthSteps } from "./hospital-visit";
import type { LaborAssociation } from "./labor-association";
import { laborSteps, type LaborDisplayVisit } from "./labor-display";
import { laborPending, laborScreenDisplay } from "./labor-screen";
import { emptyState, type BabyRecord, type Bootstrap, type Child, type DeviceState, type Mutation } from "./models";
import { addMutation, pendingRecords, withDeleteQuestion } from "./outbox";

const ME = "user-synth-a", PARTNER = "user-synth-b", PERSONAL = "space-synth-me", FAMILY = "space-synth-fam", CHILD = "child-synth";
const child: Child = { id: CHILD, name: "Synthetic Baby", due_date: "2026-12-20", revision: 1, space_id: FAMILY, generation: 7 };
const bootstrap = (role: "parent" | "caregiver" = "parent", personal = true) => ({
  active: true, generation: 3, personal_space_id: PERSONAL, profile: { timezone: "Pacific/Guam" }, children: [child],
  spaces: [
    ...(personal ? [{ id: PERSONAL, kind: "personal", role: "parent", generation: 3, access_version: 1 }] : []),
    { id: FAMILY, kind: "family", role, generation: 7, access_version: 2, parents: [ME, PARTNER] },
  ],
}) as unknown as Bootstrap;
const link = (visit_id: string | null): LaborAssociation => ({
  access_version: 2, revision: 1, child_id: CHILD, child_space_id: FAMILY, child_generation: 7, visit_id, phase: "pre_delivery", time_precision: "exact",
});
const shared = (id: string, step: string, at: string, extra?: Partial<BabyRecord>): BabyRecord => ({
  id, kind: "journal", title: step, body: "", child_id: CHILD, occurred_at: at, data: { birth_step: step as never },
  revision: 1, created_at: at, updated_at: at, space_id: FAMILY, generation: 7, created_by: PARTNER, ...extra,
});
const check = (id: string, at: string, visit: string | null, extra?: Partial<BabyRecord>): BabyRecord => ({
  id, kind: "journal", title: "Check", body: "", child_id: null, occurred_at: at, data: { birth_step: "check", check: { dilation_cm: 4 } },
  revision: 1, created_at: at, updated_at: at, space_id: PERSONAL, generation: 3, created_by: ME, labor_association: link(visit), ...extra,
});
const arrival = shared("arr-1", "checked_in", "2026-12-12T21:00:00Z");
const home = shared("home-1", "sent_home", "2026-12-12T23:00:00Z");
const arrival2 = shared("arr-2", "admitted", "2026-12-13T05:00:00Z");
const state = (records: BabyRecord[], outbox: Mutation[] = [], role?: "parent" | "caregiver", personal?: boolean): DeviceState =>
  ({ ...emptyState(), bootstrap: bootstrap(role, personal), records, outbox });
const save = (record: BabyRecord, extra?: Partial<Extract<Mutation, { type: "save" }>>): Mutation =>
  ({ id: `save-${record.id}-${extra?.sent ? "sent" : "queued"}`, type: "save", generation: record.space_id === PERSONAL ? 3 : 7, space_id: record.space_id, record, files: [], ...extra });
const show = (s: DeviceState, screen: "birth_day" | "call_sheet" = "birth_day", owner = ME, who: Child = child) =>
  laborScreenDisplay(s, pendingRecords(s), owner, who, screen);
const visits = (timeline: ReturnType<typeof show>["timeline"]) => timeline.filter((item): item is LaborDisplayVisit => item.kind === "visit");

describe("laborPending: the outbox as the labor selector reads it (#1114)", () => {
  it("queues a new arrival under the access version already received from sync", () => {
    const s = addMutation({ ...state([]), changes: { cursor: {}, access: { [FAMILY]: 3 } } }, save({ ...arrival, revision: 0 }));
    expect(laborPending(s, ME, CHILD)[0].access_version).toBe(3);
    expect(visits(show(s).timeline)).toHaveLength(1);
    expect(visits(show(s, "call_sheet").timeline)).toHaveLength(1);
  });

  it("keeps the grant from enqueue when the family version advances", () => {
    const edit = { ...arrival, title: "Queued change" };
    const queued = addMutation(state([arrival]), save(edit));
    const fresh = { ...queued, bootstrap: { ...bootstrap(), spaces: bootstrap().spaces!.map(space =>
      space.id === FAMILY ? { ...space, access_version: 3 } : space) } };
    expect(laborPending(fresh, ME, CHILD)[0].access_version).toBe(2);
    expect(visits(show(fresh).timeline)[0].steps).toEqual([arrival]);
    const removed = addMutation(state([arrival]), { type: "delete", id: "del", generation: 7, record: arrival });
    for (const screen of ["birth_day", "call_sheet"] as const) {
      expect(show({ ...fresh, outbox: removed.outbox }, screen).timeline).toEqual([]);
      const corrected = { ...arrival, revision: 2 };
      expect(visits(show({ ...fresh, records: [corrected], outbox: removed.outbox }, screen).timeline)[0].steps).toEqual([corrected]);
    }
  });

  it("marks only a save the API may already have as awaiting its reply, never a queued one, and clears it on conflict", () => {
    const edit = { ...arrival, occurred_at: "2026-12-12T21:30:00Z" };
    const read = (extra: Partial<Extract<Mutation, { type: "save" }>>) => laborPending(state([arrival], [save(edit, extra)]), ME, CHILD)[0];
    expect(read({})).not.toHaveProperty("awaitingSaveReply");
    expect(read({ attempts: 2 })).not.toHaveProperty("awaitingSaveReply");
    expect(read({ sent: true })).toMatchObject({ awaitingSaveReply: true, author_id: ME, child_space_id: FAMILY, child_generation: 7, access_version: 2, generation: 7 });
    expect(read({ sent: true, conflict: true })).not.toHaveProperty("awaitingSaveReply");
    expect(read({ sent: true, error: "Refused" })).not.toHaveProperty("awaitingSaveReply");
  });

  it("carries deletes, hides a gone edit and what follows it, and skips other babies and families she left", () => {
    const own = check("chk", "2026-12-12T21:30:00Z", arrival.id);
    const other = shared("other", "checked_in", "2026-12-12T21:00:00Z", { child_id: "child-synth-other" });
    const pending = laborPending(state([arrival, own], [
      { id: "d", type: "delete", generation: 3, space_id: PERSONAL, record: own },
      save(arrival, { gone: true }), save({ ...arrival, body: "later" }),
      save(other), save(shared("left", "checked_in", "2026-12-12T21:00:00Z"), { left_space: FAMILY }),
    ]), ME, CHILD);
    expect(pending.map((one) => [one.record.id, !!one.deleted, !!one.revoked])).toEqual([["chk", true, false], [arrival.id, false, true], [arrival.id, false, true]]);
    // Without her identity or a live personal grant, nothing is read as hers.
    expect(laborPending(state([arrival], [save(arrival)]), "", CHILD)).toEqual([]);
    expect(laborPending(state([arrival], [save(arrival)], "parent", false), ME, CHILD)).toEqual([]);
  });
});

describe("laborScreenDisplay: Birth day and the call sheet share one model (#1114)", () => {
  it("shows a corrected solo check while Still delete is undecided", () => {
    const solo = { ...child, space_id: PERSONAL, generation: 3 };
    const original = shared("solo-check", "check", arrival.occurred_at, { space_id: PERSONAL, generation: 3, created_by: ME });
    const corrected = { ...original, revision: 2, title: "Corrected" };
    const del = { type: "delete" as const, id: "del", generation: 3, space_id: PERSONAL, record: original };
    const s = withDeleteQuestion({ ...state([original], [del]), bootstrap: { ...bootstrap(), children: [solo] } }, del, corrected);
    for (const screen of ["birth_day", "call_sheet"] as const) {
      expect(laborSteps(show(s, screen, ME, solo).timeline)).toEqual([corrected]);
    }
  });

  it("puts her check under the visit it names, by record ID, and shows nobody else's", () => {
    const mine = check("chk-mine", "2026-12-13T04:30:00Z", arrival.id);
    const partners = check("chk-partner", "2026-12-12T21:30:00Z", arrival.id, { created_by: PARTNER });
    const s = state([arrival, home, arrival2, mine, partners]);
    for (const screen of ["birth_day", "call_sheet"] as const) {
      const result = show(s, screen);
      // Logged after Visit 2 began, it stays with the arrival it was saved under.
      expect(visits(result.timeline).map((visit) => visit.privateChecks.map((item) => item.id))).toEqual([["chk-mine"], []]);
      expect(laborSteps(result.timeline)).toEqual([arrival, home, arrival2]);
    }
    // The other parent sees their own check and never hers.
    expect(visits(show(s, "birth_day", PARTNER).timeline).flatMap((visit) => visit.privateChecks.map((item) => item.id))).toEqual(["chk-partner"]);
    expect(show(state([arrival, mine], [], "caregiver"), "birth_day").timeline).toEqual([]);
  });

  it("keeps every legacy mode as the screen grouped it, queued edits included", () => {
    const edit = { ...arrival, occurred_at: "2026-12-12T20:30:00Z" };
    for (const s of [state([arrival, home], [save(edit)]), state([arrival, home], [save(edit)], "parent", false)]) {
      const shown = pendingRecords(s);
      expect(laborSteps(show(s).timeline)).toEqual(birthSteps(shown, CHILD));
      expect(show(s).timeline.map(({ privateChecks: _, ...rest }: any) => rest)).toEqual(groupBirthTimeline(birthSteps(shown, CHILD)));
    }
  });

  it("leaves checks with no visit, a removed visit or one not loaded yet out of every visit", () => {
    const removed = check("chk-removed", "2026-12-12T21:10:00Z", arrival.id);
    const result = show(state([home, check("chk-none", "2026-12-12T21:05:00Z", null), removed, check("chk-later", "2026-12-12T21:20:00Z", "arr-unloaded")],
      [{ id: "d", type: "delete", generation: 7, space_id: FAMILY, record: arrival }]));
    expect(result.ungrouped.map((item) => [item.id, item.visitStatus])).toEqual([
      ["chk-none", "ungrouped"], ["chk-removed", "anchor_missing"], ["chk-later", "anchor_unresolved"],
    ]);
  });

  it("drops the call sheet after the birth, as its own filter does, while Birth day keeps the record", () => {
    const born = { ...child, birth_date: "2026-12-13" };
    const s = { ...state([arrival, check("chk", "2026-12-12T21:30:00Z", arrival.id)]), bootstrap: { ...bootstrap(), children: [born] } };
    expect(show(s, "call_sheet", ME, born)).toEqual({ timeline: [], ungrouped: [], pendingRecheck: false });
    expect(visits(show(s, "birth_day", ME, born).timeline)[0].privateChecks.map((item) => item.id)).toEqual(["chk"]);
  });

  it("hides a check whose queued delete is older than the saved copy and asks for a sync instead", () => {
    const saved = check("chk", "2026-12-12T21:30:00Z", arrival.id, { revision: 2 });
    const result = show(state([arrival, saved], [{ id: "d", type: "delete", generation: 3, space_id: PERSONAL, record: { ...saved, revision: 1 } }]));
    expect(result.pendingRecheck).toBe(true);
    expect([...result.ungrouped, ...visits(result.timeline).flatMap((visit) => visit.privateChecks)]).toEqual([]);
  });
});

it.each(["birth_day", "call_sheet"] as const)("keeps a retained personal arrival editable on %s without using it as a shared anchor", screen => {
  const original = { ...arrival, space_id: PERSONAL, generation: 3, created_by: ME };
  const edit = { ...original, occurred_at: "2026-12-12T21:25:00Z" };
  const s = state([original, check("private", "2026-12-12T21:30:00Z", original.id)], [save(edit)]);
  const relaunched = state(s.records.filter(row => row.id !== original.id), [save({ ...edit, created_by: undefined })]);
  expect(laborSteps(show(relaunched, screen).timeline)).toMatchObject([{ id: original.id, occurred_at: edit.occurred_at }]);
  expect(show(relaunched, screen).ungrouped.map(item => item.id)).toEqual(["private"]);
  const display = show(s, screen);
  expect(laborSteps(display.timeline)).toMatchObject([{ id: original.id, occurred_at: edit.occurred_at }]);
  expect(display.ungrouped.map(item => item.id)).toEqual(["private"]);
});

it.each(["birth_day", "call_sheet"] as const)("keeps a local check-in visible on %s after a grant refresh without authorizing a private link", screen => {
  const local = { ...arrival, revision: 0, created_by: undefined };
  const s = state([check("private", "2026-12-12T21:30:00Z", local.id)], [save(local, { arrivalAccessVersion: 1 })]);
  const display = show(s, screen);
  expect(laborSteps(display.timeline).map(row => row.id)).toEqual([local.id]);
  expect(display.ungrouped.map(item => item.id)).toEqual(["private"]);
  expect(show({ ...s, bootstrap: bootstrap("caregiver") }, screen).timeline).toEqual([]);
  expect(show({ ...s, outbox: [save(local, { arrivalAccessVersion: 1, generation: 6 })] }, screen).timeline).toEqual([]);
});

it.each(["birth_day", "call_sheet"] as const)("keeps Undo after the first save reply was lost and access refreshed on %s", screen => {
  const local = { ...arrival, revision: 0, created_by: undefined };
  const synced = { ...arrival, revision: 1, created_by: ME };
  const queue: Mutation[] = [
    save(local, { sent: true, arrivalAccessVersion: 1 }),
    { id: "undo", type: "delete", generation: 7, space_id: FAMILY, record: local, arrivalAccessVersion: 1 },
  ];
  expect(show(state([synced], queue), screen).timeline).toEqual([]);
  const gatewayError = [save(local, { sent: true, arrivalAccessVersion: 1, error: "Bad gateway" }), queue[1]];
  expect(show(state([synced], gatewayError), screen).timeline).toEqual([]);
  const corrected = { ...synced, revision: 2 };
  expect(laborSteps(show(state([corrected], gatewayError), screen).timeline)).toEqual([corrected]);
  expect(laborSteps(show(state([corrected], queue), screen).timeline)).toEqual([corrected]);
  expect(laborSteps(show(state([arrival], queue), screen).timeline)).toEqual([arrival]);
});

it.each(["birth_day", "call_sheet"] as const)("keeps a pending delete after a gateway error on an arrival edit on %s", screen => {
  const edit = { ...arrival, occurred_at: "2026-12-12T21:25:00Z" };
  const saved = { ...edit, revision: 2 };
  const queue: Mutation[] = [
    save(edit, { sent: true, error: "Bad gateway", uncertainArrivalRevision: edit.revision }),
    { id: "delete", type: "delete", generation: 7, space_id: FAMILY, record: edit },
  ];
  expect(show(state([saved], queue), screen).timeline).toEqual([]);
  const replay = [save(edit, { sent: true, conflict: true, error: "Changed", uncertainArrivalRevision: edit.revision }), queue[1]];
  expect(show(state([saved], replay), screen).timeline).toEqual([]);
  const beforeRefresh = replay.map(change => ({ ...change, arrivalAccessVersion: 1 }));
  expect(show(state([saved], beforeRefresh), screen).timeline).toEqual([]);
  const withPhoto = [save(edit, { sent: true, conflict: true, error: "Changed", arrivalAccessVersion: 1,
    uncertainArrivalRevision: edit.revision, uncertainArrivalAttachments: ["uploaded"] }), beforeRefresh[1]];
  const photo = { ...saved, data: { ...saved.data, attachment_ids: ["uploaded"] } };
  expect(show(state([photo], withPhoto), screen).timeline).toEqual([]);
  const different = { ...saved, data: { ...saved.data, attachment_ids: ["different"] } };
  expect(laborSteps(show(state([different], withPhoto), screen).timeline)).toEqual([different]);
  const firstConflict = [save(edit, { sent: true, conflict: true, error: "Changed" }), queue[1]];
  expect(laborSteps(show(state([saved], firstConflict), screen).timeline)).toEqual([saved]);
  const corrected = { ...saved, occurred_at: "2026-12-12T21:45:00Z" };
  expect(laborSteps(show(state([corrected], queue), screen).timeline)).toEqual([corrected]);
  expect(laborSteps(show(state([corrected], beforeRefresh), screen).timeline)).toEqual([corrected]);
});
