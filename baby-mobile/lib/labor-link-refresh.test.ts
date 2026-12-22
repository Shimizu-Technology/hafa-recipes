import { describe, expect, it, vi } from "vitest";
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("expo-file-system", () => ({}));
vi.mock("expo-file-system/legacy", () => ({}));
vi.mock("expo-crypto", () => ({}));
import { persistedCache } from "./device-vault";
import { applyChanges, confirmedBirthRestore, confirmedLaborRemoval, type ChangesAnswer, type ChangesPage } from "./changes";
import { backupState, sanitizeFamilyAccess } from "./family-access";
import { selectAuthorizedLaborAssociations } from "./labor-association";
import {
  applyLaborLinkRefreshReply,
  LABOR_LINK_REFRESH_MAX_BATCH_SIZE,
  LABOR_LINK_REFRESH_MAX_QUEUE,
  nextLaborLinkRefreshBatch,
  reconcileLaborLinkRefresh,
} from "./labor-link-refresh";
import {
  emptyState,
  optimisticRecord,
  type BabyRecord,
  type BabySpace,
  type Bootstrap,
  type Child,
  type DeviceState,
  type LaborAssociation,
  type Mutation,
} from "./models";
import { fencedState, withoutChain, withoutFamily } from "./outbox";

const OWNER = "app-user-synth-parent-a";
const PARTNER = "app-user-synth-parent-b";
const PERSONAL_SPACE = "space-synth-personal-a";
const FAMILY_SPACE = "space-synth-family-1";
const FAMILY_CHILD = "child-synth-family-1";
const PERSONAL_CHILD = "child-synth-personal-1";
const ARRIVAL_ID = "arr-synth-1";

const personalSpace = (overrides: Partial<BabySpace> = {}): BabySpace => ({
  id: PERSONAL_SPACE,
  kind: "personal",
  role: "parent",
  generation: 1,
  access_version: 1,
  ...overrides,
});

const familySpace = (overrides: Partial<BabySpace> = {}): BabySpace => ({
  id: FAMILY_SPACE,
  kind: "family",
  role: "parent",
  generation: 2,
  access_version: 1,
  parents: [OWNER, PARTNER],
  ...overrides,
});

const familyChild = (overrides: Partial<Child> = {}): Child => ({
  id: FAMILY_CHILD,
  name: "Synth Family Baby",
  due_date: "2026-12-20",
  revision: 1,
  space_id: FAMILY_SPACE,
  generation: 2,
  ...overrides,
});

const personalChild = (overrides: Partial<Child> = {}): Child => ({
  id: PERSONAL_CHILD,
  name: "Synth Personal Baby",
  due_date: "2026-12-22",
  revision: 1,
  space_id: PERSONAL_SPACE,
  generation: 1,
  ...overrides,
});

const makeBootstrap = (overrides: Partial<Bootstrap> = {}): Bootstrap => ({
  active: true,
  generation: 1,
  personal_space_id: PERSONAL_SPACE,
  ai_available: false,
  profile: { display_name: "Synth Parent", timezone: "UTC", ai_consent: false },
  spaces: [personalSpace(), familySpace()],
  children: [personalChild(), familyChild()],
  ...overrides,
});

const makeAssociation = (overrides: Partial<LaborAssociation> = {}): LaborAssociation => ({
  child_id: FAMILY_CHILD,
  child_space_id: FAMILY_SPACE,
  child_generation: 2,
  access_version: 1,
  visit_id: ARRIVAL_ID,
  phase: "pre_delivery",
  time_precision: "exact",
  revision: 1,
  ...overrides,
});

const makeArrival = (overrides: Partial<BabyRecord> = {}): BabyRecord => ({
  ...optimisticRecord({
    id: ARRIVAL_ID,
    kind: "journal",
    title: "Checked in",
    body: "",
    child_id: FAMILY_CHILD,
    occurred_at: "2026-12-12T22:00:00Z",
    data: { birth_step: "checked_in" },
  }),
  revision: 1,
  space_id: FAMILY_SPACE,
  generation: 2,
  created_by: OWNER,
  ...overrides,
});

const makePrivateCheck = (id = "chk-synth-1", overrides: Partial<BabyRecord> = {}): BabyRecord => ({
  ...optimisticRecord({
    id,
    kind: "journal",
    title: "Synthetic check",
    body: "Private check notes",
    child_id: null,
    occurred_at: "2026-12-12T23:00:00Z",
    data: { birth_step: "check", just_me: true, check: { dilation_cm: 4, effacement_pct: 70 } },
  }),
  revision: 3,
  space_id: PERSONAL_SPACE,
  generation: 1,
  created_by: OWNER,
  labor_association: makeAssociation(),
  ...overrides,
});

const makeOrdinaryNote = (overrides: Partial<BabyRecord> = {}): BabyRecord => ({
  ...optimisticRecord({
    id: "note-synth-1",
    kind: "journal",
    title: "Ordinary note",
    body: "Unrelated personal journal entry",
    child_id: null,
    occurred_at: "2026-12-12T20:00:00Z",
    data: { just_me: true },
  }),
  revision: 2,
  space_id: PERSONAL_SPACE,
  generation: 1,
  created_by: OWNER,
  ...overrides,
});

const makeState = (overrides: Partial<DeviceState> = {}): DeviceState => ({
  ...emptyState(),
  bootstrap: makeBootstrap(),
  records: [makeArrival(), makePrivateCheck(), makeOrdinaryNote()],
  changes: {
    cursor: { [PERSONAL_SPACE]: 42, [FAMILY_SPACE]: 10 },
    access: { [PERSONAL_SPACE]: 1, [FAMILY_SPACE]: 1 },
  },
  ...overrides,
});

const visibleLinks = (state: DeviceState, userId = OWNER) =>
  selectAuthorizedLaborAssociations({
    bootstrap: state.bootstrap,
    currentUserId: userId,
    childId: FAMILY_CHILD,
    records: state.records,
  }).items;

const simulateRelaunch = (state: DeviceState, userId = OWNER): DeviceState => {
  const restored = JSON.parse(JSON.stringify({ ...state, records: persistedCache("records", state.records) })) as DeviceState;
  return sanitizeFamilyAccess(restored, { currentUserId: userId });
};

