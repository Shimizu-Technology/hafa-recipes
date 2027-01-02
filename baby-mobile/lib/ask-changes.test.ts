import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("react-native", () => ({ Alert: {} }));
import { addedDraft, alike, callFor, cantUndo, changeStatus, changedSince, editorDraft, editSlot, fellThrough, keptAsCopy, leftInEditor, removeAskChange, saveAskChanges, savedInEditor, stuckChange, undoAskChanges, undoFor, undoableChanges, waitingChange, whoSees } from "./ask-changes";
import { emptyState, type AskChange, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { runningFeed } from "./feed-reducer";
import { keepVisitInPersonal, pendingRecords, withRereadRow, withoutChain } from "./outbox";

const NOW = new Date("2026-11-04T10:00:00.000Z"), at = (time: string) => `2026-11-04T${time}:00.000Z`;
type Save = Extract<Mutation, { type: "save" }>;
function account(family = false) {
  const space = family ? "home" : "own", baby = { id: "juniper", name: "Juniper", birth_date: "2026-10-20", space_id: space };
  const b = {
    owner: "kami",
    state: { ...emptyState(), bootstrap: { generation: 3, active: true, ai_available: true, children: [baby], personal_space_id: "own",
      spaces: [{ id: "own", kind: "personal", role: "owner", generation: 3, access_version: 1 }, ...(family ? [{ id: "home", kind: "family", role: "parent", generation: 7, access_version: 2 }] : [])],
      profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: true } } } as unknown as DeviceState,
    api: { record: vi.fn(async (): Promise<BabyRecord> => { throw Error("Item unavailable"); }) },
    commit: async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); },
    sync: vi.fn(async () => undefined),
  };
  return b as typeof b & Parameters<typeof saveAskChanges>[0];
}
/** The outbox landing: each save becomes the phone's record at its next revision, and each delete takes one away. */
function land(b: ReturnType<typeof account>) {
  for (const m of b.state.outbox) {
    const rows = b.state.records;
    if (m.type === "save") b.state = { ...b.state, records: [{ ...m.record, space_id: m.space_id, revision: (m.record.revision ?? 0) + 1, created_at: "", updated_at: "" } as BabyRecord, ...rows.filter((r) => r.id !== m.record.id)] };
    if (m.type === "delete") b.state = { ...b.state, records: rows.filter((r) => r.id !== m.record.id) };
  }
  b.state = { ...b.state, outbox: [] };
}
const row = (fields: Partial<BabyRecord>) => ({ id: "r1", kind: "feeding", title: "Feeding", body: "", child_id: "juniper", occurred_at: at("08:00"), data: {}, revision: 4, created_at: "", updated_at: "", ...fields }) as BabyRecord;
const change = (fields: Partial<AskChange>) => ({ id: "c1", action: "add", record_id: "n1", kind: "feeding", title: "Feeding", child_id: "juniper", occurred_at: at("08:40"), lines: [], ...fields }) as AskChange;
const bottle = change({ entry: { body: "", data: { method: "bottle", amount: 40, unit: "ml", contents: "breast_milk", made: null } as never } });
const more = change({ id: "c2", action: "edit", record_id: "r1", revision: 4, was: { data: { amount: 40 } }, now: { data: { amount: 60 } } });
const saves = (b: { state: DeviceState }) => b.state.outbox.filter((m): m is Save => m.type === "save");
beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

it("reads an empty field and a time the same however they're written", () => {
  expect(alike(null, undefined) && alike([], null) && alike(false, undefined) && alike("none", null)).toBe(true);
  expect(alike("2026-11-04T18:00:00+10:00", "2026-11-04T08:00:00Z")).toBe(true);
  expect(alike([{ id: "a", done: false }], [{ id: "a" }])).toBe(true);
  expect(alike(0, null) || alike("a", "b") || alike([1], [1, 2]) || alike(null, 40)).toBe(false);
});

