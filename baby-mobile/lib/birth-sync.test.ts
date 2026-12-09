import { describe, expect, it, vi } from "vitest";
// expo-crypto's own digest, as its web build runs it (WebCrypto), standing in for the native module.
vi.mock("expo-modules-core", () => ({ CodedError: Error, requireNativeModule: () => ({}) }));
import ExpoCryptoWeb from "expo-crypto/build/ExpoCrypto.web";
import { CryptoDigestAlgorithm, CryptoEncoding } from "expo-crypto/build/Crypto.types";
import { birthSyncId, goingHomeWrite, hepBShot, hepBWrite, isGoingHome, reconcileBirth, sha256 } from "./birth-sync";
import { birthEntries, birthWords, measuredOn } from "./growth-chart";
import { recordedShots } from "./well-visits";
import { emptyState, optimisticRecord, type BabyRecord, type Child, type DeviceState, type HospitalDetails, type Mutation } from "./models";
import { addMutation, pendingRecords } from "./outbox";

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
  it("makes the same creates on two phones, whatever their clocks, and a second run makes none", () => {
    const guam = reconcileBirth(phone("Pacific/Guam"), child.id, random), denver = reconcileBirth(phone("America/Denver"), child.id, random);
    expect(creates(guam)).toEqual(creates(denver));
    expect(creates(guam)).toEqual([
      { id: hepId, kind: "custom", title: "Hep B", body: "", child_id: child.id, occurred_at: "2026-12-08T12:00:00.000Z", data: { label: "Shot" } },
      { id: weightId, kind: "growth", title: "Growth", body: "", child_id: child.id, occurred_at: "2026-12-10T12:00:00.000Z", data: { weight: 3.2, weight_unit: "kg" } },
    ]);
    expect(reconcileBirth(guam, child.id, random)).toBe(guam);
    expect(reconcileBirth(landed(guam), child.id, random)).toEqual(landed(guam));
  });
  it("leaves a phone with nothing to do as it was, and never runs for a caregiver or before the birth", () => {
    const none = phone("UTC", { place: "GMH" });
    expect(reconcileBirth(none, child.id, random)).toBe(none);
    const caregiver = phone("UTC", undefined, "caregiver");
    expect(reconcileBirth(caregiver, child.id, random)).toBe(caregiver);
    const expecting = { ...phone("UTC"), bootstrap: { ...phone("UTC").bootstrap!, children: [{ ...child, birth_date: null }] } } as DeviceState;
    expect(reconcileBirth(expecting, child.id, random)).toBe(expecting);
  });
  it("makes no weight without the day she went home", () => {
    expect(creates(reconcileBirth(phone("UTC", { discharge_weight_g: 3200 }), child.id, random))).toEqual([]);
  });
  it("never makes a deleted one again from the same details; ticking Hep B again makes a fresh shot", () => {
    const deleted = { ...phone("UTC"), birthSynced: { [hepId]: { id: hepId }, [weightId]: { id: weightId, applied: "3200@2026-12-10" } } };
    expect(reconcileBirth(deleted, child.id, random)).toBe(deleted);
    const again = reconcileBirth(deleted, child.id, () => "fresh", { hep_b: true });
    expect(creates(again)).toEqual([expect.objectContaining({ id: "fresh", title: "Hep B" })]);
    // A weight she changed after deleting it comes back as a new entry, and edits from then on go to that one.
    const changed = reconcileBirth(phone("UTC", { discharge_weight_g: 3300, discharge_date: "2026-12-10" }), child.id, random);
    const moved = reconcileBirth({ ...phone("UTC", { discharge_weight_g: 3300, discharge_date: "2026-12-10" }), birthSynced: deleted.birthSynced }, child.id, () => "new-weight", { weight: true });
    expect(creates(changed)).toHaveLength(1);
    expect(creates(moved)).toEqual([expect.objectContaining({ id: "new-weight", data: { weight: 3.3, weight_unit: "kg" } })]);
    expect(moved.birthSynced![weightId]).toEqual({ id: "new-weight", applied: "3300@2026-12-10" });
  });
  it("edits the going-home entry when an older build changes the details, once, and leaves an edit she made in Growth", () => {
    const first = landed(reconcileBirth(phone("UTC"), child.id, random));
    const older = { ...first, bootstrap: phone("UTC", { hep_b: true, discharge_weight_g: 3300, discharge_date: "2026-12-10" }).bootstrap };
    const patched = reconcileBirth(older, child.id, random), [edit] = patched.outbox as Extract<Mutation, { type: "save" }>[];
    expect(edit.record).toMatchObject({ id: weightId, revision: 1, data: { weight: 3.3, weight_unit: "kg" }, occurred_at: "2026-12-10T12:00:00.000Z" });
    // The chart point moves.
    const point = measuredOn(pendingRecords(patched), child, "girls", "weight", "UTC").find((one) => one.record?.id === weightId)!;
    expect(point.shown).toBe(3.3);
    expect(reconcileBirth(patched, child.id, random)).toBe(patched);
    // Refused (409) and dropped: not tried again for the same details.
    expect(reconcileBirth({ ...patched, outbox: [] }, child.id, random)).toEqual({ ...patched, outbox: [] });
    const handEdited = { ...first, records: first.records.map((row) => (row.id === weightId ? { ...row, data: { weight: 7.1, weight_unit: "lb" } } : row)) };
    expect(reconcileBirth(handEdited, child.id, random)).toBe(handEdited);
  });
  it("keeps the entry when the details are cleared, and deletes nothing", () => {
    const first = landed(reconcileBirth(phone("UTC"), child.id, random)), cleared = { ...first, bootstrap: phone("UTC", null).bootstrap };
    expect(reconcileBirth(cleared, child.id, random)).toBe(cleared);
    expect(cleared.records.map((row) => row.id).sort()).toEqual([hepId, weightId].sort());
  });
  it("makes no Hep B shot when one's already on the birth day, and counts a shot made on two phones once", () => {
    const handMade = { ...optimisticRecord({ id: "typed", kind: "custom", title: "hep  B", body: "", child_id: child.id, occurred_at: "2026-12-08T02:00:00.000Z", data: { label: "Shot" } }), created_at: "2026-12-08T03:00:00.000Z" };
    const state = reconcileBirth(phone("Pacific/Guam", undefined, "parent", [handMade]), child.id, random);
    expect(creates(state).map((row) => row.title)).toEqual(["Growth"]);
    expect(state.birthSynced![hepId]).toEqual({ id: hepId });
    // The other phone's fixed-id Hep B, made before it saw this one: both stay, and count once, the newest kept.
    const fixed = { ...optimisticRecord(hepBWrite(child, "2026-12-08")), created_at: "2026-12-08T05:00:00.000Z" }, both = [handMade, fixed];
    expect(recordedShots(both, child.id, "Pacific/Guam").map((row) => row.id)).toEqual([hepId]);
    expect(hepBShot(both, child, "Pacific/Guam")!.id).toBe(hepId);
    const later = { ...handMade, id: "later", occurred_at: "2027-02-08T02:00:00.000Z" };
    expect(recordedShots([...both, later], child.id, "Pacific/Guam")).toHaveLength(2);
  });
  it("is refused by the outbox for a family this phone doesn't hold, and then isn't marked done", () => {
    const gone = { ...phone("UTC"), bootstrap: { ...phone("UTC").bootstrap!, spaces: [{ id: "personal", kind: "personal", role: "owner", generation: 1 }] } } as unknown as DeviceState;
    const after = reconcileBirth(gone, child.id, random);
    expect(after.outbox).toEqual([]);
    expect(after.birthSynced ?? {}).toEqual({});
  });
});

describe("At birth stays the birth measurement", () => {
  const sameDay = { discharge_weight_g: 3100, discharge_date: "2026-12-08" };
  const rows = [optimisticRecord(goingHomeWrite(child, sameDay))];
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
  it("is in the outbox like any entry", () => {
    const state = addMutation(phone("UTC"), { id: "m", generation: 4, type: "save", record: goingHomeWrite(child, sameDay), files: [] });
    expect(pendingRecords(state).filter(isGoingHome)).toHaveLength(1);
  });
});
