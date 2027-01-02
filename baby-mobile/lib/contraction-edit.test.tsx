import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type EditorDraft, type Mutation } from "./models";
import { pendingRecords } from "./outbox";
import { withSessionAction } from "./session-actions";
import { endAlreadySaved, undoSetEnd } from "./quick-care";

const mock = vi.hoisted(() => ({ baby: null as any, params: {} as Record<string, string>, dismissTo: vi.fn(), toast: vi.fn(), dismiss: vi.fn(), ids: 0, reader: false }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("react-native", () => ({ View: "View", Image: "Image", Text: "Text", Pressable: "Pressable", useWindowDimensions: () => ({ fontScale: 1 }), Alert: { alert: vi.fn() }, AppState: { addEventListener: () => ({ remove() {} }) }, Platform: { OS: "ios" }, Modal: "Modal", useColorScheme: () => "light", AccessibilityInfo: { isScreenReaderEnabled: async () => mock.reader } }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: () => ({}) }));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, useNavigation: () => ({ addListener: (_: string, arrive: () => void) => { queueMicrotask(arrive); return () => {}; } }), useNavigationContainerRef: () => ({ getRootState: () => undefined }), useLocalSearchParams: () => mock.params, router: { push: vi.fn(), back: vi.fn(), dismissTo: mock.dismissTo } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `uuid-${++mock.ids}` }));
vi.mock("expo-document-picker", () => ({}));
vi.mock("../components/photo-viewer", () => ({ PhotoViewer: "PhotoViewer" }));
vi.mock("expo-image-picker", () => ({}));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/events", () => import("./events"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/care-glance", () => import("./care-glance"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/visits", () => import("./visits"));
vi.mock("@/lib/files", () => ({ preserveFile: vi.fn(), removeLocal: vi.fn() }));
vi.mock("@/lib/reminders", () => ({ requestReminders: vi.fn() }));
vi.mock("@/components/collection-sources", () => ({ CollectionSources: "CollectionSources" }));
vi.mock("@/components/event-fields", () => ({ EventFields: "EventFields" }));
vi.mock("@/components/visit-sections", () => ({ QuestionVisit: "QuestionVisit" }));
vi.mock("../components/journal-composer", () => ({ JournalComposer: "JournalComposer", ComposerOpening: "ComposerOpening" }));
vi.mock("../components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
vi.mock("@/components/date-field", () => import("../components/date-field"));
const ui = vi.hoisted(() => ({ fonts: {}, typeScale: {}, radii: {}, tap: () => undefined, Icon: "Icon", PressTarget: "PressTarget", Button: "Button", Card: "Card", Chips: "Chips", Choice: "Choice", Copy: "Copy", Field: "Field", Loading: "Loading", Notice: "Notice", Section: "Section",
  Screen: ({ children, footer }: { children: unknown; footer?: unknown }) => [children, footer], useClosingToast: () => mock.toast, useToast: () => mock.toast, useColors: () => ({}) }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
// Delete in the editor has its own tests (record-menu, event-screen).
vi.mock("../components/delete-entry", () => ({ useDeleteEntry: () => null, screensToLeave: () => 1 }));
import Edit from "../app/edit";

const start = "2026-12-06T13:00:00.000Z", at = (seconds: number) => new Date(new Date(start).getTime() + seconds * 1000).toISOString();
/** Started and stopped with the timer: its end comes from its stop. */
const timed = withSessionAction({ ...optimisticRecord({ id: "c1", kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: start, data: {} }), revision: 2 },
  { id: "stop-1", action: "finish", at: at(80), revision: 2 });
let renderer: ReactTestRenderer | undefined;
function setup(records: BabyRecord[]) {
  const account: any = {
    owner: "o", online: true, state: { ...emptyState(), records, bootstrap: { generation: 1, active: true, ai_available: false, children: [{ id: "baby", name: "Noa", revision: 1, due_date: "2026-12-10" }], profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState,
    get records() { return pendingRecords(account.state); }, current: () => true, sync: vi.fn(), api: { record: vi.fn() },
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { account.state = change(account.state); }),
    queue: vi.fn(async (change: Mutation) => { account.state = { ...account.state, outbox: [...account.state.outbox, change] }; }),
    saveDraft: vi.fn(async (key: string, draft: EditorDraft | null) => { const drafts = { ...account.state.drafts }; if (draft) drafts[key] = draft; else delete drafts[key]; account.state = { ...account.state, drafts }; }),
  };
  mock.baby = account;
  return account;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const field = (label: string) => renderer!.root.findAll((n) => (n.type as { name?: string })?.name === "DateField").find((n) => n.props.label === label);
/** A minute fix under one of the times. */
const nudge = (label: string, spoken: string) => field(label)!.findAll((n) => String(n.type) === "Button").find((n) => n.props.accessibilityLabel === spoken)!;
const save = () => act(async () => { await all("Button").find((n) => n.props.title === "Save changes")!.props.onPress(); });
const words = () => all("Copy").concat(all("Notice")).map((n) => [n.props.children].flat().join("")).join(" | ");

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(at(600))); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.spyOn(console, "error").mockImplementation(() => undefined); vi.clearAllMocks(); mock.toast.mockImplementation(() => mock.dismiss); mock.ids = 0; mock.reader = false; mock.params = { id: "c1" }; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const mount = () => act(async () => { renderer = create(React.createElement(Edit)); });

it("keeps a timed contraction's start, and saves a note with no title, no stops and no new end", async () => {
  const b = setup([timed]);
  await mount();
  expect(all("Field").map((n) => n.props.label)).not.toContain("Title");
  expect(field("Started")).toBeUndefined();
  expect(field("Ended")!.props.value).toBe(at(80));
  // It has stopped, and can't be made open again.
  expect(all("Choice").find((n) => n.props.label === "It has ended")).toBeUndefined();
  expect(words()).toContain("Lasted 1 min 20 sec");
  expect(words()).toContain("This contraction’s start is set by the timer.");
  await act(async () => all("Field").find((n) => n.props.label === "Notes")!.props.onChange("Strong one"));
  await save();
  expect(words()).not.toMatch(/Add a title/);
  expect(b.state.outbox.map((m: Mutation) => m.type)).toEqual(["save"]);
  expect(b.records.find((r: BabyRecord) => r.id === "c1")).toMatchObject({ occurred_at: timed.occurred_at, data: { end_at: at(80) } });
  expect(mock.dismissTo).toHaveBeenCalled();
});

it("keeps both times as the timer set them when a skewed clock held the end to the start", async () => {
  // Stopped at 10:00:00 by one phone, started at 10:00:10 by another: the API holds the end to the start.
  const held = withSessionAction({ ...optimisticRecord({ id: "c1", kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: at(10), data: {} }), revision: 2 },
    { id: "stop-1", action: "finish", at: start, revision: 2 });
  expect(held.data.end_at).toBe(at(10));
  const b = setup([held]);
  await mount();
  expect(field("Started")).toBeUndefined();
  // Held to the start, which she didn't choose, so it isn't called wrong.
  expect(words()).toContain("Lasted 0 sec");
  expect(words()).not.toContain("It ends before it starts.");
  expect(words()).toContain("This contraction’s start is set by the timer.");
  expect(words()).toMatch(/Started \d/);
  // A note still saves, though the end isn't after the start.
  await act(async () => all("Field").find((n) => n.props.label === "Notes")!.props.onChange("Strong one"));
  await save();
  expect(words()).not.toContain("has to end after");
  expect(b.state.outbox.map((m: Mutation) => m.type)).toEqual(["save"]);
  expect(b.records.find((r: BabyRecord) => r.id === "c1")).toMatchObject({ occurred_at: at(10), body: "Strong one", data: { end_at: at(10) } });
});

/** The toast a new end shows, and its Undo. */
const lastToast = () => mock.toast.mock.calls.at(-1) as [string, { label: string; until: number; held: boolean; onPress: () => Promise<void> } | undefined];

it("changes only a stopped contraction's end with one held action and nothing else, and Undo takes it back", async () => {
  const b = setup([timed]);
  await mount();
  await act(async () => { all("Button").find((n) => n.props.title === "10 sec longer")!.props.onPress(); });
  expect(words()).toContain("Lasted 1 min 30 sec");
  await save();
  // No save: it would go at once, unheld, and reach the other phone inside Undo's window.
  expect(b.state.outbox.map((m: Mutation) => m.type)).toEqual(["session_action"]);
  const [end] = b.state.outbox as [Extract<Mutation, { type: "session_action" }>];
  expect(end).toMatchObject({ record_id: "c1", action: { action: "set_end", at: at(90), base: null } });
  // Held as long as its Undo shows, and a little more, so Undo never reaches the other phone.
  const [message, undo] = lastToast();
  expect(message).toMatch(/^Ends .* · lasted 1 min 30 sec$/);
  expect(undo).toMatchObject({ label: "Undo", held: true, until: Date.now() + 8000 });
  expect(Date.parse(end.hold_until!)).toBe(Date.now() + 8500);
  expect(b.records.find((r: BabyRecord) => r.id === "c1")!.data).toMatchObject({ end_at: at(90), end_set: { id: end.id, at: at(90), base: null } });
  expect(mock.dismissTo).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "c1" } });
  await act(async () => { await undo!.onPress(); });
  expect(mock.toast).toHaveBeenLastCalledWith("Undone.");
  expect(b.state.outbox).toEqual([]);
  expect(b.records.find((r: BabyRecord) => r.id === "c1")!.data.end_at).toBe(at(80));
});

it("with a note too, the end goes first and held, and the save waits behind it, built on it; Undo takes both", async () => {
  const b = setup([timed]);
  await mount();
  await act(async () => { all("Button").find((n) => n.props.title === "10 sec longer")!.props.onPress(); });
  await act(async () => all("Field").find((n) => n.props.label === "Notes")!.props.onChange("Strong one"));
  await save();
  expect(b.state.outbox.map((m: Mutation) => m.type)).toEqual(["session_action", "save"]);
  const [end, note] = b.state.outbox as [Extract<Mutation, { type: "session_action" }>, Extract<Mutation, { type: "save" }>];
  expect(end.hold_until).toBeDefined();
  expect(note.base!.after).toContain(end.id);
  expect(note.record).toMatchObject({ revision: 2, body: "Strong one", data: { end_at: at(90), end_set: { id: end.id } } });
  // What shows has the note and the new end: the save doesn't put the old end back.
  expect(b.records.find((r: BabyRecord) => r.id === "c1")).toMatchObject({ body: "Strong one", data: { end_at: at(90) } });
  await act(async () => { await lastToast()[1]!.onPress(); });
  expect(b.state.outbox).toEqual([]);
  expect(b.records.find((r: BabyRecord) => r.id === "c1")).toMatchObject({ body: "", data: { end_at: at(80) } });
});

it("opening Edit again sends a held new end and takes its Undo away, so the draft never builds on an end Undo could take back", async () => {
  const b = setup([timed]);
  await mount();
  await act(async () => field("Ended")!.props.onChange(at(70)));
  await save();
  const end = b.state.outbox[0] as Extract<Mutation, { type: "session_action" }>;
  expect(Date.parse(end.hold_until!)).toBeGreaterThan(Date.now());
  await act(async () => renderer?.unmount());
  b.sync.mockClear();
  await mount();
  expect(Date.parse((b.state.outbox[0] as Mutation & { hold_until: string }).hold_until)).toBeLessThanOrEqual(Date.now());
  expect(b.sync).toHaveBeenCalled();
  expect(mock.dismiss).toHaveBeenCalledOnce();
  // Built on the end that's going, which Undo can no longer take back.
  expect(field("Ended")!.props.value).toBe(at(70));
  await expect(undoSetEnd(b, end.id)).rejects.toThrow(endAlreadySaved);
});

it("doesn't open on a held new end it couldn't send, so a later change can't build on an end Undo then takes back", async () => {
  const b = setup([timed]);
  await mount();
  await act(async () => field("Ended")!.props.onChange(at(70)));
  await save();
  const held = b.state.outbox[0].hold_until;
  await act(async () => renderer?.unmount());
  const write = b.commit.getMockImplementation();
  b.commit.mockImplementationOnce(async () => { throw Error("This phone couldn’t save that. Try again."); });
  await mount();
  expect(field("Ended")).toBeUndefined();
  expect(words()).toContain("This phone couldn’t save that. Try again.");
  // Still held, with its Undo still showing: nothing was sent behind her back.
  expect(b.state.outbox[0].hold_until).toBe(held);
  expect(mock.dismiss).not.toHaveBeenCalled();
  b.commit.mockImplementation(write);
});

it("leaves with the Undo it has when its longer hold couldn't be written, rather than staying open on a removed draft", async () => {
  const b = setup([timed]);
  await mount();
  await act(async () => field("Ended")!.props.onChange(at(70)));
  const write = b.commit.getMockImplementation();
  let writes = 0;
  // The save's own write lands; the one that only lengthens its hold doesn't.
  b.commit.mockImplementation(async (change: (s: DeviceState) => DeviceState) => { if (++writes === 2) throw Error("Device storage unavailable"); return write!(change); });
  await save();
  const end = b.state.outbox[0] as Extract<Mutation, { type: "session_action" }>;
  expect(end.action).toMatchObject({ action: "set_end", at: at(70) });
  expect(writes).toBe(2);
  expect(words()).not.toContain("Device storage unavailable");
  expect(mock.dismissTo).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "c1" } });
  const [message, undo] = lastToast();
  expect(message).toMatch(/^Ends /);
  // The Undo it offers ends with the hold it has.
  expect(undo).toMatchObject({ label: "Undo", until: Date.parse(end.hold_until!) - 500 });
  b.commit.mockImplementation(write);
  await act(async () => { await undo!.onPress(); });
  expect(b.state.outbox).toEqual([]);
});

