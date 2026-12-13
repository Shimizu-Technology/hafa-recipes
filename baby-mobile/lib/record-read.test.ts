import { describe, expect, it, vi } from "vitest";
import { applyChanges, confirmedBirthRestore, confirmedLaborRemoval, type ChangesAnswer, type ChangesPage } from "./changes";
import { ApiError } from "./api";
import { emptyState, optimisticRecord, type BabyRecord, type Bootstrap, type DeviceState } from "./models";
import { readRecord } from "./record-read";

const personal = "p0000000-0000-0000-0000-000000000000";
const boot = (access_version = 1): Bootstrap => ({ generation: 1, ai_available: false, children: [],
  profile: { display_name: "", timezone: "UTC", ai_consent: false }, personal_space_id: personal,
  spaces: [{ id: personal, kind: "personal", role: "parent", generation: 1, access_version }] });
const arrival = (revision = 1): BabyRecord => ({ ...optimisticRecord({ id: "arrival", kind: "journal", title: "", body: "At the hospital",
  child_id: null, occurred_at: "2026-12-01T00:00:00.000Z", data: { birth_step: "checked_in" } }), revision, space_id: personal, generation: 1 });
const diaper = (revision = 1): BabyRecord => ({ ...optimisticRecord({ id: "diaper", kind: "diaper", title: "", body: "",
  child_id: null, occurred_at: "2026-12-01T00:00:00.000Z", data: { type: "wet" } }), revision, space_id: personal, generation: 1 });
const page = (items: ChangesPage["items"], extra: Partial<ChangesPage> = {}): ChangesPage =>
  ({ id: personal, generation: 1, access_version: 1, cursor: 9, has_more: false, reset: false, items, ...extra });
const answer = (p: ChangesPage): ChangesAnswer => ({ spaces: [p], cursor: { [personal]: p.cursor }, has_more: p.has_more, removed_space_ids: [] });
const gone = () => new ApiError("Not found", 404);

/** A phone whose single-record reads answer only when the test says so. */
function phone(state: DeviceState) {
  const answers: { resolve: (row: BabyRecord) => void; reject: (e: unknown) => void }[] = [];
  const b = {
    state,
    latest: () => b.state,
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); }),
    api: { lease: () => 1, record: vi.fn(() => new Promise<BabyRecord>((resolve, reject) => answers.push({ resolve, reject }))) },
  };
  const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  return { b, answers, settle };
}
const start = (records: BabyRecord[] = []): DeviceState =>
  ({ ...emptyState(), records, bootstrap: boot(), changes: { cursor: { [personal]: 5 }, access: { [personal]: 1 } } });

