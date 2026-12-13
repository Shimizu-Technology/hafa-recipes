import { describe, expect, it } from "vitest";
import {
  isValidLaborAssociationShape,
  isVisibleLaborArrival,
  resolveAuthorizedLaborChildScope,
  selectAuthorizedLaborAssociations,
  stripRevokedLaborAssociations,
  type LaborAssociation,
  type LaborAssociationBootstrap,
  type PendingLaborProjection,
} from "./labor-association";
import type { BabyRecord } from "./models";

const AUTHOR_A = "user-synth-parent-a";
const PARTNER_B = "user-synth-parent-b";
const PERSONAL_SPACE = "space-synth-personal-a";
const FAMILY_SPACE = "space-synth-family-1";
const FAMILY_CHILD = "child-synth-fam-1";
const OTHER_FAMILY_CHILD = "child-synth-fam-2";
const PERSONAL_CHILD = "child-synth-pers-1";

const fence = {
  author_id: AUTHOR_A, child_id: FAMILY_CHILD, child_space_id: FAMILY_SPACE,
  child_generation: 7, access_version: 2, generation: 3,
};

function makeBootstrap(overrides?: Partial<LaborAssociationBootstrap>): LaborAssociationBootstrap {
  return {
    active: true,
    generation: 3,
    personal_space_id: PERSONAL_SPACE,
    spaces: [
      { id: PERSONAL_SPACE, kind: "personal", role: "parent", generation: 3, access_version: 1 },
      { id: FAMILY_SPACE, kind: "family", role: "parent", generation: 7, access_version: 2, parents: [AUTHOR_A, PARTNER_B] },
    ],
    children: [
      { id: FAMILY_CHILD, name: "Synthetic Baby A", due_date: "2026-12-20", revision: 1, space_id: FAMILY_SPACE, generation: 7 },
      { id: OTHER_FAMILY_CHILD, name: "Synthetic Baby B", due_date: "2026-12-22", revision: 1, space_id: FAMILY_SPACE, generation: 7 },
      { id: PERSONAL_CHILD, name: "Synthetic Personal", due_date: "2026-12-25", revision: 1, space_id: PERSONAL_SPACE, generation: 3 },
    ],
    ...overrides,
  };
}

function makeAssociation(overrides?: Partial<LaborAssociation>): LaborAssociation {
  return {
    access_version: 2, revision: 1,
    child_id: FAMILY_CHILD,
    child_space_id: FAMILY_SPACE,
    child_generation: 7,
    visit_id: "arr-synth-1",
    phase: "pre_delivery",
    time_precision: "exact",
    ...overrides,
  };
}

function makeSharedArrival(overrides?: Partial<BabyRecord>): BabyRecord {
  return {
    id: "arr-synth-1",
    kind: "journal",
    title: "Left for the hospital",
    body: "",
    child_id: FAMILY_CHILD,
    occurred_at: "2026-12-12T22:30:00Z",
    data: { birth_step: "left_home" },
    revision: 1,
    created_at: "2026-12-12T22:30:00Z",
    updated_at: "2026-12-12T22:30:00Z",
    space_id: FAMILY_SPACE,
    generation: 7,
    created_by: AUTHOR_A,
    ...overrides,
  };
}

function makePrivateCheck(overrides?: Partial<BabyRecord>): BabyRecord {
  return {
    id: "chk-synth-1",
    kind: "journal",
    title: "Check",
    body: "Synthetic check note",
    child_id: null,
    occurred_at: "2026-12-12T23:45:00Z",
    data: { birth_step: "check", check: { dilation_cm: 3, effacement_pct: 60 } },
    revision: 1,
    created_at: "2026-12-12T23:45:00Z",
    updated_at: "2026-12-12T23:45:00Z",
    space_id: PERSONAL_SPACE,
    generation: 3,
    created_by: AUTHOR_A,
    labor_association: makeAssociation(),
    ...overrides,
  };
}

