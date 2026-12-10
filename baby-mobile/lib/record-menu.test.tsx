import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { pendingRecords } from "./outbox";

const scope = vi.hoisted(() => ({ account: null as any, reader: false, readerAnswer: undefined as Promise<boolean> | undefined, fontScale: 1, dismiss: vi.fn(), toast: vi.fn(), alert: vi.fn(), back: vi.fn() }));
vi.mock("react-native", () => ({
  Alert: { alert: (...args: unknown[]) => scope.alert(...args) },
  Platform: { OS: "ios" }, Share: { share: vi.fn() }, View: "View", useWindowDimensions: () => ({ fontScale: scope.fontScale }),
  AccessibilityInfo: { isScreenReaderEnabled: () => scope.readerAnswer ?? Promise.resolve(scope.reader) },
}));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { back: () => scope.back(), push: vi.fn() } }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/components/category-picker", () => ({ CategoryPicker: () => null }));
vi.mock("@/components/ui", () => ({ useToast: () => scope.toast, Button: "Button", Card: "Card", Copy: "Copy" }));
vi.mock("@/components/tab-stack", () => ({ headerActions: () => ({}), CareActions: () => null, HeaderPill: "HeaderPill", HeaderIconButton: "HeaderIconButton" }));
vi.mock("../components/detail-chrome", () => ({ MenuButton: () => null, ActionSheet: "ActionSheet" }));
import { DeleteQuestions, HeldDeletes, RecordMenu, deleteWithUndo } from "../components/record-menu";
import { withDeleteQuestion } from "./outbox";
import { undoableDelete } from "./quick-care";

const start = new Date("2026-11-04T17:00:00.000Z");
let renderer: ReactTestRenderer | undefined;
function setup(records: BabyRecord[]) {
  const b = {
    get records() { return pendingRecords(b.state); },
    state: { ...emptyState(), records, bootstrap: { generation: 2, active: true, ai_available: false, children: [], profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState,
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); }),
    queue: vi.fn(async (m: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; }),
    sync: vi.fn(async () => undefined),
  };
  scope.account = b;
  return b;
}
const row = (kind: BabyRecord["kind"], id: string = kind) => ({ id, kind, title: kind, body: "", child_id: "baby", occurred_at: start.toISOString(), data: {}, revision: 2, created_at: "", updated_at: "" }) as BabyRecord;
async function remove(record: BabyRecord, title: string) {
  await act(async () => { renderer = create(<RecordMenu record={record} title={title} onError={vi.fn()} />); });
  const sheet = renderer!.root.findByType("ActionSheet" as React.ElementType);
  await act(async () => { await sheet.props.actions.find((action: { title: string }) => action.title === "Delete").onPress(); });
}

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scope.reader = false; scope.readerAnswer = undefined; scope.fontScale = 1; scope.toast.mockReset(); scope.dismiss = vi.fn(); scope.toast.mockImplementation(() => scope.dismiss); scope.alert.mockReset(); scope.back.mockReset();
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("deletes a log at once with no confirm, goes back, and offers Undo for as long as the delete is held", async () => {
  const b = setup([row("diaper")]);
  await remove(row("diaper"), "Diaper");
  expect(scope.alert).not.toHaveBeenCalled();
  expect(scope.back).toHaveBeenCalledOnce();
  expect(pendingRecords(b.state)).toEqual([]);
  const [message, action] = scope.toast.mock.calls[0];
  expect(message).toBe("Diaper deleted.");
  expect(action).toMatchObject({ label: "Undo", until: start.getTime() + 8000 });
  expect(b.state.outbox[0]).toMatchObject({ type: "delete", hold_until: new Date(start.getTime() + 8500).toISOString() });
  await act(async () => { await action.onPress(); });
  expect(pendingRecords(b.state)).toEqual([row("diaper")]);
  expect(scope.toast).toHaveBeenLastCalledWith("Undone.");
});

it("gives VoiceOver 20 seconds to reach Undo", async () => {
  scope.reader = true;
  const b = setup([row("medicine")]);
  await remove(row("medicine"), "Medicine");
  expect(scope.toast.mock.calls[0][1].until).toBe(start.getTime() + 20_000);
  expect(b.state.outbox[0]).toMatchObject({ hold_until: new Date(start.getTime() + 20_500).toISOString() });
});

