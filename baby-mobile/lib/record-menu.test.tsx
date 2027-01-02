import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type DeviceState, type LocalFile, type Mutation } from "./models";
import { pendingRecords } from "./outbox";

const scope = vi.hoisted(() => ({ account: null as any, reader: false, readerAnswer: undefined as Promise<boolean> | undefined, fontScale: 1, dismiss: vi.fn(), toast: vi.fn(), alert: vi.fn(), back: vi.fn(), push: vi.fn() }));
vi.mock("react-native", () => ({
  Alert: { alert: (...args: unknown[]) => scope.alert(...args) },
  Platform: { OS: "ios" }, Share: { share: vi.fn() }, View: "View", useWindowDimensions: () => ({ fontScale: scope.fontScale }),
  AccessibilityInfo: { isScreenReaderEnabled: () => scope.readerAnswer ?? Promise.resolve(scope.reader) },
}));
vi.mock("expo-router", () => ({ Stack: { Screen: ({ options }: { options: { element?: React.ReactNode } }) => options.element ?? null }, router: { back: () => scope.back(), push: (route: unknown) => scope.push(route) } }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/components/category-picker", () => ({ CategoryPicker: () => null }));
vi.mock("@/components/ui", () => ({ useClosingToast: () => scope.toast, useToast: () => scope.toast, Button: "Button", Card: "Card", Copy: "Copy" }));
vi.mock("@/components/tab-stack", () => ({ headerActions: (element: React.ReactNode) => ({ element }), CareActions: ({ action }: { action?: React.ReactNode }) => action ?? null, HeaderPill: "HeaderPill", HeaderIconButton: "HeaderIconButton" }));
vi.mock("../components/detail-chrome", () => ({ MenuButton: "MenuButton", ActionSheet: "ActionSheet" }));
import { DeleteQuestions, HeldDeletes, RecordMenu, deleteWithUndo } from "../components/record-menu";
import { deletable, deleteDetail, screensToLeave, useDeleteEntry } from "../components/delete-entry";
import { withDeleteQuestion } from "./outbox";
import { undoableDelete } from "./quick-care";
import { rememberAttachmentType } from "./concerns";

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
/** The editor's Delete, as the editor draws it (app/edit.tsx), leaving with `scope.back`. */
function Deleter({ id }: { id: string }) {
  const entry = useDeleteEntry(id, undefined, () => scope.back());
  return entry && React.createElement("Delete", { title: entry.title, onPress: entry.ask });
}
/** Taps Delete at the bottom of the editor. What comes back is the confirm's Delete entry. */
async function tapDelete(record: BabyRecord): Promise<() => Promise<void>> {
  await act(async () => { renderer = create(<Deleter id={record.id} />); });
  await act(async () => { renderer!.root.findByType("Delete" as React.ElementType).props.onPress(); });
  const [, , buttons] = scope.alert.mock.calls.at(-1)!;
  return buttons.find((button: { text: string }) => button.text === "Delete entry").onPress;
}
async function remove(record: BabyRecord) {
  const confirm = await tapDelete(record);
  await act(async () => { await confirm(); });
}

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scope.reader = false; scope.readerAnswer = undefined; scope.fontScale = 1; scope.toast.mockReset(); scope.dismiss = vi.fn(); scope.toast.mockImplementation(() => scope.dismiss); scope.alert.mockReset(); scope.back.mockReset(); scope.push.mockReset();
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("asks first, then deletes a log at once, leaves, and offers Undo for as long as the delete is held (#1054)", async () => {
  const b = setup([row("diaper")]);
  await remove(row("diaper"));
  expect(scope.alert).toHaveBeenCalledWith("Delete this entry?", "You can undo this right after.", expect.any(Array));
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
  await remove(row("medicine"));
  expect(scope.toast.mock.calls[0][1].until).toBe(start.getTime() + 20_000);
  expect(b.state.outbox[0]).toMatchObject({ hold_until: new Date(start.getTime() + 20_500).toISOString() });
});

it("still asks first before deleting a journal entry or a saved post", async () => {
  const b = setup([row("journal")]);
  await act(async () => { renderer = create(<Deleter id="journal" />); });
  await act(async () => { renderer!.root.findByType("Delete" as React.ElementType).props.onPress(); });
  expect(scope.alert).toHaveBeenCalledWith("Delete this entry?", expect.stringContaining("cannot be undone after syncing"), expect.any(Array));
  expect(b.state.outbox).toEqual([]);
  // Keep entry is the cancel; only Delete entry deletes, and then she leaves.
  await act(async () => { await scope.alert.mock.calls[0][2].find((button: { text: string }) => button.text === "Delete entry").onPress(); });
  expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete", record: expect.objectContaining({ id: "journal" }) })]);
  expect(scope.toast).toHaveBeenCalledWith("Entry removed.");
  expect(scope.back).toHaveBeenCalledOnce();
  expect(["feeding", "sleep", "diaper", "medicine", "temperature"].every((kind) => undoableDelete({ kind: kind as BabyRecord["kind"] }))).toBe(true);
  expect(["journal", "source", "question", "event"].some((kind) => undoableDelete({ kind: kind as BabyRecord["kind"] }))).toBe(false);
});

it("names the photos that go with a moment, so deleting it never surprises her (Leon, Dec 11, after build 75)", async () => {
  const photos = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"];
  photos.forEach((id) => rememberAttachmentType(id, "image/jpeg"));
  const moment = { ...row("journal", "moment"), data: { moment: true, attachment_ids: photos } } as BabyRecord;
  const b = setup([moment, { ...row("milestone", "first"), data: { attachment_ids: ["p1"] } } as BabyRecord, { ...row("journal", "papers"), data: { attachment_ids: ["p1", "unread"] } } as BabyRecord]);
  await tapDelete(moment);
  expect(scope.alert).toHaveBeenLastCalledWith("Delete this moment and its 8 photos?", expect.stringContaining("cannot be undone after syncing"), expect.any(Array));
  await act(async () => renderer?.unmount());
  await tapDelete(b.state.records[1]);
  expect(scope.alert.mock.calls.at(-1)![0]).toBe("Delete this entry and its photo?");
  // A file not read as a photo yet is counted, as a file.
  await act(async () => renderer?.unmount());
  await tapDelete(b.state.records[2]);
  expect(scope.alert.mock.calls.at(-1)![0]).toBe("Delete this entry and its 2 files?");
});

it("counts photos still on their way from this phone, by their own type, so an entry added offline never says it has none", async () => {
  rememberAttachmentType("p1", "image/jpeg");
  const file = (id: string, mime_type: string) => ({ id, uri: `file:///${id}`, name: id, mime_type }) as LocalFile;
  const offline = { ...row("journal", "offline"), data: { moment: true } } as BabyRecord, mixed = { ...row("journal", "mixed"), data: { attachment_ids: ["p1"] } } as BabyRecord;
  const b = setup([offline, mixed]);
  b.state.outbox = [
    { id: "s1", generation: 2, type: "save", record: offline, files: [file("l1", "image/jpeg"), file("l2", "image/heic")] },
    { id: "s2", generation: 2, type: "save", record: mixed, files: [file("l3", "application/pdf")] },
  ] as Mutation[];
  await tapDelete(offline);
  expect(scope.alert.mock.calls.at(-1)![0]).toBe("Delete this moment and its 2 photos?");
  // A saved photo and a waiting PDF: two files.
  await act(async () => renderer?.unmount());
  await tapDelete(mixed);
  expect(scope.alert.mock.calls.at(-1)![0]).toBe("Delete this entry and its 2 files?");
});

it("names what goes with a visit that doesn't repeat, and still says its questions and notes stay", async () => {
  ["v1", "v2", "v3"].forEach((id) => rememberAttachmentType(id, "image/jpeg"));
  rememberAttachmentType("v-pdf", "application/pdf");
  const visit = (id: string, attachment_ids: string[]) => ({ ...row("event", id), data: { category: "appointment", timezone: "Pacific/Guam", attachment_ids } }) as BabyRecord,
    ask = async (record: BabyRecord) => {
      await act(async () => renderer?.unmount());
      await act(async () => { renderer = create(<Deleter id={record.id} />); });
      await act(async () => { renderer!.root.findByType("Delete" as React.ElementType).props.onPress(); });
      return scope.alert.mock.calls.at(-1)!.slice(0, 2);
    };
  const b = setup([visit("one", ["v1"]), visit("three", ["v1", "v2", "v3"]), visit("papers", ["v1", "v-pdf"]), visit("none", []), visit("waiting", [])]);
  b.state.outbox = [{ id: "s1", generation: 2, type: "save", record: b.state.records[4], files: [{ id: "l1", uri: "file:///l1", name: "l1", mime_type: "application/pdf" }] }] as Mutation[];
  const stay = "This removes it from your calendar. Its questions and notes stay in your Journal.";
  expect(await ask(b.state.records[0])).toEqual(["Delete this event and its photo?", stay]);
  expect(await ask(b.state.records[1])).toEqual(["Delete this event and its 3 photos?", stay]);
  expect(await ask(b.state.records[2])).toEqual(["Delete this event and its 2 files?", stay]);
  expect(await ask(b.state.records[3])).toEqual(["Delete this event?", stay]);
  // A paper added offline, still on this phone.
  expect(await ask(b.state.records[4])).toEqual(["Delete this event and its file?", stay]);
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
  const view = () => <><Deleter id="diaper" /><HeldDeletes /></>;
  if (when === "now") {
    await act(async () => { renderer = create(view()); });
    await act(async () => { renderer!.root.findByType("Delete" as React.ElementType).props.onPress(); });
    await act(async () => { await scope.alert.mock.calls[0][2].find((button: { text: string }) => button.text === "Delete entry").onPress(); });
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
  const confirm = await tapDelete(family);
  let deleting!: Promise<void>;
  await act(async () => { deleting = confirm(); });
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
  const confirm = await tapDelete(row("diaper"));
  let deleting!: Promise<void>;
  await act(async () => { deleting = confirm(); });
  b.state = { ...b.state, records: [{ ...row("diaper"), revision: 3 }] };
  await act(async () => { answer(false); await deleting; });
  expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete", record: expect.objectContaining({ revision: 3 }) })]);
  expect(scope.toast).toHaveBeenCalledWith("Diaper deleted.", expect.objectContaining({ label: "Undo" }));
});

it.each([["contraction", "Contraction"], ["kick_session", "Kick count"], ["milestone", "Milestone"]] as const)(
  "deletes a %s the same way as any log: held, with Undo that puts it back", async (kind, title) => {
    const b = setup([row(kind)]);
    await remove(row(kind));
    expect(scope.alert.mock.calls[0][1]).toBe("You can undo this right after.");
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

it("#988: gives a caregiver no Edit, More or Delete on a moment a parent showed them, and keeps their own entries'", async () => {
  const b = setup([]);
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, personal_space_id: "p", spaces: [
    { id: "p", kind: "personal", role: "parent", generation: 2, access_version: 1 }, { id: "f", kind: "family", role: "caregiver", generation: 2, access_version: 1 }] } as any };
  const moment = { ...row("journal", "m"), space_id: "f", data: { moment: true, caregivers: true } } as BabyRecord;
  b.state = { ...b.state, records: [moment] };
  await act(async () => { renderer = create(<><RecordMenu record={moment} title="Moment" onError={vi.fn()} /><Deleter id="m" /></>); });
  expect(renderer!.root.findAllByType("HeaderPill" as React.ElementType)).toEqual([]);
  expect(renderer!.root.findAllByType("MenuButton" as React.ElementType)).toEqual([]);
  expect(renderer!.root.findAllByType("Delete" as React.ElementType)).toEqual([]);
  expect(deletable(b.state.bootstrap, moment, "owner")).toBe(false);
  await act(async () => renderer!.unmount());
  for (const record of [{ ...row("journal", "mine"), space_id: "p" }, { ...row("milestone", "first"), space_id: "f" }] as BabyRecord[]) {
    b.state = { ...b.state, records: [record] };
    await act(async () => { renderer = create(<><RecordMenu record={record} title="Entry" onError={vi.fn()} /><Deleter id={record.id} /></>); });
    expect(renderer!.root.findByType("HeaderPill" as React.ElementType).props.title).toBe("Edit");
    expect(renderer!.root.findAllByType("MenuButton" as React.ElementType)).toEqual([]);
    expect(renderer!.root.findByType("Delete" as React.ElementType).props.title).toBe(record.kind === "journal" ? "Delete journal entry" : "Delete milestone");
    await act(async () => renderer!.unmount());
  }
  renderer = undefined;
});

it("Edit opens the editor in one tap, with no menu between, as on iPhone (#1054)", async () => {
  setup([row("diaper")]);
  await act(async () => { renderer = create(<RecordMenu record={row("diaper")} title="Diaper" onError={vi.fn()} />); });
  expect(renderer!.root.findAllByType("MenuButton" as React.ElementType)).toEqual([]);
  await act(async () => { renderer!.root.findByType("HeaderPill" as React.ElementType).props.onPress(); });
  expect(scope.push).toHaveBeenCalledWith({ pathname: "/edit", params: { id: "diaper", kind: "diaper" } });
  expect(renderer!.root.findByType("ActionSheet" as React.ElementType).props.visible).toBe(false);
});

it("keeps a saved post's organizing and sharing behind More actions beside Edit, with no Edit or Delete in it (#1054)", async () => {
  const post = { ...row("source", "post"), data: { url: "https://example.com/a" } } as BabyRecord;
  setup([post]);
  await act(async () => { renderer = create(<RecordMenu record={post} title="Saved post" onError={vi.fn()} />); });
  const more = renderer!.root.findByType("MenuButton" as React.ElementType);
  expect(more.props.label).toBe("More actions");
  await act(async () => { more.props.onPress(); });
  const sheet = renderer!.root.findByType("ActionSheet" as React.ElementType);
  expect(sheet.props.visible).toBe(true);
  expect(sheet.props.actions.map((action: { title: string }) => action.title)).toEqual(["Add to a category", "Share link"]);
  expect(renderer!.root.findByType("HeaderPill" as React.ElementType).props.title).toBe("Edit");
});

it("leaves the entry's own page with the editor once it's deleted, and only the editor from anywhere else (#1054)", () => {
  const stack = (...routes: [string, string?][]) => ({ index: routes.length - 1, routes: routes.map(([name, id]) => ({ name, ...(id ? { params: { id } } : {}) })) });
  expect(screensToLeave(stack(["(tabs)"], ["record/[id]", "a"], ["edit"]), "a")).toBe(2);
  expect(screensToLeave(stack(["(tabs)"], ["event/[id]", "a"], ["edit"]), "a")).toBe(2);
  expect(screensToLeave(stack(["(tabs)"], ["record/[id]", "b"], ["edit"]), "a")).toBe(1);
  expect(screensToLeave(stack(["milestones"], ["edit"]), "a")).toBe(1);
  expect(screensToLeave(undefined, "a")).toBe(1);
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

describe("Recently Deleted (review, Dec 11)", () => {
  /** An API that keeps deletes: bootstrap says how long. */
  const keeping = (b: ReturnType<typeof setup>, days = 30) => { b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, recently_deleted: { days, deleted_entry_photos: true } } }; return b; };
  it("deletes a moment from its editor with Undo, says it and its photos move there for the API's days, and says where it went", async () => {
    ["p1", "p2"].forEach((id) => rememberAttachmentType(id, "image/jpeg"));
    const moment = { ...row("journal", "moment"), data: { moment: true, attachment_ids: ["p1", "p2"] } } as BabyRecord;
    const b = keeping(setup([moment]), 21);
    await remove(moment);
    expect(scope.alert).toHaveBeenCalledWith("Delete this moment and its 2 photos?",
      "It and its 2 photos move to Recently Deleted for 21 days. You can undo this right after.", expect.any(Array));
    expect(b.state.outbox[0]).toMatchObject({ type: "delete", label: "Moment", hold_until: expect.any(String) });
    const [message, action] = scope.toast.mock.calls[0];
    expect(message).toBe("Moment moved to Recently Deleted.");
    expect(action).toMatchObject({ label: "Undo" });
    await act(async () => { await action.onPress(); });
    expect(pendingRecords(b.state)).toEqual([moment]);
  });
  it("does the same for a note, a question and a milestone, and a diaper still just says deleted", async () => {
    for (const kind of ["journal", "question", "milestone"] as const) {
      scope.toast.mockClear();
      keeping(setup([row(kind)]));
      await remove(row(kind));
      expect(scope.alert).toHaveBeenLastCalledWith("Delete this entry?", "It moves to Recently Deleted for 30 days. You can undo this right after.", expect.any(Array));
      expect(scope.toast.mock.calls[0][0]).toMatch(/ moved to Recently Deleted\.$/);
      await act(async () => renderer?.unmount());
    }
    scope.toast.mockClear();
    keeping(setup([row("diaper")]));
    await remove(row("diaper"));
    expect(scope.alert).toHaveBeenLastCalledWith("Delete this entry?", "You can undo this right after.", expect.any(Array));
    expect(scope.toast.mock.calls[0][0]).toBe("Diaper deleted.");
  });
  it("deletes a photographed diaper for good and limits the recovery promise to photos saved only here (#1241)", async () => {
    const diaper = { ...row("diaper"), data: { type: "dirty", attachment_ids: ["d1", "d2"] } } as BabyRecord;
    keeping(setup([diaper]));
    await remove(diaper);
    expect(scope.alert).toHaveBeenLastCalledWith("Delete this entry and its 2 files?",
      "The diaper is deleted for good. Photos used elsewhere stay there. You can recover unprotected photos saved only here from Recently Deleted for 30 days. You can undo this right after.", expect.any(Array));
  });
  it("#1242: a pictured bottle's delete promises its photos back and warns of no other files", () => {
    const bootstrap = { recently_deleted: { days: 30, deleted_entry_photos: true }, spaces: [{ id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }] } as any;
    const feed = { ...row("feeding"), space_id: "fam", data: { method: "bottle", amount: 90, unit: "ml", attachment_ids: ["unread-1", "unread-2"] } } as BabyRecord;
    expect(deleteDetail(feed, bootstrap)).toBe("The feed is deleted for good. Photos used elsewhere stay there. A parent can recover unprotected photos saved only here from Recently Deleted for 30 days. You can undo this right after.");
  });
  it("names a family's parents, keeps papers' rules and says nothing of photos a caregiver can't see", () => {
    rememberAttachmentType("v1", "image/jpeg");
    rememberAttachmentType("v2", "application/pdf");
    const bootstrap = { recently_deleted: { days: 30, deleted_entry_photos: true }, spaces: [{ id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }] } as any;
    const visit = { ...row("event"), space_id: "fam", data: { attachment_ids: ["v1", "v2"] } } as BabyRecord;
    expect(deleteDetail(visit, bootstrap)).toBe("The entry is deleted for good. Photos used elsewhere stay there. A parent can recover unprotected photos saved only here from Recently Deleted for 30 days. Other files are deleted with it.");
    expect(deleteDetail(visit, bootstrap, [{ mime_type: "image/png" }])).toContain("Files that haven’t finished uploading may be lost.");
    const paper = { ...visit, data: { attachment_ids: ["v2"] } } as BabyRecord;
    expect(deleteDetail(paper, bootstrap)).toBe("This entry and its files are deleted for good.");
    const pending = { ...row("source"), data: {} } as BabyRecord;
    expect(deleteDetail(pending, bootstrap, [{ mime_type: "image/png" }])).toMatch(/deleted for good.*uploading/);
    // A caregiver's phone never holds the parents' diaper photos, so its words are the same with or without them.
    const seen = { ...row("diaper"), space_id: "fam", data: { type: "wet" } } as BabyRecord;
    expect(deleteDetail(seen, { ...bootstrap, spaces: [{ ...bootstrap.spaces[0], role: "caregiver" }] })).toBe("You can undo this right after.");
    // Without Recently Deleted the API refuses it, and nothing here promises recovery.
    expect(deleteDetail(visit, { spaces: bootstrap.spaces })).not.toMatch(/Recently Deleted/);
  });
  it("reads the bootstrap as it is now, not as it was when the screen drew", async () => {
    const b = setup([row("milestone")]);
    Object.assign(b, { latest: () => ({ ...b.state, bootstrap: { ...b.state.bootstrap!, recently_deleted: { days: 30 } } }) });
    await remove(row("milestone"));
    expect(scope.toast.mock.calls[0][0]).toBe("Milestone moved to Recently Deleted.");
  });
  it("after a relaunch, still says the held delete moved to Recently Deleted", async () => {
    const b = keeping(setup([row("journal")]));
    b.state = { ...b.state, outbox: [{ id: "note", generation: 2, type: "delete", record: row("journal"), label: "Note",
      hold_until: new Date(start.getTime() + 4000).toISOString() } as Mutation] };
    await act(async () => { renderer = create(<HeldDeletes />); });
    expect(scope.toast.mock.calls[0][0]).toBe("Note moved to Recently Deleted.");
  });
  it("against an older API, everything is as before", async () => {
    const b = setup([row("journal")]);
    b.state = { ...b.state, outbox: [{ id: "note", generation: 2, type: "delete", record: row("journal"), label: "Note",
      hold_until: new Date(start.getTime() + 4000).toISOString() } as Mutation] };
    await act(async () => { renderer = create(<HeldDeletes />); });
    expect(scope.toast.mock.calls[0][0]).toBe("Note deleted.");
  });
});