it("holds a new end longer with VoiceOver, and once it has gone Undo says so", async () => {
  mock.reader = true;
  const b = setup([timed]);
  await mount();
  await act(async () => field("Ended")!.props.onChange(at(70)));
  await save();
  const end = b.state.outbox[0] as Extract<Mutation, { type: "session_action" }>;
  expect(Date.parse(end.hold_until!)).toBe(Date.now() + 20_500);
  b.state = { ...b.state, outbox: b.state.outbox.map((m: Mutation) => (m.id === end.id ? { ...m, sent: true } : m)) };
  await act(async () => { await lastToast()[1]!.onPress(); });
  expect(mock.toast).toHaveBeenLastCalledWith(endAlreadySaved);
  expect(b.state.outbox).toHaveLength(1);
});

it("names the end it replaces, as it opened, so a second change follows the first", async () => {
  const changed = withSessionAction(timed, { id: "end-1", action: "set_end", at: at(90), base: null });
  const b = setup([changed]);
  await mount();
  expect(field("Ended")!.props.value).toBe(at(90));
  await act(async () => { all("Button").find((n) => n.props.title === "10 sec shorter")!.props.onPress(); });
  await save();
  expect(b.state.outbox).toEqual([expect.objectContaining({ type: "session_action", action: expect.objectContaining({ action: "set_end", at: at(80), base: "end-1" }) })]);
  expect(b.records.find((r: BabyRecord) => r.id === "c1")!.data.end_set).toMatchObject({ at: at(80), base: "end-1", earlier: [{ id: "end-1", at: at(90), base: null }] });
});