it("still asks first before deleting a journal entry or a saved post", async () => {
  const b = setup([row("journal")]);
  await remove(row("journal"), "Journal entry");
  expect(scope.alert).toHaveBeenCalledWith("Delete this entry?", expect.any(String), expect.any(Array));
  expect(b.state.outbox).toEqual([]);
  expect(["feeding", "sleep", "diaper", "medicine", "temperature"].every((kind) => undoableDelete({ kind: kind as BabyRecord["kind"] }))).toBe(true);
  expect(["journal", "source", "question", "event"].some((kind) => undoableDelete({ kind: kind as BabyRecord["kind"] }))).toBe(false);
});

it("after a relaunch, offers Undo again for the rest of a held delete's time, and Undo puts the log back", async () => {
  const b = setup([row("diaper")]);
  const held = (id: string, until: number, extra = {}) => ({ id, generation: 2, type: "delete", record: row("diaper"), label: "Diaper", hold_until: new Date(until).toISOString(), ...extra }) as Mutation;
  b.state = { ...b.state, outbox: [held("old", start.getTime() + 300), held("sent", start.getTime() + 4000, { sent: true }), held("nap", start.getTime() + 4000)] };
  await act(async () => { renderer = create(<HeldDeletes />); });
  expect(scope.toast).toHaveBeenCalledOnce();
  const [message, action] = scope.toast.mock.calls[0];
  expect(message).toBe("Diaper deleted.");
  expect(action).toMatchObject({ label: "Undo", until: start.getTime() + 3500 });
  await act(async () => { await action.onPress(); });
  expect(b.state.outbox.map((m: Mutation) => m.id)).toEqual(["old", "sent"]);
  expect(scope.toast).toHaveBeenLastCalledWith("Undone.");
});

it("offers nothing after a relaunch once the window has passed", async () => {
  const b = setup([row("diaper")]);
  b.state = { ...b.state, outbox: [{ id: "late", generation: 2, type: "delete", record: row("diaper"), label: "Diaper", hold_until: new Date(start.getTime() + 400).toISOString() }] };
  await act(async () => { renderer = create(<HeldDeletes />); });
  expect(scope.toast).not.toHaveBeenCalled();
});

it("asks Still delete? where she deleted the log, on Today and on its page, with Delete and Keep", async () => {
  const b = setup([row("diaper")]), theirs = { ...row("diaper"), revision: 3, data: { type: "both" } } as BabyRecord,
    change = { id: "gone", generation: 2, type: "delete", record: row("diaper"), label: "Diaper" } as Extract<Mutation, { type: "delete" }>;
  b.state = withDeleteQuestion({ ...b.state, outbox: [change] }, change, theirs);
  await act(async () => { renderer = create(<DeleteQuestions />); });
  const copy = () => renderer!.root.findAllByType("Copy" as React.ElementType).map((n) => n.props.children);
  expect(copy()).toEqual([expect.stringMatching(/^Diaper at 3:00.AM changed on the other phone\. Still delete\?$/)]);
  await act(async () => { renderer!.update(<DeleteQuestions recordId="diaper" />); });
  expect(copy()).toEqual(["Changed on the other phone. Still delete?"]);
  await act(async () => { renderer!.update(<DeleteQuestions recordId="other" />); });
  expect(copy()).toEqual([]);
  await act(async () => { renderer!.update(<DeleteQuestions recordId="diaper" />); });
  const button = (title: string) => renderer!.root.findAllByType("Button" as React.ElementType).find((n) => n.props.title === title)!;
  await act(async () => { button("Delete").props.onPress(); });
  expect(b.state.outbox).toEqual([expect.objectContaining({ id: "gone", record: expect.objectContaining({ revision: 3 }) })]);
  expect(b.sync).toHaveBeenCalled();
  b.state = withDeleteQuestion(b.state, change, theirs);
  await act(async () => { renderer!.update(<DeleteQuestions recordId="diaper" />); });
  await act(async () => { button("Keep").props.onPress(); });
  expect(b.state.outbox).toEqual([]);
  expect(pendingRecords(b.state)).toEqual([theirs]);
});