describe("a delayed single-entry read (#1114)", () => {
  it.each([false, true])("rechecks a labor step read across local restore (already removed: %s)", async removed => {
    const { b, answers, settle } = phone(start());
    const remove = () => { b.state = { ...b.state, ...confirmedLaborRemoval(b.state, arrival()) }; };
    if (removed) remove();
    const read = readRecord(b, "arrival");
    if (!removed) remove();
    const restored = arrival(3);
    b.state = confirmedBirthRestore(b.state, b.state, restored);
    answers[0].resolve(arrival());
    await settle();
    expect(b.state.records).toEqual([restored]);
    expect(b.api.record).toHaveBeenCalledTimes(2);
    answers[1].resolve(restored);
    await expect(read).resolves.toBe(true);
    expect(b.state.records).toEqual([restored]);
  });

  it.each([false, true])("preserves a newer cached revision during restore (partial: %s)", cache_partial => {
    const newer = { ...arrival(4), cache_partial };
    const state = start([newer]);
    expect(confirmedBirthRestore(state, state, arrival(3)).records).toEqual([newer]);
  });

  it.each(["remote", "local"])("keeps a Birth record hidden after %s deletion until the feed restores it", async (source) => {
    const birth: BabyRecord = { ...arrival(), id: "birth", kind: "event", child_id: "child",
      data: { birth_record: true, category: "other", all_day: true, timezone: "UTC" } };
    const { b, answers, settle } = phone(start());
    const read = readRecord(b, birth.id);
    b.state = source === "remote"
      ? applyChanges(b.state, answer(page([{ id: birth.id, seq: 9, removed: true }])), () => "id").state
      : { ...b.state, ...confirmedLaborRemoval(b.state, birth) };
    answers[0].resolve(birth);
    await settle();
    expect(b.state.records).toEqual([]);
    answers[1].resolve(birth);
    await expect(read).resolves.toBe(false);
    expect(b.state.records).toEqual([]);

    const restored = { ...birth, revision: 3 };
    b.state = applyChanges(b.state, answer(page([{ ...restored, seq: 10, entity: "record" }], { cursor: 10 })), () => "id").state;
    const reopen = readRecord(b, birth.id);
    answers[2].resolve(restored);
    await expect(reopen).resolves.toBe(true);
    expect(b.state.records).toEqual([restored]);
  });

  it("doesn't put back an arrival her own delete confirmed while it was in flight", async () => {
    const { b, answers, settle } = phone(start());
    const read = readRecord(b, "arrival");
    // The delete is confirmed before the older read answers.
    b.state = { ...b.state, ...confirmedLaborRemoval(b.state, arrival()) };
    answers[0].resolve(arrival());
    await settle();
    expect(b.state.records).toEqual([]);
    // It asks once more, and the service now says it's gone.
    expect(b.api.record).toHaveBeenCalledTimes(2);
    answers[1].reject(gone());
    await expect(read).rejects.toMatchObject({ status: 404 });
    expect(b.state.records).toEqual([]);
  });

  it("doesn't put back an arrival the feed removed, even if the second read is also older", async () => {
    const { b, answers, settle } = phone(start([arrival()]));
    const read = readRecord(b, "arrival");
    b.state = applyChanges(b.state, answer(page([{ id: "arrival", seq: 9, removed: true }])), () => "id").state;
    answers[0].resolve(arrival());
    await settle();
    answers[1].resolve(arrival());
    // The removal stands until the feed itself returns it.
    await expect(read).resolves.toBe(false);
    expect(b.state.records).toEqual([]);
  });

  it("doesn't put back an arrival a feed reset evicted", async () => {
    const { b, answers, settle } = phone(start([arrival()]));
    const read = readRecord(b, "arrival");
    b.state = applyChanges(b.state, answer(page([], { reset: true, cursor: 0, has_more: true })), () => "id").state;
    answers[0].resolve(arrival());
    await settle();
    expect(b.state.records).toEqual([]);
    answers[1].reject(gone());
    await expect(read).rejects.toBeInstanceOf(ApiError);
    expect(b.state.records).toEqual([]);
  });

  it("shows an arrival again once the ordered feed restores it", async () => {
    const { b, answers } = phone(start([arrival()]));
    b.state = applyChanges(b.state, answer(page([{ id: "arrival", seq: 9, removed: true }])), () => "id").state;
    b.state = applyChanges(b.state, answer(page([{ ...arrival(3), seq: 10, entity: "record" }], { cursor: 10 })), () => "id").state;
    const read = readRecord(b, "arrival");
    answers[0].resolve(arrival(3));
    await expect(read).resolves.toBe(true);
    expect(b.state.records.map((row) => [row.id, row.revision])).toEqual([["arrival", 3]]);
  });

  it("keeps a newer copy the feed brought while the read was in flight", async () => {
    const { b, answers } = phone(start());
    const read = readRecord(b, "diaper");
    b.state = { ...b.state, records: [diaper(5)] };
    answers[0].resolve(diaper(3));
    await expect(read).resolves.toBe(true);
    expect(b.state.records.map((row) => row.revision)).toEqual([5]);
  });

  it("asks again after what she may see changed, and stops with Try again if it keeps changing", async () => {
    const { b, answers, settle } = phone(start());
    const read = readRecord(b, "diaper");
    b.state = { ...b.state, changes: { ...b.state.changes!, access: { [personal]: 2 } } };
    answers[0].resolve(diaper());
    await settle();
    expect(b.state.records).toEqual([]);
    b.state = { ...b.state, changes: { ...b.state.changes!, access: { [personal]: 3 } } };
    answers[1].resolve(diaper());
    await expect(read).rejects.toThrow("Try again");
    expect(b.state.records).toEqual([]);
  });

  it("still shows other entries when a labor change lands during the read", async () => {
    const { b, answers } = phone(start([arrival()]));
    const read = readRecord(b, "diaper");
    b.state = applyChanges(b.state, answer(page([{ id: "arrival", seq: 9, removed: true }])), () => "id").state;
    answers[0].resolve(diaper());
    await expect(read).resolves.toBe(true);
    expect(b.api.record).toHaveBeenCalledTimes(1);
    expect(b.state.records.map((row) => row.id)).toEqual(["diaper"]);
  });

  it("leaves everything alone once the screen has closed", async () => {
    const { b, answers } = phone(start());
    let open = true;
    const read = readRecord(b, "diaper", () => open);
    open = false;
    answers[0].resolve(diaper());
    await read;
    expect(b.commit).not.toHaveBeenCalled();
  });
});

it.each([true, false])("keeps an arrival read across an unrelated diaper removal (cached: %s)", async cached => {
  const { b, answers, settle } = phone(start(cached ? [diaper()] : []));
  const read = readRecord(b, "arrival");
  b.state = applyChanges(b.state, answer(page([{ id: "diaper", seq: 9, removed: true }])), () => "id").state;
  const received = arrival(); answers[0].resolve(received);
  await settle();
  expect(b.api.record).toHaveBeenCalledTimes(1);
  await expect(read).resolves.toBe(true);
  expect(b.state.records).toEqual([received]);
});

it.each(["event", "journal"] as const)("keeps an uncached %s detail across another labor step's edit", async kind => {
  const target: BabyRecord = kind === "event" ? { ...arrival(), id: "birth", kind, child_id: "child", data: { birth_record: true } } : arrival();
  const { b, answers, settle } = phone(start());
  const read = readRecord(b, target.id);
  b.state = applyChanges(b.state, answer(page([{ ...arrival(2), id: "other", entity: "record", seq: 9 }])), () => "id").state;
  answers[0].resolve(target);
  await settle();
  expect(b.api.record).toHaveBeenCalledTimes(1);
  await expect(read).resolves.toBe(true);
  expect(b.state.records).toContainEqual(target);
});