describe("saving", () => {
  it("saves nothing until she does, then exactly what the card showed, once", async () => {
    const b = account();
    expect(changeStatus(b.state, bottle)).toBe("open");
    await saveAskChanges(b, [bottle], 8500, NOW);
    await saveAskChanges(b, [bottle], 8500, NOW);
    expect(b.state.outbox).toHaveLength(1);
    expect(b.state.outbox[0]).toMatchObject({ id: "c1", type: "save", held_create: true, record: { id: "n1", child_id: "juniper", occurred_at: at("08:40"), data: bottle.entry!.data } });
    expect(changeStatus(b.state, bottle)).toBe("saved");
    expect(changeStatus({ ...b.state, askChanges: {} }, bottle)).toBe("saved"); // Another phone, or after a reinstall.
  });
  it("changes only its own fields, keeps the rest, and knows when it's already done", async () => {
    const b = account(), saved = row({ body: "Sleepy", data: { method: "bottle", amount: 40, unit: "ml", attachment_ids: ["photo"] } as never });
    b.state = { ...b.state, records: [saved] };
    await saveAskChanges(b, [more], 8500, NOW);
    expect(saves(b)[0].record).toMatchObject({ revision: 4, body: "Sleepy", data: { method: "bottle", amount: 60, unit: "ml", attachment_ids: ["photo"] } });
    land(b);
    expect(changeStatus({ ...b.state, askChanges: undefined }, more)).toBe("saved");
  });
  it("saves nothing at all when one entry has moved on", async () => {
    const b = account();
    b.state = { ...b.state, records: [row({ data: { method: "bottle", amount: 50, unit: "ml" } })] };
    expect(changeStatus(b.state, more)).toBe("changed");
    await expect(saveAskChanges(b, [bottle, more], 8500, NOW)).rejects.toThrow(changedSince);
    expect(b.state.outbox).toEqual([]);
    expect(changeStatus(b.state, bottle)).toBe("open");
  });
  it("won't delete an entry changed since its card, here or on the other phone", async () => {
    const b = account(), gone = change({ id: "c3", action: "delete", record_id: "r1", revision: 4 });
    b.state = { ...b.state, records: [row({ revision: 5 })] };
    expect(changeStatus(b.state, gone)).toBe("changed");
    await expect(saveAskChanges(b, [gone], 8500, NOW)).rejects.toThrow(changedSince);
    b.state = { ...b.state, records: [row({ data: { method: "bottle", amount: 40, unit: "ml" } })] };
    await saveAskChanges(b, [more], 8500, NOW);
    await expect(saveAskChanges(b, [gone], 8500, NOW)).rejects.toThrow(changedSince);
  });
  it("reads an entry this phone doesn't hold, and saves over that", async () => {
    const b = account();
    b.api.record.mockResolvedValue(row({ data: { method: "bottle", amount: 40, unit: "ml" }, space_id: "own" }));
    await saveAskChanges(b, [more], 8500, NOW);
    expect(saves(b)[0]).toMatchObject({ space_id: "own", record: { data: { amount: 60 } } });
  });
  it("won't end a running feed or start a second sleep", async () => {
    const b = account();
    b.state = { ...b.state, records: [row({ data: { method: "breast", side: "left", state: "running", actions: [{ id: "a", action: "start", at: at("08:00"), side: "left" }] } as never }),
      row({ id: "s", kind: "sleep", occurred_at: at("07:00") })] };
    const nursed = (time: string) => change({ occurred_at: at(time), entry: { body: "", data: { method: "breast", side: "left", duration_minutes: 10 } } });
    await expect(saveAskChanges(b, [nursed("08:30")], 8500, NOW)).rejects.toThrow("A feed is running");
    await expect(saveAskChanges(b, [change({ kind: "sleep", entry: { body: "", data: {} } })], 8500, NOW)).rejects.toThrow("already running");
    await saveAskChanges(b, [nursed("06:00")], 8500, NOW);
    expect(saves(b)[0].record.preserve_running_feed).toBe(true);
  });
  it("goes to the family by default, or stays hers, and says when her baby can't come along", async () => {
    const b = account(true), visit = (just_me?: boolean) => change({ kind: "event", title: "Checkup", just_me, entry: { body: "", data: { timezone: "Pacific/Guam", all_day: false } as never } });
    expect(addedDraft(b.state, visit(), "kami")).toMatchObject({ space_id: "home", child_id: "juniper" });
    expect(whoSees(b.state, visit(true), "kami")).toEqual({ seen: "Just me", unassigned: true, offVisit: false });
    expect(whoSees(b.state, bottle, "kami")).toBeNull();
    await saveAskChanges(b, [visit(true), { ...bottle, id: "c4" , record_id: "n4" }], 8500, NOW);
    expect(b.state.outbox).toMatchObject([{ space_id: "own", generation: 3, record: { child_id: null } }, { space_id: "home", generation: 7, record: { child_id: "juniper" } }]);
  });
  it("keeps a list where its card says, and with the family unless she said just her", async () => {
    const b = account(true), list = (id: string, just_me?: boolean) => change({ id, record_id: `r-${id}`, kind: "routine", title: "Bag", just_me, entry: { body: "", data: { routine_type: "checklist", items: [] } as never } });
    for (const [one, seen, space, child] of [[list("a"), "Family", "home", "juniper"], [list("b", false), "Family", "home", "juniper"], [list("c", true), "Just me", "own", null]] as const) {
      expect(whoSees(b.state, one, "kami")).toMatchObject({ seen, unassigned: !child });
      await saveAskChanges(b, [one], 8500, NOW);
      expect(saves(b).at(-1)).toMatchObject({ space_id: space, record: { child_id: child } });
    }
    expect(whoSees(account().state, list("d"), "kami")).toBeNull();
  });
  it("stays hers whatever her part in the family, and isn't saved if who sees it changed as it was read", async () => {
    const b = account(true), hers = change({ kind: "event", title: "Dentist", just_me: true, entry: { body: "", data: { timezone: "UTC", all_day: false } as never } }), ours = { ...hers, just_me: undefined },
      as = (part: object) => { const boot = b.state.bootstrap!; b.state = { ...b.state, bootstrap: { ...boot, ...part } } as never; };
    const spaces = b.state.bootstrap!.spaces!.map((space) => space.kind === "family" ? { ...space, role: "caregiver" } : space);
    expect(addedDraft({ ...b.state, bootstrap: { ...b.state.bootstrap!, spaces } as never }, hers, "kami")).toMatchObject({ space_id: "own", child_id: null });
    expect(whoSees({ ...b.state, bootstrap: { ...b.state.bootstrap!, spaces } as never }, hers, "kami")).toEqual({ seen: null, unassigned: true, offVisit: false });
    as({ profile: { ...b.state.bootstrap!.profile, new_entries_shared: false } });
    b.api.record.mockImplementation(async () => { as({ profile: { ...b.state.bootstrap!.profile, new_entries_shared: true } }); return row({ space_id: "home", data: { method: "bottle", amount: 40, unit: "ml" } }); });
    await expect(saveAskChanges(b, [ours, more], 8500, NOW)).rejects.toThrow("Who would see this changed");
    expect(b.state.outbox).toEqual([]);
  });
  it("says a weight can't stay on a visit kept somewhere else, and never takes it off one unsaid", async () => {
    const b = account(true), weighed = change({ kind: "growth", title: "Growth", entry: { body: "", data: { weight: 3.2, weight_unit: "kg", event_id: "v" } as never } });
    b.api.record.mockImplementation(async () => { const far = row({ id: "v", kind: "event", space_id: "own" }); b.state = { ...b.state, records: [far] }; return far; }); // A sync brings it too.
    await expect(saveAskChanges(b, [weighed], 8500, NOW)).rejects.toThrow("Ask again without the visit");
    expect(whoSees(b.state, weighed, "kami")).toMatchObject({ seen: null, offVisit: true });
  });
  it("finds out where a visit is before it puts a question on it, in a family", async () => {
    const b = account(true), asks = (just_me?: boolean) => change({ kind: "question", title: "Sleep?", just_me, entry: { body: "Sleep?", data: { event_id: "far" } as never } });
    b.api.record.mockResolvedValue(row({ id: "far", kind: "event", title: "Checkup", space_id: "home" }));
    await expect(saveAskChanges(b, [asks(true)], 8500, NOW)).rejects.toThrow("Ask again without the visit");
    expect([b.state.outbox, b.state.askChanges]).toEqual([[], undefined]);
    await saveAskChanges(b, [asks()], 8500, NOW);
    expect(saves(b)[0]).toMatchObject({ space_id: "home", record: { data: { event_id: "far" } } });
  });
  it("starts a sleep on the same card as the end of the last one, whichever comes first", async () => {
    const b = account(), napping = row({ id: "s", kind: "sleep", title: "Sleep" }), start = change({ kind: "sleep", title: "Sleep", entry: { body: "", data: {} } });
    b.state = { ...b.state, records: [napping] };
    await saveAskChanges(b, [start, change({ id: "c9", action: "edit", kind: "sleep", record_id: "s", revision: 4, was: { data: { end_at: null } } as never, now: { data: { end_at: at("08:30") } } })], 8500, NOW);
    expect(saves(b).map((m) => m.id)).toEqual(["c9", "c1"]);
  });
  it("keeps a question or note on its visit only where it fits, says so, and can still undo it", async () => {
    const b = account(true), asks = (fields: Partial<AskChange>) => change({ kind: "question", title: "Sleep?", entry: { body: "Sleep?", data: { event_id: "checkup" } as never }, ...fields });
    b.state = { ...b.state, records: [row({ id: "checkup", kind: "event", title: "Checkup", space_id: "home" })] };
    expect(addedDraft(b.state, asks({}), "kami")!.data.event_id).toBe("checkup");
    expect(whoSees(b.state, asks({}), "kami")).toMatchObject({ seen: "Family", offVisit: false });
    const hers = asks({ just_me: true }), note = asks({ just_me: true, kind: "journal" });
    expect(whoSees(b.state, hers, "kami")).toEqual({ seen: "Just me", unassigned: true, offVisit: true });
    expect(whoSees(b.state, note, "kami")).toMatchObject({ offVisit: false }); // Her own link keeps it with the visit on her phone.
    await saveAskChanges(b, [hers], 8500, NOW);
    expect(saves(b)[0]).toMatchObject({ space_id: "own", record: { child_id: null, data: { event_id: null } } });
    expect(undoableChanges(b.state, [hers], NOW.getTime())).toBe(true);
  });
  it("offers nothing it can't show, and keeps one she took off the card", async () => {
    const b = account();
    expect(changeStatus(b.state, change({ kind: "horoscope" as never }))).toBe("unknown");
    await removeAskChange(b, bottle, NOW);
    expect(changeStatus(b.state, bottle)).toBe("removed");
    await saveAskChanges(b, [bottle], 8500, NOW);
    expect(b.state.outbox).toEqual([]);
  });
});