it.each([[1, 0], [1.3, "100%"], [3.1, "100%"]])("at text size %s, gives Delete and Keep each a full-size button, stacked once the words need the width", async (fontScale, basis) => {
  scope.fontScale = fontScale;
  const b = setup([row("diaper")]), change = { id: "gone", generation: 2, type: "delete", record: row("diaper"), label: "Diaper" } as Extract<Mutation, { type: "delete" }>;
  b.state = withDeleteQuestion({ ...b.state, outbox: [change] }, change, { ...row("diaper"), revision: 3 });
  await act(async () => { renderer = create(<DeleteQuestions />); });
  const buttons = renderer!.root.findAllByType("Button" as React.ElementType);
  expect(buttons.map((n) => n.props.title)).toEqual(["Delete", "Keep"]);
  for (const button of buttons) {
    // No cap on the words, and the slot grows to them.
    expect(button.props.maxFontSizeMultiplier).toBeUndefined();
    expect(button.parent!.props.style).toEqual({ flexGrow: 1, flexBasis: basis });
  }
  expect(buttons.map((n) => n.props.accessibilityLabel)).toEqual(["Still delete Diaper", "Keep Diaper with the other phone's change"]);
});

it.each(["now", "after a relaunch"])("takes the delete's toast away, label and all, once the held delete is gone, %s", async (when) => {
  const b = setup([row("diaper")]);
  const view = () => <><RecordMenu record={row("diaper")} title="Diaper" onError={vi.fn()} /><HeldDeletes /></>;
  if (when === "now") {
    await act(async () => { renderer = create(view()); });
    const sheet = renderer!.root.findByType("ActionSheet" as React.ElementType);
    await act(async () => { await sheet.props.actions.find((action: { title: string }) => action.title === "Delete").onPress(); });
  } else {
    b.state = { ...b.state, outbox: [{ id: "held", generation: 2, type: "delete", record: row("diaper"), label: "Diaper", hold_until: new Date(start.getTime() + 4000).toISOString() }] };
    await act(async () => { renderer = create(view()); });
  }
  expect(scope.toast).toHaveBeenCalledWith("Diaper deleted.", expect.objectContaining({ label: "Undo" }));
  // Still held: it stays.
  await act(async () => { renderer!.update(view()); });
  expect(scope.dismiss).not.toHaveBeenCalled();
  // Purged with her place in the family, say.
  b.state = { ...b.state, outbox: [] };
  await act(async () => { renderer!.update(view()); });
  expect(scope.dismiss).toHaveBeenCalledOnce();
});

it.each([
  ["her place in the family goes", (spaces: any[]) => ({ records: [], spaces: [spaces[0]] })],
  // The row's still on this phone, but the family it's in isn't the one she tapped in.
  ["the family begins again at another generation", (spaces: any[]) => ({ records: undefined, spaces: [spaces[0], { ...spaces[1], generation: 3 }] })],
  ["her access there changes", (spaces: any[]) => ({ records: undefined, spaces: [spaces[0], { ...spaces[1], access_version: 2 }] })],
] as const)("queues nothing and shows no toast when %s while the screen reader is asked", async (_what, purge) => {
  const family = { ...row("diaper"), space_id: "f", generation: 2 } as BabyRecord, b = setup([family]),
    spaces = [{ id: "p", kind: "personal", role: "parent", generation: 2, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }];
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, personal_space_id: "p", spaces } as any };
  let answer!: (reader: boolean) => void;
  scope.readerAnswer = new Promise((done) => { answer = done; });
  await act(async () => { renderer = create(<RecordMenu record={family} title="Diaper" onError={vi.fn()} />); });
  const sheet = renderer!.root.findByType("ActionSheet" as React.ElementType);
  let deleting!: Promise<void>;
  await act(async () => { deleting = sheet.props.actions.find((action: { title: string }) => action.title === "Delete").onPress(); });
  const after = purge(spaces);
  b.state = { ...b.state, records: after.records ?? b.state.records, bootstrap: { ...b.state.bootstrap!, spaces: after.spaces } as any };
  await act(async () => { answer(false); await deleting; });
  expect(b.state.outbox).toEqual([]);
  expect(scope.toast).not.toHaveBeenCalled();
  expect(scope.back).not.toHaveBeenCalled();
});