it("won't set a timed contraction's end at or before its start, or open it again", async () => {
  const b = setup([timed]);
  await mount();
  await act(async () => field("Ended")!.props.onChange(start));
  expect(words()).toContain("It ends before it starts.");
  await save();
  expect(mock.toast).toHaveBeenLastCalledWith("A contraction has to end after it starts.");
  expect(b.state.outbox).toEqual([]);
  // One reopened by an undone stop has no end to change here.
  const reopened = withSessionAction(timed, { id: "undo-1", action: "undo", target: "stop-1", at: at(90) });
  await act(async () => renderer?.unmount());
  setup([reopened]);
  await mount();
  expect(field("Ended")).toBeUndefined();
  expect(words()).toContain("No end time");
});

const logged = { ...optimisticRecord({ id: "c1", kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: start, data: { end_at: at(80) } }), revision: 1 };

it("changes the end of one logged without the timer in what's saved, to the second", async () => {
  const b = setup([logged]);
  await mount();
  expect(words()).toContain("Lasted 1 min 20 sec");
  await act(async () => { all("Button").find((n) => n.props.title === "10 sec shorter")!.props.onPress(); });
  await act(async () => field("Ended")!.props.onChange(at(65)));
  expect(words()).toContain("Lasted 1 min 5 sec");
  await save();
  expect(b.state.outbox.map((m: Mutation) => m.type)).toEqual(["save"]);
  expect((b.state.outbox[0] as Extract<Mutation, { type: "save" }>).record.data.end_at).toBe(at(65));
});