describe("a timed breastfeed", () => {
  const taps = [{ id: "a", action: "start", at: at("08:00"), side: "left" }, { id: "b", action: "pause", at: at("08:10") }, { id: "c", action: "resume", at: at("08:15") }, { id: "d", action: "finish", at: at("08:20") }];
  const timed = row({ data: { method: "breast", side: "left", state: "finished", duration_minutes: 15, end_at: at("08:20"), actions: taps } as never });
  const edit = (was: AskChange["was"], now: AskChange["now"], keeps_timer?: boolean) => change({ id: "c5", action: "edit", record_id: "r1", revision: 4, was, now, ...(keeps_timer ? { keeps_timer } : {}) });
  const saved = async (one: AskChange) => { const b = account(); b.state = { ...b.state, records: [timed] }; await saveAskChanges(b, [one], 8500, NOW); return { b, record: saves(b)[0].record }; };
  it("keeps its end when only the start was wrong", async () => {
    const start = edit({ occurred_at: at("08:00"), data: { duration_minutes: 15 } }, { occurred_at: at("07:50"), data: { duration_minutes: 25 } }, true), { record, b } = await saved(start);
    expect(record).toMatchObject({ occurred_at: at("07:50"), data: { duration_minutes: 25, end_at: at("08:20") } });
    expect(record).not.toHaveProperty("feed_end_at");
    expect(changeStatus({ ...b.state, askChanges: {} }, start)).toBe("saved");
  });
  it("moves whole when its length came with it, or takes a new length", async () => {
    const { record } = await saved(edit({ occurred_at: at("08:00"), data: {} }, { occurred_at: at("09:00"), data: {} }));
    expect(record).toMatchObject({ occurred_at: at("09:00"), feed_end_at: at("09:15"), data: { duration_minutes: 15 } });
    expect(record.data).not.toHaveProperty("actions");
    expect((await saved(edit({ data: { duration_minutes: 15 } }, { data: { duration_minutes: 30 } }))).record).toMatchObject({ feed_end_at: at("08:30"), data: { duration_minutes: 30 } });
  });
  it("keeps its end through a new side and back, and takes an unsent change off with its taps still there", async () => {
    const side = edit({ data: { side: "left" } }, { data: { side: "right" } }), { b, record } = await saved(side); // Even with no word that the timer stays.
    expect(record).toMatchObject({ data: { side: "right", duration_minutes: 15, end_at: at("08:20") } });
    expect(record).not.toHaveProperty("feed_end_at");
    const offline = b.state;
    await undoAskChanges(b, [side], NOW);
    expect([b.state.outbox, pendingRecords(b.state)[0].data.actions]).toEqual([[], taps]);
    b.state = { ...offline, outbox: offline.outbox.map((m) => ({ ...m, sent: true })) as never };
    land(b);
    await undoAskChanges(b, [side], NOW);
    expect(saves(b)[0].record).toMatchObject({ data: { side: "left", duration_minutes: 15, end_at: at("08:20") } });
    expect(saves(b)[0].record).not.toHaveProperty("feed_end_at");
  });
  it("is left alone while it's on the timer, and never moved past one that is", async () => {
    const b = account(), running = row({ id: "now", occurred_at: at("09:00"), data: { method: "breast", side: "left", state: "running", actions: [{ id: "z", action: "start", at: at("09:00"), side: "left" }] } as never });
    b.state = { ...b.state, records: [timed, running] };
    await expect(saveAskChanges(b, [{ ...edit({ data: { side: "left" } }, { data: { side: "right" } }), record_id: "now" }], 8500, NOW)).rejects.toThrow("timer is running");
    await expect(saveAskChanges(b, [edit({ occurred_at: at("08:00"), data: {} }, { occurred_at: at("09:20"), data: {} })], 8500, NOW)).rejects.toThrow("would end it");
    expect(b.state.outbox).toEqual([]);
  });
  it("keeps its timer for a note, and loses it as a bottle", async () => {
    expect((await saved(edit({ body: "", data: {} }, { body: "Fussy", data: {} }, true))).record).toMatchObject({ body: "Fussy", data: { actions: taps } });
    const { record } = await saved(edit({ data: { method: "breast", side: "left", duration_minutes: 15, amount: null, unit: null } } as never, { data: { method: "bottle", side: null, duration_minutes: null, amount: 2, unit: "oz" } } as never));
    expect(record.data).toEqual({ method: "bottle", side: null, duration_minutes: null, amount: 2, unit: "oz" });
  });
});