it("queues the row as it is now, not as it was when she tapped", async () => {
  const b = setup([row("diaper")]);
  let answer!: (reader: boolean) => void;
  scope.readerAnswer = new Promise((done) => { answer = done; });
  await act(async () => { renderer = create(<RecordMenu record={row("diaper")} title="Diaper" onError={vi.fn()} />); });
  const sheet = renderer!.root.findByType("ActionSheet" as React.ElementType);
  let deleting!: Promise<void>;
  await act(async () => { deleting = sheet.props.actions.find((action: { title: string }) => action.title === "Delete").onPress(); });
  b.state = { ...b.state, records: [{ ...row("diaper"), revision: 3 }] };
  await act(async () => { answer(false); await deleting; });
  expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete", record: expect.objectContaining({ revision: 3 }) })]);
  expect(scope.toast).toHaveBeenCalledWith("Diaper deleted.", expect.objectContaining({ label: "Undo" }));
});

it.each([["contraction", "Contraction"], ["kick_session", "Kick count"], ["milestone", "Milestone"]] as const)(
  "deletes a %s the same way as any log: no permanent confirm, held, with Undo that puts it back", async (kind, title) => {
    const b = setup([row(kind)]);
    await remove(row(kind), title);
    expect(scope.alert).not.toHaveBeenCalled();
    expect(b.state.outbox[0]).toMatchObject({ type: "delete", label: title, hold_until: new Date(start.getTime() + 8500).toISOString() });
    expect(pendingRecords(b.state)).toEqual([]);
    const [message, action] = scope.toast.mock.calls[0];
    expect(message).toBe(`${title} deleted.`);
    await act(async () => { await action.onPress(); });
    expect(b.state.outbox).toEqual([]);
    expect(pendingRecords(b.state)).toEqual([row(kind)]);
  });

it("takes back every log one delete held, all together", async () => {
  const b = setup([row("milestone", "a"), row("milestone", "b")]);
  await act(async () => { await deleteWithUndo(b as never, scope.toast, [row("milestone", "a"), row("milestone", "b")], "Milestone"); });
  expect(b.state.outbox.map((m) => m.type)).toEqual(["delete", "delete"]);
  await act(async () => { await scope.toast.mock.calls[0][1].onPress(); });
  expect(b.state.outbox).toEqual([]);
  expect(pendingRecords(b.state).map((r) => r.id).sort()).toEqual(["a", "b"]);
});

