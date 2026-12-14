import { describe, expect, it, vi } from "vitest";
// expo-crypto's own digest, as its web build runs it (WebCrypto), standing in for the native module.
vi.mock("expo-modules-core", () => ({ CodedError: Error, requireNativeModule: () => ({}) }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
import ExpoCryptoWeb from "expo-crypto/build/ExpoCrypto.web";
import { CryptoDigestAlgorithm, CryptoEncoding } from "expo-crypto/build/Crypto.types";
import { birthSyncId, goingHomeWrite, hepBShot, hepBWrite, isGoingHome, ownHepB, reconcileBirth, reconcileBirths, sha256, shotName, undoWindows, longestWait } from "./birth-sync";
import { birthEntries, birthWords, measuredOn } from "./growth-chart";
import { datedOnly, recordedShots } from "./well-visits";
import { bornMeasures } from "./birth-day";
import { emptyState, optimisticRecord, type BabyRecord, type Child, type DeviceState, type HospitalDetails, type Mutation } from "./models";
import { addMutation, fencedState, pendingRecords, withoutBirth, withoutFamily } from "./outbox";
import { queueNews } from "./family-news";
import { sanitizeFamilyAccess } from "./family-access";
import { zonedInstant } from "./tracker";

const child = { id: "11111111-2222-4333-8444-555555555555", name: "Mia", birth_date: "2026-12-08", space_id: "fam", revision: 1,
  details: { weight_at_birth_g: 3402, hospital: { hep_b: true, discharge_weight_g: 3200, discharge_date: "2026-12-10" } } } as unknown as Child;
const hepId = birthSyncId(child.id, "hep_b"), weightId = birthSyncId(child.id, "discharge_weight");
let n = 0;
const random = () => `random-${++n}`;
function phone(timezone: string, hospital: HospitalDetails | null = child.details!.hospital!, role = "parent", records: BabyRecord[] = []): DeviceState {
  return { ...emptyState(), records, bootstrap: { generation: 4, profile: { timezone }, children: [{ ...child, details: { ...child.details, hospital } }],
    spaces: [{ id: "fam", kind: "family", role, generation: 1 }] } } as unknown as DeviceState;
}
const creates = (state: DeviceState) => state.outbox.flatMap((m) => (m.type === "save" ? [m.record] : []));
const noonIn = (day: string, zone: string) => zonedInstant(day, 12, 0, zone).toISOString();
const done = (id: string, applied?: string) => ({ id, child: child.id, ...(applied ? { applied } : {}) });
const landed = (state: DeviceState) => ({ ...state, records: pendingRecords(state).map((row) => ({ ...row, revision: row.revision || 1 })), outbox: [] });

describe("the Birth record's fixed ids", () => {
  it("are SHA-256, byte for byte what expo-crypto gives", async () => {
    for (const text of ["", "abc", `${child.id}:birth:hep_b`, `${child.id}:birth:discharge_weight`, "Håfa ✓ 👶", "x".repeat(200)])
      expect(sha256(text)).toBe(await ExpoCryptoWeb.digestStringAsync(CryptoDigestAlgorithm.SHA256, text, { encoding: CryptoEncoding.HEX }));
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("are UUIDs with the version-4 and variant bits, one per baby and purpose", () => {
    expect(hepId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(weightId).not.toBe(hepId);
    expect(birthSyncId("other", "hep_b")).not.toBe(hepId);
  });
});

describe("reconcileBirth", () => {
  it("makes the same creates on two phones on the same profile, whatever their units, and a second run makes none", () => {
    const one = reconcileBirth(phone("Pacific/Guam"), child.id, random), other = reconcileBirth({ ...phone("Pacific/Guam"), records: [] }, child.id, random);
    expect(creates(one)).toEqual(creates(other));
    expect(creates(one)).toEqual([
      { id: hepId, kind: "custom", title: "Hep B", body: "", child_id: child.id, occurred_at: "2026-12-08T02:00:00.000Z", data: { label: "Shot" } },
      { id: weightId, kind: "growth", title: "Going home", body: "", child_id: child.id, occurred_at: "2026-12-10T02:00:00.000Z", data: { weight: 3.2, weight_unit: "kg" } },
    ]);
    // Tagged, so only these settle quietly on a 409 or 410.
    expect(one.outbox.every((m) => m.type === "save" && m.birth_sync)).toBe(true);
    expect(reconcileBirth(one, child.id, random)).toBe(one);
    expect(reconcileBirth(landed(one), child.id, random)).toEqual(landed(one));
  });
  it("dates them at noon on the profile's clock, so far-east zones keep the day and nothing shows a clock time", () => {
    const kiritimati = creates(reconcileBirth(phone("Pacific/Kiritimati"), child.id, random));
    expect(kiritimati.map((row) => row.occurred_at)).toEqual([noonIn("2026-12-08", "Pacific/Kiritimati"), noonIn("2026-12-10", "Pacific/Kiritimati")]);
    const rows = kiritimati.map((row) => optimisticRecord(row));
    expect(hepBShot(rows, child, "Pacific/Kiritimati")?.id).toBe(hepId);
    expect(datedOnly(rows[1])).toBe(true);
  });
  it("leaves a phone with nothing to do as it was, and never runs for a caregiver, an unlisted family, or before the birth", () => {
    const none = phone("UTC", { place: "GMH" });
    expect(reconcileBirth(none, child.id, random)).toBe(none);
    const caregiver = phone("UTC", undefined, "caregiver");
    expect(reconcileBirth(caregiver, child.id, random)).toBe(caregiver);
    const unlisted = { ...phone("UTC"), bootstrap: { ...phone("UTC").bootstrap!, spaces: [{ id: "personal", kind: "personal", role: "parent", generation: 1 }] } } as unknown as DeviceState;
    expect(reconcileBirth(unlisted, child.id, random)).toBe(unlisted);
    const expecting = { ...phone("UTC"), bootstrap: { ...phone("UTC").bootstrap!, children: [{ ...child, birth_date: null }] } } as DeviceState;
    expect(reconcileBirth(expecting, child.id, random)).toBe(expecting);
  });
  it("makes no weight without the day she went home", () => {
    expect(creates(reconcileBirth(phone("UTC", { discharge_weight_g: 3200 }), child.id, random))).toEqual([]);
  });
  it("never makes a deleted one again from the same details; ticking Hep B again makes a fresh shot that is the record's own", () => {
    const deleted = { ...phone("UTC"), birthSynced: { [hepId]: done(hepId), [weightId]: done(weightId, "3200@2026-12-10") } };
    expect(reconcileBirth(deleted, child.id, random)).toBe(deleted);
    const again = reconcileBirth(deleted, child.id, () => "fresh", { hep_b: true });
    expect(creates(again)).toEqual([expect.objectContaining({ id: "fresh", title: "Hep B" })]);
    expect(again.birthSynced![hepId]).toEqual(done("fresh"));
    expect(ownHepB(again, pendingRecords(again), child.id)?.id).toBe("fresh");
    const moved = reconcileBirth({ ...phone("UTC", { discharge_weight_g: 3300, discharge_date: "2026-12-10" }), birthSynced: deleted.birthSynced }, child.id, () => "new-weight", { weight: true });
    expect(creates(moved)).toEqual([expect.objectContaining({ id: "new-weight", title: "Going home", data: { weight: 3.3, weight_unit: "kg" } })]);
    expect(moved.birthSynced![weightId]).toEqual(done("new-weight", "3300@2026-12-10"));
    // Made again with a random id, it's still the going-home weight, not the birth's.
    expect(isGoingHome(optimisticRecord(creates(moved)[0]))).toBe(true);
  });
  it("edits the going-home entry when an older build changes the details, once, and leaves an edit she made in Growth", () => {
    const first = landed(reconcileBirth(phone("UTC"), child.id, random));
    const older = { ...first, bootstrap: phone("UTC", { hep_b: true, discharge_weight_g: 3300, discharge_date: "2026-12-10" }).bootstrap };
    const patched = reconcileBirth(older, child.id, random), [edit] = patched.outbox as Extract<Mutation, { type: "save" }>[];
    expect(edit).toMatchObject({ birth_sync: true, record: { id: weightId, revision: 1, data: { weight: 3.3, weight_unit: "kg" } } });
    const point = measuredOn(pendingRecords(patched), child, "girls", "weight", "UTC").find((one) => one.record?.id === weightId)!;
    expect(point.shown).toBe(3.3);
    expect(reconcileBirth(patched, child.id, random)).toBe(patched);
    // Refused (409) and dropped: not tried again for the same details.
    expect(reconcileBirth({ ...patched, outbox: [] }, child.id, random)).toEqual({ ...patched, outbox: [] });
    const handEdited = { ...first, records: first.records.map((row) => (row.id === weightId ? { ...row, revision: 2, data: { weight: 7.1, weight_unit: "lb" } } : row)) };
    expect(reconcileBirth(handEdited, child.id, random)).toBe(handEdited);
  });
  it("on a second phone that never saw it, marks an entry she edited and never puts it back (review #2)", () => {
    const edited = { ...optimisticRecord(goingHomeWrite(child, { discharge_weight_g: 3200, discharge_date: "2026-12-10" }, "UTC")), revision: 2, data: { weight: 7.4, weight_unit: "lb" } };
    const second = reconcileBirth({ ...phone("UTC"), records: [edited, optimisticRecord(hepBWrite(child, "2026-12-08", "UTC"))] }, child.id, random);
    expect(second.outbox).toEqual([]);
    expect(second.birthSynced![weightId]).toEqual(done(weightId, "3200@2026-12-10"));
    // One nobody touched, made before an older build changed the details, is still moved.
    const fresh = { ...optimisticRecord(goingHomeWrite(child, { discharge_weight_g: 3100, discharge_date: "2026-12-10" }, "UTC")), revision: 1 };
    expect(creates(reconcileBirth({ ...phone("UTC"), records: [fresh] }, child.id, random)).find((row) => row.id === weightId)).toMatchObject({ data: { weight: 3.2 } });
  });
  it("marks an edit done only once the outbox has taken it (PATCH refused)", () => {
    const first = landed(reconcileBirth(phone("UTC"), child.id, random)),
      elsewhere = { ...first, records: first.records.map((row) => (row.id === weightId ? { ...row, space_id: "left", generation: 9 } : row)),
        bootstrap: phone("UTC", { hep_b: true, discharge_weight_g: 3300, discharge_date: "2026-12-10" }).bootstrap };
    const after = reconcileBirth(elsewhere, child.id, random);
    expect(after.outbox).toEqual([]);
    expect(after.birthSynced![weightId].applied).toBe("3200@2026-12-10");
  });
  it("keeps the entry when the details are cleared, and deletes nothing", () => {
    const first = landed(reconcileBirth(phone("UTC"), child.id, random)), cleared = { ...first, bootstrap: phone("UTC", null).bootstrap };
    expect(reconcileBirth(cleared, child.id, random)).toBe(cleared);
    expect(cleared.records.map((row) => row.id).sort()).toEqual([hepId, weightId].sort());
  });
  it("makes no Hep B shot when one's already on the birth day, counts a shot made on two phones once, and never calls hers its own (review #5)", () => {
    const handMade = { ...optimisticRecord({ id: "typed", kind: "custom", title: "Hepatitis  B", body: "", child_id: child.id, occurred_at: "2026-12-08T02:00:00.000Z", data: { label: "Shot" } }), created_at: "2026-12-08T03:00:00.000Z" };
    const state = reconcileBirth(phone("Pacific/Guam", undefined, "parent", [handMade]), child.id, random);
    expect(creates(state).map((row) => row.title)).toEqual(["Going home"]);
    expect(state.birthSynced![hepId]).toEqual(done(hepId));
    expect(hepBShot([handMade], child, "Pacific/Guam")?.id).toBe("typed");
    expect(ownHepB(state, [handMade], child.id)).toBeUndefined();
    const fixed = { ...optimisticRecord(hepBWrite(child, "2026-12-08", "Pacific/Guam")), created_at: "2026-12-08T05:00:00.000Z" }, both = [handMade, fixed];
    expect(recordedShots(both, child.id, "Pacific/Guam").map((row) => row.id)).toEqual([hepId]);
    expect(ownHepB(state, both, child.id)?.id).toBe(hepId);
    const later = { ...handMade, id: "later", occurred_at: "2027-02-08T02:00:00.000Z" };
    expect(recordedShots([...both, later], child.id, "Pacific/Guam")).toHaveLength(2);
    expect(shotName("Hepatitis B")).toBe("hep b");
  });
});

describe("the background pass never touches a birth that's still settling (review #1)", () => {
  const unborn = { ...child, birth_date: null, details: { weight_at_birth_g: 3402 } } as unknown as Child,
    papers = { hep_b: true, discharge_weight_g: 3200, discharge_date: "2026-12-10" };
  const base = () => ({ ...emptyState(), bootstrap: { generation: 4, profile: { timezone: "UTC" }, children: [unborn], spaces: [{ id: "fam", kind: "family", role: "parent", generation: 1 }],
    reminders: { family_news: true } } }) as unknown as DeviceState;
  // What birth.tsx queues: the birth change with the papers, held birth news, and a held measurement.
  const born = (now: number) => {
    const birth = { id: "birth", generation: 4, type: "child_birth" as const, child_id: child.id, birth_date: "2026-12-08", previous: null, details: { hospital: papers },
      previous_details: { hospital: { hep_b: null, discharge_weight_g: null, discharge_date: null } } };
    return { birth, state: queueNews(addMutation(base(), birth), { id: "news", news: "birth", child_id: child.id, to: ["leon"], queued_at: new Date(now).toISOString(), hold_until: new Date(now + 8500).toISOString() }) };
  };
  it("an offline birth with papers, then Undo, leaves no shot, no weight and no mark", () => {
    const now = Date.parse("2026-12-08T03:00:00Z"), { birth, state } = born(now);
    const during = reconcileBirths(state, random, now);
    expect(creates(during)).toEqual([]);
    // Read on its own, the background reconcile sees only the babies the API has, never a birth still queued here.
    expect(reconcileBirth(state, child.id, random)).toBe(state);
    expect(during.birthSynced).toBeUndefined();
    const undone = withoutBirth({ ...during, outbox: during.outbox.filter((m) => m.id !== birth.id), pendingNews: [] }, birth);
    const after = reconcileBirths(undone, random, now + 60_000);
    expect(creates(after)).toEqual([]);
    expect(after.birthSynced).toBeUndefined();
  });
  it("waits out the Undo window after the birth has reached the API, then makes them", () => {
    const now = Date.parse("2026-12-08T03:00:00Z"), landedBirth = { ...base(), bootstrap: { ...base().bootstrap!, children: [{ ...child, details: { ...child.details, hospital: papers } }] } } as DeviceState,
      seen = new Map([[child.id, 1000]]);
    expect(reconcileBirths(landedBirth, random, now, undoWindows(seen, 6000, 20_500).recent)).toBe(landedBirth);
    const held = { ...landedBirth, outbox: [{ id: "g", generation: 4, type: "save" as const, files: [], held_create: true, hold_until: new Date(now + 8000).toISOString(),
      record: { id: "growth", kind: "growth" as const, title: "Growth", body: "", child_id: child.id, occurred_at: "2026-12-08T01:00:00.000Z", data: { weight: 3.4, weight_unit: "kg" } } }] };
    expect(creates(reconcileBirths(held, random, now + 5000))).toHaveLength(1);
    expect(creates(reconcileBirths(landedBirth, random, now, undoWindows(seen, 22_000, 20_500).recent)).map((row) => row.id)).toEqual([hepId, weightId]);
  });
});

describe("the Undo window's clock (D4 review round 2)", () => {
  it("counts on the monotonic clock it's given, drops what's past it, and says when to look again", () => {
    const seen = new Map([["a", 1000], ["b", 10_000], ["old", -50_000]]);
    const first = undoWindows(seen, 5000, 20_500);
    expect([...first.recent].sort()).toEqual(["a", "b"]);
    expect(first.wait).toBe(16_550);
    expect([...seen.keys()].sort()).toEqual(["a", "b"]);
    expect(undoWindows(seen, 30_600, 20_500)).toEqual({ recent: new Set(), wait: undefined });
    expect(seen.size).toBe(0);
  });
  it("never waits longer than a minute, or less than nothing", () => {
    expect(undoWindows(new Map([["a", 1e12]]), 0, 20_500).wait).toBe(longestWait);
    expect(undoWindows(new Map([["a", 0]]), 20_499.99, 20_500).wait).toBeGreaterThan(0);
  });
});

describe("what this phone made goes with the baby (follow-ups)", () => {
  it("is let go when its family is left, its generation moves on, or its access goes", () => {
    const state = { ...reconcileBirth(phone("UTC"), child.id, random), outbox: [], birthLookupPending: [child.id] }, mine = { [hepId]: done(hepId) };
    expect(state.birthSynced).toBeDefined();
    expect(withoutFamily(state, "fam", random).birthSynced).toBeUndefined();
    expect(fencedState({ ...state, birthSynced: mine }, { generation: 5, spaces: [] } as never).birthSynced).toBeUndefined();
    const gone = sanitizeFamilyAccess({ ...state, birthSynced: mine, bootstrap: { ...state.bootstrap!, spaces: [], children: [] } } as DeviceState, { strict: true });
    expect(gone.birthSynced).toBeUndefined();
    expect(gone.birthLookupPending).toEqual([]);
    expect(withoutFamily(state, "fam", random).birthLookupPending).toEqual([]);
    const kept = sanitizeFamilyAccess({ ...state, birthSynced: mine }, { strict: true });
    expect(kept.birthSynced).toEqual(mine);
    expect(kept.birthLookupPending).toEqual([child.id]);
  });
});

describe("At birth stays the birth measurement", () => {
  const sameDay = { discharge_weight_g: 3100, discharge_date: "2026-12-08" };
  const rows = [optimisticRecord(goingHomeWrite(child, sameDay, "UTC"))];
  it("with the going-home weight on the birth day, the chart still draws At birth from the details and labels the other going home", () => {
    expect(isGoingHome(rows[0])).toBe(true);
    expect(birthEntries(rows, child, "UTC")).toEqual([]);
    const points = measuredOn(rows, child, "girls", "weight", "UTC");
    expect(points.map((point) => [point.atBirth ?? false, point.goingHome ?? false, point.shown])).toEqual([[true, false, 3.402], [false, true, 3.1]]);
    // The birth weight from the details (3402 g), in the units her logs use, never the going-home 3.1 kg.
    expect(birthWords(child, rows, "UTC", rows)).toEqual(["3.4 kg"]);
  });
  it("a hand-logged growth entry on the birth day still stands for the birth", () => {
    const logged = optimisticRecord({ id: "logged", kind: "growth", title: "Growth", body: "", child_id: child.id, occurred_at: "2026-12-08T12:00:00.000Z", data: { weight: 3.4, weight_unit: "kg" } });
    expect(birthEntries([logged, ...rows], child, "UTC").map((row) => row.id)).toEqual(["logged"]);
    expect(measuredOn([logged, ...rows], child, "girls", "weight", "UTC").some((point) => point.atBirth)).toBe(false);
  });
  it("the birth day's measurement on Today's welcome is the birth's, not the going-home weight (review #6)", () => {
    expect(bornMeasures(rows, child, "UTC")).toEqual(["About 7 lb 8 oz · 3,402 g"]);
    const logged = optimisticRecord({ id: "logged", kind: "growth", title: "Growth", body: "", child_id: child.id, occurred_at: "2026-12-08T14:00:00.000Z", data: { weight: 3.4, weight_unit: "kg" } });
    expect(bornMeasures([...rows, logged], child, "UTC")).toEqual(["About 7 lb 8 oz · 3,400 g"]);
  });
  it("is in the outbox like any entry", () => {
    const state = addMutation(phone("UTC"), { id: "m", generation: 4, type: "save", record: goingHomeWrite(child, sameDay, "UTC"), files: [] });
    expect(pendingRecords(state).filter(isGoingHome)).toHaveLength(1);
  });
});
