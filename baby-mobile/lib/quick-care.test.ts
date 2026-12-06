import { describe, expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
import { bottleStart, careWrite, changeUnit, lastAmountUnit, logCare, deleteAnyway, endSleep, keepChanged, pumpStart, pumpStep, removeCare, stepAmount, takeBack } from "./quick-care";
import { addMutation, advancePending, keepHeldDraft, noticeTitle, pendingRecords, withDeleteQuestion, withGoneSave, withoutFamily } from "./outbox";
import { purgeEndedFamilies } from "./contacts";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type Mutation } from "./models";

function account() {
  const b = {
    state: { ...emptyState(), bootstrap: { generation: 3, active: true, ai_available: false, children: [],
      profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState,
    queue: async (m: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; },
    commit: async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); },
    sync: async () => undefined,
  };
  return b;
}

it("cancels an unsynced one-tap log locally through ordered outbox changes", async () => {
  const b = account();
  const undo = await logCare(b, careWrite("diaper", "baby", { type: "wet" }));
  expect(pendingRecords(b.state).map((r) => r.kind)).toEqual(["diaper"]);
  await undo();
  expect(pendingRecords(b.state)).toEqual([]);
  expect(b.state.outbox.map((m) => m.type)).toEqual(["save", "delete"]);
  // When the save syncs first, the queued delete carries the revision it produced.
  const saved = b.state.outbox[0] as Extract<Mutation, { type: "save" }>;
  const server = { ...saved.record, revision: 1, created_at: "", updated_at: "" } as BabyRecord;
  expect((advancePending(b.state.outbox[1], saved, server) as Extract<Mutation, { type: "delete" }>).record.revision).toBe(1);
});

it("ends a sleep with only end_at, held while Undo shows, and Undo takes it back before it goes", async () => {
  vi.useFakeTimers({ now: new Date("2026-10-20T10:00:00.000Z") });
  const b = account(),
    open = { ...careWrite("sleep", "baby", {}, new Date("2026-10-20T08:00:00.000Z")), revision: 4, created_at: "", updated_at: "" } as BabyRecord;
  b.state = { ...b.state, records: [open] };
  const id = await endSleep(b, open, "2026-10-20T10:00:00.000Z", 6500);
  expect(b.state.outbox[0]).toMatchObject({ id, type: "save", sleep_end: true, hold_until: "2026-10-20T10:00:06.500Z", generation: 3,
    record: { revision: 4, occurred_at: "2026-10-20T08:00:00.000Z", data: { end_at: "2026-10-20T10:00:00.000Z" } } });
  expect(await takeBack(b, [id])).toBe(true);
  expect(b.state.outbox).toEqual([]);
  expect(pendingRecords(b.state)[0]).toEqual(open);
  vi.useRealTimers();
});

it("won't take back an End once it's sent, refused, or the other phone's end stood instead, and queues nothing behind it", async () => {
  const b = account(), open = { ...careWrite("sleep", "baby", {}), revision: 4, created_at: "", updated_at: "" } as BabyRecord;
  b.state = { ...b.state, records: [open] };
  const id = await endSleep(b, open, "2026-10-20T10:00:00.000Z", 6500);
  for (const change of [{ sent: true }, { conflict: true, error: "Changed" }]) {
    const before = b.state.outbox;
    b.state = { ...b.state, outbox: before.map((m) => ({ ...m, ...change })) };
    expect(await takeBack(b, [id])).toBe(false);
    expect(b.state.outbox).toHaveLength(1);
    b.state = { ...b.state, outbox: before };
  }
  b.state = { ...b.state, outbox: [] };
  expect(await takeBack(b, [id])).toBe(false);
  expect(b.state.outbox).toEqual([]);
});

it("removes an already-synced log at the revision the server returned", async () => {
  const b = account();
  const write = careWrite("feeding", "baby", { method: "breast", side: "left" });
  const undo = await logCare(b, write);
  // The save syncs before Undo is tapped.
  b.state = { ...b.state, outbox: [], records: [{ ...write, revision: 1, created_at: "", updated_at: "" } as BabyRecord] };
  await undo();
  const removed = b.state.outbox[0] as Extract<Mutation, { type: "delete" }>;
  expect(removed.type).toBe("delete");
  expect(removed.record.revision).toBe(1);
});

it("applies an alongside change in the same write as the save, or neither", async () => {
  const b = account();
  b.state = { ...b.state, selectedChild: "kept" };
  await logCare(b, careWrite("feeding", "baby", { method: "breast" }), (state) => ({ ...state, selectedChild: "changed" }));
  expect(b.state.selectedChild).toBe("changed");
  expect(b.state.outbox).toHaveLength(1);
  await expect(
    logCare(b, careWrite("feeding", "baby", { method: "breast" }), () => {
      throw Error("already ended");
    })
  ).rejects.toThrow("already ended");
  expect(b.state.outbox).toHaveLength(1);
});