describe("labor-association pure read-side selector (#1114)", () => {
  it("keeps an ungrouped check with the API default phase visible to its author", () => {
    const association = makeAssociation({ visit_id: null, phase: "unclassified" });
    const result = selectAuthorizedLaborAssociations({
      bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD,
      records: [makePrivateCheck({ labor_association: association })],
    });
    expect(result.ungrouped.map(item => item.association)).toEqual([association]);
  });

  it("projects an author-only personal check under its validated shared arrival while keeping the personal original intact", () => {
    const bootstrap = makeBootstrap();
    const arrival = makeSharedArrival();
    const check = makePrivateCheck();

    const result = selectAuthorizedLaborAssociations({
      bootstrap,
      currentUserId: AUTHOR_A,
      childId: FAMILY_CHILD,
      records: [arrival, check],
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: "chk-synth-1",
      visitId: "arr-synth-1",
      visitStatus: "anchored",
      pending: false,
      association: {
        child_id: FAMILY_CHILD,
        child_space_id: FAMILY_SPACE,
        child_generation: 7,
        visit_id: "arr-synth-1",
        phase: "pre_delivery",
        time_precision: "exact",
      },
    });
    expect(result.byVisitId["arr-synth-1"]).toHaveLength(1);
    expect(result.ungrouped).toHaveLength(0);
    expect(Object.keys(result.arrivalsById)).toEqual(["arr-synth-1"]);

    // Personal original remains completely untouched (null cross-space child_id, no association in data).
    expect(check.child_id).toBeNull();
    expect(result.items[0].record).toBe(check);
    expect("labor_association" in check.data).toBe(false);
  });

  it("keeps the immutable visit_id anchor stable across later check-in, backdated earlier arrival, midnight, and reordered pages", () => {
    const bootstrap = makeBootstrap();
    const earlierBackdated = makeSharedArrival({
      id: "arr-synth-0",
      occurred_at: "2026-12-12T18:00:00Z",
      data: { birth_step: "left_home" },
    });
    const anchorArrival = makeSharedArrival({
      id: "arr-synth-1",
      occurred_at: "2026-12-12T23:50:00Z",
      data: { birth_step: "left_home" },
    });
    const laterCheckIn = makeSharedArrival({
      id: "arr-synth-2",
      title: "Checked in",
      occurred_at: "2026-12-13T00:20:00Z",
      data: { birth_step: "checked_in" },
    });
    const crossMidnightCheck = makePrivateCheck({
      id: "chk-synth-mid",
      occurred_at: "2026-12-13T00:45:00Z",
      labor_association: makeAssociation({ visit_id: "arr-synth-1" }),
    });

    const result = selectAuthorizedLaborAssociations({
      bootstrap,
      currentUserId: AUTHOR_A,
      childId: FAMILY_CHILD,
      // Reordered page order
      records: [laterCheckIn, crossMidnightCheck, earlierBackdated, anchorArrival],
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0].visitId).toBe("arr-synth-1");
    expect(result.items[0].visitStatus).toBe("anchored");
    expect(result.byVisitId["arr-synth-1"]?.map((one) => one.id)).toEqual(["chk-synth-mid"]);
    expect(result.byVisitId["arr-synth-0"]).toBeUndefined();
    expect(result.byVisitId["arr-synth-2"]).toBeUndefined();
  });

  it("preserves ungrouped private checks without guessing when visit_id is null or when the anchor disappears", () => {
    const bootstrap = makeBootstrap();
    const unrelatedArrival = makeSharedArrival({ id: "arr-synth-other" });
    const explicitlyUngrouped = makePrivateCheck({
      id: "chk-synth-ungrouped",
      occurred_at: "2026-12-12T23:00:00Z",
      labor_association: makeAssociation({ visit_id: null, time_precision: "approximate" }),
    });
    const deletedAnchorCheck = makePrivateCheck({
      id: "chk-synth-missing-anchor",
      occurred_at: "2026-12-12T23:30:00Z",
      labor_association: makeAssociation({ visit_id: "arr-synth-deleted", time_precision: "exact" }),
    });

    const result = selectAuthorizedLaborAssociations({
      bootstrap,
      currentUserId: AUTHOR_A,
      childId: FAMILY_CHILD,
      records: [unrelatedArrival, explicitlyUngrouped, deletedAnchorCheck],
      deletedRecordIds: ["arr-synth-deleted"],
    });

    expect(result.items).toHaveLength(2);
    expect(result.byVisitId["arr-synth-other"]).toBeUndefined();
    expect(result.ungrouped.map((one) => [one.id, one.visitId, one.visitStatus])).toEqual([
      ["chk-synth-ungrouped", null, "ungrouped"],
      ["chk-synth-missing-anchor", null, "anchor_missing"],
    ]);
    // Original association object on the cached record was not mutated.
    expect(deletedAnchorCheck.labor_association?.visit_id).toBe("arr-synth-deleted");
    expect(result.ungrouped[1].association.visit_id).toBeNull();
  });

  it("keeps a queued visit link through partial history and resolves only the selected arrival", () => {
    const arrival = makeSharedArrival({ revision: 0 });
    const check = makePrivateCheck({ revision: 0, labor_association: undefined });
    const pendingCheck = { ...fence, record: check, labor_association: makeAssociation() };
    const input = { bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD };
    for (const records of [[], [{ ...arrival, cache_partial: true }]]) {
      const result = selectAuthorizedLaborAssociations({ ...input, records, pending: [pendingCheck] });
      expect(result.ungrouped[0]).toMatchObject({
        visitStatus: "anchor_unresolved", visitId: null, association: { visit_id: arrival.id },
      });
    }
    const queued = { ...fence, record: arrival, generation: 7, author_id: AUTHOR_A };
    const offline = (generation: number) => selectAuthorizedLaborAssociations({
      ...input, records: [], pending: [{ ...queued, generation }, pendingCheck],
    });
    expect(offline(7).byVisitId[arrival.id][0].id).toBe(check.id);
    expect(offline(6).items[0].visitId).toBeNull();
    const deleted = selectAuthorizedLaborAssociations({
      ...input, records: [arrival], pending: [pendingCheck, { ...queued, deleted: true }],
    });
    expect(deleted.items[0]).toMatchObject({ visitStatus: "anchor_missing", association: { visit_id: null } });
  });

  it("keeps the shared arrival grouped when the other parent logged it and I edit its time", () => {
    const arrival = makeSharedArrival({ created_by: PARTNER_B, revision: 2 });
    const corrected = { ...arrival, occurred_at: "2026-12-12T22:40:00Z" };
    const select = (author_id: string) => selectAuthorizedLaborAssociations({
      bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD,
      records: [arrival, makePrivateCheck()],
      pending: [{ ...fence, record: corrected, author_id, generation: 7 }],
    });
    expect(select(AUTHOR_A).arrivalsById[arrival.id]).toEqual(corrected);
    expect(select(AUTHOR_A).items[0].visitId).toBe(arrival.id);
    expect(select(PARTNER_B).arrivalsById[arrival.id]).toEqual(arrival);
  });

  it("inherits an authorized check link on ordinary edits but honors explicit clears", () => {
    const check = makePrivateCheck({ revision: 2 });
    const arrival = makeSharedArrival();
    const record = { ...check, body: "edited", labor_association: undefined };
    const select = (...pending: PendingLaborProjection[]) => selectAuthorizedLaborAssociations({
      bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD,
      records: [arrival, check], pending,
    });
    expect(select({ ...fence, record }).items[0]).toMatchObject({
      pending: true, visitId: arrival.id, record: { body: "edited" },
    });
    expect(select({ ...fence, record, labor_association: null }).items).toEqual([]);
    expect(select({ ...fence, record: { ...record, labor_association: null } }).items).toEqual([]);
    expect(select({ ...fence, record, labor_association: null }, { ...fence, record }).items).toEqual([]);
    expect(select({ ...fence, record, author_id: PARTNER_B }).items[0].record).toEqual(check);
    expect(select({ ...fence, record, generation: 2 }).items[0].record).toEqual(check);
  });

  it("ignores stale queue projections and tombstones before applying them to saved rows", () => {
    const check = makePrivateCheck();
    const arrival = makeSharedArrival();
    for (const change of [{ author_id: PARTNER_B }, { generation: 2 }, { child_generation: 6 },
      { child_space_id: PERSONAL_SPACE }, { child_id: OTHER_FAMILY_CHILD }]) {
      const stale = { ...fence, ...change };
      const result = selectAuthorizedLaborAssociations({
        bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD, records: [arrival, check],
        pending: [
          { ...stale, record: check, deleted: true },
          { ...stale, generation: change.generation ?? 7, record: arrival, revoked: true },
          { ...stale, record: makePrivateCheck({ id: "stale", revision: 0 }) },
        ],
      });
      expect(result.items.map(item => [item.id, item.visitId])).toEqual([[check.id, arrival.id]]);
    }
  });

  it("keeps my personal delete hidden through a grant refresh or a lost edit reply", () => {
    const check = makePrivateCheck();
    for (const change of [{ access_version: 1 }, { record: { ...check, revision: 0 } }]) {
      const result = selectAuthorizedLaborAssociations({
        bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD, records: [check],
        pending: [{ ...fence, record: check, deleted: true, ...change }],
      });
      expect(result.items).toEqual([]);
      expect(result.pendingRecheck).toBe(true);
    }
  });

  it("signals stale private work without displaying it or dropping a shared arrival", () => {
    const arrival = makeSharedArrival();
    const result = selectAuthorizedLaborAssociations({
      bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD, records: [arrival],
      pending: [
        { ...fence, access_version: 1, record: makePrivateCheck({ revision: 0 }) },
        { ...fence, access_version: 1, generation: 7, record: arrival, deleted: true },
      ],
    });
    expect(result.pendingRecheck).toBe(true);
    expect(result.items).toEqual([]);
    expect(result.arrivalsById[arrival.id]).toEqual(arrival);
  });

  it("strips saved links from an earlier grant without deleting the personal journal", () => {
    const bootstrap = makeBootstrap();
    const check = makePrivateCheck();
    const input = { bootstrap, currentUserId: AUTHOR_A, childId: FAMILY_CHILD, records: [check] };
    bootstrap.spaces!.find(space => space.id === FAMILY_SPACE)!.access_version++;
    expect(selectAuthorizedLaborAssociations(input).items).toEqual([]);
    const [clean] = stripRevokedLaborAssociations([check], bootstrap, AUTHOR_A);
    expect(clean.labor_association).toBeUndefined();
    expect(clean.body).toBe(check.body);
    const fresh = makePrivateCheck({ labor_association: makeAssociation({ access_version: 3, visit_id: null }) });
    for (const records of [[fresh, check], [check, fresh]]) {
      expect(selectAuthorizedLaborAssociations({ ...input, records }).items[0].visitStatus).toBe("ungrouped");
    }
  });

  it("keeps a confirmed unlink despite late pages or an older queued projection", () => {
    const check = makePrivateCheck();
    const cleared = makePrivateCheck({ labor_association: makeAssociation({ revision: 2, visit_id: null }) });
    for (const rows of [[check, cleared], [cleared, check]]) {
      const input = { bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD,
        records: [...rows, makeSharedArrival()] };
      for (const pending of [[], [{ ...fence, record: check }]]) {
        expect(selectAuthorizedLaborAssociations({ ...input, pending }).items[0]).toMatchObject({
          visitStatus: "ungrouped", association: { revision: 2, visit_id: null },
        });
      }
    }
  });

  it("keeps a complete arrival when its pending copy is partial at the same revision", () => {
    const arrival = makeSharedArrival();
    const result = selectAuthorizedLaborAssociations({
      bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD,
      records: [arrival, makePrivateCheck()],
      pending: [{ ...fence, generation: 7, record: { ...arrival, cache_partial: true } }],
    });
    expect(result.items[0].visitId).toBe(arrival.id);
  });

  it("keeps the complete journal body and the newer unlink in either page order", () => {
    const check = makePrivateCheck();
    const partial = makePrivateCheck({ cache_partial: true, body: "", data: { birth_step: "check" },
      labor_association: makeAssociation({ revision: 2, visit_id: null }) });
    for (const records of [[partial, check], [check, partial]]) {
      const result = selectAuthorizedLaborAssociations({
        bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD, records,
      });
      expect(result.items[0].record.body).toBe(check.body);
      expect(result.items[0].record.data).toEqual(check.data);
      expect(result.items[0].association).toEqual(partial.labor_association);
      expect(check.labor_association?.visit_id).toBe("arr-synth-1");
    }
  });

  it("preserves the author's complete text on a renewed grant and on a partial queued check", () => {
    const full = makePrivateCheck({ labor_association: makeAssociation({ access_version: 1 }) });
    const partial = makePrivateCheck({ cache_partial: true, body: "", data: { birth_step: "check" } });
    const input = { bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD };
    const saved = selectAuthorizedLaborAssociations({ ...input, records: [full, partial] });
    const queued = selectAuthorizedLaborAssociations({ ...input, records: [],
      pending: [{ ...fence, record: makePrivateCheck() }, { ...fence, record: partial }] });
    for (const result of [saved, queued]) {
      expect(result.items[0].record.body).toBe(full.body);
      expect(result.items[0].association.access_version).toBe(2);
    }
  });

  it("retains a queued-only complete arrival across a partial copy until deletion", () => {
    const arrival = makeSharedArrival({ revision: 0 });
    const full = { ...fence, generation: 7, record: arrival };
    const partial = { ...full, record: { ...arrival, cache_partial: true } };
    const select = (...pending: PendingLaborProjection[]) => selectAuthorizedLaborAssociations({
      bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD,
      records: [makePrivateCheck()], pending,
    });
    expect(select(full, partial).items[0].visitId).toBe(arrival.id);
    expect(select(partial, full).items[0].visitId).toBe(arrival.id);
    expect(select(full, { ...partial, deleted: true }).items[0].visitStatus).toBe("anchor_missing");
  });

  it("prefers a complete arrival on overlapping pages in either order", () => {
    const arrival = makeSharedArrival();
    const partial = { ...arrival, cache_partial: true };
    for (const page of [[arrival, partial], [partial, arrival]]) {
      const result = selectAuthorizedLaborAssociations({
        bootstrap: makeBootstrap(), currentUserId: AUTHOR_A, childId: FAMILY_CHILD,
        records: [...page, makePrivateCheck()],
      });
      expect(result.items[0].visitId).toBe(arrival.id);
    }
  });

  it("rejects invalid visit anchors (deleted, wrong child, wrong space, stale generation, or non-arrival step) without guessing", () => {
    const bootstrap = makeBootstrap();
    const deletedArrival = makeSharedArrival({ id: "arr-deleted" });
    const wrongChildArrival = makeSharedArrival({ id: "arr-wrong-child", child_id: OTHER_FAMILY_CHILD });
    const personalArrivalForFamilyChild = makeSharedArrival({
      id: "arr-personal-space",
      space_id: PERSONAL_SPACE,
      generation: 3,
    });
    const staleGenArrival = makeSharedArrival({ id: "arr-stale-gen", generation: 6 });
    const sentHomeNotArrival = makeSharedArrival({
      id: "step-sent-home",
      title: "Sent home",
      data: { birth_step: "sent_home", sent_home: {} },
    });
    const checks = [
      "arr-deleted",
      "arr-wrong-child",
      "arr-personal-space",
      "arr-stale-gen",
      "step-sent-home",
    ].map((anchorId, idx) =>
      makePrivateCheck({
        id: `chk-${idx}`,
        occurred_at: `2026-12-12T23:0${idx}:00Z`,
        labor_association: makeAssociation({ visit_id: anchorId }),
      }),
    );

    const result = selectAuthorizedLaborAssociations({
      bootstrap,
      currentUserId: AUTHOR_A,
      childId: FAMILY_CHILD,
      records: [
        deletedArrival,
        wrongChildArrival,
        personalArrivalForFamilyChild,
        staleGenArrival,
        sentHomeNotArrival,
        ...checks,
      ],
      deletedRecordIds: ["arr-deleted"],
    });

    expect(Object.keys(result.arrivalsById)).toEqual([]);
    expect(result.items).toHaveLength(checks.length);
    for (const item of result.items) {
      expect(item.visitId).toBeNull();
      expect(item.visitStatus).toBe("anchor_missing");
    }
  });

  it("hides projections from partners, caregivers, unattributed rows, removed members, and stale space/child generations", () => {
    const arrival = makeSharedArrival();
    const check = makePrivateCheck();

    // Partner cannot see author A's private check projection.
    expect(
      selectAuthorizedLaborAssociations({
        bootstrap: makeBootstrap(),
        currentUserId: PARTNER_B,
        childId: FAMILY_CHILD,
        records: [arrival, check],
      }).items,
    ).toEqual([]);

    // Former/deleted author or missing created_by on synced row is rejected.
    expect(
      selectAuthorizedLaborAssociations({
        bootstrap: makeBootstrap(),
        currentUserId: AUTHOR_A,
        childId: FAMILY_CHILD,
        records: [
          arrival,
          makePrivateCheck({ id: "chk-null-author", created_by: null }),
          makePrivateCheck({ id: "chk-undef-author", created_by: undefined }),
        ],
      }).items,
    ).toEqual([]);

    // Demoted to caregiver in family space -> hidden.
    const caregiverBootstrap = makeBootstrap({
      spaces: [
        { id: PERSONAL_SPACE, kind: "personal", role: "parent", generation: 3, access_version: 1 },
        { id: FAMILY_SPACE, kind: "family", role: "caregiver", generation: 7, access_version: 3 },
      ],
    });
    expect(
      selectAuthorizedLaborAssociations({
        bootstrap: caregiverBootstrap,
        currentUserId: AUTHOR_A,
        childId: FAMILY_CHILD,
        records: [arrival, check],
      }).items,
    ).toEqual([]);

    // Removed from family space -> hidden.
    const removedBootstrap = makeBootstrap({
      spaces: [{ id: PERSONAL_SPACE, kind: "personal", role: "parent", generation: 3, access_version: 1 }],
    });
    expect(
      selectAuthorizedLaborAssociations({
        bootstrap: removedBootstrap,
        currentUserId: AUTHOR_A,
        childId: FAMILY_CHILD,
        records: [arrival, check],
      }).items,
    ).toEqual([]);

    // Family generation rotated (7 -> 8) -> stale projection hidden.
    const rotatedFamilyBootstrap = makeBootstrap({
      spaces: [
        { id: PERSONAL_SPACE, kind: "personal", role: "parent", generation: 3, access_version: 1 },
        { id: FAMILY_SPACE, kind: "family", role: "parent", generation: 8, access_version: 1 },
      ],
      children: [
        { id: FAMILY_CHILD, name: "Synthetic Baby A", due_date: "2026-12-20", revision: 1, space_id: FAMILY_SPACE, generation: 8 },
      ],
    });
    expect(
      selectAuthorizedLaborAssociations({
        bootstrap: rotatedFamilyBootstrap,
        currentUserId: AUTHOR_A,
        childId: FAMILY_CHILD,
        records: [arrival, check],
      }).items,
    ).toEqual([]);

    // Personal generation rotated (3 -> 4) -> stale personal row hidden.
    const rotatedPersonalBootstrap = makeBootstrap({
      generation: 4,
      spaces: [
        { id: PERSONAL_SPACE, kind: "personal", role: "parent", generation: 4, access_version: 1 },
        { id: FAMILY_SPACE, kind: "family", role: "parent", generation: 7, access_version: 2 },
      ],
    });
    expect(
      selectAuthorizedLaborAssociations({
        bootstrap: rotatedPersonalBootstrap,
        currentUserId: AUTHOR_A,
        childId: FAMILY_CHILD,
        records: [arrival, check],
      }).items,
    ).toEqual([]);

    // Inactive account or spaces not live -> hidden.
    expect(
      selectAuthorizedLaborAssociations({
        bootstrap: makeBootstrap({ active: false }),
        currentUserId: AUTHOR_A,
        childId: FAMILY_CHILD,
        records: [arrival, check],
      }).items,
    ).toEqual([]);
    expect(
      selectAuthorizedLaborAssociations({
        bootstrap: makeBootstrap({ spaces: undefined }),
        currentUserId: AUTHOR_A,
        childId: FAMILY_CHILD,
        records: [arrival, check],
      }).items,
    ).toEqual([]);
  });

  it("enforces null cross-space child_id, ignores associations inside generic data, and rejects family-space rows", () => {
    const bootstrap = makeBootstrap();
    const arrival = makeSharedArrival();
    const crossSpaceChildRow = makePrivateCheck({
      id: "chk-cross-child",
      child_id: FAMILY_CHILD,
    });
    const inGenericData = makePrivateCheck({
      id: "chk-in-data",
      labor_association: undefined,
      data: {
        birth_step: "check",
        check: { dilation_cm: 4 },
        labor_association: makeAssociation(),
      },
    });
    const familySpaceRow = makePrivateCheck({
      id: "chk-family-space",
      space_id: FAMILY_SPACE,
      generation: 7,
    });
    const ordinaryJournal = makePrivateCheck({
      id: "journal-ordinary",
      data: {},
    });

    const result = selectAuthorizedLaborAssociations({
      bootstrap,
      currentUserId: AUTHOR_A,
      childId: FAMILY_CHILD,
      records: [arrival, crossSpaceChildRow, inGenericData, familySpaceRow, ordinaryJournal],
    });

    expect(result.items).toEqual([]);
  });

  it("dedupes by record ID across saved and pending rows (lost reply, pending edit, delete, revocation, stale pending)", () => {
    const bootstrap = makeBootstrap();
    const arrival = makeSharedArrival();

    // 1. Lost reply: server saved revision 1, local pending create still has revision 0 with same id.
    const savedAfterLostReply = makePrivateCheck({
      id: "chk-lost-reply",
      revision: 1,
      occurred_at: "2026-12-12T23:10:00Z",
      data: { birth_step: "check", check: { dilation_cm: 2 } },
    });
    const pendingLostReply: PendingLaborProjection = {
      ...fence,      record: makePrivateCheck({
        id: "chk-lost-reply",
        revision: 0,
        created_by: undefined,
        occurred_at: "2026-12-12T23:10:00Z",
        data: { birth_step: "check", check: { dilation_cm: 2 } },
        labor_association: undefined,
      }),
      labor_association: makeAssociation(),
    };

    // 2. Pending local edit supersedes saved row at same revision.
    const savedBeforeEdit = makePrivateCheck({
      id: "chk-edited",
      revision: 1,
      occurred_at: "2026-12-12T23:20:00Z",
      data: { birth_step: "check", check: { dilation_cm: 3 } },
    });
    const pendingEdit: PendingLaborProjection = {
      ...fence,      record: makePrivateCheck({
        id: "chk-edited",
        revision: 1,
        occurred_at: "2026-12-12T23:20:00Z",
        data: { birth_step: "check", check: { dilation_cm: 4 } },
      }),
      labor_association: makeAssociation(),
    };

    // 3. Brand-new offline pending check (revision 0, no created_by yet).
    const pendingNew: PendingLaborProjection = {
      ...fence,      record: makePrivateCheck({
        id: "chk-new-offline",
        revision: 0,
        created_by: undefined,
        occurred_at: "2026-12-12T23:30:00Z",
        data: { birth_step: "check", check: { dilation_cm: 5 } },
        labor_association: undefined,
      }),
      labor_association: makeAssociation({ visit_id: "arr-synth-1" }),
    };

    // 4. Pending delete followed by a trailing retry must never revive the deleted row.
    const savedDeleted = makePrivateCheck({
      id: "chk-deleted",
      revision: 1,
      occurred_at: "2026-12-12T23:35:00Z",
    });
    const pendingDelete: PendingLaborProjection = {
      ...fence,      record: savedDeleted,
      deleted: true,
    };
    const trailingRetryAfterDelete: PendingLaborProjection = {
      ...fence,      record: savedDeleted,
      labor_association: makeAssociation(),
    };

    // 5. Pending projection with stale child generation is hidden.
    const pendingStale: PendingLaborProjection = {
      ...fence,      record: makePrivateCheck({
        id: "chk-stale-pending",
        revision: 0,
        created_by: undefined,
        labor_association: undefined,
      }),
      labor_association: makeAssociation({ child_generation: 6 }),
    };

    // 6. Pending edit cannot hijack another author's saved record.
    const partnerSaved = makePrivateCheck({
      id: "chk-partner-row",
      revision: 1,
      created_by: PARTNER_B,
    });
    const hijackPending: PendingLaborProjection = {
      ...fence,      record: makePrivateCheck({
        id: "chk-partner-row",
        revision: 1,
        created_by: undefined,
      }),
      labor_association: makeAssociation(),
    };

    const result = selectAuthorizedLaborAssociations({
      bootstrap,
      currentUserId: AUTHOR_A,
      childId: FAMILY_CHILD,
      // Include a duplicate saved row at lower revision to confirm records-side dedupe too.
      records: [
        arrival,
        savedAfterLostReply,
        makePrivateCheck({ id: "chk-lost-reply", revision: 0 }),
        savedBeforeEdit,
        savedDeleted,
        partnerSaved,
      ],
      pending: [
        pendingLostReply,
        pendingEdit,
        pendingNew,
        pendingDelete,
        trailingRetryAfterDelete,
        pendingStale,
        hijackPending,
      ],
    });

    expect(result.items.map((one) => ({ id: one.id, pending: one.pending, dilation: one.record.data.check?.dilation_cm }))).toEqual([
      { id: "chk-lost-reply", pending: false, dilation: 2 },
      { id: "chk-edited", pending: true, dilation: 4 },
      { id: "chk-new-offline", pending: true, dilation: 5 },
    ]);
  });

  it("supports personal-space children while rejecting cross-child personal mismatches", () => {
    const bootstrap = makeBootstrap();
    const personalArrival = makeSharedArrival({
      id: "arr-pers-1",
      child_id: PERSONAL_CHILD,
      space_id: PERSONAL_SPACE,
      generation: 3,
      data: { birth_step: "checked_in" },
    });
    const personalCheck = makePrivateCheck({
      id: "chk-pers-1",
      child_id: null,
      labor_association: makeAssociation({
        child_id: PERSONAL_CHILD,
        child_space_id: PERSONAL_SPACE,
        child_generation: 3, access_version: 1,
        visit_id: "arr-pers-1",
      }),
    });
    const self = { ...personalArrival, labor_association: personalCheck.labor_association };
    expect(selectAuthorizedLaborAssociations({
      bootstrap, currentUserId: AUTHOR_A, childId: PERSONAL_CHILD, records: [self],
    }).items[0].visitStatus).toBe("anchor_missing");
    const mismatchedChildPersonalCheck = makePrivateCheck({
      id: "chk-pers-mismatch",
      child_id: OTHER_FAMILY_CHILD,
      labor_association: makeAssociation({
        child_id: PERSONAL_CHILD,
        child_space_id: PERSONAL_SPACE,
        child_generation: 3, access_version: 1,
        visit_id: "arr-pers-1",
      }),
    });

    const result = selectAuthorizedLaborAssociations({
      bootstrap,
      currentUserId: AUTHOR_A,
      childId: PERSONAL_CHILD,
      records: [personalArrival, personalCheck, mismatchedChildPersonalCheck],
    });

    expect(result.items.map((one) => one.id)).toEqual(["chk-pers-1"]);
    expect(result.items[0].visitId).toBe("arr-pers-1");
    expect(result.items[0].visitStatus).toBe("anchored");
  });

  it("validates LaborAssociation shape and visible arrival helper strictly", () => {
    expect(isValidLaborAssociationShape(makeAssociation())).toBe(true);
    expect(isValidLaborAssociationShape(makeAssociation({ visit_id: null, phase: "unclassified", time_precision: "unknown" }))).toBe(true);
    expect(isValidLaborAssociationShape({ ...makeAssociation(), phase: null })).toBe(false);
    expect(isValidLaborAssociationShape(makeAssociation({ child_generation: 0 }))).toBe(false);
    expect(isValidLaborAssociationShape(null)).toBe(false);
    expect(isValidLaborAssociationShape([])).toBe(false);
    expect(isValidLaborAssociationShape({ ...makeAssociation(), child_id: "" })).toBe(false);
    expect(isValidLaborAssociationShape({ ...makeAssociation(), child_generation: -1 })).toBe(false);
    expect(isValidLaborAssociationShape({ ...makeAssociation(), child_generation: 1.5 })).toBe(false);
    expect(isValidLaborAssociationShape({ ...makeAssociation(), visit_id: "" })).toBe(false);
    expect(isValidLaborAssociationShape({ ...makeAssociation(), phase: "invalid_phase" })).toBe(false);
    expect(isValidLaborAssociationShape({ ...makeAssociation(), time_precision: "guessed" })).toBe(false);

    const scope = resolveAuthorizedLaborChildScope(makeBootstrap(), FAMILY_CHILD)!;
    expect(scope).not.toBeNull();
    expect(isVisibleLaborArrival(makeSharedArrival({ data: { birth_step: "admitted" } }), scope)).toBe(true);
    expect(isVisibleLaborArrival(makeSharedArrival({ data: { birth_step: "check" } }), scope)).toBe(false);
  });

  it("stripRevokedLaborAssociations removes unauthorized projections while preserving personal originals intact", () => {
    const validBootstrap = makeBootstrap();
    const check = makePrivateCheck({ id: "chk-keep" });
    const familyRowWithStrayAssoc = makeSharedArrival({
      id: "arr-stray",
      labor_association: makeAssociation(),
    });
    const ordinaryPersonal = makePrivateCheck({
      id: "note-plain",
      data: {},
      labor_association: undefined,
    });

    // Authorized parent keeps valid personal check reference intact, strips stray family association.
    const cleanedAuthorized = stripRevokedLaborAssociations(
      [check, familyRowWithStrayAssoc, ordinaryPersonal],
      validBootstrap,
      AUTHOR_A,
    );
    expect(cleanedAuthorized[0]).toBe(check);
    expect(cleanedAuthorized[0].labor_association).toEqual(makeAssociation());
    expect(cleanedAuthorized[1].labor_association).toBeUndefined();
    expect(cleanedAuthorized[2]).toBe(ordinaryPersonal);

    // After demotion to caregiver, association is stripped while personal original stays intact without family identifiers.
    const demotedBootstrap = makeBootstrap({
      spaces: [
        { id: PERSONAL_SPACE, kind: "personal", role: "parent", generation: 3, access_version: 1 },
        { id: FAMILY_SPACE, kind: "family", role: "caregiver", generation: 7, access_version: 3 },
      ],
    });
    const cleanedDemoted = stripRevokedLaborAssociations([check], demotedBootstrap, AUTHOR_A);
    expect(cleanedDemoted).toHaveLength(1);
    expect(cleanedDemoted[0].id).toBe("chk-keep");
    expect(cleanedDemoted[0].child_id).toBeNull();
    expect(cleanedDemoted[0].data.check?.dilation_cm).toBe(3);
    expect(cleanedDemoted[0].labor_association).toBeUndefined();
    // Input record was never mutated.
    expect(check.labor_association).toEqual(makeAssociation());
  });
});