describe("a feed's timer", () => {
  const begun = (time: string, id = "a") => ({ method: "breast", side: "left", state: "running", actions: [{ id, action: "start", at: at(time), side: "left" }] }) as never;
  const start = change({ id: "go", occurred_at: at("09:50"), entry: { body: "", data: begun("09:50") } }), running = row({ occurred_at: at("09:30"), data: begun("09:30") });
  const tap = (fields: Partial<AskChange> = {}) => change({ id: "t1", action: "tap", record_id: "r1", revision: 4, taps: ["a"], tap: { action: "switch", at: at("09:55"), side: "right" }, ...fields });
  const nursing = () => { const b = account(); b.state = { ...b.state, records: [running] }; return b; };
  it("starts on the phone's own timer, once, and Undo takes it off", async () => {
    const b = account();
    await saveAskChanges(b, [start], 8500, NOW);
    await saveAskChanges(b, [start], 8500, NOW);
    expect(b.state.outbox).toHaveLength(1);
    expect(saves(b)[0].record).not.toHaveProperty("preserve_running_feed");
    expect(runningFeed(pendingRecords(b.state), "juniper", NOW)?.record.id).toBe("n1");
    await undoAskChanges(b, [start], NOW);
    expect([b.state.outbox, changeStatus(b.state, start)]).toEqual([[], "undone"]);
  });
  it("never starts a second, or one a later feed has already ended", async () => {
    await expect(saveAskChanges(nursing(), [start], 8500, NOW)).rejects.toThrow("already running");
    const b = account();
    b.state = { ...b.state, records: [row({ occurred_at: at("09:55"), data: { method: "breast", side: "left", duration_minutes: 4 } as never })] };
    await expect(saveAskChanges(b, [start], 8500, NOW)).rejects.toThrow("timer can’t run");
    const old = account();
    old.state = { ...old.state, feedTimer: { generation: 3, child_id: "juniper", started_at: at("09:40"), segments: [{ side: "left", started_at: at("09:40") }] } } as never;
    await expect(saveAskChanges(old, [start], 8500, NOW)).rejects.toThrow("timer is running");
    expect([b.state.outbox, old.state.outbox]).toEqual([[], []]);
  });
  it("sends only the tap, held for Undo, and knows it's in whatever comes after", async () => {
    const b = nursing();
    expect(changeStatus(b.state, tap())).toBe("open");
    await saveAskChanges(b, [tap()], 8500, NOW);
    await saveAskChanges(b, [tap()], 8500, NOW);
    expect(b.state.outbox).toEqual([{ id: "t1", generation: 3, type: "feed_action", record_id: "r1", space_id: "own", action: { id: "t1", action: "switch", at: at("09:55"), side: "right" }, hold_until: "2026-11-04T10:00:08.500Z" }]);
    expect(changeStatus({ ...b.state, askChanges: {} }, tap())).toBe("saved");
    expect([undoableChanges(b.state, [tap()], NOW.getTime()), undoableChanges(b.state, [tap()], NOW.getTime() + 9000)]).toEqual([true, false]);
    expect(undoableChanges({ ...b.state, outbox: [...b.state.outbox, { ...b.state.outbox[0], id: "later" }] }, [tap()], NOW.getTime())).toBe(false);
    await undoAskChanges(b, [tap()], NOW);
    expect([b.state.outbox, runningFeed(pendingRecords(b.state), "juniper", NOW)?.side]).toEqual([[], "left"]);
  });
  it("isn't tapped once the feed has moved on, here, on the other phone or on the Lock Screen", async () => {
    const b = nursing();
    expect(changeStatus(b.state, tap({ taps: [] }))).toBe("changed");
    await expect(saveAskChanges(b, [tap({ taps: [] })], 8500, NOW)).rejects.toThrow(changedSince);
    await saveAskChanges(b, [tap()], 8500, NOW);
    await expect(saveAskChanges(b, [tap({ id: "t2", tap: { action: "finish", at: at("09:58") } })], 8500, NOW)).rejects.toThrow(changedSince);
    const locked = nursing();
    for (const [said, why] of [[true, "already stopped"], [null, "Couldn't check"]] as const)
      await expect(saveAskChanges({ ...locked, careStopped: () => said } as never, [tap()], 8500, NOW)).rejects.toThrow(why);
    expect(locked.state.outbox).toEqual([]);
  });
  it("asks how the feed stands first, so an old card never ends one the other phone has tapped since", async () => {
    const b = nursing(), end = tap({ tap: { action: "finish", at: at("09:55") } }), seen = (data: object) => b.api.record.mockResolvedValue({ ...running, data: { ...running.data, ...data } as never });
    seen({ actions: [...running.data.actions!, { id: "far", action: "pause", at: at("09:56") }] });
    await expect(saveAskChanges(b, [end], 8500, NOW)).rejects.toThrow(changedSince);
    expect([b.state.outbox, b.sync.mock.calls.length]).toEqual([[], 1]);
    seen({ state: "unknown_end" });
    await expect(saveAskChanges(b, [end], 8500, NOW)).rejects.toThrow(changedSince);
    seen({});
    await saveAskChanges(b, [end], 8500, NOW);
    expect(b.state.outbox).toHaveLength(1);
  });
  it("doesn't wait on a slow connection for that, and still leaves the whole time for Undo", async () => {
    const b = nursing();
    b.api.record.mockImplementation(() => new Promise(() => undefined));
    const saving = saveAskChanges(b, [tap()], 8500, NOW);
    await vi.advanceTimersByTimeAsync(4000);
    await saving;
    expect(b.state.outbox).toMatchObject([{ id: "t1", hold_until: "2026-11-04T10:00:12.500Z" }]);
  });
  it("ends one and logs a diaper on one card, and undoes both", async () => {
    const b = nursing(), card = [change({ kind: "diaper", title: "Diaper", entry: { body: "", data: { type: "wet" } as never } }), tap({ tap: { action: "finish", at: at("09:58") } })];
    await saveAskChanges(b, card, 8500, NOW);
    expect(b.state.outbox.map((m) => m.id)).toEqual(["t1", "c1"]);
    expect(pendingRecords(b.state).find((r) => r.id === "r1")!.data).toMatchObject({ state: "finished", duration_minutes: 28 });
    await undoAskChanges(b, card, NOW);
    expect([b.state.outbox, pendingRecords(b.state).map((r) => r.data.state)]).toEqual([[], ["running"]]);
  });
  it("says so when the tap never got there", async () => {
    const b = nursing();
    await saveAskChanges(b, [tap()], 8500, NOW);
    const left = { ...b.state, outbox: [] }, refused = { ...left, settled: { t1: { discarded: true } } };
    expect([fellThrough(refused, tap(), running), fellThrough({ ...refused, records: [] }, tap()), fellThrough(b.state, tap(), pendingRecords(b.state)[0])]).toEqual([true, true, false]);
    // A length corrected by hand later takes the taps off the feed. This one still went in.
    expect(fellThrough({ ...left, settled: { t1: { made: 5 } } }, tap(), row({ data: { method: "breast", side: "left", duration_minutes: 12 } }))).toBe(false);
  });
  it("isn't tapped once a newer breastfeed is on this phone, sent or not, nor started before one", async () => {
    const b = nursing(), newer = row({ id: "r2", occurred_at: at("09:52"), data: { method: "breast", side: "both" } });
    b.state = { ...b.state, records: [running, newer] };
    expect(changeStatus(b.state, tap())).toBe("changed");
    await expect(saveAskChanges(b, [tap()], 8500, NOW)).rejects.toThrow(changedSince);
    const c = account(), fed = change({ id: "fed", record_id: "n3", occurred_at: at("09:51"), entry: { body: "", data: { method: "breast", side: "right", duration_minutes: 5 } } });
    await saveAskChanges(c, [fed], 8500, NOW);
    await expect(saveAskChanges(c, [start], 8500, NOW)).rejects.toThrow("timer can’t run");
    expect(saves(c).map((m) => m.id)).toEqual(["fed"]);
  });
  it("isn't offered when this version can't read the tap", () => {
    const odd = [{ tap: undefined }, { taps: undefined }, { tap: { action: "burp", at: at("09:55") } }, { tap: { action: "switch", at: at("09:55") } }, { tap: { action: "pause", at: "soon" } }];
    expect(odd.map((fields) => changeStatus(nursing().state, tap(fields as never)))).toEqual(odd.map(() => "unknown"));
  });
});