describe("which unit an amount starts in", () => {
  const log = (kind: "feeding" | "pumping", unit: "oz" | "ml", amount: number, child = "baby", at = "2026-11-03T00:00:00.000Z") =>
    optimisticRecord({ id: `${kind}-${unit}-${at}-${child}`, kind, title: "", body: "", child_id: child, occurred_at: at, data: { ...(kind === "feeding" ? { method: "bottle" } : {}), amount, unit } });
  it("is ounces before anything's logged", () => {
    expect(bottleStart([], "baby")).toMatchObject({ unit: "oz", amount: 3, fromLast: false });
    expect(pumpStart([], "baby")).toMatchObject({ unit: "oz", amount: 3, fromLast: false });
  });
  it("is the last one's, for a bottle or for pumping", () => {
    expect(bottleStart([log("feeding", "ml", 120)], "baby")).toMatchObject({ unit: "ml", amount: 120, fromLast: true });
    expect(pumpStart([log("pumping", "ml", 60)], "baby")).toMatchObject({ unit: "ml", amount: 60, fromLast: true });
  });
  it("carries over from the other when one has no history, or from another baby", () => {
    expect(bottleStart([], "baby", "ml")).toMatchObject({ unit: "ml", amount: 90, fromLast: false });
    expect(pumpStart([], "baby", "ml")).toMatchObject({ unit: "ml", amount: 90, fromLast: false });
    expect(bottleStart([log("feeding", "oz", 4)], "baby", "ml")).toMatchObject({ unit: "oz", amount: 4 });
  });
  it("finds the unit she last used, across bottles, pumping and babies", () => {
    expect(lastAmountUnit([])).toBeUndefined();
    expect(lastAmountUnit([log("feeding", "oz", 4, "baby", "2026-11-01T00:00:00.000Z"), log("pumping", "ml", 60, "sister", "2026-11-02T00:00:00.000Z")])).toBe("ml");
  });
  it("converts sensibly both ways, and comes back to where it started", () => {
    const there = changeUnit({ amount: 3, unit: "oz" });
    expect(there).toMatchObject({ amount: 90, unit: "ml" });
    expect(changeUnit(there)).toEqual({ amount: 3, unit: "oz" });
    expect(changeUnit({ amount: 4.5, unit: "oz" })).toMatchObject({ amount: 140, unit: "ml" });
    expect(changeUnit({ amount: 2.25, unit: "oz" }, pumpStep).amount % 5).toBe(0);
    expect(changeUnit(changeUnit({ amount: 2.25, unit: "oz" }, pumpStep), pumpStep)).toEqual({ amount: 2.25, unit: "oz" });
  });
  it.each([
    [10, undefined], [5, undefined], [5, pumpStep], [10, pumpStep], [7, pumpStep], [15, undefined],
  ])("switching twice gives back %s mL exactly", (amount, steps) => {
    const there = changeUnit({ amount, unit: "ml" }, steps);
    expect(there.unit).toBe("oz");
    expect(changeUnit(there, steps)).toEqual({ amount, unit: "ml" });
  });
  it("is stable however many times she switches", () => {
    let choice: ReturnType<typeof changeUnit> = { amount: 10, unit: "ml" };
    for (let n = 0; n < 6; n++) choice = changeUnit(choice);
    expect(choice).toEqual({ amount: 10, unit: "ml" });
  });
  it("a step counts from what's on screen, and leaves nothing to restore", () => {
    const there = changeUnit({ amount: 10, unit: "ml" });
    const stepped = { amount: stepAmount(there, 1), unit: there.unit };
    expect(stepped).toEqual({ amount: 1, unit: "oz" });
    expect(changeUnit(stepped)).toMatchObject({ amount: 30, unit: "ml" });
  });
});

