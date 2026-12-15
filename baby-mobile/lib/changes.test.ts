import { describe, expect, it } from "vitest";
import { applyChanges as applied, keepBirthRemovals, observeRemovals, reportRemovals, calendarReadOutdated, type ChangesAnswer, type ChangesPage, removedFrom, sameChanges } from "./changes";
import { accessKey, spacesLive } from "./spaces";
import { sanitizeFamilyAccess } from "./family-access";
import { decideAlert, defaultRule, type LaborAlert } from "./labor-rule";
import { ownContractions } from "./contractions";
import { emptyState, optimisticRecord, type Bootstrap, type Child, type DeviceState } from "./models";

const personal = "p0000000-0000-0000-0000-000000000000", family = "f0000000-0000-0000-0000-000000000000";
const boot = (extra: Partial<Bootstrap> = {}): Bootstrap => ({ generation: 1, ai_available: false, children: [],
  profile: { display_name: "", timezone: "UTC", ai_consent: false }, personal_space_id: personal,
  spaces: [{ id: personal, kind: "personal", role: "parent", generation: 1, access_version: 1 }], ...extra });
const row = (id: string, revision = 1, space_id?: string, occurred_at = "2026-11-05T00:00:00.000Z") =>
  ({ ...optimisticRecord({ id, kind: "diaper", title: id, body: "", child_id: null, occurred_at, data: { type: "wet" } }), revision, ...(space_id ? { space_id } : {}) });
const page = (id: string, items: ChangesPage["items"], extra: Partial<ChangesPage> = {}): ChangesPage =>
  ({ id, generation: 1, access_version: 1, cursor: items.length, has_more: false, reset: false, items, ...extra });
const answer = (...pages: ChangesPage[]): ChangesAnswer => ({ spaces: pages, cursor: Object.fromEntries(pages.map((p) => [p.id, p.cursor])),
  has_more: pages.some((p) => p.has_more), removed_space_ids: [] });
const applyChanges = (state: DeviceState, changes: ChangesAnswer) => applied(state, changes, () => "new-id");
const spaces = [{ id: personal, kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: family, kind: "family", role: "parent", generation: 1, access_version: 1 }] as const;
// The family is listed: a page for one the bootstrap doesn't list yet isn't taken in (tested below).
const start = (extra: Partial<DeviceState> = {}): DeviceState => ({ ...emptyState(), bootstrap: boot({ spaces: [...spaces] }), ...extra });