describe("durable bounded private visit-link refresh (#1114)", () => {
  it("strips stale links immediately on routine family photo removal (access_version bump), tracks only personal record IDs without resetting personal cursor, and restores only freshly authorized links", () => {
    const before = sanitizeFamilyAccess(makeState(), { currentUserId: OWNER });
    expect(visibleLinks(before)).toHaveLength(1);
    expect(before.laborLinkRefresh).toBeUndefined();

    // Routine photo removal bumps family access_version from 1 -> 2; personal cursor stays at 42.
    const bumpedBootstrap = makeBootstrap({
      spaces: [personalSpace(), familySpace({ access_version: 2 })],
    });
    const invalidated = sanitizeFamilyAccess(
      { ...before, bootstrap: bumpedBootstrap },
      { previous: before, currentUserId: OWNER },
    );

    // 1. Stale link stripped before display; zero exposure while awaiting server.
    const checkAfterStrip = invalidated.records.find((r) => r.id === "chk-synth-1")!;
    expect("labor_association" in checkAfterStrip).toBe(false);
    expect(checkAfterStrip.child_id).toBeNull();
    expect(checkAfterStrip.body).toBe("Private check notes");
    expect(visibleLinks(invalidated)).toEqual([]);

    // 2. Personal cursor is NOT reset; ordinary records stay intact.
    expect(invalidated.changes?.cursor[PERSONAL_SPACE]).toBe(42);
    expect(invalidated.records.find((r) => r.id === "note-synth-1")).toBe(
      before.records.find((r) => r.id === "note-synth-1"),
    );

    // 3. Durable worklist stores ONLY personal record IDs + owner/generation — zero family identifiers.
    expect(invalidated.laborLinkRefresh).toEqual({
      owner: OWNER,
      generation: 1,
      record_ids: ["chk-synth-1"],
    });
    const queueJson = JSON.stringify(invalidated.laborLinkRefresh);
    expect(queueJson).not.toContain(FAMILY_SPACE);
    expect(queueJson).not.toContain(FAMILY_CHILD);
    expect(queueJson).not.toContain(ARRIVAL_ID);

    // 4. Device text backup excludes both laborLinkRefresh and labor_association.
    const backup = backupState(invalidated);
    expect("laborLinkRefresh" in backup).toBe(false);
    expect(JSON.stringify(backup)).not.toContain("laborLinkRefresh");
    expect(JSON.stringify(backup)).not.toContain("labor_association");

    // 5. Next bounded batch requests only the queued personal record ID.
    const batch = nextLaborLinkRefreshBatch(invalidated, OWNER);
    expect(batch).not.toBeNull();
    expect(batch!.recordIds).toEqual(["chk-synth-1"]);
    expect(batch!.familyAccess).toEqual({ [FAMILY_SPACE]: 2 });

    // 6. Server returns refreshed link at access_version 2 -> restored & queue cleared.
    const freshAssoc = makeAssociation({ access_version: 2, revision: 2 });
    const applied = applyLaborLinkRefreshReply(
      invalidated,
      batch!,
      { records: [makePrivateCheck("chk-synth-1", { labor_association: freshAssoc })] },
      OWNER,
    );
    expect(applied.stale).toBe(false);
    expect(applied.appliedIds).toEqual(["chk-synth-1"]);
    expect(applied.remainingIds).toEqual([]);
    expect(applied.state.laborLinkRefresh).toBeUndefined();
    expect(applied.state.changes?.cursor[PERSONAL_SPACE]).toBe(42);
    expect(visibleLinks(applied.state)).toHaveLength(1);
    expect(visibleLinks(applied.state)[0].association).toEqual(freshAssoc);

    // 7. Subsequent commits/sanitization with no grant change are a zero-churn no-op (no loop).
    const resanitized = sanitizeFamilyAccess(applied.state, { previous: applied.state, currentUserId: OWNER });
    expect(resanitized).toEqual(applied.state);
    expect(
      reconcileLaborLinkRefresh(applied.state, {
        previous: applied.state,
        recordsBeforeStrip: applied.state.records,
        currentUserId: OWNER,
      }),
    ).toBe(applied.state);
    expect(nextLaborLinkRefreshBatch(resanitized, OWNER)).toBeNull();
  });

  it("queues an original replaced without a link in the same pull as a family grant bump", () => {
    const before = makeState();
    const row = makePrivateCheck("chk-synth-1", { revision: 4, labor_association: undefined });
    const personal: ChangesPage = {
      id: PERSONAL_SPACE, generation: 1, access_version: 1, cursor: 43, reset: false, has_more: false,
      items: [{ ...row, entity: "record", seq: 43 }],
    };
    const family: ChangesPage = {
      id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 11, reset: false, has_more: false, items: [],
    };
    for (const spaces of [[personal, family], [family, personal]]) {
      const changed = applyChanges(before, {
        spaces, cursor: { [PERSONAL_SPACE]: 43, [FAMILY_SPACE]: 11 }, has_more: false, removed_space_ids: [],
      }, () => "synth-uuid").state;
      const clean = sanitizeFamilyAccess(changed, { previous: before, currentUserId: OWNER });
      expect(clean.laborLinkRefresh?.record_ids).toEqual([row.id]);
      expect(visibleLinks(clean)).toEqual([]);
      expect(clean.changes?.cursor[PERSONAL_SPACE]).toBe(43);
      expect(nextLaborLinkRefreshBatch(clean, OWNER)).toBeNull();
      const fresh = simulateRelaunch({ ...clean, bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 2 })] }) });
      expect(nextLaborLinkRefreshBatch(fresh, OWNER)?.baseRevisions[row.id]).toBe(4);
    }
  });

  it("invalidates immediately when /changes reports a higher family access_version before bootstrap catches up, and waits for bootstrap before issuing a batch", () => {
    const before = sanitizeFamilyAccess(makeState(), { currentUserId: OWNER });
    const familyPage: ChangesPage = {
      id: FAMILY_SPACE,
      generation: 2,
      access_version: 2,
      cursor: 11,
      has_more: false,
      reset: false,
      items: [],
    };
    const answer: ChangesAnswer = {
      spaces: [familyPage],
      cursor: { [FAMILY_SPACE]: 11 },
      has_more: false,
      removed_space_ids: [],
    };
    const changed = applyChanges(before, answer, () => "synth-uuid").state;
    const sanitized = sanitizeFamilyAccess(changed, { previous: before, currentUserId: OWNER });

    // Stale link stripped immediately and personal cursor unchanged.
    expect(visibleLinks(sanitized)).toEqual([]);
    expect(sanitized.changes?.cursor[PERSONAL_SPACE]).toBe(42);
    expect(sanitized.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1"]);

    // Waits for bootstrap.spaces to catch up to access_version 2 before issuing a batch (prevents fetch/strip loop).
    expect(nextLaborLinkRefreshBatch(sanitized, OWNER)).toBeNull();

    // Once bootstrap catches up, batch is issued and applied cleanly.
    const caughtUp = sanitizeFamilyAccess(
      { ...sanitized, bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 2 })] }) },
      { previous: sanitized, currentUserId: OWNER },
    );
    const batch = nextLaborLinkRefreshBatch(caughtUp, OWNER);
    expect(batch?.recordIds).toEqual(["chk-synth-1"]);
  });

  it("survives relaunch during family paging/resync without exposing stale links, defers while child is absent, and restores once paging finishes", () => {
    const before = sanitizeFamilyAccess(makeState(), { currentUserId: OWNER });

    // Family resets with access_version 2 and more pages to come (family child temporarily absent).
    const pagingState = sanitizeFamilyAccess(
      {
        ...before,
        bootstrap: makeBootstrap({
          spaces: [personalSpace(), familySpace({ access_version: 2 })],
          children: [personalChild()],
        }),
        changes: {
          cursor: { [PERSONAL_SPACE]: 42, [FAMILY_SPACE]: 0 },
          access: { [PERSONAL_SPACE]: 1, [FAMILY_SPACE]: 2 },
          resync: [FAMILY_SPACE],
          more: true,
          moreSpaces: [FAMILY_SPACE],
        },
      },
      { previous: before, currentUserId: OWNER },
    );

    expect(visibleLinks(pagingState)).toEqual([]);
    expect(pagingState.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1"]);

    // Simulate app relaunch mid-paging (no `previous` state available on cold reopen).
    const reopened = simulateRelaunch(pagingState);
    expect(visibleLinks(reopened)).toEqual([]);
    expect(reopened.laborLinkRefresh).toEqual({
      owner: OWNER,
      generation: 1,
      record_ids: ["chk-synth-1"],
    });

    // If a refresh reply arrives while family child is still absent mid-resync, defer without attaching or dropping ID.
    const midBatch = nextLaborLinkRefreshBatch(reopened, OWNER);
    expect(midBatch?.recordIds).toEqual(["chk-synth-1"]);
    const deferred = applyLaborLinkRefreshReply(
      reopened,
      midBatch!,
      { records: [makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 2 }) })] },
      OWNER,
    );
    expect(deferred.appliedIds).toEqual([]);
    expect(deferred.remainingIds).toEqual(["chk-synth-1"]);
    expect(visibleLinks(deferred.state)).toEqual([]);

    // Paging completes: family child and arrival are back.
    const pagingDone = sanitizeFamilyAccess(
      {
        ...deferred.state,
        bootstrap: makeBootstrap({
          spaces: [personalSpace(), familySpace({ access_version: 2 })],
          children: [personalChild(), familyChild()],
        }),
        changes: {
          cursor: { [PERSONAL_SPACE]: 42, [FAMILY_SPACE]: 12 },
          access: { [PERSONAL_SPACE]: 1, [FAMILY_SPACE]: 2 },
        },
      },
      { previous: deferred.state, currentUserId: OWNER },
    );
    expect(pagingDone.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1"]);

    const finalBatch = nextLaborLinkRefreshBatch(pagingDone, OWNER)!;
    const restored = applyLaborLinkRefreshReply(
      pagingDone,
      finalBatch,
      { records: [makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 2 }) })] },
      OWNER,
    );
    expect(restored.appliedIds).toEqual(["chk-synth-1"]);
    expect(restored.state.laborLinkRefresh).toBeUndefined();
    expect(visibleLinks(restored.state)).toHaveLength(1);
  });

  it("never retains or reuses links after revocation (removal, leave, demotion) and re-fetches on rejoin to restore only server-authorized links", () => {
    const checkKeep = makePrivateCheck("chk-synth-keep");
    const checkRevoked = makePrivateCheck("chk-synth-revoked");
    const before = sanitizeFamilyAccess(
      makeState({ records: [makeArrival(), checkKeep, checkRevoked, makeOrdinaryNote()] }),
      { currentUserId: OWNER },
    );
    expect(visibleLinks(before)).toHaveLength(2);

    // 1. Revoke via leaving/removal (`withoutFamily` + `sanitizeFamilyAccess`).
    const left = sanitizeFamilyAccess(withoutFamily(before, FAMILY_SPACE, () => "synth-uuid"), {
      previous: before,
      currentUserId: OWNER,
    });
    expect(left.laborLinkRefresh).toBeUndefined();
    expect(visibleLinks(left)).toEqual([]);
    for (const id of ["chk-synth-keep", "chk-synth-revoked"]) {
      const row = left.records.find((r) => r.id === id)!;
      expect(row).toBeDefined();
      expect("labor_association" in row).toBe(false);
      expect(row.child_id).toBeNull();
    }
    expect(JSON.stringify(left.records)).not.toContain(FAMILY_SPACE);
    expect(JSON.stringify(left.records)).not.toContain(ARRIVAL_ID);

    // Survive offline relaunch while revoked — still no links and no refresh queue.
    const reopenedRevoked = simulateRelaunch(left);
    expect(reopenedRevoked.laborLinkRefresh).toBeUndefined();

    // 2. Rejoin the family (same family at access_version 3, personal cursor still 42).
    const rejoined = sanitizeFamilyAccess(
      {
        ...reopenedRevoked,
        bootstrap: makeBootstrap({
          spaces: [personalSpace(), familySpace({ access_version: 3 })],
          children: [personalChild(), familyChild()],
        }),
        records: [makeArrival(), ...reopenedRevoked.records],
      },
      { previous: reopenedRevoked, currentUserId: OWNER },
    );

    // Still zero exposure while awaiting server!
    expect(visibleLinks(rejoined)).toEqual([]);
    expect(rejoined.changes?.cursor[PERSONAL_SPACE]).toBe(42);
    expect(rejoined.laborLinkRefresh?.record_ids).toEqual(["chk-synth-keep", "chk-synth-revoked"]);

    // 3. Server authorizes only `chk-synth-keep` and returns null for `chk-synth-revoked`.
    const batch = nextLaborLinkRefreshBatch(rejoined, OWNER)!;
    const reply = applyLaborLinkRefreshReply(
      rejoined,
      batch,
      {
        records: [
          makePrivateCheck("chk-synth-keep", { labor_association: makeAssociation({ access_version: 3 }) }),
          makePrivateCheck("chk-synth-revoked", { labor_association: null }),
        ],
      },
      OWNER,
    );
    expect(reply.appliedIds).toEqual(["chk-synth-keep"]);
    expect(reply.clearedIds).toEqual(["chk-synth-revoked"]);
    expect(reply.state.laborLinkRefresh).toBeUndefined();
    expect(visibleLinks(reply.state).map((item) => item.id)).toEqual(["chk-synth-keep"]);
    expect("labor_association" in reply.state.records.find((r) => r.id === "chk-synth-revoked")!).toBe(false);

    // 4. Demotion to caregiver also clears refresh queue and strips links, then promotion back re-queues.
    const demoted = sanitizeFamilyAccess(
      {
        ...reply.state,
        bootstrap: makeBootstrap({
          spaces: [personalSpace(), familySpace({ role: "caregiver", access_version: 4 })],
        }),
      },
      { previous: reply.state, currentUserId: OWNER },
    );
    expect(demoted.laborLinkRefresh).toBeUndefined();
    expect(visibleLinks(demoted)).toEqual([]);

    const promoted = sanitizeFamilyAccess(
      {
        ...demoted,
        bootstrap: makeBootstrap({
          spaces: [personalSpace(), familySpace({ role: "parent", access_version: 5 })],
        }),
      },
      { previous: demoted, currentUserId: OWNER },
    );
    expect(promoted.laborLinkRefresh?.record_ids).toEqual(["chk-synth-keep", "chk-synth-revoked"]);
    expect(visibleLinks(promoted)).toEqual([]);
  });

  it("rediscovers unlinked checks after leaving, an unknown bootstrap and a confirmed rejoin", () => {
    const before = makeState();
    const left = sanitizeFamilyAccess(withoutFamily(before, FAMILY_SPACE, () => "synth-uuid"), {
      previous: before, currentUserId: OWNER,
    });
    const unknown = simulateRelaunch({ ...left, bootstrap: { ...left.bootstrap!, spaces: undefined } });
    expect(unknown.laborLinkRefresh).toBeUndefined();
    expect(nextLaborLinkRefreshBatch(unknown, OWNER)).toBeNull();
    const resume = (role: "parent" | "caregiver") => sanitizeFamilyAccess({
      ...unknown, bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ role, access_version: 3 })] }),
    }, { previous: unknown, currentUserId: OWNER });
    expect(resume("caregiver").laborLinkRefresh).toBeUndefined();
    const rejoined = resume("parent");
    expect(visibleLinks(rejoined)).toEqual([]);
    expect(rejoined.changes?.cursor[PERSONAL_SPACE]).toBe(42);
    expect(nextLaborLinkRefreshBatch(rejoined, OWNER)?.recordIds).toEqual(["chk-synth-1"]);
    const settled = applyLaborLinkRefreshReply(rejoined, nextLaborLinkRefreshBatch(rejoined, OWNER)!,
      { records: [makePrivateCheck("chk-synth-1", { labor_association: null })] }, OWNER);
    expect(simulateRelaunch(settled.state).laborLinkRefresh).toBeUndefined();
  });

  it("handles family generation changes and clears refresh work on personal generation reset", () => {
    const before = sanitizeFamilyAccess(makeState(), { currentUserId: OWNER });
    const famGenChanged = sanitizeFamilyAccess(
      {
        ...before,
        bootstrap: makeBootstrap({
          spaces: [personalSpace(), familySpace({ generation: 3, access_version: 1 })],
          children: [personalChild(), familyChild({ generation: 3 })],
        }),
        records: [makeArrival({ generation: 3 }), makePrivateCheck(), makeOrdinaryNote()],
      },
      { previous: before, currentUserId: OWNER },
    );

    expect(visibleLinks(famGenChanged)).toEqual([]);
    expect(famGenChanged.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1"]);

    // Server confirms no link in the new generation -> settled cleanly without looping.
    const batch = nextLaborLinkRefreshBatch(famGenChanged, OWNER)!;
    const settled = applyLaborLinkRefreshReply(
      famGenChanged,
      batch,
      { records: [makePrivateCheck("chk-synth-1", { labor_association: null })] },
      OWNER,
    );
    expect(settled.clearedIds).toEqual(["chk-synth-1"]);
    expect(settled.state.laborLinkRefresh).toBeUndefined();

    // Personal generation change clears `laborLinkRefresh` in `fencedState`.
    const personalReset = fencedState(famGenChanged, {
      generation: 2,
      spaces: [personalSpace({ generation: 2 }), familySpace({ generation: 3 })],
    });
    expect(personalReset.laborLinkRefresh).toBeUndefined();
  });

  it("keeps a queued private original behind the native 200-record cap", () => {
    const recent = Array.from({ length: 250 }, (_, i) => makeOrdinaryNote({ id: "recent-" + i }));
    const before = makeState({ records: [...recent, makePrivateCheck()] });
    const bumped = sanitizeFamilyAccess(
      { ...before, bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 2 })] }) },
      { previous: before, currentUserId: OWNER },
    );
    const reopened = simulateRelaunch(bumped);
    expect(reopened.records).toHaveLength(201);
    expect(nextLaborLinkRefreshBatch(reopened, OWNER)?.recordIds).toEqual(["chk-synth-1"]);
  });

  it("supports bounded batches and preserves failed or unanswered IDs across offline/relaunch", () => {
    const checks = Array.from({ length: 6 }, (_, i) => makePrivateCheck(`chk-synth-${i + 1}`));
    const before = sanitizeFamilyAccess(
      makeState({ records: [makeArrival(), ...checks, makeOrdinaryNote()] }),
      { currentUserId: OWNER },
    );
    const bumped = sanitizeFamilyAccess(
      { ...before, bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 2 })] }) },
      { previous: before, currentUserId: OWNER },
    );
    expect(bumped.laborLinkRefresh?.record_ids).toHaveLength(6);

    // Batch 1 (limit 3): 1 applied, 1 failed transiently, 1 unanswered -> 2 stay queued.
    const batch1 = nextLaborLinkRefreshBatch(bumped, OWNER, { limit: 3 })!;
    expect(batch1.recordIds).toEqual(["chk-synth-1", "chk-synth-2", "chk-synth-3"]);
    const afterBatch1 = applyLaborLinkRefreshReply(
      bumped,
      batch1,
      {
        records: [makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 2 }) })],
        failedIds: ["chk-synth-2"],
      },
      OWNER,
    );
    expect(afterBatch1.appliedIds).toEqual(["chk-synth-1"]);
    expect(afterBatch1.remainingIds).toEqual(["chk-synth-4", "chk-synth-5", "chk-synth-6", "chk-synth-2", "chk-synth-3"]);

    // Relaunch offline/online preserves remaining 5 IDs.
    const reopened = simulateRelaunch(afterBatch1.state);
    expect(reopened.laborLinkRefresh?.record_ids).toEqual([
      "chk-synth-4",
      "chk-synth-5",
      "chk-synth-6",
      "chk-synth-2",
      "chk-synth-3",
    ]);

    // Upper batch limit is strictly clamped.
    const clamped = nextLaborLinkRefreshBatch(reopened, OWNER, { limit: 999 })!;
    expect(clamped.recordIds.length).toBeLessThanOrEqual(LABOR_LINK_REFRESH_MAX_BATCH_SIZE);

    // Queue size is strictly bounded.
    const manyChecks = Array.from({ length: 2 * LABOR_LINK_REFRESH_MAX_QUEUE + 25 }, (_, i) =>
      makePrivateCheck(`chk-bulk-${i}`, { labor_association: undefined }),
    );
    const bounded = reconcileLaborLinkRefresh(
      makeState({
        bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 2 })] }),
        records: [makeArrival(), ...manyChecks],
      }),
      {
        previous: makeState({ bootstrap: makeBootstrap({ spaces: [personalSpace()] }) }),
        currentUserId: OWNER,
      },
    );
    expect(bounded.laborLinkRefresh?.record_ids).toHaveLength(LABOR_LINK_REFRESH_MAX_QUEUE);
    const firstWindow = new Set(bounded.laborLinkRefresh!.record_ids);
    const pruned = simulateRelaunch({ ...bounded, records: bounded.records.filter(row => !firstWindow.has(row.id)) });
    expect(pruned.laborLinkRefresh?.record_ids).toHaveLength(LABOR_LINK_REFRESH_MAX_QUEUE);
    expect(pruned.laborLinkRefresh!.record_ids.some(id => firstWindow.has(id))).toBe(false);
    let current = simulateRelaunch(bounded);
    const visited = new Set<string>();
    for (let i = 0; i < 45; i++) {
      const batch = nextLaborLinkRefreshBatch(current, OWNER);
      if (!batch) break;
      batch.recordIds.forEach(id => visited.add(id));
      current = applyLaborLinkRefreshReply(current, batch, { goneIds: batch.recordIds }, OWNER).state;
    }
    expect(visited.size).toBe(manyChecks.length);
    expect(current.laborLinkRefresh).toBeUndefined();
  });

  it("retains queued originals through personal reset and prunes only after the final page", () => {
    const before = makeState();
    const bumped = sanitizeFamilyAccess(
      { ...before, bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 2 })] }) },
      { previous: before, currentUserId: OWNER },
    );
    const request = nextLaborLinkRefreshBatch(bumped, OWNER)!;
    const page: ChangesPage = {
      id: PERSONAL_SPACE, generation: 1, access_version: 1, cursor: 0, reset: true, has_more: true, items: [],
    };
    const reset = simulateRelaunch(applyChanges(bumped, {
      spaces: [page], cursor: { [PERSONAL_SPACE]: 0 }, has_more: true, removed_space_ids: [],
    }, () => "synth-uuid").state);
    expect(reset.laborLinkRefresh?.record_ids).toEqual(request.recordIds);
    expect(nextLaborLinkRefreshBatch(reset, OWNER)).toBeNull();
    expect(applyLaborLinkRefreshReply(reset, request, { goneIds: request.recordIds }, OWNER).stale).toBe(true);
    expect(simulateRelaunch({ ...reset, changes: bumped.changes }).laborLinkRefresh).toBeUndefined();
    const returned = simulateRelaunch({ ...reset, changes: bumped.changes, records: bumped.records });
    expect(nextLaborLinkRefreshBatch(returned, OWNER)?.recordIds).toEqual(request.recordIds);

    // The bootstrap can stop listing spaces between reset and the next page.
    const unknown = simulateRelaunch({ ...reset, bootstrap: { ...reset.bootstrap!, spaces: undefined } });
    expect(unknown.changes?.resync).toBeUndefined();
    const resumed = simulateRelaunch({ ...unknown, bootstrap: bumped.bootstrap });
    expect(resumed.laborLinkRefresh?.record_ids).toEqual(request.recordIds);
    expect(nextLaborLinkRefreshBatch(resumed, OWNER)).toBeNull();
    const finish = (items: ChangesPage["items"]) => simulateRelaunch(applyChanges(resumed, {
      spaces: [{ ...page, cursor: 43, reset: false, has_more: false, items }],
      cursor: { [PERSONAL_SPACE]: 43 }, has_more: false, removed_space_ids: [],
    }, () => "synth-uuid").state);
    expect(finish([]).laborLinkRefresh).toBeUndefined();
    const filled = finish([{ ...makePrivateCheck(request.recordIds[0], { labor_association: undefined }), entity: "record", seq: 43 }]);
    expect(nextLaborLinkRefreshBatch(filled, OWNER)?.recordIds).toEqual(request.recordIds);
  });

  it("discovers work when the grant changes on the same page that resets personal records", () => {
    const before = makeState();
    const reset = applyChanges(before, {
      spaces: [
        { id: PERSONAL_SPACE, generation: 1, access_version: 1, cursor: 0, reset: true, has_more: true, items: [] },
        { id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 11, reset: false, has_more: false, items: [] },
      ],
      cursor: { [PERSONAL_SPACE]: 0, [FAMILY_SPACE]: 11 }, has_more: true, removed_space_ids: [],
    }, () => "synth-uuid").state;
    const reopened = simulateRelaunch(sanitizeFamilyAccess(reset, { previous: before, currentUserId: OWNER }));
    expect(nextLaborLinkRefreshBatch(reopened, OWNER)).toBeNull();
    const returned = simulateRelaunch({
      ...reopened,
      bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 2 })] }),
      changes: { cursor: { [PERSONAL_SPACE]: 43 }, access: { [FAMILY_SPACE]: 2 } },
      records: [...reopened.records, makePrivateCheck("returned", { labor_association: undefined })],
    });
    expect(nextLaborLinkRefreshBatch(returned, OWNER)?.recordIds).toEqual(["returned"]);
  });

  it("honors the final arrival event when a move out and back shares one sync page", () => {
    const state = makeState();
    const back = { ...makeArrival({ revision: 3 }), entity: "record" as const, seq: 12 };
    const gone = { id: ARRIVAL_ID, removed: true as const, seq: 11 };
    const pull = (items: ChangesPage["items"]) => applyChanges(state, {
      spaces: [{ id: FAMILY_SPACE, generation: 2, access_version: 1, cursor: 13, reset: false, has_more: false, items }],
      cursor: { [FAMILY_SPACE]: 13 }, has_more: false, removed_space_ids: [],
    }, () => "synth-uuid").state;
    expect(pull([gone, back]).removed).toEqual([]);
    expect(pull([gone, back, { ...gone, seq: 13 }]).removed?.at(-1)).toBe(FAMILY_SPACE + ":" + ARRIVAL_ID);
  });

  it("waits for a newer grant or a fresh unlink when an arrival disappears in flight", () => {
    const before = makeState();
    const atVersion = (access_version: number) => makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version })] });
    const bumped = sanitizeFamilyAccess({ ...before, bootstrap: atVersion(2) }, { previous: before, currentUserId: OWNER });
    const request = nextLaborLinkRefreshBatch(bumped, OWNER)!;
    const reply = (access_version: number, visit_id: string | null) => ({
      records: [makePrivateCheck(request.recordIds[0], { labor_association: makeAssociation({ access_version, visit_id }) })],
    });
    const ahead = applyLaborLinkRefreshReply(bumped, request, reply(3, ARRIVAL_ID), OWNER);
    expect(ahead.remainingIds).toEqual(request.recordIds);
    expect(ahead.appliedIds).toEqual([]);
    const fenced = simulateRelaunch(ahead.state);
    expect(fenced.changes).toEqual(bumped.changes);
    expect(nextLaborLinkRefreshBatch(fenced, OWNER)).toBeNull();
    expect(backupState(fenced)).not.toHaveProperty("laborGrantFloor");
    const older = applyLaborLinkRefreshReply(fenced, request, reply(2, ARRIVAL_ID), OWNER);
    expect(older.stale).toBe(true);
    expect(older.remainingIds).toEqual(request.recordIds);
    expect(visibleLinks(older.state)).toEqual([]);
    const caughtUp = simulateRelaunch({ ...ahead.state, bootstrap: atVersion(3) });
    const retry = nextLaborLinkRefreshBatch(caughtUp, OWNER)!;
    expect(applyLaborLinkRefreshReply(caughtUp, retry, reply(3, ARRIVAL_ID), OWNER).appliedIds).toEqual(request.recordIds);

    const deleting: DeviceState = { ...bumped, outbox: [{
      id: "delete-arrival", type: "delete", record: makeArrival(), generation: 2, space_id: FAMILY_SPACE,
    }] };
    expect(applyLaborLinkRefreshReply(deleting, request, reply(2, ARRIVAL_ID), OWNER).appliedIds).toEqual([]);
    const removed = { ...bumped, ...confirmedLaborRemoval(deleting, makeArrival()), records: bumped.records.filter(r => r.id !== ARRIVAL_ID) };
    const late = applyLaborLinkRefreshReply(removed, request, reply(2, ARRIVAL_ID), OWNER);
    expect(late.appliedIds).toEqual([]);
    expect(late.remainingIds).toEqual(request.recordIds);
    const whileDeleted = nextLaborLinkRefreshBatch(late.state, OWNER)!;
    const stalePage = { ...late.state, records: [...late.state.records, makeArrival()] };
    const staleLink = applyLaborLinkRefreshReply(stalePage, whileDeleted, reply(2, ARRIVAL_ID), OWNER);
    expect(staleLink.appliedIds).toEqual([]);
    expect(staleLink.remainingIds).toEqual(request.recordIds);
    const restore = (row: BabyRecord, source = late.state) => applyChanges(source, {
      spaces: [{
        id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 12, reset: false, has_more: false,
        items: [{ ...row, entity: "record", seq: 12 }],
      }],
      cursor: { [FAMILY_SPACE]: 12 }, has_more: false, removed_space_ids: [],
    }, () => "synth-uuid").state;
    // Another device deleted and restored between pulls. This phone sees
    // only the restored revision, with no removal marker in its history.
    const remote = restore(makeArrival({ revision: 3 }), bumped);
    const preRestore = applyLaborLinkRefreshReply(remote, request, reply(2, null), OWNER);
    expect(preRestore.stale).toBe(true);
    expect(preRestore.remainingIds).toEqual(request.recordIds);
    const current = nextLaborLinkRefreshBatch(preRestore.state, OWNER)!;
    expect(applyLaborLinkRefreshReply(preRestore.state, current, reply(2, ARRIVAL_ID), OWNER).appliedIds).toEqual(request.recordIds);
    const newer = { ...bumped, records: [...bumped.records.filter(row => row.id !== ARRIVAL_ID), makeArrival({ revision: 4 })] };
    const skipped = restore(makeArrival({ revision: 3 }), newer);
    expect(skipped.records.find(row => row.id === ARRIVAL_ID)?.revision).toBe(4);
    expect(applyLaborLinkRefreshReply(skipped, request, reply(2, null), OWNER).stale).toBe(true);
    const restored = restore(makeArrival({ revision: 3 }));
    expect(restored.removed).toEqual([]);
    const obsolete = applyLaborLinkRefreshReply(restored, whileDeleted, reply(2, null), OWNER);
    expect(obsolete.stale).toBe(true);
    expect(obsolete.remainingIds).toEqual(request.recordIds);
    const refreshed = applyLaborLinkRefreshReply(restored, nextLaborLinkRefreshBatch(restored, OWNER)!, reply(2, ARRIVAL_ID), OWNER);
    expect(refreshed.appliedIds).toEqual(request.recordIds);
    expect(refreshed.remainingIds).toEqual([]);
    for (const row of [makeArrival({ child_id: "other" }), makeArrival({ generation: 1 }), makeArrival({ cache_partial: true })]) {
      const invalid = restore(row);
      const wrong = applyLaborLinkRefreshReply(invalid, nextLaborLinkRefreshBatch(invalid, OWNER)!, reply(2, ARRIVAL_ID), OWNER);
      expect(wrong.appliedIds).toEqual([]);
      expect(wrong.remainingIds).toEqual(request.recordIds);
    }
    const unlinked = applyLaborLinkRefreshReply(late.state, nextLaborLinkRefreshBatch(late.state, OWNER)!, reply(2, null), OWNER);
    expect(unlinked.appliedIds).toEqual(request.recordIds);
    expect(unlinked.remainingIds).toEqual([]);
    const local = sanitizeFamilyAccess(confirmedBirthRestore(unlinked.state, unlinked.state, makeArrival({ revision: 3 })), {
      previous: unlinked.state, currentUserId: OWNER,
    });
    expect(nextLaborLinkRefreshBatch(local, OWNER)?.recordIds).toEqual(request.recordIds);
    const returned = sanitizeFamilyAccess(restore(makeArrival({ revision: 3 }), unlinked.state), {
      previous: unlinked.state, currentUserId: OWNER,
    });
    expect(returned.laborLinkRefresh?.record_ids).toEqual(request.recordIds);
    const retryAfterRestore = nextLaborLinkRefreshBatch(returned, OWNER)!;
    const relinked = applyLaborLinkRefreshReply(returned, retryAfterRestore, reply(2, ARRIVAL_ID), OWNER);
    expect(relinked.appliedIds).toEqual(request.recordIds);
    expect(relinked.remainingIds).toEqual([]);

    // A family reset can deliver its child after the restored arrival.
    const paging = { ...unlinked.state, bootstrap: { ...unlinked.state.bootstrap!, children: [] },
      changes: { ...unlinked.state.changes!, resync: [FAMILY_SPACE] } };
    const page = applyChanges(paging, {
      spaces: [{
        id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 13, reset: false, has_more: false,
        items: [{ ...makeArrival({ revision: 3 }), entity: "record", seq: 12 },
          { ...familyChild(), entity: "child", seq: 13 }],
      }],
      cursor: { [FAMILY_SPACE]: 13 }, has_more: false, removed_space_ids: [],
    }, () => "synth-uuid");
    const finished = sanitizeFamilyAccess(page.state, { previous: paging, currentUserId: OWNER });
    expect(nextLaborLinkRefreshBatch(finished, OWNER)?.recordIds).toEqual(request.recordIds);
  });

  it("guards refresh replies against late grant changes, wrong author/space, newer revisions, pending deletes, unsolicited rows, and stale replies while preserving private originals", () => {
    const before = sanitizeFamilyAccess(makeState(), { currentUserId: OWNER });
    const bumped = sanitizeFamilyAccess(
      { ...before, bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 2 })] }) },
      { previous: before, currentUserId: OWNER },
    );
    const batch = nextLaborLinkRefreshBatch(bumped, OWNER)!;
    const freshAssoc = makeAssociation({ access_version: 2, revision: 2 });

    // 1. Late grant change while in flight (access_version moved to 3) -> entire batch rejected as stale.
    const movedGrant = {
      ...bumped,
      bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 3 })] }),
    };
    const lateGrant = applyLaborLinkRefreshReply(
      movedGrant,
      batch,
      { records: [makePrivateCheck("chk-synth-1", { labor_association: freshAssoc })] },
      OWNER,
    );
    expect(lateGrant.stale).toBe(true);
    expect(lateGrant.appliedIds).toEqual([]);
    expect(visibleLinks(lateGrant.state)).toEqual([]);

    // 2. Wrong stable owner -> rejected as stale.
    const wrongOwner = applyLaborLinkRefreshReply(
      bumped,
      batch,
      { records: [makePrivateCheck("chk-synth-1", { labor_association: freshAssoc })] },
      PARTNER,
    );
    expect(wrongOwner.stale).toBe(true);
    expect(visibleLinks(wrongOwner.state)).toEqual([]);

    // 3. Wrong author / wrong space / non-null child_id in reply -> rejected, original untouched.
    for (const badRow of [
      makePrivateCheck("chk-synth-1", { created_by: PARTNER, labor_association: freshAssoc }),
      makePrivateCheck("chk-synth-1", { space_id: FAMILY_SPACE, labor_association: freshAssoc }),
      makePrivateCheck("chk-synth-1", { child_id: FAMILY_CHILD, labor_association: freshAssoc }),
      makePrivateCheck("chk-synth-1", { generation: 99, labor_association: freshAssoc }),
      makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 1 }) }),
    ]) {
      const res = applyLaborLinkRefreshReply(bumped, batch, { records: [badRow] }, OWNER);
      expect(res.appliedIds).toEqual([]);
      expect(res.rejectedIds).toEqual(["chk-synth-1"]);
      const row = res.state.records.find((r) => r.id === "chk-synth-1")!;
      expect("labor_association" in row).toBe(false);
      expect(row.body).toBe("Private check notes");
      expect(row.child_id).toBeNull();
    }

    // 4. Newer cached revision arrived while refresh was in flight -> stale reply rejected, newer body preserved.
    const newerCached: DeviceState = {
      ...bumped,
      records: bumped.records.map((r) =>
        r.id === "chk-synth-1" ? { ...r, revision: 5, body: "Newer private check notes" } : r,
      ),
    };
    const staleRev = applyLaborLinkRefreshReply(
      newerCached,
      batch,
      { records: [makePrivateCheck("chk-synth-1", { revision: 3, body: "Stale text", labor_association: freshAssoc })] },
      OWNER,
    );
    expect(staleRev.appliedIds).toEqual([]);
    expect(staleRev.rejectedIds).toEqual(["chk-synth-1"]);
    const keptNewer = staleRev.state.records.find((r) => r.id === "chk-synth-1")!;
    expect(keptNewer.revision).toBe(5);
    expect(keptNewer.body).toBe("Newer private check notes");
    expect("labor_association" in keptNewer).toBe(false);
    // Kept queued because local revision moved ahead concurrently.
    expect(staleRev.remainingIds).toEqual(["chk-synth-1"]);

    // 5. Pending delete in outbox blocks applying any refreshed link.
    const pendingDelete: Mutation = {
      id: "del-synth-1",
      type: "delete",
      space_id: PERSONAL_SPACE,
      generation: 1,
      record: bumped.records.find((r) => r.id === "chk-synth-1")!,
    };
    const withDelete: DeviceState = { ...bumped, outbox: [pendingDelete] };
    expect(nextLaborLinkRefreshBatch(withDelete, OWNER)).toBeNull();
    const blockedDelete = applyLaborLinkRefreshReply(
      withDelete,
      batch,
      { records: [makePrivateCheck("chk-synth-1", { labor_association: freshAssoc })] },
      OWNER,
    );
    expect(blockedDelete.appliedIds).toEqual([]);
    expect(blockedDelete.rejectedIds).toEqual(["chk-synth-1"]);
    expect("labor_association" in blockedDelete.state.records.find((r) => r.id === "chk-synth-1")!).toBe(false);
    const waiting = simulateRelaunch(blockedDelete.state);
    expect(waiting.laborLinkRefresh?.record_ids).toEqual(batch.recordIds);
    expect(nextLaborLinkRefreshBatch(waiting, OWNER)).toBeNull();
    const discarded = simulateRelaunch(withoutChain(waiting, pendingDelete));
    expect(nextLaborLinkRefreshBatch(discarded, OWNER)?.recordIds).toEqual(batch.recordIds);
    const confirmed = simulateRelaunch(withoutChain(waiting, pendingDelete, null));
    expect(confirmed.laborLinkRefresh).toBeUndefined();

    // 6. Unsolicited records in reply are ignored; valid reply preserves private original fields and updates ONLY labor_association.
    const unsolicited = makePrivateCheck("chk-unsolicited", { labor_association: freshAssoc });
    const modifiedReply = makePrivateCheck("chk-synth-1", {
      title: "Tampered title",
      body: "Tampered body",
      data: { birth_step: "check", just_me: true, check: { dilation_cm: 9 } },
      labor_association: freshAssoc,
    });
    const applied = applyLaborLinkRefreshReply(bumped, batch, { records: [unsolicited, modifiedReply] }, OWNER);
    expect(applied.state.records.find((r) => r.id === "chk-unsolicited")).toBeUndefined();
    const updated = applied.state.records.find((r) => r.id === "chk-synth-1")!;
    expect(updated.title).toBe("Synthetic check");
    expect(updated.body).toBe("Private check notes");
    expect(updated.data).toEqual({ birth_step: "check", just_me: true, check: { dilation_cm: 4, effacement_pct: 70 } });
    expect(updated.labor_association).toEqual(freshAssoc);

    // A late reply cannot undo a completed refresh or override a newer sync.
    expect(applyLaborLinkRefreshReply(applied.state, batch, { goneIds: batch.recordIds }, OWNER).state).toBe(applied.state);
    const concurrent = { ...bumped, records: applied.state.records };
    expect(applyLaborLinkRefreshReply(concurrent, batch, { goneIds: batch.recordIds }, OWNER).state.records).toBe(concurrent.records);
    expect(applyLaborLinkRefreshReply(goneState(), batch, { records: [modifiedReply] }, OWNER).appliedIds).toEqual([]);
    function goneState() {
      return applyLaborLinkRefreshReply(bumped, batch, { goneIds: batch.recordIds }, OWNER).state;
    }

    // 7. Server-confirmed 404 (`goneIds`) clears from queue without deleting personal original or looping.
    const gone = applyLaborLinkRefreshReply(bumped, batch, { goneIds: ["chk-synth-1"] }, OWNER);
    expect(gone.clearedIds).toEqual(["chk-synth-1"]);
    expect(gone.state.laborLinkRefresh).toBeUndefined();
    expect(gone.state.records.find((r) => r.id === "chk-synth-1")?.body).toBe("Private check notes");
  });

  it("re-queues an unlinked personal original on a same-parent access_version bump after an association-free reply (grant churn)", () => {
    const start = makeState({
      bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 2 })] }),
      records: [makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 2 }) })],
    });
    // Routine bump v2 -> v3 strips the v2 link and queues chk-synth-1.
    const bumpedTo3 = sanitizeFamilyAccess(
      { ...start, bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 3 })] }) },
      { previous: start, currentUserId: OWNER },
    );
    const batch3 = nextLaborLinkRefreshBatch(bumpedTo3, OWNER)!;
    expect(batch3.recordIds).toEqual(["chk-synth-1"]);

    // Server returns an association-free reply at v3 (e.g., transient grant churn).
    const cleared = applyLaborLinkRefreshReply(
      bumpedTo3,
      batch3,
      { records: [makePrivateCheck("chk-synth-1", { labor_association: undefined })] },
      OWNER,
    );
    expect(cleared.clearedIds).toEqual(["chk-synth-1"]);
    expect(cleared.state.laborLinkRefresh).toBeUndefined();
    expect(cleared.state.records.find((r) => r.id === "chk-synth-1")?.labor_association).toBeUndefined();

    // Steady-state commit at v3 does not re-queue.
    const steady = sanitizeFamilyAccess(cleared.state, { previous: cleared.state, currentUserId: OWNER });
    expect(steady.laborLinkRefresh).toBeUndefined();

    // Same-parent access_version bump v3 -> v4 MUST rediscover chk-synth-1 so refresh cannot be permanently lost.
    const bumpedTo4 = sanitizeFamilyAccess(
      { ...steady, bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 4 })] }) },
      { previous: steady, currentUserId: OWNER },
    );
    const batch4 = nextLaborLinkRefreshBatch(bumpedTo4, OWNER)!;
    expect(batch4.recordIds).toEqual(["chk-synth-1"]);

    const restored = applyLaborLinkRefreshReply(
      bumpedTo4,
      batch4,
      { records: [makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 4, revision: 3 }) })] },
      OWNER,
    );
    expect(restored.appliedIds).toEqual(["chk-synth-1"]);
    expect(restored.state.records.find((r) => r.id === "chk-synth-1")?.labor_association?.access_version).toBe(4);
    expect(restored.state.laborLinkRefresh).toBeUndefined();
  });

  it("rediscovers unlinked personal originals once when labor_links_available becomes true and skips excluded IDs in nextLaborLinkRefreshBatch", () => {
    const before = makeState({
      bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 2 })] }),
      records: [
        makePrivateCheck("chk-synth-1", { labor_association: undefined }),
        makePrivateCheck("chk-synth-2", { labor_association: undefined }),
      ],
    });
    const enabled = sanitizeFamilyAccess(
      { ...before, bootstrap: makeBootstrap({ spaces: [personalSpace(), familySpace({ access_version: 2 })], labor_links_available: true }) },
      { previous: before, currentUserId: OWNER },
    );
    expect(enabled.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1", "chk-synth-2"]);

    const skipped = nextLaborLinkRefreshBatch(enabled, OWNER, { excludeIds: new Set(["chk-synth-1"]) });
    expect(skipped?.recordIds).toEqual(["chk-synth-2"]);
    expect(nextLaborLinkRefreshBatch(enabled, OWNER, { excludeIds: new Set(["chk-synth-1", "chk-synth-2"]) })).toBeNull();
  });
});