describe("Undo", () => {
  it("takes an unsent log back off the phone, and deletes one that has landed", async () => {
    const b = account();
    await saveAskChanges(b, [bottle], 8500, NOW);
    await undoAskChanges(b, [bottle], NOW);
    expect([b.state.outbox, pendingRecords(b.state), changeStatus(b.state, bottle)]).toEqual([[], [], "undone"]);
    const sent = account();
    await saveAskChanges(sent, [bottle], 8500, NOW);
    land(sent);
    await undoAskChanges(sent, [bottle], NOW);
    expect(sent.state.outbox).toMatchObject([{ type: "delete", record: { id: "n1", revision: 1 } }]);
  });
  it("puts everything on one card back together: a log, a change and a delete", async () => {
    const b = account(), old = row({ data: { method: "bottle", amount: 40, unit: "ml" } }), wet = row({ id: "d", kind: "diaper", title: "Diaper", data: { type: "wet" } }),
      card = [bottle, more, change({ id: "c6", action: "delete", record_id: "d", kind: "diaper", revision: 4 })];
    b.state = { ...b.state, records: [old, wet] };
    await saveAskChanges(b, card, 8500, NOW);
    expect(pendingRecords(b.state).map((r) => r.id).sort()).toEqual(["n1", "r1"]);
    expect(undoableChanges(b.state, card, NOW.getTime())).toBe(true);
    await undoAskChanges(b, card, NOW);
    const rows = pendingRecords(b.state);
    expect(rows.map((r) => r.id).sort()).toEqual(["d", "r1"]);
    expect(rows.find((r) => r.id === "r1")!.data).toMatchObject({ amount: 40 });
  });
  it("never takes a photo or a fix added since with it", async () => {
    const b = account();
    await saveAskChanges(b, [bottle], 8500, NOW);
    const [made] = saves(b), offline = b.state;
    b.state = { ...offline, outbox: [made, { ...made, id: "later", held_create: undefined, record: { ...made.record, data: { ...made.record.data, attachment_ids: ["p"] } } } as never] };
    expect(undoableChanges(b.state, [bottle], NOW.getTime())).toBe(false);
    b.state = offline;
    land(b);
    expect(undoableChanges(b.state, [bottle], NOW.getTime())).toBe(true);
    b.state = { ...b.state, records: b.state.records.map((r) => ({ ...r, revision: 2, data: { ...r.data, attachment_ids: ["p"] } })) };
    expect(undoableChanges(b.state, [bottle], NOW.getTime())).toBe(false);
  });
  it("undoes none of it once a delete has gone, something changed, or it's been a while", async () => {
    const b = account(), card = [bottle, change({ id: "c6", action: "delete", record_id: "d", kind: "diaper", revision: 4 })];
    b.state = { ...b.state, records: [row({ id: "d", kind: "diaper", data: { type: "wet" } })] };
    await saveAskChanges(b, card, 8500, NOW);
    expect(undoableChanges(b.state, card, NOW.getTime() + 9000)).toBe(false);
    await expect(undoAskChanges(b, card, new Date(NOW.getTime() + 9000))).rejects.toThrow(cantUndo);
    expect(undoableChanges(b.state, [bottle], NOW.getTime() + undoFor + 1)).toBe(false);
    land(b);
    b.state = { ...b.state, records: b.state.records.map((r) => ({ ...r, data: { ...r.data, amount: 55 } })) };
    expect(undoableChanges(b.state, [bottle], NOW.getTime())).toBe(false);
  });
});

