import { describe, expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
import { amendCare, bottleStart, careWrite, changeUnit, endAlreadySaved, holdLonger, lastAmountUnit, logCare, deleteAnyway, queueSleepEnds, keepChanged, pumpStart, pumpStep, removeCare, setEndChange, stepAmount, takeBack, undoSetEnd, withNewEnd } from "./quick-care";
import { heldUntil, holdPhotoBatch, addMutation, advancePending, changedEndNotice, fencedState, noticeTitle, pendingRecords, producedRevision, rejectedAction, rejectedNotice, refusedEndNotice, removedEndNotice, settledDraft, withHeldReleased, withDeleteQuestion, withEndReread, withoutFamily } from "./outbox";
import { withSessionAction } from "./session-actions";
import { purgeEndedFamilies } from "./contacts";
import { sanitizeFamilyAccess } from "./family-access";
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
  const [id] = (await queueSleepEnds(b, [open.id], new Date("2026-10-20T10:00:00.000Z"), 6500))!;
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
  const [id] = (await queueSleepEnds(b, [open.id], new Date("2026-10-20T10:00:00.000Z"), 6500))!;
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
    expect(changeUnit({ amount: 4.5, unit: "oz" })).toMatchObject({ amount: 135, unit: "ml" });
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
    const undo = (await removeCare(b, local, 6500))!;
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
    b.state = { ...b.state, records: [shared], bootstrap: { ...b.state.bootstrap!, active: true, personal_space_id: "p",
      spaces: [{ id: "p", kind: "personal", role: "parent", generation: 3, access_version: 1 }, { id: "family", kind: "family", role: "parent", generation: 3, access_version: 1 }] } };
    const undo = (await removeCare(b, shared, 6500))!;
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
    const sent = (await removeCare(b, row, 6500))!;
    b.state = { ...b.state, outbox: b.state.outbox.map((m) => (m.type === "delete" ? { ...m, sent: true } : m)) };
    await expect(sent()).rejects.toThrow("already deleted");
    expect(deletes(b.state)).toHaveLength(1);
    b.state = { ...b.state, outbox: [] };
    const late = (await removeCare(b, row, 6500))!;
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

describe("an End's reread, fenced like a delete's", () => {
  const spaces = [{ id: "p", kind: "personal", role: "parent", generation: 3, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }] as const,
    nap = { ...careWrite("sleep", "baby", {}), id: "nap", revision: 2, created_at: "", updated_at: "", space_id: "f", generation: 2 } as BabyRecord,
    ended = { ...nap, revision: 3, data: { end_at: "2026-10-20T10:05:00.000Z" } }, running = { ...nap, revision: 3, body: "Contact nap" };
  function queued() {
    const state = { ...account().state, records: [nap], bootstrap: { ...account().state.bootstrap!, active: true, personal_space_id: "p", spaces: [...spaces] as any } } as DeviceState;
    return addMutation(state, { id: "end", generation: 2, type: "save", files: [], sleep_end: true, sent: true, record: { ...nap, data: { end_at: "2026-10-20T10:10:00.000Z" } } });
  }
  it.each([["already ended", ended], ["still running", running]])("installs nothing once the family is purged while the read was out, when the answer says %s", (_branch, server) => {
    const before = queued().bootstrap!.spaces, state = withEndReread(withoutFamily(queued(), "f", () => "u"), "end", server, before);
    expect(state.outbox).toEqual([]);
    expect(state.records).toEqual([]);
  });
  it.each([["already ended", ended], ["still running", running]])("drops the End and the copy when access there changed while the read was out (%s)", (_branch, server) => {
    const start = queued(), before = start.bootstrap!.spaces,
      moved = { ...start, bootstrap: { ...start.bootstrap!, spaces: before!.map((one) => (one.id === "f" ? { ...one, access_version: 2 } : one)) } },
      state = withEndReread(moved, "end", server, before);
    expect(state.outbox).toEqual([]);
    expect(state.records).toEqual([]);
  });
  it.each([["already ended", ended], ["still running", running]])("drops the End when the row's family wasn't held when the read began (%s)", (_branch, server) => {
    const start = queued(), before = start.bootstrap!.spaces!.filter((one) => one.id !== "f");
    expect(withEndReread(start, "end", server, before)).toMatchObject({ outbox: [], records: [] });
  });
  it.each([["already ended", ended], ["still running", running]])("drops an End whose sleep now lives in another space, and purging that space leaves nothing behind (%s)", (_branch, server) => {
    const start = queued(),
      // Her own sleep, ended here; the read finds it in the family, which this phone held all along.
      own = { ...nap, space_id: "p", generation: 3 }, state = addMutation({ ...start, outbox: [], records: [own] }, { id: "end", generation: 3, type: "save", files: [], sleep_end: true, sent: true, record: { ...own, data: { end_at: "2026-10-20T10:10:00.000Z" } } });
    expect(state.outbox[0].space_id).toBe("p");
    const after = withEndReread(state, "end", { ...server, space_id: "f", generation: 2 }, start.bootstrap!.spaces);
    expect(after).toMatchObject({ outbox: [], records: [] });
    expect(withoutFamily(after, "f", () => "u")).toMatchObject({ outbox: [], records: [] });
  });
  it("drops a personal-scoped End carrying a family's sleep when that family's generation changes", () => {
    const start = queued(), carrying = { ...start, outbox: start.outbox.map((m) => ({ ...m, space_id: "p", generation: 3 })) } as DeviceState;
    expect(carrying.outbox).toEqual([expect.objectContaining({ id: "end", space_id: "p", record: expect.objectContaining({ space_id: "f" }) })]);
    const regenerated = fencedState(carrying, { generation: 3, spaces: [spaces[0], { ...spaces[1], generation: 5 }] as any });
    expect(regenerated.outbox).toEqual([]);
    expect(regenerated.records).toEqual([]);
  });
  it("takes a family's held End, and its copy of the sleep, with her place there: removed, not kept as Not sent", () => {
    const start = { ...queued(), outbox: queued().outbox.map((m) => ({ ...m, sent: false, hold_until: "2099-01-01T00:00:00.000Z", record: { ...(m as any).record, body: "The other parent's note" } })) } as DeviceState,
      own = addMutation({ ...start, records: [...start.records, { ...nap, id: "mine", space_id: "p", generation: 3 }] }, { id: "mine-end", generation: 3, type: "save", files: [], sleep_end: true, record: { ...nap, id: "mine", space_id: "p", generation: 3, data: { end_at: "2026-10-20T10:10:00.000Z" } } as BabyRecord });
    const left = withoutFamily(own, "f", () => "u"),
      regenerated = fencedState(own, { generation: 3, spaces: [spaces[0], { ...spaces[1], generation: 5 }] as any }),
      unlisted = purgeEndedFamilies({ ...own, bootstrap: { ...own.bootstrap!, spaces: [spaces[0]] as any } });
    for (const state of [left, regenerated, unlisted]) {
      expect(state.outbox.map((m) => m.id)).toEqual(["mine-end"]);
      expect(JSON.stringify(state.outbox)).not.toContain("The other parent's note");
    }
    expect(purgeEndedFamilies(own).outbox.map((m) => m.id)).toEqual(["end", "mine-end"]);
  });
  it("adopts or goes again as before while the fence holds", () => {
    const before = queued().bootstrap!.spaces;
    expect(withEndReread(queued(), "end", ended, before)).toMatchObject({ outbox: [], records: [ended] });
    expect(withEndReread(queued(), "end", running, before).outbox).toEqual([expect.objectContaining({ id: "end", rebased: 1, record: expect.objectContaining({ revision: 3, body: "Contact nap" }) })]);
  });
});

describe("a one-tap new log, sent at once (E2)", () => {
  const now = new Date("2026-10-20T10:00:00.000Z");
  it("goes at once, with no hold, and Undo takes it back whole, with what was added to it, while it hasn't begun to send", async () => {
    vi.useFakeTimers({ now });
    const b = account(), record = careWrite("diaper", "baby", { type: "dirty" });
    let undone = 0;
    const undo = await logCare(b, record, undefined, (state) => { undone++; return state; }, true);
    expect(b.state.outbox).toEqual([expect.objectContaining({ type: "save", held_create: true })]);
    expect(b.state.outbox[0]).not.toHaveProperty("hold_until");
    expect(heldUntil(b.state.outbox[0])).toBe(0);
    await amendCare(b, record.id, (row) => ({ data: { ...row.data, color: "yellow" } }));
    expect(b.state.outbox).toHaveLength(2);
    await undo();
    expect(b.state.outbox).toEqual([]);
    expect(pendingRecords(b.state)).toEqual([]);
    expect(undone).toBe(1);
    vi.useRealTimers();
  });
  it("once its request has begun, Undo deletes it instead, since the API may have it", async () => {
    vi.useFakeTimers({ now });
    const b = account(), record = careWrite("diaper", "baby", { type: "wet" });
    const undo = await logCare(b, record, undefined, undefined, true);
    b.state = { ...b.state, outbox: b.state.outbox.map((m) => ({ ...m, sent: true })) };
    await undo();
    expect(b.state.outbox.map((m) => m.type)).toEqual(["save", "delete"]);
    // The delete waits behind the save; when the save lands the sync loop moves it to the revision the save made.
    expect(b.state.outbox[1]).toMatchObject({ type: "delete", record: { id: record.id, revision: 0 } });
    // The same Undo again, say a second tap, is the same delete: it's queued once.
    await undo();
    expect(b.state.outbox.map((m) => m.type)).toEqual(["save", "delete"]);
    vi.useRealTimers();
  });
  it("once synced, Undo deletes it at the revision it made, not one the other phone made since, so the API asks first", async () => {
    const b = account(), record = careWrite("diaper", "baby", { type: "wet" });
    const undo = await logCare(b, record, undefined, undefined, true), created = b.state.outbox[0].id;
    // The create landed (revision 1); then the other phone's change, the Lock Screen widget's or a feed finished elsewhere arrived.
    b.state = { ...b.state, outbox: [], settled: { [created]: { made: 1 } }, records: [{ ...record, revision: 2, created_at: "", updated_at: "" } as BabyRecord] };
    await undo();
    expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete", label: "Diaper", record: expect.objectContaining({ id: record.id, revision: 1 }) })]);
    expect(b.state.outbox[0]).not.toHaveProperty("hold_until");
  });
  it("a create `settled` has let go still made revision 1", async () => {
    const b = account(), record = careWrite("diaper", "baby", { type: "wet" });
    const undo = await logCare(b, record, undefined, undefined, true);
    b.state = { ...b.state, outbox: [], records: [{ ...record, revision: 5, created_at: "", updated_at: "" } as BabyRecord] };
    await undo();
    expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete", record: expect.objectContaining({ revision: 1 }) })]);
  });
  it("follows its saved row's own changes: landed ones by the revision they made, queued ones as they land", async () => {
    const b = account(), record = careWrite("diaper", "baby", { type: "dirty" });
    const undo = await logCare(b, record, undefined, undefined, true), created = b.state.outbox[0].id;
    b.state = { ...b.state, outbox: [], settled: { [created]: { made: 1 } }, records: [{ ...record, revision: 1, created_at: "", updated_at: "" } as BabyRecord] };
    // A colour from the saved row landed at 2; then the other phone's note made 3.
    undo.mine.add("colour");
    await amendCare(b, record.id, (row) => ({ data: { ...row.data, color: "yellow" } }), "colour");
    b.state = { ...b.state, outbox: [], settled: { ...b.state.settled, colour: { made: 2 } }, records: [{ ...record, revision: 3, created_at: "", updated_at: "" } as BabyRecord] };
    // A note from the saved row is still queued, built on the other phone's 3.
    undo.mine.add("note");
    await amendCare(b, record.id, () => ({ body: "Blowout" }), "note");
    await undo();
    const [note, removed] = b.state.outbox as [Extract<Mutation, { type: "save" }>, Extract<Mutation, { type: "delete" }>];
    expect(removed).toMatchObject({ type: "delete", record: { revision: 2 } });
    // Its note lands at 4: the delete, at 2, isn't one step behind it, so it doesn't follow, and the API asks.
    expect((advancePending(removed, note, { ...note.record, revision: 4 } as BabyRecord) as typeof removed).record.revision).toBe(2);
  });
  it("never steps past the other phone's change, even once a change of its own built on it has landed", async () => {
    const b = account(), record = careWrite("diaper", "baby", { type: "dirty" });
    const undo = await logCare(b, record, undefined, undefined, true), created = b.state.outbox[0].id;
    // The create landed at 1; the other phone's note made 2 and was pulled in; then a colour from the saved row, built on 2, landed at 3.
    b.state = { ...b.state, outbox: [], settled: { [created]: { made: 1 } }, records: [{ ...record, revision: 2, created_at: "", updated_at: "" } as BabyRecord] };
    undo.mine.add("colour");
    await amendCare(b, record.id, (row) => ({ data: { ...row.data, color: "yellow" } }), "colour");
    b.state = { ...b.state, outbox: [], settled: { ...b.state.settled, colour: { made: 3 } }, records: [{ ...record, revision: 3, created_at: "", updated_at: "" } as BabyRecord] };
    await undo();
    // At 1, not 3: the API answers 409 and "Still delete?" asks, rather than wiping their note.
    expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete", record: expect.objectContaining({ revision: 1 }) })]);
  });
  it("steps through several of its own landed changes in a row", async () => {
    const b = account(), record = careWrite("diaper", "baby", { type: "dirty" });
    const undo = await logCare(b, record, undefined, undefined, true), created = b.state.outbox[0].id;
    undo.mine.add("note"); undo.mine.add("colour");
    b.state = { ...b.state, outbox: [], settled: { [created]: { made: 1 }, note: { made: 3 }, colour: { made: 2 } }, records: [{ ...record, revision: 3, created_at: "", updated_at: "" } as BabyRecord] };
    await undo();
    expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete", record: expect.objectContaining({ revision: 3 }) })]);
  });
  it("runs once: a second Undo, or one while the first is still being written, neither queues a delete nor changes state again", async () => {
    for (const together of [false, true]) {
      const b = account(), record = careWrite("diaper", "baby", { type: "wet" });
      let undone = 0;
      const undo = await logCare(b, record, undefined, (state) => { undone++; return state; }, true);
      if (together) await Promise.all([undo(), undo()]);
      else { await undo(); await undo(); }
      expect(b.state.outbox).toEqual([]);
      expect(undone).toBe(1);
    }
    const b = account(), record = careWrite("diaper", "baby", { type: "wet" });
    let undone = 0;
    const undo = await logCare(b, record, undefined, (state) => { undone++; return state; }, true);
    b.state = { ...b.state, outbox: b.state.outbox.map((m) => ({ ...m, sent: true })) };
    await Promise.all([undo(), undo()]);
    await undo();
    expect(b.state.outbox.map((m) => m.type)).toEqual(["save", "delete"]);
    expect(undone).toBe(1);
  });
  it("names a custom log by its own title in \"Still delete?\"", async () => {
    const b = account(), record = { ...careWrite("custom", "baby", { label: "Tummy time" }), title: "Tummy time" };
    const undo = await logCare(b, record, undefined, undefined, true);
    b.state = { ...b.state, outbox: b.state.outbox.map((m) => ({ ...m, sent: true })) };
    await undo();
    expect(b.state.outbox[1]).toMatchObject({ type: "delete", label: "Tummy time" });
  });
  it("a refused or retried log isn't taken back: Undo deletes it, so a later retry can't bring it back", async () => {
    for (const mark of [{ attempts: 1 }, { error: "Not sent" }]) {
      const b = account(), record = careWrite("diaper", "baby", { type: "wet" });
      const undo = await logCare(b, record, undefined, undefined, true);
      b.state = { ...b.state, outbox: b.state.outbox.map((m) => ({ ...m, ...mark })) };
      await undo();
      expect(b.state.outbox.map((m) => m.type)).toEqual(["save", "delete"]);
    }
  });
  describe("in a family she loses", () => {
    const spaces = [{ id: "p", kind: "personal", role: "parent", generation: 3, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }] as const;
    const held = (bootstrap: Partial<DeviceState["bootstrap"]> = {}) => {
      const record = careWrite("diaper", "baby", { type: "dirty" });
      return { ...account().state, bootstrap: { ...account().state.bootstrap!, personal_space_id: "p", spaces: [...spaces] as any, ...bootstrap }, outbox: [
        { id: "create", generation: 2, space_id: "f", type: "save", files: [], held_create: true, hold_until: new Date(Date.now() + 8000).toISOString(), record },
        { id: "colour", generation: 2, space_id: "f", type: "save", files: [], record: { ...record, data: { type: "dirty", color: "yellow" } } },
        { id: "theirs", generation: 2, space_id: "f", type: "save", files: [], record: careWrite("diaper", "baby", { type: "wet" }) },
      ] } as DeviceState;
    };
    it("is purged with what was added to it on leaving, rather than waiting as Not sent", () => {
      const left = withoutFamily(held(), "f", () => "u");
      expect(left.outbox.map((m) => m.id)).toEqual(["theirs"]);
      expect(left.outbox[0]).toMatchObject({ left_space: "f" });
    });
    it("is purged when bootstrap confirms the family is gone, and kept when access is unknown", () => {
      expect(sanitizeFamilyAccess(held({ spaces: [spaces[0]] as any })).outbox).toEqual([]);
      expect(sanitizeFamilyAccess(held({ spaces: undefined, active: undefined })).outbox.map((m) => m.id)).toEqual(["create", "colour", "theirs"]);
    });
  });
});

describe("undoing an End that something else was built on", () => {
  const now = new Date("2026-10-20T10:00:00.000Z");
  const ended = async () => {
    vi.useFakeTimers({ now });
    const b = account(), open = { ...careWrite("sleep", "baby", {}, new Date("2026-10-20T08:00:00.000Z")), revision: 4, created_at: "", updated_at: "" } as BabyRecord;
    b.state = { ...b.state, records: [open] };
    const [id] = (await queueSleepEnds(b, [open.id], now, 8500))!;
    return { b, open, id, end: now.toISOString() };
  };
  it("a correction queued after it stops carrying the End's time, so the sleep runs on as Undo said", async () => {
    const { b, open, id } = await ended();
    await amendCare(b, open.id, () => ({ occurred_at: "2026-10-20T07:45:00.000Z" }));
    expect(await takeBack(b, [id])).toBe(true);
    expect(b.state.outbox).toHaveLength(1);
    expect((b.state.outbox[0] as Extract<Mutation, { type: "save" }>).record.data).not.toHaveProperty("end_at");
    expect(pendingRecords(b.state)[0]).toMatchObject({ occurred_at: "2026-10-20T07:45:00.000Z" });
    expect(pendingRecords(b.state)[0].data.end_at).toBeUndefined();
    vi.useRealTimers();
  });
  it("an end time she changed herself after it stays", async () => {
    const { b, open, id } = await ended();
    await amendCare(b, open.id, (row) => ({ data: { ...row.data, end_at: "2026-10-20T09:30:00.000Z" } }));
    await takeBack(b, [id]);
    expect(pendingRecords(b.state)[0].data.end_at).toBe("2026-10-20T09:30:00.000Z");
    vi.useRealTimers();
  });
  it("an Edit draft opened on it lets go of the End's time when it's saved, keeping her note and any end time she typed", async () => {
    const { b, open, id, end } = await ended();
    const draft = (data: BabyRecord["data"]) => ({ id: open.id, kind: "sleep" as const, title: "Sleep", body: "Contact nap", child_id: "baby", occurred_at: open.occurred_at, data, files: [], revision: 4, base: { after: [id] } });
    await takeBack(b, [id]);
    expect(settledDraft(draft({ end_at: end }), b.state)).toMatchObject({ body: "Contact nap" });
    expect(settledDraft(draft({ end_at: end }), b.state).data.end_at).toBeUndefined();
    expect(settledDraft(draft({ end_at: "2026-10-20T09:40:00.000Z" }), b.state).data.end_at).toBe("2026-10-20T09:40:00.000Z");
    vi.useRealTimers();
  });
});

describe("leaving the app releases what waits only for Undo", () => {
  it("keeps an Undo reservation when a background release runs first", () => {
    const later = new Date(Date.now() + 8000).toISOString();
    const state = { ...account().state, outbox: [{ id: "part", generation: 3, type: "save", files: [],
      record: careWrite("diaper", "baby", { type: "wet" }), held_create: true, hold_until: later }] } as DeviceState;
    const release = holdPhotoBatch(new Set(["part"]), later, true);
    try { expect(withHeldReleased(state)).toBe(state); } finally { release(0); }
    expect(withHeldReleased(state)).not.toBe(state);
  });
  it("sends held new logs, deletes and Ends now, and leaves a retry's wait and anything already on its way", () => {
    const now = Date.parse("2026-10-20T10:00:00.000Z"), later = new Date(now + 8000).toISOString(), record = careWrite("diaper", "baby", { type: "wet" });
    const state = { ...account().state, outbox: [
      { id: "create", generation: 3, type: "save", files: [], record, held_create: true, hold_until: later },
      { id: "end", generation: 3, type: "save", files: [], record: careWrite("sleep", "baby", { end_at: "x" }), sleep_end: true, hold_until: later },
      { id: "delete", generation: 3, type: "delete", record: { ...record, id: "other", revision: 1, created_at: "", updated_at: "" }, hold_until: later },
      { id: "retry", generation: 3, type: "save", files: [], record: careWrite("pumping", "baby", {}), attempts: 2, hold_until: later },
      { id: "sent", generation: 3, type: "save", files: [], record: careWrite("diaper", "baby", {}), held_create: true, sent: true, hold_until: later },
    ] } as DeviceState;
    const released = withHeldReleased(state, now).outbox.map((m) => [m.id, (m as { hold_until?: string }).hold_until]);
    expect(released).toEqual([["create", new Date(now).toISOString()], ["end", new Date(now).toISOString()], ["delete", new Date(now).toISOString()], ["retry", later], ["sent", later]]);
  });
});

it("undoing an End leaves alone a change queued before it, even one with the same end time", async () => {
  vi.useFakeTimers({ now: new Date("2026-10-20T10:00:00.000Z") });
  const b = account(), open = { ...careWrite("sleep", "baby", {}, new Date("2026-10-20T08:00:00.000Z")), revision: 4, created_at: "", updated_at: "" } as BabyRecord,
    end = "2026-10-20T10:00:00.000Z";
  b.state = { ...b.state, records: [open], outbox: [
    { id: "earlier", generation: 3, type: "save", files: [], record: { ...open, body: "Contact nap", data: { end_at: end } } },
    { id: "end", generation: 3, type: "save", files: [], record: { ...open, data: { end_at: end } }, sleep_end: true, hold_until: new Date(Date.now() + 8500).toISOString() },
  ] };
  expect(await takeBack(b, ["end"])).toBe(true);
  expect((b.state.outbox[0] as Extract<Mutation, { type: "save" }>).record.data.end_at).toBe(end);
  vi.useRealTimers();
});

it("doesn't hold again what's no longer held, say once leaving the app released it", async () => {
  vi.useFakeTimers({ now: new Date("2026-10-20T10:00:00.000Z") });
  const b = account(), released = new Date().toISOString();
  b.state = { ...b.state, outbox: [{ id: "end", generation: 3, type: "feed_action", record_id: "feed", action: { id: "end", action: "finish", at: released }, hold_until: released }] as Mutation[] };
  await holdLonger(b, ["end"], Date.now() + 8500);
  expect((b.state.outbox[0] as { hold_until?: string }).hold_until).toBe(released);
  vi.useRealTimers();
});

describe("a stopped contraction's new end, queued from Edit", () => {
  const spaces = [{ id: "p", kind: "personal", role: "parent", generation: 3, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }] as const,
    start = "2026-10-20T09:00:00.000Z", at = (seconds: number) => new Date(Date.parse(start) + seconds * 1000).toISOString(),
    timed = withSessionAction({ ...careWrite("contraction", "baby", {}, new Date(start)), id: "c", revision: 2, created_at: "", updated_at: "", space_id: "f", generation: 2 } as BabyRecord,
      { id: "stop", action: "finish", at: at(60), revision: 2 });
  function queued(row: BabyRecord = timed) {
    const state = { ...account().state, records: [row], bootstrap: { ...account().state.bootstrap!, personal_space_id: "p", spaces: [...spaces] as any } } as DeviceState;
    return addMutation(state, setEndChange(state, row.id, at(75), row.data.end_set?.id ?? null, "end", 8500)!);
  }
  it("goes to the family the contraction lives in, and only for one that's stopped", () => {
    vi.useFakeTimers({ now: new Date("2026-10-20T10:00:00.000Z") });
    expect(queued().outbox).toEqual([expect.objectContaining({ id: "end", type: "session_action", space_id: "f", generation: 2, hold_until: "2026-10-20T10:00:08.500Z",
      action: { id: "end", action: "set_end", at: at(75), base: null } })]);
    const reopened = withSessionAction(timed, { id: "u", action: "undo", target: "stop", at: at(70) }), state = { ...account().state, records: [reopened] };
    expect(setEndChange(state, "c", at(75), null, "end", 8500)).toBeNull();
    vi.useRealTimers();
  });
  it("as Edit writes it: alone if only the end changed, otherwise ahead of a save built on it, and nothing once she's out of the family", () => {
    const state = { ...account().state, records: [timed], bootstrap: { ...account().state.bootstrap!, personal_space_id: "p", spaces: [...spaces] as any } } as DeviceState,
      { created_at: _, updated_at: __, ...row } = timed,
      save = (body = ""): Extract<Mutation, { type: "save" }> => ({ id: "save", generation: 2, type: "save", files: [], base: { after: [] }, record: { ...row, body, data: { ...row.data, end_at: at(75) } } }),
      end = { id: "end", at: at(75), base: null, hold: 8500 };
    expect(withNewEnd(state, save(), end).outbox.map((m) => m.id)).toEqual(["end"]);
    const both = withNewEnd(state, save("Strong one"), end);
    expect(both.outbox.map((m) => m.id)).toEqual(["end", "save"]);
    expect(both.outbox[1]).toMatchObject({ base: { after: ["end"] }, record: { revision: 2, data: { end_at: at(75), end_set: { id: "end" } } } });
    const gone = { ...state, bootstrap: { ...state.bootstrap!, spaces: [spaces[0]] as any } };
    expect(withNewEnd(gone, save("Strong one"), end)).toBe(gone);
  });
  it("a queued save of it shows the end this phone has, as the API keeps its own over a saved one", () => {
    const { created_at: _, updated_at: __, ...row } = timed,
      theirs = { ...withSessionAction(timed, { id: "theirs", action: "set_end", at: at(70), base: null }), revision: 3 },
      stale: Mutation = { id: "save", generation: 2, type: "save", files: [], record: { ...row, body: "Strong one", data: { ...row.data, end_at: at(90), end_set: { id: "mine", at: at(90), base: null } } } },
      shown = pendingRecords({ ...account().state, records: [theirs], outbox: [stale] })[0];
    expect(shown).toMatchObject({ body: "Strong one", data: { end_at: at(70), end_set: { id: "theirs" } } });
    // One the timer never touched keeps the end its save gives.
    const plain = { ...careWrite("contraction", "baby", { end_at: at(60) }, new Date(start)), id: "p", revision: 1, created_at: "", updated_at: "" } as BabyRecord,
      edit: Mutation = { id: "edit", generation: 2, type: "save", files: [], record: { ...plain, data: { end_at: at(75) } } };
    expect(pendingRecords({ ...account().state, records: [plain], outbox: [edit] })[0].data.end_at).toBe(at(75));
  });
  it("keeps the timer's start with the timer's end under a queued save, and a plain one's own start", () => {
    // Written while it was untimed, from 9:02 to 9:03; the other phone's stop at 9:01 has since made it timed.
    const { created_at: _, updated_at: __, ...row } = timed,
      written: Mutation = { id: "save", generation: 2, type: "save", files: [], record: { ...row, occurred_at: at(120), data: { end_at: at(180) } } },
      shown = pendingRecords({ ...account().state, records: [timed], outbox: [written] })[0];
    expect(shown).toMatchObject({ occurred_at: timed.occurred_at, data: { end_at: at(60) } });
    const plain = { ...careWrite("contraction", "baby", { end_at: at(60) }, new Date(start)), id: "p", revision: 1, created_at: "", updated_at: "" } as BabyRecord,
      moved: Mutation = { id: "move", generation: 2, type: "save", files: [], record: { ...plain, occurred_at: at(30), data: { end_at: at(75) } } };
    expect(pendingRecords({ ...account().state, records: [plain], outbox: [moved] })[0]).toMatchObject({ occurred_at: at(30), data: { end_at: at(75) } });
  });
  it("Undo takes it off this phone before it goes, and not once it's on its way", async () => {
    const b = account();
    b.state = queued();
    await undoSetEnd(b, "end");
    expect(b.state.outbox).toEqual([]);
    expect(pendingRecords(b.state)[0].data.end_at).toBe(at(60));
    b.state = { ...queued(), outbox: queued().outbox.map((m) => ({ ...m, sent: true })) };
    await expect(undoSetEnd(b, "end")).rejects.toThrow(endAlreadySaved);
    expect(b.state.outbox).toHaveLength(1);
  });
  it("is gone with her place in the family, never kept as Not sent to resend on an end that's since moved", () => {
    const state = addMutation(queued(), { id: "stop2", generation: 2, type: "session_action", record_id: "c", action: { id: "stop2", action: "finish", at: at(80) } });
    const left = withoutFamily(state, "f", () => "u"),
      unlisted = purgeEndedFamilies({ ...state, bootstrap: { ...state.bootstrap!, spaces: [spaces[0]] as any } }),
      confirmed = sanitizeFamilyAccess({ ...state, bootstrap: { ...state.bootstrap!, spaces: [spaces[0]] as any } });
    for (const after of [left, unlisted]) expect(after.outbox.map((m) => m.id)).not.toContain("end");
    expect(confirmed.outbox).toEqual([]);
    // Unknown access keeps it.
    expect(purgeEndedFamilies(state).outbox.map((m) => m.id)).toEqual(["end", "stop2"]);
  });
  it("is proven in, or refused for a newer end, by the row read back", () => {
    const change = queued().outbox[0] as Extract<Mutation, { type: "session_action" }>,
      landed = { ...withSessionAction(timed, change.action), revision: 3 }, theirs = { ...withSessionAction(timed, { id: "theirs", action: "set_end", at: at(70), base: null }), revision: 3 };
    landed.data.end_set!.revision = 3;
    expect(producedRevision(change, landed)).toBe(3);
    expect(producedRevision(change, theirs)).toBeUndefined();
    expect(rejectedAction(landed, change.action)).toBe("applied");
    // Replaced since by a newer end built on it: still in, so its retry is done.
    expect(rejectedAction({ ...landed, data: { ...landed.data, end_set: { id: "later", at: at(65), base: "end", earlier: [{ id: "end", at: at(75), base: null }] } } }, change.action)).toBe("applied");
    expect(rejectedAction(theirs, change.action)).toBe("plain");
    expect(rejectedNotice(change, "plain")).toBe(changedEndNotice);
    expect(rejectedNotice(change, "removed")).toBe(removedEndNotice);
    // Sync's row names it for what it is, not as a tap.
    expect(noticeTitle(changedEndNotice)).toBe("Contraction end not changed");
    expect(noticeTitle(removedEndNotice)).toBe("Contraction end not changed");
    expect(rejectedNotice(change, "plain", true)).toBe(refusedEndNotice);
    expect(noticeTitle(refusedEndNotice)).toBe("Contraction end not changed");
    expect(noticeTitle(rejectedNotice({ ...change, type: "session_action", action: { id: "t", action: "tap", at: at(1) } }, "removed"))).toBe("A tap wasn’t added");
  });
});