describe("applying what the other phone did", () => {
  it("adds its rows, newest first, and keeps the cursor and access version it came with", () => {
    const { state, changed, more } = applyChanges(start({ records: [row("old", 1, personal, "2026-11-01T00:00:00.000Z")] }),
      answer(page(personal, [{ ...row("new", 1, personal), seq: 7, entity: "record" }], { cursor: 7, access_version: 3 })));
    expect(state.records.map((r) => r.id)).toEqual(["new", "old"]);
    expect(state.changes).toEqual({ cursor: { [personal]: 7 }, access: { [personal]: 3 } });
    expect(changed).toBe(true);
    expect(more).toBe(false);
  });
  it("has nothing to show when the only news is the frontier moving, so no screen reads again", () => {
    const before = start({ changes: { cursor: { [personal]: 1 }, access: { [personal]: 1 } } });
    const { state, changed } = applyChanges(before, answer(page(personal, [], { cursor: 9 })));
    expect(changed).toBe(false);
    expect(state.changes?.cursor[personal]).toBe(9);
  });
  it("doesn't let an older copy overwrite a newer one this phone already holds", () => {
    const { state } = applyChanges(start({ records: [row("a", 5, personal)] }), answer(page(personal, [{ ...row("a", 4, personal), seq: 2, entity: "record" }])));
    expect(state.records[0].revision).toBe(5);
  });
  it("removes a deleted row", () => {
    const { state, changed } = applyChanges(start({ records: [row("a", 1, personal)] }), answer(page(personal, [{ id: "a", removed: true, seq: 2 }])));
    expect(state.records).toEqual([]);
    expect(changed).toBe(true);
  });
  it("counts a row saved by an older build, which has no space yet, as personal when it's removed", () => {
    const { state } = applyChanges(start({ records: [row("a")] }), answer(page(personal, [{ id: "a", removed: true, seq: 2 }])));
    expect(state.records).toEqual([]);
  });
  it("keeps a row that moved, whichever side of the move is read first", () => {
    const moved = { ...row("a", 2, family), seq: 4, entity: "record" as const }, gone = { id: "a", removed: true as const, seq: 3 };
    for (const pages of [[page(personal, [gone]), page(family, [moved])], [page(family, [moved]), page(personal, [gone])]]) {
      const { state } = applyChanges(start({ records: [row("a", 1, personal)] }), answer(...pages));
      expect(state.records).toMatchObject([{ id: "a", revision: 2, space_id: family }]);
    }
  });
  it("takes the other parent's change to a baby's shared Today, and keeps a newer one this phone already holds", () => {
    const baby = { id: "c", name: "Baby", revision: 2, space_id: family, today_photos: ["a"], today_revision: 1 };
    const theirs = { ...baby, today_photos: ["b", "a"], today_revision: 2 };
    // Their Today change leaves the baby's own revision as it was.
    const took = applyChanges(start({ bootstrap: boot({ spaces: [...spaces], children: [baby], shared_today: true }) }), answer(page(family, [{ ...theirs, seq: 3, entity: "child" }])));
    expect(took.state.bootstrap?.children).toEqual([theirs]);
    expect(took.changed).toBe(true);
    // A page read before this phone's own save landed doesn't put the older list back, and a newer baby edit keeps its list.
    const mine = { ...baby, today_photos: ["c", "b", "a"], today_revision: 3 };
    const stale = applyChanges(start({ bootstrap: boot({ spaces: [...spaces], children: [mine], shared_today: true }) }), answer(page(family, [{ ...theirs, seq: 3, entity: "child" }])));
    expect(stale.state.bootstrap?.children).toEqual([mine]);
    const renamed = applyChanges(start({ bootstrap: boot({ spaces: [...spaces], children: [mine], shared_today: true }) }),
      answer(page(family, [{ ...theirs, name: "Mia", revision: 3, seq: 4, entity: "child" }])));
    expect(renamed.state.bootstrap?.children).toEqual([{ ...mine, name: "Mia", revision: 3 }]);
    // Made a caregiver: her copy of the baby comes without a list, and the list goes, even under an older baby edit.
    const { today_photos: _, today_revision: __, ...plain } = baby;
    for (const revision of [2, 1]) {
      const demoted = applyChanges(start({ bootstrap: boot({ spaces: [...spaces], children: [mine], shared_today: true }) }),
        answer(page(family, [{ ...plain, revision, seq: 5, entity: "child" }])));
      expect(demoted.state.bootstrap?.children).toEqual([{ ...plain, revision: 2 }]);
    }
    // In a new generation (the family started over) its count starts again: the answer's list is the one.
    const restarted = applyChanges(start({ bootstrap: boot({ spaces: [...spaces], children: [{ ...mine, generation: 1 }], shared_today: true }) }),
      answer(page(family, [{ ...theirs, generation: 2, revision: 3, today_photos: [], today_revision: 1, seq: 6, entity: "child" }])));
    expect(restarted.state.bootstrap?.children).toEqual([{ ...theirs, generation: 2, revision: 3, today_photos: [], today_revision: 1 }]);
  });
  it("leaves routines to their own snapshot, which also sets their reminders", () => {
    const { state, changed } = applyChanges(start(), answer(page(personal, [{ ...row("r", 1, personal), kind: "routine", seq: 2, entity: "record" }])));
    expect(state.records).toEqual([]);
    expect(changed).toBe(false);
  });
  it("updates a child, and removes one only from the space it was removed from", () => {
    const child = { id: "c", name: "Baby", revision: 2, space_id: personal };
    const moved = applyChanges(start({ bootstrap: boot({ spaces: [...spaces], children: [{ ...child, revision: 1 }] }) }), answer(page(personal, [{ ...child, seq: 3, entity: "child" }])));
    expect(moved.state.bootstrap?.children).toEqual([child]);
    const stays = applyChanges(start({ bootstrap: boot({ spaces: [...spaces], children: [{ ...child, space_id: family }] }) }), answer(page(personal, [{ id: "c", removed: true, seq: 4 }])));
    expect(stays.state.bootstrap?.children).toHaveLength(1);
    const gone = applyChanges(start({ bootstrap: boot({ spaces: [...spaces], children: [child] }) }), answer(page(personal, [{ id: "c", removed: true, seq: 4 }])));
    expect(gone.state.bootstrap?.children).toEqual([]);
  });
  it("ignores what this phone doesn't keep: files, chats, captures and credentials", () => {
    const { state, changed } = applyChanges(start(), answer(page(personal, [
      { id: "x", seq: 1, entity: "attachment" }, { id: "y", seq: 2, entity: "conversation" }, { id: "z", seq: 3, entity: "credential", revoked: true },
    ])));
    expect(state.records).toEqual([]);
    expect(changed).toBe(false);
  });
  it("asks for the next page", () => {
    expect(applyChanges(start(), answer(page(personal, [], { has_more: true }))).more).toBe(true);
  });
  it("marks the families whose pages are still to come, one by one, and none once the pass is done", () => {
    let state = applyChanges(start(), answer(page(personal, [], { has_more: false }), page(family, [], { has_more: true }))).state;
    expect(state.changes).toMatchObject({ more: true, moreSpaces: [family] });
    // The next answer: the family is done, the personal space has more.
    state = applyChanges(state, answer(page(personal, [], { has_more: true }), page(family, [], { has_more: false }))).state;
    expect(state.changes).toMatchObject({ more: true, moreSpaces: [personal] });
    state = applyChanges(state, answer(page(personal, [], { has_more: false }), page(family, [], { has_more: false }))).state;
    expect(state.changes?.more).toBeUndefined();
    expect(state.changes?.moreSpaces).toBeUndefined();
    expect(sameChanges({ cursor: {}, access: {}, more: true, moreSpaces: ["a"] }, { cursor: {}, access: {}, more: true, moreSpaces: ["b"] })).toBe(false);
    // The older mark (no families named: every family) is not the same as naming none.
    expect(sameChanges({ cursor: {}, access: {}, more: true }, { cursor: {}, access: {}, more: true, moreSpaces: [] })).toBe(false);
    expect(sameChanges({ cursor: {}, access: {}, more: true }, { cursor: {}, access: {}, more: true })).toBe(true);
  });
  it("on a reset drops that space's rows at once and starts again from nothing, leaving the other space alone", () => {
    const { state, changed, more } = applyChanges(
      start({ records: [row("mine", 1, personal), row("shared", 1, family)], changes: { cursor: { [personal]: 5, [family]: 8 }, access: { [personal]: 1, [family]: 1 } } }),
      answer(page(family, [], { reset: true, cursor: 0, access_version: 2 })));
    expect(state.records.map((r) => r.id)).toEqual(["mine"]);
    expect(state.changes).toEqual({ cursor: { [personal]: 5, [family]: 0 }, access: { [personal]: 1, [family]: 2 }, resync: [family], more: true, moreSpaces: [] });
    expect(changed).toBe(true);
    expect(more).toBe(true);
  });
  it("marks a family as coming back from a reset until the last page of its snapshot is in, and leaves the other alone (#979)", () => {
    let state = applyChanges(start({ records: [row("shared", 1, family)], changes: { cursor: { [personal]: 5, [family]: 8 }, access: { [personal]: 1, [family]: 1 } } }),
      answer(page(family, [], { reset: true, cursor: 0, access_version: 2, has_more: true }))).state;
    expect(state.changes?.resync).toEqual([family]);
    // Pages that still say there's more keep it marked, each committed on its own.
    state = applyChanges(state, answer(page(family, [{ ...row("shared", 1, family), seq: 1, entity: "record" }], { cursor: 1, access_version: 2, has_more: true }))).state;
    expect(state.changes?.resync).toEqual([family]);
    // Another space's page being the last one doesn't end it.
    state = applyChanges(state, answer(page(personal, [], { cursor: 6 }))).state;
    expect(state.changes?.resync).toEqual([family]);
    state = applyChanges(state, answer(page(family, [], { cursor: 2, access_version: 2, has_more: false }))).state;
    expect(state.changes?.resync).toBeUndefined();
    expect(state.changes?.cursor[family]).toBe(2);
  });
  describe("a baby's alert and the API saying it's gone (#979)", () => {
    const alert = { at: "2026-12-08T00:00:00.000Z", anchorId: "x", rule: { apart_min: 5, long_min: 1, hours: 1 } };
    const child = (id: string, space_id: string, revision = 1): Child => ({ id, name: id, revision, space_id, generation: 1 });
    const held = (...children: ReturnType<typeof child>[]) => start({ bootstrap: boot({ spaces: [...spaces], children }), laborAlerts: { baby: alert, other: alert }, changes: { cursor: { [personal]: 5, [family]: 5 }, access: { [personal]: 1, [family]: 1 } } });
    it("goes with a baby that's removed and never comes back, once the last page is in, and not before", () => {
      const first = applyChanges(held(child("baby", family), child("other", family)), answer(page(family, [{ id: "baby", removed: true, seq: 6 }], { cursor: 6, has_more: true })));
      expect(first.state.laborAlerts).toEqual({ baby: alert, other: alert });
      expect(applyChanges(first.state, answer(page(family, [], { cursor: 7 }))).state.laborAlerts).toEqual({ other: alert });
    });
    it("stays when the baby only moved between spaces, in either order, on one answer", () => {
      const moved = (item: ChangesPage["items"][number]) => item;
      const out = { id: "baby", removed: true as const, seq: 6 }, entered = { ...child("baby", personal, 2), seq: 7, entity: "child" as const };
      // Removed from the family, then sent in the personal space.
      expect(applyChanges(held(child("baby", family), child("other", family)), answer(page(family, [moved(out)], { cursor: 6 }), page(personal, [moved(entered)], { cursor: 7 }))).state.laborAlerts).toEqual({ baby: alert, other: alert });
      // Sent in the personal space first, then removed from the family.
      expect(applyChanges(held(child("baby", family), child("other", family)), answer(page(personal, [moved(entered)], { cursor: 7 }), page(family, [moved(out)], { cursor: 6 }))).state.laborAlerts).toEqual({ baby: alert, other: alert });
    });
    it("stays when the removal comes in one pass and the baby in the next", () => {
      const first = applyChanges(held(child("baby", family), child("other", family)), answer(page(family, [{ id: "baby", removed: true, seq: 6 }], { cursor: 6, has_more: true })));
      const next = applyChanges(first.state, answer(page(personal, [{ ...child("baby", personal, 2), seq: 7, entity: "child" }], { cursor: 7 })));
      expect(next.state.laborAlerts).toEqual({ baby: alert, other: alert });
    });
    it("isn't dropped while a family's snapshot is still being sent again, even when another space's last page lands first", () => {
      const state = start({ bootstrap: boot({ spaces: [...spaces], children: [] }), laborAlerts: { baby: alert }, removed: [`${family}:baby`], changes: { cursor: { [personal]: 5, [family]: 0 }, access: { [personal]: 1, [family]: 2 }, resync: [family] } });
      const other = applyChanges(state, answer(page(personal, [], { cursor: 6 })));
      expect(other.more).toBe(false);
      expect(other.state.laborAlerts).toEqual({ baby: alert });
      expect(other.state.changes?.resync).toEqual([family]);
      // Its own last page: the mark goes, and the baby, removed and not back, takes its alert with it.
      const done = applyChanges(other.state, answer(page(family, [], { cursor: 2, access_version: 2 })));
      expect(done.state.changes?.resync).toBeUndefined();
      expect(done.state.laborAlerts).toEqual({});
    });
    it("stays for a baby merely missing from a partial snapshot, with no removal on record", () => {
      const reset = applyChanges(held(child("baby", family), child("other", family)), answer(page(family, [], { reset: true, cursor: 0, access_version: 2, has_more: true }))).state;
      expect(reset.laborAlerts).toEqual({ baby: alert, other: alert });
      expect(applyChanges(reset, answer(page(family, [], { cursor: 1, access_version: 2, has_more: true }))).state.laborAlerts).toEqual({ baby: alert, other: alert });
    });
  });
  it("a baby moving between spaces keeps its alert through each pass, each committed and sanitized on its own, and isn't re-raised (#979)", async () => {
    const { sanitizeFamilyAccess } = await import("./family-access");
    const alert = { at: "2026-12-08T00:00:00.000Z", anchorId: "x", rule: { apart_min: 5, long_min: 1, hours: 1 }, dismissed: true };
    const here = (c: Child[]) => start({ bootstrap: boot({ children: c, spaces: [{ id: personal, kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: family, kind: "family", role: "parent", generation: 1, access_version: 1 }] }),
      laborAlerts: { baby: alert }, changes: { cursor: { [personal]: 5, [family]: 5 }, access: { [personal]: 1, [family]: 1 } } });
    const baby: Child = { id: "baby", name: "baby", revision: 1, space_id: family, generation: 1 }, before = here([baby]);
    // Pass 1: the baby leaves the family, with more pages to come. The phone sanitizes what it just committed.
    const one = applyChanges(before, answer(page(family, [{ id: "baby", removed: true, seq: 6 }], { cursor: 6, has_more: true })));
    expect(one.more).toBe(true);
    expect(one.state.changes?.more).toBe(true);
    const keptOne = sanitizeFamilyAccess(one.state, { previous: before });
    expect(keptOne.bootstrap!.children).toEqual([]);
    expect(keptOne.laborAlerts).toEqual({ baby: alert });
    // Pass 2: it arrives in the personal space, and that's the last page.
    const two = applyChanges(keptOne, answer(page(personal, [{ ...baby, space_id: personal, revision: 2, seq: 7, entity: "child" }], { cursor: 7 })));
    expect(two.state.changes?.more).toBeUndefined();
    const keptTwo = sanitizeFamilyAccess(two.state, { previous: keptOne });
    expect(keptTwo.bootstrap!.children.map((c) => c.id)).toEqual(["baby"]);
    expect(keptTwo.laborAlerts).toEqual({ baby: alert });
    // A baby that never comes back is dropped once the last page is in, not before.
    const gone = applyChanges(sanitizeFamilyAccess(one.state, { previous: before }), answer(page(personal, [], { cursor: 7 })));
    expect(gone.state.laborAlerts).toEqual({});
    expect(gone.changed).toBe(true);
  });
  it("writes its marks in the order sanitizing writes them back, so a pull loop comparing them as text sees an unchanged answer as unchanged (#979)", async () => {
    const { sanitizeFamilyAccess } = await import("./family-access");
    const start2 = start({ bootstrap: boot({ spaces: [{ id: personal, kind: "personal", role: "parent", generation: 1, access_version: 1 }] }), changes: { cursor: { [personal]: 0 }, access: { [personal]: 2 }, resync: [personal], more: true } });
    const { state } = applyChanges(start2, answer(page(personal, [], { reset: true, cursor: 0, access_version: 2, has_more: true })));
    expect(JSON.stringify(sanitizeFamilyAccess(state, { previous: start2 }).changes)).toBe(JSON.stringify(state.changes));
  });
  it("forgets a family's reset mark when it's left", () => {
    const { state } = applyChanges(start({ changes: { cursor: { [personal]: 5, [family]: 0 }, access: { [personal]: 1, [family]: 2 }, resync: [family] } }),
      { ...answer(page(personal, [], { cursor: 5 })), removed_space_ids: [family] });
    expect(state.changes?.resync).toBeUndefined();
  });
  it("forgets a space it's no longer in", () => {
    const { state, changed } = applyChanges(
      start({ records: [row("mine", 1, personal), row("shared", 1, family)], changes: { cursor: { [personal]: 5, [family]: 8 }, access: { [personal]: 1, [family]: 1 } } }),
      { ...answer(page(personal, [], { cursor: 5 })), removed_space_ids: [family] });
    expect(state.records.map((r) => r.id)).toEqual(["mine"]);
    expect(state.changes).toEqual({ cursor: { [personal]: 5 }, access: { [personal]: 1 } });
    expect(changed).toBe(true);
  });
  it("remembers what the API said was removed, even a row this phone had no copy of", () => {
    const { state } = applyChanges(start({ removed: ["older"] }), answer(page(personal, [{ id: "never-cached", removed: true, seq: 2 }])));
    expect(state.removed).toEqual(["older", `${personal}:never-cached`]);
    expect(removedFrom(state, personal, "never-cached")).toBe(true);
    expect(removedFrom(state, family, "never-cached")).toBe(false);
  });
  it("doesn't count a reset, or a row merely missing here, as removed", () => {
    const { state } = applyChanges(start({ records: [row("a", 1, family)] }), answer(page(family, [], { reset: true, cursor: 0 })));
    expect(state.records).toEqual([]);
    expect(state.removed ?? []).toEqual([]);
  });
  it("remembers an eviction even after a later restore shrinks removal history", () => {
    const before = start();
    const full = applyChanges(before, answer(page(personal, Array.from({ length: 301 }, (_, i) =>
      ({ id: String(i), removed: true as const, seq: i + 1 }))))).state;
    const after = applyChanges(full, answer(page(personal, [{ ...row("1", 3, personal), generation: 1, kind: "journal",
      data: { birth_step: "checked_in" }, entity: "record", seq: 302 }], { cursor: 302 }))).state;
    expect(after.removed).toHaveLength(299);
    expect(calendarReadOutdated(before, after)).toBe(true);
    expect(calendarReadOutdated(full, after)).toBe(false);
  });
  it("keeps that list from growing without end", () => {
    const { state } = applyChanges(start({ removed: Array.from({ length: 300 }, (_, i) => String(i)) }), answer(page(personal, [{ id: "new", removed: true, seq: 2 }])));
    expect(state.removed).toHaveLength(300);
    expect(state.removed?.at(-1)).toBe(`${personal}:new`);
  });
  it("finishes the job when a space is gone: its baby, its queue and its rows", () => {
    const queued = { id: "q", generation: 1, space_id: family, type: "save" as const, base: { after: [] }, record: row("q", 1, family), files: [] };
    const { state } = applyChanges(start({ records: [row("shared", 1, family)], outbox: [queued], bootstrap: boot({ spaces: [...spaces], children: [{ id: "c", name: "Mia", revision: 1, space_id: family }] }) }),
      { ...answer(page(personal, [], { cursor: 5 })), removed_space_ids: [family] });
    expect(state.bootstrap?.children).toEqual([]);
    expect(state.records).toEqual([]);
    expect(state.outbox[0]).toMatchObject({ left_space: family });
  });
  it("never sheds a queued change or a draft", () => {
    const save = { id: "m", generation: 1, type: "save" as const, record: row("a", 1, family), files: [] };
    const { state } = applyChanges(start({ records: [row("a", 1, family)], outbox: [save] }), answer(page(family, [], { reset: true, cursor: 0 })));
    expect(state.outbox).toEqual([save]);
  });
});