it("shows the same call lines as the app's own forms", async () => {
  const b = account(), hot = change({ kind: "temperature", entry: { body: "", data: { value: 100.6, unit: "f" } as never } }),
    green = change({ id: "c7", record_id: "n7", kind: "spit_up", entry: { body: "", data: { type: "spit_up", size: "small", bile: true } as never } });
  await saveAskChanges(b, [hot, green, { ...bottle, id: "c8", record_id: "n8" }], 8500, NOW);
  expect(callFor(b.state, [hot, green])).toEqual({ spitUp: { child: "juniper", call: "bile" }, fever: "juniper", stool: [] });
  expect(callFor(b.state, [{ ...bottle, id: "c8", record_id: "n8" }])).toEqual({ spitUp: null, fever: null, stool: [] });
  const bloody = change({ id: "c6", record_id: "n6", kind: "spit_up", entry: { body: "", data: { type: "spit_up", size: "most", blood: true } as never } });
  await saveAskChanges(b, [bloody], 8500, NOW);
  expect(callFor(b.state, [bloody]).spitUp).toEqual({ child: "juniper", call: "blood" });
  expect(callFor(b.state, [bloody, green]).spitUp).toEqual({ child: "juniper", call: "bile" });
  const white = change({ id: "c9", record_id: "n9", kind: "diaper", entry: { body: "", data: { type: "dirty", color: "white" } as never } });
  await saveAskChanges(b, [white], 8500, NOW);
  expect(callFor(b.state, [white])).toEqual({ spitUp: null, fever: null, stool: [{ child: "juniper", line: "white" }] });
  b.state = { ...b.state, records: [], outbox: b.state.outbox.map((m) => m.type === "save" ? { ...m, record: { ...m.record, child_id: null } } : m) };
  expect(callFor(b.state, [white]).stool).toEqual([{ child: null, line: "white" }]);
});