it("won't save an end at or before the start, and says why", async () => {
  const b = setup([logged]);
  await mount();
  await act(async () => field("Ended")!.props.onChange(start));
  expect(words()).toContain("It ends before it starts.");
  await save();
  expect(mock.toast).toHaveBeenLastCalledWith("A contraction has to end after it starts.");
  expect(b.state.outbox).toEqual([]);
});

it("adds an end to one nobody stopped, kept in what's saved", async () => {
  const b = setup([{ ...optimisticRecord({ id: "c1", kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: start, data: {} }), revision: 1 }]);
  await mount();
  expect(field("Ended")).toBeUndefined();
  await act(async () => { all("Choice").find((n) => n.props.label === "It has ended")!.props.onPress(); });
  expect(field("Ended")!.props.value).toBe(at(60));
  await save();
  expect(b.state.outbox).toHaveLength(1);
  expect((b.state.outbox[0] as Extract<Mutation, { type: "save" }>).record.data.end_at).toBe(at(60));
});

it("moves the end with the minute fixes, never to before a second after the start, and never past now", async () => {
  const b = setup([logged]);
  await mount();
  // Already 80 seconds after the start: 5 minutes earlier stops a second after it.
  await act(async () => nudge("Ended", "5 minutes earlier").props.onPress());
  expect(field("Ended")!.props.value).toBe(at(1));
  expect(words()).toContain("Lasted 1 sec");
  // Nothing earlier is left, so none of the earlier fixes is offered.
  expect(nudge("Ended", "30 minutes earlier").props.disabled).toBe(true);
  expect(nudge("Ended", "5 minutes earlier").props.disabled).toBe(true);
  await act(async () => nudge("Ended", "5 minutes later").props.onPress());
  expect(field("Ended")!.props.value).toBe(at(301));
  await save();
  expect((b.state.outbox[0] as Extract<Mutation, { type: "save" }>).record.data.end_at).toBe(at(301));
});