describe("what the app reads off bootstrap", () => {
  it("only uses change-fetching when the API listed its spaces", () => {
    expect(spacesLive(boot())).toBe(true);
    expect(spacesLive(boot({ spaces: undefined }))).toBe(false);
    expect(spacesLive(undefined)).toBe(false);
  });
  it("gives the same access key to the flag turning on, so that alone never remounts an open editor", () => {
    expect(accessKey(boot())).toBe(accessKey(boot({ spaces: undefined, personal_space_id: undefined })));
  });
  it("changes the access key when a family arrives, leaves or changes role, and not on its access version", () => {
    const space = { id: family, kind: "family" as const, role: "parent" as const, generation: 1, access_version: 1 }, own = boot().spaces!;
    const joined = accessKey(boot({ spaces: [...own, space] }));
    expect(joined).not.toBe(accessKey(boot()));
    expect(accessKey(boot({ spaces: [...own, { ...space, role: "caregiver" }] }))).not.toBe(joined);
    expect(accessKey(boot({ spaces: [...own, { ...space, generation: 2 }] }))).not.toBe(joined);
    expect(accessKey(boot({ spaces: [...own, { ...space, access_version: 9 }] }))).toBe(joined);
  });
});

describe("telling whether a pull changed the marks (#979)", () => {
  it("compares cursor, access, more and resync field by field, whatever order they were written in", () => {
    const base = { cursor: { a: 1, b: 2 }, access: { a: 1 }, more: true, resync: ["f", "g"] };
    expect(sameChanges(base, { access: { a: 1 }, resync: ["g", "f"], cursor: { b: 2, a: 1 }, more: true })).toBe(true);
    expect(sameChanges(base, { ...base, cursor: { a: 1, b: 3 } })).toBe(false);
    expect(sameChanges(base, { ...base, access: { a: 2 } })).toBe(false);
    expect(sameChanges(base, { ...base, more: undefined })).toBe(false);
    expect(sameChanges(base, { ...base, resync: ["f"] })).toBe(false);
    expect(sameChanges({ cursor: {}, access: {} }, undefined)).toBe(true);
    expect(sameChanges({ cursor: { a: 1 }, access: {} }, { cursor: {}, access: {} })).toBe(false);
  });
});