describe("deleting several logs in one tap", () => {
  const spaces = [{ id: "p", kind: "personal", role: "parent", generation: 2, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }];
  const mine = { ...row("milestone", "a"), space_id: "p", generation: 2 } as BabyRecord, ours = { ...row("milestone", "b"), space_id: "f", generation: 2 } as BabyRecord;
  const family = () => {
    const b = setup([mine, ours]);
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, personal_space_id: "p", spaces: spaces as any } };
    return b;
  };
  it("queues none of them when her place in one's family changes between the tap and the write", async () => {
    const b = family();
    let answer!: (on: boolean) => void;
    scope.readerAnswer = new Promise((done) => { answer = done; });
    const deleting = deleteWithUndo(b as never, scope.toast, [mine, ours], "Milestone");
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, spaces: spaces.map((one) => (one.id === "f" ? { ...one, access_version: 2 } : one)) as any } };
    answer(false);
    expect(await deleting).toBe(false);
    expect(b.state.outbox).toEqual([]);
    expect(scope.toast).not.toHaveBeenCalled();
  });
  it("after a relaunch inside the window, Undo takes back every delete from that tap, and both come back", async () => {
    const b = family();
    const held = (id: string, record: BabyRecord) => ({ id, generation: 2, type: "delete", record, label: "Milestone", batch: "one", batch_size: 2, hold_until: new Date(start.getTime() + 4000).toISOString() }) as Mutation;
    b.state = { ...b.state, outbox: [held("one", mine), held("two", ours)] };
    await act(async () => { renderer = create(<HeldDeletes />); });
    await act(async () => { await scope.toast.mock.calls[0][1].onPress(); });
    expect(b.state.outbox).toEqual([]);
    expect(pendingRecords(b.state).map((r) => r.id).sort()).toEqual(["a", "b"]);
    expect(pendingRecords(b.state).find((r) => r.id === "a")!.occurred_at).toBe(mine.occurred_at);
  });
  it.each([["purged", (outbox: Mutation[]) => outbox.slice(1)], ["sent", (outbox: Mutation[]) => outbox.map((m, at) => (at ? m : { ...m, sent: true }))]] as const)(
    "after a relaunch, offers no Undo when one of the tap's deletes was %s, since Undo couldn't take them all back", async (_case, change) => {
      const b = family();
      const held = (id: string, record: BabyRecord) => ({ id, generation: 2, type: "delete", record, label: "Milestone", batch: "one", batch_size: 2, hold_until: new Date(start.getTime() + 4000).toISOString() }) as Mutation;
      b.state = { ...b.state, outbox: change([held("one", mine), held("two", ours)]) };
      await act(async () => { renderer = create(<HeldDeletes />); });
      expect(scope.toast).not.toHaveBeenCalled();
    });
  it("starts Undo's time once the deletes are written, after a slow write, and holds them that long", async () => {
    const b = family(), commit = b.commit.getMockImplementation()!;
    b.commit.mockImplementationOnce(async (change) => { vi.setSystemTime(Date.now() + 1000); await commit(change); });
    await act(async () => { await deleteWithUndo(b as never, scope.toast, [mine, ours], "Milestone"); });
    const action = scope.toast.mock.calls[0][1];
    expect(action.until).toBe(start.getTime() + 1000 + 8000);
    expect(b.state.outbox.map((m) => (m as Extract<Mutation, { type: "delete" }>).hold_until)).toEqual([new Date(action.until + 500).toISOString(), new Date(action.until + 500).toISOString()]);
  });
  it("starts Undo's time once the longer hold is written too, so a slow write doesn't cut Undo short (#1054)", async () => {
    const b = family(), commit = b.commit.getMockImplementation()!;
    b.commit.mockImplementationOnce(commit).mockImplementationOnce(async (change) => { vi.setSystemTime(Date.now() + 300); await commit(change); });
    await act(async () => { await deleteWithUndo(b as never, scope.toast, [mine, ours], "Milestone"); });
    const action = scope.toast.mock.calls[0][1];
    expect(action.until).toBe(start.getTime() + 300 + 8000);
    // The write ate into the grace, and Undo still ends before the hold does.
    const held = new Date((b.state.outbox[0] as Extract<Mutation, { type: "delete" }>).hold_until!).getTime();
    expect(held).toBe(start.getTime() + 8500);
    expect(action.until).toBeLessThan(held);
  });
  it("still offers Undo, and says nothing failed, when the deletes are written but the longer hold isn't (#1054)", async () => {
    const b = family(), commit = b.commit.getMockImplementation()!, left = vi.fn();
    b.commit.mockImplementationOnce(commit).mockImplementationOnce(async () => { throw Error("This phone is full."); });
    let deleted: boolean | undefined;
    await act(async () => { deleted = await deleteWithUndo(b as never, scope.toast, [mine, ours], "Milestone", left); });
    expect(deleted).toBe(true);
    expect(left).toHaveBeenCalledOnce();
    // For the time Undo shows, which the hold they were queued with covers.
    const [message, action] = scope.toast.mock.calls[0];
    expect(message).toBe("Milestone deleted.");
    expect(action).toMatchObject({ label: "Undo", until: start.getTime() + 8000 });
    await act(async () => { await action.onPress(); });
    expect(b.state.outbox).toEqual([]);
  });
  it.each([
    ["was sent before the toast", (state: DeviceState) => ({ ...state, outbox: state.outbox.map((m) => ({ ...m, sent: true }) as Mutation) })],
    ["was purged before the toast", (state: DeviceState) => ({ ...state, outbox: [] })],
    ["was let go before the toast", (state: DeviceState) => ({ ...state, outbox: state.outbox.map((m) => ({ ...m, hold_until: undefined }) as Mutation) })],
  ] as const)("says it's deleted with no Undo when a delete %s, since Undo could only fail (#1058)", async (_when, change) => {
    const b = family(), commit = b.commit.getMockImplementation()!, left = vi.fn();
    // The longer hold's write finds them so, and fails.
    b.commit.mockImplementationOnce(commit).mockImplementationOnce(async () => { b.state = change(b.state); throw Error("gone"); });
    let deleted: boolean | undefined;
    await act(async () => { deleted = await deleteWithUndo(b as never, scope.toast, [mine, ours], "Milestone", left); });
    expect(deleted).toBe(true);
    expect(left).toHaveBeenCalledOnce();
    expect(scope.toast.mock.calls).toEqual([["Milestone deleted."]]);
  });
  it("says it's deleted with no Undo once the hold has run out by the time the toast would show (#1058)", async () => {
    const b = family(), commit = b.commit.getMockImplementation()!;
    b.commit.mockImplementationOnce(commit).mockImplementationOnce(async () => { vi.setSystemTime(Date.now() + 9000); throw Error("slow"); });
    await act(async () => { await deleteWithUndo(b as never, scope.toast, [mine, ours], "Milestone"); });
    expect(scope.toast.mock.calls).toEqual([["Milestone deleted."]]);
  });
  it("takes the toast away once any delete from the tap can't be taken back", async () => {
    const b = family();
    await act(async () => { renderer = create(<HeldDeletes />); });
    await act(async () => { await deleteWithUndo(b as never, scope.toast, [mine, ours], "Milestone"); });
    expect(b.state.outbox.map((m) => (m as Extract<Mutation, { type: "delete" }>).batch)).toEqual([b.state.outbox[0].id, b.state.outbox[0].id]);
    b.state = { ...b.state, outbox: b.state.outbox.slice(0, 1) };
    await act(async () => renderer!.update(<HeldDeletes />));
    expect(scope.dismiss).toHaveBeenCalled();
  });
});