it("moves the start with the minute fixes, never to within a second of the end", async () => {
  const b = setup([logged]);
  await mount();
  await act(async () => nudge("Started", "5 minutes later").props.onPress());
  expect(field("Started")!.props.value).toBe(at(79));
  expect(nudge("Started", "5 minutes later").props.disabled).toBe(true);
  await act(async () => nudge("Started", "15 minutes earlier").props.onPress());
  expect(field("Started")!.props.value).toBe(at(79 - 900));
  await save();
  expect((b.state.outbox[0] as Extract<Mutation, { type: "save" }>).record.occurred_at).toBe(at(79 - 900));
});

it("changes or clears her strength and position notes from the row's Edit, and keeps the timer's end (item 7)", async () => {
  const marked = { ...timed, data: { ...timed.data, strength: "strong" as const, position: "lying" as const } };
  const b = setup([marked]);
  await mount();
  const chips = (label: string) => all("Chips").find((n) => n.props.label === label)!;
  expect(chips("How strong").props.value).toBe("strong");
  expect(chips("Where you were").props.value).toBe("lying");
  // The chosen one again clears it; another changes it.
  await act(async () => chips("How strong").props.onChange("strong"));
  await act(async () => chips("Where you were").props.onChange("up"));
  await save();
  expect(b.state.outbox.map((m: Mutation) => m.type)).toEqual(["save"]);
  expect(b.records.find((r: BabyRecord) => r.id === "c1")!.data).toMatchObject({ strength: null, position: "up", end_at: at(80) });
});
it("keeps her notes when an edit changes something else", async () => {
  const b = setup([{ ...timed, data: { ...timed.data, strength: "medium" as const } }]);
  await mount();
  await act(async () => all("Field").find((n) => n.props.label === "Notes")!.props.onChange("In the bath"));
  await save();
  expect(b.records.find((r: BabyRecord) => r.id === "c1")).toMatchObject({ body: "In the bath", data: { strength: "medium", end_at: at(80) } });
});