describe("making a family while a pass is in flight: an answer naming an unlisted family is held back whole (#979 rounds 15-17)", () => {
  // The pass fetched its bootstrap before create_family ran (spaces: just the personal one), then asked /changes after: personal says the baby and its contractions left, the new family has them.
  const now = new Date("2026-12-08T04:00:00.000Z"), baby = { id: "baby", name: "Mia", revision: 1, due_date: "2026-12-20", space_id: personal } as Child;
  /** A contraction `k` steps of 5 minutes back from 10 minutes ago, `seconds` long. */
  const made = (id: string, minutes: number, seconds: number, space: string, revision = 1) => ({ ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby",
    occurred_at: new Date(now.getTime() - 600_000 - minutes * 60_000).toISOString(), data: { end_at: new Date(now.getTime() - 600_000 - minutes * 60_000 + seconds * 1000).toISOString() } }), revision, space_id: space });
  const gone = (id: string, seq: number) => ({ id, removed: true as const, seq }), arrives = (r: ReturnType<typeof made>, seq: number) => ({ ...r, seq, entity: "record" as const });
  const babyIn = { ...baby, space_id: family, revision: 2, seq: 1, entity: "child" as const };
  const raised = (state: DeviceState) => decideAlert(ownContractions(state.records, "baby"), defaultRule, now, state.laborAlerts?.baby, "")?.kind;
  const alertFor = (rows: ReturnType<typeof made>[]): LaborAlert => ({ at: rows[0].occurred_at, anchorId: rows[0].id, rule: defaultRule, dismissed: true, notice: rows[0].occurred_at, author: "" });
  const phone = (rows: ReturnType<typeof made>[], extra: Partial<DeviceState> = {}) => start({ bootstrap: boot({ spaces: [spaces[0]], children: [baby] }), records: rows, changes: { cursor: { [personal]: 5 }, access: { [personal]: 1 } }, ...extra });
  const listed = (state: DeviceState): DeviceState => ({ ...state, bootstrap: boot({ spaces: [...spaces], children: state.bootstrap!.children }) });
  /** Runs every answer, in order: held while the family is unlisted (nothing at all taken in), then taken in whole once it's listed. Returns each state after, once listed. */
  function walk(before: DeviceState, answers: ChangesAnswer[]) {
    const first = applyChanges(before, answers[0]);
    // Held back whole: not one row, cursor, access, removal or mark, and nothing committed; the alert and the baby are where they were.
    expect(first.unknown).toEqual([family]);
    expect(first.state).toBe(before);
    expect(first.changed).toBe(false);
    expect(first.more).toBe(false);
    expect(sanitizeFamilyAccess(first.state, { previous: before }).laborAlerts).toEqual(before.laborAlerts);
    let state = listed(before);
    const after: DeviceState[] = [];
    for (const one of answers) {
      expect(applyChanges(state, one).unknown).toBeUndefined();
      state = sanitizeFamilyAccess(applyChanges(state, one).state, { previous: state });
      after.push(state);
    }
    return after;
  }
  const family0 = (rows: ReturnType<typeof made>[]) => rows.map((r) => ({ ...r, space_id: family, revision: 2 }));

  it("a move-in on the family's SECOND page: the personal removals aren't applied ahead of it, so nothing is retracted and re-raised", () => {
    const rows = Array.from({ length: 13 }, (_, k) => made(`c${k}`, 5 * k, 60, personal)), moved = family0(rows);
    const before = phone(rows, { laborAlerts: { baby: alertFor(rows) } });
    const [one, two] = walk(before, [
      answer(page(personal, [gone("baby", 6), ...rows.map((r, k) => gone(r.id, 7 + k))], { cursor: 20 }), page(family, [babyIn, ...moved.slice(0, 6).map((r, k) => arrives(r, 2 + k))], { cursor: 7, has_more: true })),
      answer(page(personal, [], { cursor: 20 }), page(family, moved.slice(6).map((r, k) => arrives(r, 8 + k)), { cursor: 14 }))]);
    // Between the pages the rows are only some of the family's, and it says so: the family's pages are still to come.
    expect(one.changes?.moreSpaces).toContain(family);
    expect(two.changes?.more).toBeUndefined();
    expect(two.records.map((r) => r.space_id)).toEqual(Array(13).fill(family));
    expect(two.laborAlerts?.baby).toEqual(alertFor(rows));
    expect(raised(two)).toBeUndefined();
  });
  it("9 long and 4 short: a short one's removal ahead of its arrival would leave 9 of 12, but it is never applied ahead", () => {
    // 5-1-1 over thirteen every 5 minutes, four of them 20 s long: 9 of 13 is not met, and 9 of 12 would be.
    const rows = Array.from({ length: 13 }, (_, k) => made(`c${k}`, 5 * k, [2, 5, 8, 11].includes(k) ? 20 : 60, personal)), moved = family0(rows);
    expect(raised(phone(rows))).toBeUndefined();
    const last = moved.findIndex((r) => r.id === "c11"), firstPage = moved.filter((_, k) => k !== last);
    const [one, two] = walk(phone(rows), [
      answer(page(personal, [gone("baby", 6), ...rows.map((r, k) => gone(r.id, 7 + k))], { cursor: 20 }), page(family, [babyIn, ...firstPage.map((r, k) => arrives(r, 2 + k))], { cursor: 14, has_more: true })),
      answer(page(personal, [], { cursor: 20 }), page(family, [arrives(moved[last], 15)], { cursor: 15 }))]);
    // After the first page, 12 contractions stand (9 of 12 long), and the family is marked as still having pages, which keeps the watcher from deciding on it.
    expect(one.records).toHaveLength(12);
    expect(one.changes?.moreSpaces).toContain(family);
    expect(two.records).toHaveLength(13);
    expect(raised(two)).toBeUndefined();
  });
  it("two pages of the personal space and two of the family's: nothing is taken in until the family is listed, then each answer whole", () => {
    const rows = Array.from({ length: 13 }, (_, k) => made(`c${k}`, 5 * k, 60, personal)), moved = family0(rows);
    const before = phone(rows, { laborAlerts: { baby: alertFor(rows) } });
    const [one, two] = walk(before, [
      answer(page(personal, rows.slice(0, 7).map((r, k) => gone(r.id, 7 + k)), { cursor: 13, has_more: true }), page(family, [babyIn, ...moved.slice(0, 6).map((r, k) => arrives(r, 2 + k))], { cursor: 7, has_more: true })),
      answer(page(personal, [gone("baby", 30), ...rows.slice(7).map((r, k) => gone(r.id, 14 + k))], { cursor: 20 }), page(family, moved.slice(6).map((r, k) => arrives(r, 8 + k)), { cursor: 14 }))]);
    expect(one.changes?.moreSpaces).toEqual(expect.arrayContaining([personal, family]));
    expect(one.laborAlerts?.baby).toEqual(alertFor(rows));
    expect(two.changes?.more).toBeUndefined();
    expect(two.records.map((r) => r.space_id)).toEqual(Array(13).fill(family));
    expect(two.laborAlerts?.baby).toEqual(alertFor(rows));
    expect(raised(two)).toBeUndefined();
  });
  it("a contraction moved and then deleted in the family leaves no ghost behind in the personal space", () => {
    // Eleven every 340 s are too slow for 5-1-1; with a twelfth between two of them it would be met. That twelfth moved, and was then deleted in the family.
    const eleven = Array.from({ length: 11 }, (_, k) => made(`c${k}`, k * 340 / 60, 60, personal)), ghost = made("ghost", 5.5 * 340 / 60, 60, personal), rows = [...eleven, ghost].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
    const before = phone(rows);
    expect(raised(before)).toBe("raise");
    const kept = family0(eleven);
    const [after] = walk(before, [answer(page(personal, [gone("baby", 6), ...rows.map((r, k) => gone(r.id, 7 + k))], { cursor: 30 }),
      page(family, [babyIn, ...kept.map((r, k) => arrives(r, 2 + k)), gone("ghost", 20)], { cursor: 20 }))]);
    expect(after.records.map((r) => r.id).sort()).toEqual(eleven.map((r) => r.id).sort());
    expect(after.records.every((r) => r.space_id === family)).toBe(true);
    expect(raised(after)).toBeUndefined();
  });
  it("an answer with a family that never turns up is held whole every time, known spaces included, and moves nothing", () => {
    let state = start({ bootstrap: boot({ spaces: [spaces[0]] }) });
    const one = answer(page(personal, [{ ...row("diaper", 1, personal), seq: 1, entity: "record" }], { cursor: 1 }), page(family, [{ ...row("theirs", 1, family), seq: 1, entity: "record" }]));
    for (let n = 0; n < 4; n++) {
      const next = applyChanges(state, one);
      expect(next.unknown).toEqual([family]);
      expect(next.state).toBe(state);
      state = next.state;
    }
    expect(state.records).toEqual([]);
    expect(state.changes).toBeUndefined();
  });
  it("removed spaces and marks in an answer that names an unlisted family aren't applied either", () => {
    const state = start({ bootstrap: boot({ spaces: [spaces[0]] }), changes: { cursor: { [personal]: 1, other: 3 }, access: { [personal]: 1, other: 1 } } });
    const next = applyChanges(state, { ...answer(page(family, [], { reset: true, cursor: 0, has_more: true })), removed_space_ids: ["other"] });
    expect(next.state).toBe(state);
    expect(next.more).toBe(false);
  });
});