describe("deleting a log with Undo", () => {
  const deletes = (state: DeviceState) => state.outbox.filter((m) => m.type === "delete") as Extract<Mutation, { type: "delete" }>[];
  it("removes an unsynced log at once, held while Undo shows, and Undo puts it back with its save still queued", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-04T17:00:00.000Z") });
    const b = account(), write = careWrite("diaper", "baby", { type: "wet" });
    await logCare(b, write);
    const local = pendingRecords(b.state)[0];
    const undo = await removeCare(b, local, 6500);
    expect(pendingRecords(b.state)).toEqual([]);
    expect(deletes(b.state)[0].hold_until).toBe("2026-11-04T17:00:06.500Z");
    vi.advanceTimersByTime(6000);
    await undo();
    expect(b.state.outbox.map((m) => m.type)).toEqual(["save"]);
    expect(pendingRecords(b.state)).toEqual([expect.objectContaining({ id: write.id, data: { type: "wet" } })]);
    vi.useRealTimers();
  });
  it("removes a synced shared log the same way, and Undo restores it untouched without asking the API", async () => {
    const b = account(), shared = { ...careWrite("feeding", "baby", { method: "bottle", amount: 3, unit: "oz" }), revision: 4, created_at: "", updated_at: "", space_id: "family" } as BabyRecord;
    b.state = { ...b.state, records: [shared] };
    const undo = await removeCare(b, shared, 6500);
    expect(pendingRecords(b.state)).toEqual([]);
    expect(deletes(b.state)[0].record.revision).toBe(4);
    await undo();
    expect(b.state.outbox).toEqual([]);
    expect(pendingRecords(b.state)).toEqual([shared]);
  });
  it("won't take back a delete whose request has begun or whose hold has ended, so nothing comes back that the API removed", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-04T17:00:00.000Z") });
    const b = account(), row = { ...careWrite("sleep", "baby", {}), revision: 2, created_at: "", updated_at: "" } as BabyRecord;
    b.state = { ...b.state, records: [row] };
    const sent = await removeCare(b, row, 6500);
    b.state = { ...b.state, outbox: b.state.outbox.map((m) => (m.type === "delete" ? { ...m, sent: true } : m)) };
    await expect(sent()).rejects.toThrow("already deleted");
    expect(deletes(b.state)).toHaveLength(1);
    b.state = { ...b.state, outbox: [] };
    const late = await removeCare(b, row, 6500);
    vi.advanceTimersByTime(6500);
    await expect(late()).rejects.toThrow("already deleted");
    expect(deletes(b.state)).toHaveLength(1);
    vi.useRealTimers();
  });
});

describe("Still delete? after the other phone changed a log", () => {
  const theirs = (row: BabyRecord) => ({ ...row, revision: 6, body: "Changed on the other phone" });
  async function asked() {
    const b = account(), row = { ...careWrite("diaper", "baby", { type: "wet" }), revision: 5, created_at: "", updated_at: "" } as BabyRecord;
    b.state = { ...b.state, records: [row] };
    await removeCare(b, row, 6500, "Diaper");
    const change = b.state.outbox[0] as Extract<Mutation, { type: "delete" }>;
    b.state = withDeleteQuestion({ ...b.state, outbox: [{ ...change, sent: true }] }, change, theirs(row));
    return { b, row, change };
  }
  it("shows the log again with their change while it asks", async () => {
    const { b, row } = await asked();
    expect(pendingRecords(b.state)).toEqual([theirs(row)]);
    expect(b.state.outbox[0]).toMatchObject({ conflict: true, changed_elsewhere: true, sent: false, error: "Changed on the other phone. Still delete?" });
    expect((b.state.outbox[0] as Extract<Mutation, { type: "delete" }>).hold_until).toBeUndefined();
  });
  it("Delete sends it again at their revision", async () => {
    const { b, change } = await asked();
    await deleteAnyway(b, change.id);
    expect(b.state.outbox).toEqual([expect.objectContaining({ id: change.id, type: "delete", record: expect.objectContaining({ revision: 6 }) })]);
    expect(b.state.outbox[0]).not.toHaveProperty("conflict");
    expect(b.state.outbox[0]).not.toHaveProperty("error");
    expect(pendingRecords(b.state)).toEqual([]);
  });
  it("Keep forgets the delete and keeps their version", async () => {
    const { b, row } = await asked();
    await keepChanged(b, b.state.outbox[0].id);
    expect(b.state.outbox).toEqual([]);
    expect(pendingRecords(b.state)).toEqual([theirs(row)]);
  });
});

