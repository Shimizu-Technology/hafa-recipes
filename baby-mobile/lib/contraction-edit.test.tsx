import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type EditorDraft, type Mutation } from "./models";
import { pendingRecords } from "./outbox";
import { withSessionAction } from "./session-actions";

const mock = vi.hoisted(() => ({ baby: null as any, params: {} as Record<string, string>, dismissTo: vi.fn(), toast: vi.fn(), ids: 0 }));
vi.mock("react-native", () => ({ View: "View", Image: "Image", Text: "Text", Pressable: "Pressable", useWindowDimensions: () => ({ fontScale: 1 }), Alert: { alert: vi.fn() }, AppState: { addEventListener: () => ({ remove() {} }) }, Platform: { OS: "ios" }, Modal: "Modal", useColorScheme: () => "light" }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));
vi.mock("expo-router", () => ({ useNavigationContainerRef: () => ({ getRootState: () => undefined }), useLocalSearchParams: () => mock.params, router: { push: vi.fn(), back: vi.fn(), dismissTo: mock.dismissTo } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `uuid-${++mock.ids}` }));
vi.mock("expo-document-picker", () => ({}));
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
vi.mock("../components/journal-composer", () => ({ JournalComposer: "JournalComposer", ComposerOpening: "ComposerOpening" }));
vi.mock("@/components/date-field", () => import("../components/date-field"));
const ui = vi.hoisted(() => ({ fonts: {}, typeScale: {}, radii: {}, tap: () => undefined, Icon: "Icon", PressTarget: "PressTarget", Button: "Button", Card: "Card", Chips: "Chips", Choice: "Choice", Copy: "Copy", Field: "Field", Loading: "Loading", Notice: "Notice", Section: "Section",
  Screen: ({ children, footer }: { children: unknown; footer?: unknown }) => [children, footer], useToast: () => mock.toast, useColors: () => ({}) }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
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

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(at(600))); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.spyOn(console, "error").mockImplementation(() => undefined); vi.clearAllMocks(); mock.ids = 0; mock.params = { id: "c1" }; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const mount = () => act(async () => { renderer = create(React.createElement(Edit)); });

it("shows a timed contraction's times without changing them, and saves a note with no title and no stops", async () => {
  const b = setup([timed]);
  await mount();
  expect(all("Field").map((n) => n.props.label)).not.toContain("Title");
  expect(field("Started")).toBeUndefined();
  expect(field("Ended")).toBeUndefined();
  expect(all("Choice").find((n) => n.props.label === "It has ended")).toBeUndefined();
  expect(words()).toContain("lasted 1 min 20 sec");
  expect(words()).toContain("This contraction’s times are set by the timer. Changing them is coming.");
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
  expect(field("Ended")).toBeUndefined();
  expect(words()).toContain("This contraction’s times are set by the timer.");
  expect(words()).toMatch(/Started \d/);
  // A note still saves, though the end isn't after the start.
  await act(async () => all("Field").find((n) => n.props.label === "Notes")!.props.onChange("Strong one"));
  await save();
  expect(words()).not.toContain("has to end after");
  expect(b.state.outbox.map((m: Mutation) => m.type)).toEqual(["save"]);
  expect(b.records.find((r: BabyRecord) => r.id === "c1")).toMatchObject({ occurred_at: at(10), body: "Strong one", data: { end_at: at(10) } });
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
  expect(words()).toContain("A contraction has to end after it starts.");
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