describe("#988: the first pass asks from what the first read saw", () => {
  it("seeds each space's access version once, and keeps what a pass already recorded", async () => {
    const { seededAccess } = await import("./changes");
    const boot = { spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "f", kind: "family", role: "caregiver", generation: 2, access_version: 4 }] } as Pick<Bootstrap, "spaces">;
    expect(seededAccess(undefined, boot)).toEqual({ cursor: {}, access: { p: 1, f: 4 } });
    expect(seededAccess({ cursor: { f: 9 }, access: { f: 3 } }, boot)).toEqual({ cursor: { f: 9 }, access: { f: 3, p: 1 } });
  });
  it("lets a reset take back what that read held once the family's access moved on", () => {
    const shown = { ...optimisticRecord({ id: "moment", kind: "journal", title: "Swim", body: "", child_id: null, occurred_at: "2026-11-04T00:00:00Z", data: { moment: true, caregivers: true } }), space_id: "f", generation: 2 };
    const state = { ...emptyState(), bootstrap: { generation: 1, personal_space_id: "p", spaces: [] } as unknown as Bootstrap, records: [shown], changes: { cursor: {}, access: { f: 4 } } } as DeviceState;
    const page = { id: "f", generation: 2, access_version: 5, cursor: 0, items: [], has_more: false, reset: true } as ChangesPage;
    expect(applied(state, { spaces: [page], cursor: { f: 0 }, has_more: false, removed_space_ids: [] } as ChangesAnswer, () => "x").state.records).toEqual([]);
  });
});