it("#988: gives a caregiver no way to change a moment a parent showed them, and keeps their own entries' menu", async () => {
  const b = setup([]);
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, personal_space_id: "p", spaces: [
    { id: "p", kind: "personal", role: "parent", generation: 2, access_version: 1 }, { id: "f", kind: "family", role: "caregiver", generation: 2, access_version: 1 }] } as any };
  const moment = { ...row("journal", "m"), space_id: "f", data: { moment: true, caregivers: true } } as BabyRecord;
  await act(async () => { renderer = create(<RecordMenu record={moment} title="Moment" onError={vi.fn()} />); });
  expect(renderer!.root.findByType("ActionSheet" as React.ElementType).props.actions).toEqual([]);
  expect(JSON.stringify(renderer!.toJSON())).not.toContain("More actions");
  await act(async () => renderer!.unmount());
  for (const record of [{ ...row("journal", "mine"), space_id: "p" }, { ...row("milestone", "first"), space_id: "f" }] as BabyRecord[]) {
    await act(async () => { renderer = create(<RecordMenu record={record} title="Entry" onError={vi.fn()} />); });
    const sheet = renderer!.root.findByType("ActionSheet" as React.ElementType);
    expect(sheet.props.actions.map((action: { title: string }) => action.title)).toEqual(["Edit", "Delete"]);
    await act(async () => renderer!.unmount());
  }
  renderer = undefined;
});

it("says Edit at the top right, in a word, not a \"⋯\", and folds to a pencil at the largest text (#909)", async () => {
  const { EditButton } = await import("../components/record-menu"), open = vi.fn();
  await act(async () => { renderer = create(<EditButton onPress={open} />); });
  expect(renderer!.root.findByType("HeaderPill" as React.ElementType).props).toMatchObject({ title: "Edit", onPress: open });
  await act(async () => renderer!.unmount());
  scope.fontScale = 1.5;
  try {
    await act(async () => { renderer = create(<EditButton onPress={open} />); });
    expect(renderer!.root.findByType("HeaderIconButton" as React.ElementType).props).toMatchObject({ icon: "pencil-outline", label: "Edit", onPress: open });
  } finally { scope.fontScale = 1; }
});