describe("a save whose log was deleted on another phone", () => {
  const spaces = [{ id: "p", kind: "personal", role: "parent", generation: 3, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }] as const;
  const family = (state: DeviceState, list: readonly object[] = spaces, active = true) => ({ ...state, bootstrap: { ...state.bootstrap!, active, personal_space_id: "p", spaces: list as any } }) as DeviceState;
  // Their row, with the other phone's note already on it.
  const theirs = { ...careWrite("diaper", "baby", { type: "dirty" }), revision: 2, created_at: "", updated_at: "", body: "Their note", space_id: "f", generation: 2 } as BabyRecord;
  let n = 0;
  const uuid = () => `held-${++n}`;
  function queued(changes: { body?: string; data?: object }[], list?: readonly object[]) {
    let state = family({ ...account().state, records: [theirs] }, list);
    for (const [at, change] of changes.entries())
      state = addMutation(state, { id: `change-${at}`, generation: 2, type: "save", files: [], record: { ...pendingRecords(state)[0], ...(change.body !== undefined ? { body: change.body } : {}), data: { ...pendingRecords(state)[0].data, ...change.data } } });
    return state;
  }
  const gone = (state: DeviceState) => withGoneSave(state, state.outbox.at(-1) as Extract<Mutation, { type: "save" }>, uuid);
  it("drops a change with nothing typed quietly, with the row, even when the row carries the other phone's note", () => {
    for (const state of [gone(queued([{ data: { color: "yellow" } }])), gone(queued([{ data: { end_at: "2026-10-20T10:00:00.000Z" } }]))]) {
      expect(state.outbox).toEqual([]);
      expect(state.records).toEqual([]);
      expect(state.heldDrafts ?? []).toEqual([]);
      expect(state.feedNotices ?? []).toEqual([]);
    }
  });
  it("keeps only what she typed, never the note it carried along, even with the row already gone here", () => {
    n = 0;
    const state = queued([{ data: { texture_note: "Seedy" } }]);
    expect((state.outbox[0] as Extract<Mutation, { type: "save" }>).typed).toEqual({ texture_note: "Seedy" });
    const after = gone({ ...state, records: [] });
    expect(after.outbox).toEqual([]);
    expect(after.heldDrafts).toEqual([{ id: "held-1", recovered: true, draft: { id: theirs.id, space_id: "f", generation: 2, kind: "diaper", title: "Diaper", body: "",
      child_id: "baby", occurred_at: theirs.occurred_at, data: { texture_note: "Seedy" }, files: [] } }]);
    expect(JSON.stringify(after.heldDrafts)).not.toContain("Their note");
    expect(after.feedNotices).toEqual(["This log was deleted on another phone. Your note is saved in Sync."]);
    expect(noticeTitle("This log was deleted on another phone. Your note is saved in Sync.")).toBe("Your note is kept");
  });
  it("keeps one draft for several edits, with the latest words", () => {
    const after = gone(queued([{ body: "Rash" }, { body: "Rash on the left cheek" }]));
    expect(after.outbox).toEqual([]);
    expect(after.heldDrafts).toHaveLength(1);
    expect(after.heldDrafts![0].draft.body).toBe("Rash on the left cheek");
  });
  it("makes no draft once this phone may no longer hold that family: left, a new generation, or her membership inactive", () => {
    for (const list of [[spaces[0]], [spaces[0], { ...spaces[1], generation: 5 }]]) {
      const after = gone(family(queued([{ body: "Rash" }]), list));
      expect(after.outbox).toEqual([]);
      expect(after.heldDrafts ?? []).toEqual([]);
      expect(after.feedNotices ?? []).toEqual([]);
    }
    expect(gone(family(queued([{ body: "Rash" }]), spaces, false)).heldDrafts ?? []).toEqual([]);
    // A caregiver there still holds its care logs, and what she typed into them.
    expect(gone(family(queued([{ body: "Rash" }]), [spaces[0], { ...spaces[1], role: "caregiver" }])).heldDrafts).toHaveLength(1);
  });
  it("removes a family's draft when she leaves it or bootstrap no longer lists her there, and leaves her own space's", () => {
    const withDraft = gone(queued([{ body: "Rash" }])),
      own = { id: "own", recovered: true, draft: { ...withDraft.heldDrafts![0].draft, space_id: "p", generation: 3 } },
      both = { ...withDraft, heldDrafts: [...withDraft.heldDrafts!, own] };
    expect(withoutFamily(both, "f", uuid).heldDrafts).toEqual([own]);
    expect(purgeEndedFamilies(family(both, [spaces[0]])).heldDrafts).toEqual([own]);
    expect(purgeEndedFamilies(both).heldDrafts).toHaveLength(2);
  });
  it("Keep as a new entry checks again: a family she's out of loses the draft rather than copying it into her own space", () => {
    const withDraft = gone(queued([{ body: "Rash" }])), id = withDraft.heldDrafts![0].id;
    const out = keepHeldDraft(family(withDraft, [spaces[0]]), id, uuid);
    expect(out.heldDrafts).toEqual([]);
    expect(out.outbox).toEqual([]);
    const kept = keepHeldDraft(withDraft, id, uuid);
    expect(kept.heldDrafts).toEqual([]);
    expect(kept.outbox).toEqual([expect.objectContaining({ type: "save", space_id: "p", record: expect.objectContaining({ body: "Rash", kind: "diaper" }) })]);
  });
});