describe("#988 round 5: a records read lands only while what she may see is as it was", () => {
  it("merges a normal refresh, and skips one read before an access change", async () => {
    const { readAccessKey, readStillFits } = await import("./changes");
    const spaces = (version: number) => [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "f", kind: "family", role: "caregiver", generation: 2, access_version: version }] as Bootstrap["spaces"];
    const fresh = { spaces: spaces(4) }, key = readAccessKey(fresh);
    const now = (version: number, seen?: number) => ({ bootstrap: { spaces: spaces(version) } as Bootstrap, changes: seen === undefined ? undefined : { cursor: {}, access: { f: seen } } });
    expect(readStillFits(now(4), fresh, key)).toBe(true);
    expect(readStillFits(now(4, 4), fresh, key)).toBe(true);
    // A later bootstrap moved the version on while the read was out.
    expect(readStillFits(now(5), fresh, key)).toBe(false);
    // Or a /changes pass already saw the later version and reset the family: the late read would put the moment back.
    expect(readStillFits(now(4, 5), fresh, key)).toBe(false);
  });
});

it("notifies an editor of the removal retained across a concurrent birth restore", () => {
  const api = {}, seen: string[] = [], kept = new Set<string>();
  const stop = observeRemovals(api, "note", space => seen.push(space));
  const delayed = answer(page(personal, [{ id: "note", seq: 3, removed: true }]));
  const state = keepBirthRemovals(start(), start({ laborArrivalVersion: 1 }), delayed, kept);
  expect(removedFrom(state, personal, "note")).toBe(true);
  expect(seen).toEqual([]);
  reportRemovals(api, delayed, kept);
  expect(seen).toEqual([personal]);
  stop();
});