describe("one opened with Edit", () => {
  it("is hers once saved there: the card doesn't undo it, and follows that save, not a later one", () => {
    const { state } = account(), made = row({ id: "n1", revision: 1, occurred_at: at("08:40"), data: { ...bottle.entry!.data, attachment_ids: ["p"] } }),
      mine = { ...state, records: [made], ...savedInEditor(state, editSlot(bottle), "m1", NOW) }, refused = (id: string) => ({ ...mine, outbox: [{ id, generation: 3, type: "save", record: made, files: [], error: "No" }] }) as unknown as DeviceState;
    expect(undoableChanges(mine, [bottle], NOW.getTime())).toBe(false);
    expect([stuckChange(refused("m1"), bottle), stuckChange(refused("later"), bottle)]).toEqual([true, false]);
    expect([fellThrough(mine, bottle, made), fellThrough({ ...mine, settled: { m1: { discarded: true } } }, bottle)]).toEqual([false, true]);
  });
  it("doesn't say deleted for one she discarded in Sync, unless it was gone anyway, or saved for one kept as a copy", async () => {
    const b = account(), gone = change({ id: "c3", action: "delete", record_id: "r1", revision: 4 });
    b.state = { ...b.state, records: [row({ data: { method: "bottle", amount: 40, unit: "ml" } })] };
    await saveAskChanges(b, [gone], 8500, NOW);
    const sent = b.state.outbox[0], old = { ...b.state, records: [] };
    expect([withoutChain(old, sent), withoutChain(old, sent, null), withRereadRow(old, "c3", null)].map((state) => fellThrough(state, gone))).toEqual([true, false, false]);
    const c = account(), note = change({ kind: "journal", title: "Smiled", entry: { body: "Smiled", data: {} } });
    await saveAskChanges(c, [note], 8500, NOW);
    const copy = keepVisitInPersonal(c.state, c.state.outbox[0], () => "new");
    // The card follows the copy: waiting, stopped, gone through, or thrown away.
    const stopped = { ...copy, outbox: copy.outbox.map((m) => ({ ...m, error: "Tap Retry" })) };
    expect([copy, stopped, { ...copy, outbox: [] }, withoutChain(copy, copy.outbox[0])].map((state) => [keptAsCopy(state, note), !!waitingChange(state, note), stuckChange(state, note), fellThrough(state, note)]))
      .toEqual([[true, true, false, false], [true, true, true, false], [true, false, false, false], [true, false, false, true]]);
  });
  it("is never offered again once it's saved there, even after it's deleted", () => {
    const { state } = account();
    expect(savedInEditor(state, "new:feeding", "m1", NOW)).toEqual({});
    expect(changeStatus({ ...state, ...savedInEditor(state, editSlot(bottle), "m1", NOW) }, bottle)).toBe("saved");
  });
  const ask = change({ kind: "question", title: "Is her rash normal?", entry: { body: "Is her rash normal?\nOn her cheeks", data: { attachment_ids: [] } as never } });
  it("opens a question by its words alone, on the visit the card has, which is none", () => {
    expect(editorDraft(account().state, ask, "kami")).toMatchObject({ title: "", body: ask.entry!.body, data: { event_id: null } });
    expect(editorDraft(account().state, bottle, "kami")).toEqual(addedDraft(account().state, bottle, "kami"));
  });
  it("waits for her once she's changed it there, and leaves no draft behind once it's saved or taken off", async () => {
    for (const one of [ask, bottle]) {
      const b = account(), draft = editorDraft(b.state, one, "kami")!;
      const keeps = (fields: object) => { b.state = { ...b.state, drafts: { ...b.state.drafts, [editSlot(one)]: { ...draft, ...fields } as never } }; return leftInEditor(b.state, one, "kami"); };
      expect([leftInEditor(b.state, one, "kami"), keeps({}), keeps({ body: "Longer" }), keeps({ data: { ...draft.data, side: "left" } })]).toEqual([false, false, true, true]);
      if (one === ask) await saveAskChanges(b, [one], 8500, NOW); else await removeAskChange(b, one, NOW);
      expect(b.state.drafts).toEqual({});
    }
  });
});