it("waits for the last page when replaying a move out and back during reset", () => {
  const api = {}, seen: string[] = [];
  const stop = observeRemovals(api, "note", space => seen.push(space));
  const out = answer(page(personal, [{ id: "note", seq: 3, removed: true }], { has_more: true }));
  reportRemovals(api, answer(page(personal, [], { reset: true })));
  reportRemovals(api, out);
  reportRemovals(api, answer(page(family, [])));
  expect(seen).toEqual([]);
  reportRemovals(api, answer(page(personal, [{ ...row("note", 2, personal), entity: "record", seq: 4 }])));
  expect(seen).toEqual([]);
  reportRemovals(api, out);
  reportRemovals(api, answer(page(personal, [])));
  expect(seen).toEqual([personal]);
  stop();
});

it("invalidates a direct read on a committed record deletion before the next page", () => {
  const api = {}, seen: string[] = [];
  const stop = observeRemovals(api, "event", space => seen.push(space));
  const deleted = answer(page(personal, [{ id: "event", seq: 7, entity: "record", removed: true }], { has_more: true }));
  reportRemovals(api, deleted);
  expect(seen).toEqual([personal]);
  const kept = new Set<string>();
  keepBirthRemovals(start(), start({ laborArrivalVersion: 1 }), deleted, kept);
  reportRemovals(api, deleted, kept);
  expect(seen).toEqual([personal, personal]);
  stop();
});

it("removes a cached event on a held partial page only if the cached revision still matches", () => {
  const event = { ...row("event", 1, personal), kind: "event" as const };
  const before = start({ records: [event] });
  const delayed = answer(page(personal, [{ id: event.id, seq: 7, entity: "record", removed: true }], { has_more: true }));
  for (const revision of [1, 2]) {
    const current = { ...event, revision };
    const kept = new Set<string>();
    const after = keepBirthRemovals(before, start({ records: [current], laborArrivalVersion: 1 }), delayed, kept);
    expect(after.records).toEqual(revision === 1 ? [] : [current]);
    expect(kept.has(personal + ":" + event.id)).toBe(revision === 1);
  }
});
