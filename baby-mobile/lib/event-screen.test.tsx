import { testWords } from "./test-log";
import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type EditorDraft, type Mutation, type RecordPage } from "./models";

const mock = vi.hoisted(() => ({ phone: { available: true, added: [] as unknown[], result: "saved" }, title: "" as string | undefined, upcoming: { items: [] as any[] }, baby: null as any, params: {} as Record<string, string>, compactTitle: undefined as boolean | undefined, push: vi.fn(), back: vi.fn(), replace: vi.fn(), dismiss: vi.fn(), dismissTo: vi.fn(), nav: undefined as unknown, reader: undefined as Promise<boolean> | undefined, toast: vi.fn(), shown: vi.fn(), alerts: [] as any[], ids: 0, focus: false }));
vi.mock("react-native", () => ({ View: "View", Image: "Image", Text: "Text", Pressable: "Pressable", useWindowDimensions: () => ({ width: 390, fontScale: 1 }), Alert: { alert: (...args: unknown[]) => mock.alerts.push(args) }, AppState: { addEventListener: () => ({ remove() {} }) }, AccessibilityInfo: { isScreenReaderEnabled: () => mock.reader ?? Promise.resolve(false) }, Platform: { OS: "ios" }, Modal: "Modal", ScrollView: "ScrollView" }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }));
vi.mock("@/components/category-picker", () => ({ CategoryPicker: () => null }));
vi.mock("@/components/tab-stack", () => import("../components/tab-stack"));
vi.mock("expo-router", () => ({ useFocusEffect: (effect: React.EffectCallback) => React.useEffect(() => mock.focus ? effect() : undefined, [effect]), useNavigation: () => ({ getState: () => mock.nav, addListener: (_: string, arrive: () => void) => { queueMicrotask(arrive); return () => {}; } }), Stack: { Screen: ({ options }: any) => options?.unstable_headerRightItems?.()[0]?.element ?? null }, useNavigationContainerRef: () => ({ getRootState: () => undefined }), useLocalSearchParams: () => mock.params, router: { push: mock.push, back: mock.back, replace: mock.replace, dismiss: mock.dismiss, canDismiss: () => true, dismissTo: mock.dismissTo } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `uuid-${++mock.ids}` }));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-image", () => ({ Image: "Image" }));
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
vi.mock("@/lib/files", () => ({ preserveFile: vi.fn(), removeLocal: vi.fn() }));
vi.mock("@/lib/reminders", () => ({ requestReminders: vi.fn() }));
vi.mock("@/components/collection-sources", () => ({ CollectionSources: "CollectionSources" }));
vi.mock("../components/journal-composer", () => ({
  JournalComposer: (props: { deleteButton?: React.ReactNode }) => React.createElement("JournalComposer", props, props.deleteButton),
  ComposerOpening: "ComposerOpening",
}));
vi.mock("@/components/date-field", () => ({ DateField: "DateField" }));
vi.mock("@/components/event-row", () => ({ CategoryTile: "CategoryTile", openEvent: vi.fn() }));
vi.mock("@/components/visit-sections", () => ({ VisitSections: "VisitSections", VisitLinks: "VisitLinks", EventNotes: "EventNotes", QuestionVisit: "QuestionVisit" }));
vi.mock("@/components/visit-papers", () => ({ VisitPapers: "VisitPapers" }));
vi.mock("@/lib/use-events", () => ({ useUpcomingEvents: () => mock.upcoming }));
vi.mock("@/lib/visits", () => import("./visits"));
vi.mock("@/lib/phone-calendar", () => ({ phoneCalendarAvailable: () => mock.phone.available, phoneEvent: () => ({ title: "from-helper" }), phoneEventLine: () => "Only the title, time and place are copied.", addToPhoneCalendar: async (event: unknown) => { mock.phone.added.push(event); return mock.phone.result; } }));
vi.mock("@/components/event-fields", () => import("../components/event-fields"));
const ui = vi.hoisted(() => ({ fonts: {}, typeScale: {}, radii: {}, tap: () => undefined, FilterChips: "FilterChips", Icon: "Icon", PressTarget: "PressTarget", Button: "Button", Card: "Card", Chips: "Chips", Choice: "Choice", Copy: "Copy", Field: "Field", Grouped: "Grouped", Loading: "Loading", Notice: "Notice", Row: "Row", Section: "Section", sectionHeadingLimit: 2.2,
  Screen: ({ children, footer, title, compactTitle }: { children: unknown; footer?: unknown; title?: string; compactTitle?: boolean }) => { mock.title = title; mock.compactTitle = compactTitle; return [children, footer]; }, useShowOnPage: () => mock.shown, useClosingToast: () => mock.toast, useToast: () => mock.toast, useColors: () => ({ categories: {} }) }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("../components/date-field", () => ({ DateField: "DateField" }));
import EventDetail from "../app/event/[id]";
import { occurrenceDraft } from "./events";
import { openEvent } from "@/components/event-row";
import { EventFields } from "../components/event-fields";
import Edit from "../app/edit";
import { expectNothingAboveMoves } from "./expect-ui07";
import { carePollMs } from "./today-care";

const guam = "Pacific/Guam";
let renderer: ReactTestRenderer | undefined;
function setup(records: BabyRecord[], online = true) {
  const account: any = {
    owner: "o", online, state: { ...emptyState(), records, bootstrap: { generation: 1, active: true, ai_available: false, children: [{ id: "baby", name: "Noa", revision: 1 }], profile: { display_name: "", timezone: guam, ai_consent: false } } } as DeviceState,
    get records() { return account.state.records; }, latest: () => account.state, current: () => true, sync: vi.fn(), api: { record: vi.fn(), lease: () => 1, assertLease: () => undefined },
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { account.state = change(account.state); }),
    queue: vi.fn(async (change: Mutation) => { account.state = { ...account.state, outbox: [...account.state.outbox, change] }; }),
    saveDraft: vi.fn(async (key: string, draft: EditorDraft | null) => { const drafts = { ...account.state.drafts }; if (draft) drafts[key] = draft; else delete drafts[key]; account.state = { ...account.state, drafts }; }),
  };
  mock.baby = account;
  return account;
}
const event = (extra: Partial<BabyRecord["data"]> = {}, id = "class") => ({ ...optimisticRecord({ id, kind: "event", title: "Class", body: "", child_id: null, occurred_at: "2026-11-02T00:00:00.000Z", data: { timezone: guam, recurrence: { frequency: "weekly" }, reminder_minutes: [60], ...extra } }), revision: 4 });
const found = (type: string, match: (props: any) => boolean) => renderer!.root.findAll((n) => String(n.type) === type && match(n.props))[0];
async function mount(component: React.ComponentType) { await act(async () => { renderer = create(React.createElement(component)); }); }
const press = (type: string, title: string) => act(async () => { await found(type, (p) => p.title === title).props.onPress(); });
/** A choice in one of the page's sheets, by its title; it runs once the sheet has gone. */
const sheetItem = (title: string) => found("PressTarget", (p) => p.accessibilityLabel === title || String(p.accessibilityLabel).startsWith(title + ". "));
const pick = async (title: string) => {
  await act(async () => { await sheetItem(title).props.onPress(); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 420)); });
};
/** Opens More actions at the top right and chooses from it. */
const menu = async (title: string) => { await act(async () => { await sheetItem("More actions").props.onPress(); }); await pick(title); };
/** Edit at the top right. */
const tapEdit = () => act(async () => { await sheetItem("Edit").props.onPress(); });
/** Opens the event in the editor and taps Delete event at the bottom (#1054). */
const editorDelete = async (params: Record<string, string>) => { mock.params = { kind: "event", ...params }; await mount(Edit); await press("Button", "Delete event"); };
// Event fixtures are in November 2026; relative labels must not depend on the run date.
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-08T00:00:00Z")); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.spyOn(console, "error").mockImplementation(() => undefined); vi.clearAllMocks(); mock.alerts = []; mock.ids = 0; mock.nav = undefined; mock.reader = undefined; mock.focus = false; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([true, false])("keeps the recorded Guam checkup date in Los Angeles detail (all day %s)", async all_day => {
  vi.setSystemTime(new Date("2027-03-10T00:00:00Z"));
  const row = { ...event({ category: "appointment", completed_test: true, all_day, recurrence: null, reminder_minutes: [] }),
    child_id: "baby", occurred_at: all_day ? "2027-03-09T14:00:00Z" : "2027-03-09T16:00:00Z" };
  const account = setup([row]);
  account.state.bootstrap.profile.timezone = "America/Los_Angeles";
  mock.params = { id: row.id };
  await mount(EventDetail);
  const when = found("Copy", p => p.numeric && String(p.children).includes("Mar 10"));
  expect(when?.props.children).toContain(all_day ? "All day · Pacific/Guam" : "2:00 AM · Pacific/Guam");
});

it.each([true, false])("confirms the recorded checkup date on edit from Los Angeles (all day %s)", async all_day => {
  vi.setSystemTime(new Date("2027-03-10T00:00:00Z"));
  const row = { ...event({ category: "appointment", completed_test: true, all_day, recurrence: null, reminder_minutes: [] }),
    child_id: "baby", occurred_at: all_day ? "2027-03-09T14:00:00Z" : "2027-03-09T16:00:00Z" };
  const account = setup([row]);
  account.state.bootstrap.profile.timezone = "America/Los_Angeles";
  mock.params = { kind: "event", id: row.id };
  await mount(Edit);
  await press("Button", "Save changes");
  expect(mock.toast.mock.calls[0][0]).toMatch(/saved for .*Mar 10/);
  expect(account.state.outbox[0].record.data.timezone).toBe("Pacific/Guam");
  expect(new Date(account.state.outbox[0].record.occurred_at).getTime()).toBe(Date.parse(row.occurred_at));
});

it("lets her retry opening an event after both reads cross an access change", async () => {
  const account = setup([]);
  mock.params = { id: "class" };
  const changeAccess = () => {
    const boot = account.state.bootstrap;
    const version = (boot.spaces?.[0]?.access_version ?? 0) + 1;
    account.state = { ...account.state, bootstrap: { ...boot, spaces: [
      { id: "family", kind: "family", role: "parent", generation: 1, access_version: version },
    ] } };
    return event();
  };
  account.api.record.mockImplementationOnce(changeAccess).mockImplementationOnce(changeAccess).mockResolvedValue(event());
  await mount(EventDetail);
  expect(account.api.record).toHaveBeenCalledTimes(2);
  expect(account.records).toEqual([]);
  expect(mock.title).toBe("Event unavailable");
  expect(found("Button", p => p.title === "Try again")).toBeDefined();
  await press("Button", "Try again");
  expect(account.api.record).toHaveBeenCalledTimes(3);
  await act(async () => renderer!.update(React.createElement(EventDetail)));
  expect(account.records[0].id).toBe("class");
  expect(sheetItem("Edit")).toBeDefined();
  expect(found("Notice", p => p.error)).toBeUndefined();
});

it("asks which dates an edit to a repeating event reaches, in plain words, before opening the editor", async () => {
  setup([event()]);
  mock.params = { id: "class", at: "2026-11-16T00:00:00.000Z" };
  await mount(EventDetail);
  expect(mock.push).not.toHaveBeenCalled();
  await tapEdit();
  expect(mock.push).not.toHaveBeenCalled();
  const one = sheetItem("Just this one"), future = sheetItem("All future");
  expect(one.props.accessibilityLabel).toMatch(/^Just this one\. Changes .*Nov 16 only\. The other dates stay as they are\.$/);
  expect(future.props.accessibilityLabel).toMatch(/^All future\. Changes .*Nov 16 and every date after it\. Earlier dates stay as they are\.$/);
  await pick("All future");
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "event", id: "class", scope: "future", at: "2026-11-16T00:00:00.000Z" } });
});
it("writes today in lower case mid-sentence", async () => {
  setup([{ ...event(), occurred_at: "2026-11-01T00:00:00.000Z" }]);
  mock.params = { id: "class", at: "2026-11-08T00:00:00.000Z" };
  await mount(EventDetail);
  await tapEdit();
  expect(sheetItem("Just this one").props.accessibilityLabel).toBe("Just this one. Changes today only. The other dates stay as they are.");
  expect(sheetItem("All future").props.accessibilityLabel).toBe("All future. Changes today and every date after it. Earlier dates stay as they are.");
});
it("goes straight to the editor for an event that doesn't repeat", async () => {
  setup([event({ recurrence: null })]);
  mock.params = { id: "class" };
  await mount(EventDetail);
  await tapEdit();
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "event", id: "class" } });
});
describe("Delete, at the bottom of the editor (#1054)", () => {
  // The page's own buttons, without Save in the footer under them.
  const buttons = () => renderer!.root.findAll((n) => String(n.type) === "Button").map((n) => n.props.title).filter((title) => title !== "Save changes");
  it("is last on an event's editor, asks first, and leaves the event's page with the editor", async () => {
    const b = setup([event({ recurrence: null })]);
    mock.nav = { index: 2, routes: [{ name: "(tabs)" }, { name: "event/[id]", params: { id: "class" } }, { name: "edit" }] };
    await editorDelete({ id: "class" });
    expect(buttons().at(-1)).toBe("Delete event");
    expect(b.state.outbox).toEqual([]);
    const [title, , choices] = mock.alerts[0];
    expect(title).toBe("Delete this event?");
    await act(async () => { await choices.find((one: { text: string }) => one.text === "Delete event").onPress(); });
    expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete", record: expect.objectContaining({ id: "class" }) })]);
    expect(mock.toast).toHaveBeenCalledWith("Event removed.");
    expect(mock.dismiss).toHaveBeenCalledWith(2);
    expect(mock.back).not.toHaveBeenCalled();
    // The draft goes with it, so nothing reopens the deleted event.
    expect(b.state.drafts).toEqual({});
  });
  it("isn't on a new event", async () => {
    setup([]);
    mock.params = { kind: "event", day: "2026-12-20" };
    await mount(Edit);
    expect(buttons()).not.toContain("Delete event");
  });
  it("is last on a log's editor, and a log goes with Undo once she says Delete", async () => {
    const diaper = { ...optimisticRecord({ id: "diaper", kind: "diaper", title: "Diaper", body: "", child_id: "baby", occurred_at: "2026-11-02T00:00:00.000Z", data: { type: "wet" } }), revision: 4 };
    const b = setup([diaper]);
    mock.params = { id: "diaper", kind: "diaper" };
    await mount(Edit);
    // Opened as it was saved, there is nothing to discard: Delete names the diaper, last and apart.
    expect(buttons().at(-1)).toBe("Delete diaper");
    expect(buttons()).not.toContain("Discard changes");
    await press("Button", "Delete diaper");
    expect(mock.alerts[0][0]).toBe("Delete this entry?");
    await act(async () => { await mock.alerts[0][2].find((one: { text: string }) => one.text === "Delete entry").onPress(); });
    expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete", label: "Diaper", hold_until: expect.any(String) })]);
    expect(mock.toast).toHaveBeenCalledWith("Diaper deleted.", expect.objectContaining({ label: "Undo" }));
    expect(mock.back).toHaveBeenCalledOnce();
  });
  const diaper = () => ({ ...optimisticRecord({ id: "diaper", kind: "diaper", title: "Diaper", body: "", child_id: "baby", occurred_at: "2026-11-02T00:00:00.000Z", data: { type: "wet" } }), revision: 4 });
  const confirmDelete = () => act(async () => { await mock.alerts.at(-1)[2].find((one: { text: string }) => one.text === "Delete entry").onPress(); });
  it("is there on a saved entry's draft reopened from Journal or Library, with no id in the link (#1056)", async () => {
    const j = optimisticRecord({ id: "j", kind: "journal", title: "Walk", body: "We walked", child_id: null, occurred_at: "2026-11-02T00:00:00.000Z", data: {} }), b = setup([j]);
    b.state = { ...b.state, drafts: { "record:j": { ...j, body: "We walked far", files: [], existing: true } } };
    mock.params = { draft: "record:j" };
    await mount(Edit);
    expect(found("Button", (p) => p.title === "Delete journal entry").props.onPress).toBeTypeOf("function");
  });
  it("on a reopened draft of one date of a repeating event, takes that date off (#1056)", async () => {
    const b = setup([event()]);
    b.state = { ...b.state, drafts: { "record:class": { ...event(), files: [], existing: true, ...occurrenceDraft(event(), "2026-11-09T00:00:00.000Z", "one") } } };
    mock.params = { draft: "record:class", kind: "event" };
    await mount(Edit);
    await press("Button", "Delete event");
    await pick("Just this one");
    expect(b.state.outbox[0]).toMatchObject({ type: "save", record: { id: "class", data: { exceptions: [{ original_start: "2026-11-09T00:00:00.000Z", cancelled: true }] } } });
  });
  it("shares Save's guard: Delete doesn't ask while a save is on its way, and Save waits while a delete is (#1056)", async () => {
    const b = setup([diaper()]);
    mock.params = { id: "diaper", kind: "diaper" };
    await mount(Edit);
    // A delete on its way: Save and Discard rest, and Save does nothing.
    let answer!: (reader: boolean) => void;
    mock.reader = new Promise((done) => { answer = done; });
    await press("Button", "Delete diaper");
    // Confirmed, and still on its way.
    await act(async () => { void mock.alerts.at(-1)[2].find((one: { text: string }) => one.text === "Delete entry").onPress(); });
    expect(found("Button", (p) => p.title === "Save changes").props.busy).toBe(true);
    expect(found("Button", (p) => p.title === "Delete diaper").props.disabled).toBe(true);
    await act(async () => { found("Button", (p) => p.title === "Save changes").props.onPress(); });
    expect(b.state.outbox).toEqual([]);
    await act(async () => { answer(false); });
    expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete" })]);
    expect(mock.back).toHaveBeenCalledOnce();
  });
  it("doesn't ask to delete while a save is on its way (#1056)", async () => {
    const b = setup([diaper()]);
    mock.params = { id: "diaper", kind: "diaper" };
    await mount(Edit);
    let release!: () => void;
    const commit = b.commit.getMockImplementation();
    b.commit = vi.fn((change: (s: DeviceState) => DeviceState) => new Promise<void>((done) => { release = () => { void commit(change).then(done); }; }));
    await act(async () => { void found("Button", (p) => p.title === "Save changes").props.onPress(); });
    await act(async () => { found("Button", (p) => p.title === "Delete diaper").props.onPress(); });
    expect(mock.alerts).toEqual([]);
    await act(async () => { release(); });
  });
  it("offers Delete on a partial copy that can't open offline, as its page's menu did (#1056)", async () => {
    const b = setup([{ ...diaper(), cache_partial: true }]);
    b.api.record = vi.fn(async () => { throw Error("No connection. Try again when you're online."); });
    mock.params = { id: "diaper", kind: "diaper" };
    await mount(Edit);
    expect(mock.title).toBe("Your draft");
    await press("Button", "Delete diaper");
    await confirmDelete();
    expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete", record: expect.objectContaining({ id: "diaper" }) })]);
  });
  it("keeps the partial copy's page, with why it couldn't open and Delete, when the delete fails (#1056 review)", async () => {
    const b = setup([{ ...diaper(), cache_partial: true }]);
    b.api.record = vi.fn(async () => { throw Error("No connection. Try again when you're online."); });
    mock.params = { id: "diaper", kind: "diaper" };
    await mount(Edit);
    b.commit = vi.fn(async () => { throw Error("This phone is full. Free up some space and try again."); });
    await press("Button", "Delete diaper");
    await confirmDelete();
    expect(mock.toast).toHaveBeenCalledWith("This phone is full. Free up some space and try again.");
    expect(found("Notice", (p) => p.error).props.children).toBe("No connection. Try again when you're online.");
    expect(found("Button", (p) => p.title === "Delete diaper")).toBeDefined();
  });
  it("saves nothing, and says nothing went wrong, when Save is tapped after the delete went through (#1056 review)", async () => {
    const j = optimisticRecord({ id: "j", kind: "journal", title: "Walk", body: "We walked", child_id: null, occurred_at: "2026-11-02T00:00:00.000Z", data: {} }), b = setup([j]);
    mock.params = { id: "j", kind: "journal" };
    await mount(Edit);
    await press("Button", "Delete journal entry");
    await confirmDelete();
    expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete" })]);
    // Still on screen for a moment as it leaves, with Save back on.
    await act(async () => { await found("JournalComposer", () => true).props.onSave(); });
    expect(b.state.outbox).toHaveLength(1);
    expect(found("JournalComposer", () => true).props.error).toBe("");
  });
  it("lets the draft go before it leaves, so nothing reopens what was deleted (#1056)", async () => {
    const b = setup([event({ recurrence: null })]);
    let stored!: () => void;
    const save = b.saveDraft.getMockImplementation();
    await editorDelete({ id: "class" });
    b.saveDraft = vi.fn((key: string, draft: EditorDraft | null) => new Promise<void>((done) => { stored = () => { void save(key, draft).then(done); }; }));
    await act(async () => { await mock.alerts[0][2].find((one: { text: string }) => one.text === "Delete event").onPress(); });
    expect(mock.back).not.toHaveBeenCalled();
    await act(async () => { stored(); });
    expect(mock.back).toHaveBeenCalledOnce();
  });
  it("is on a saved journal entry's page, and not on a new one's", async () => {
    setup([optimisticRecord({ id: "j", kind: "journal", title: "Walk", body: "We walked", child_id: null, occurred_at: "2026-11-02T00:00:00.000Z", data: {} })]);
    mock.params = { id: "j", kind: "journal" };
    await mount(Edit);
    expect(found("Button", (p) => p.title === "Delete journal entry").props.onPress).toBeTypeOf("function");
    await act(async () => renderer!.unmount());
    mock.params = { kind: "journal" };
    await mount(Edit);
    expect(found("Button", (p) => p.title === "Delete journal entry")).toBeUndefined();
  });
});
it("takes one date off, keeping everything else the event holds, through the outbox", async () => {
  const b = setup([event()]);
  await editorDelete({ id: "class", scope: "one", at: "2026-11-09T00:00:00.000Z" });
  await pick("Just this one");
  const [change] = b.state.outbox;
  expect(change).toMatchObject({ type: "save", record: { id: "class", revision: 4, data: { reminder_minutes: [60], exceptions: [{ original_start: "2026-11-09T00:00:00.000Z", cancelled: true, overrides: null }] } } });
  expect(mock.back).toHaveBeenCalled();
});
it("caps the event's title like a section heading, so it never breaks mid-word at the largest text (#909 walk)", async () => {
  setup([event({ recurrence: null })]);
  mock.params = { id: "class" };
  await mount(EventDetail);
  expect(found("Copy", (p) => p.kind === "heading")!.props.limit).toBe(2.2);
});
it("says a failed delete in a toast and stays, with nothing new above the event (UI-07, #1009)", async () => {
  const b = setup([event()]);
  b.queue = vi.fn(async () => { throw Error("This phone is full. Free up some space and try again."); });
  await editorDelete({ id: "class", scope: "one", at: "2026-11-09T00:00:00.000Z" });
  await pick("Just this one");
  expect(mock.toast).toHaveBeenCalledWith("This phone is full. Free up some space and try again.");
  expect(mock.back).not.toHaveBeenCalled();
  expect(renderer!.root.findAll((n) => String(n.type) === "Notice" && n.props.error)).toEqual([]);
});
it("takes one date off a visit without dropping a paper still on its way (#987)", async () => {
  const b = setup([event()]);
  const paper = { id: "paper", uri: "file:///paper.jpg", name: "paper.jpg", mime_type: "image/jpeg" };
  b.state = { ...b.state, outbox: [{ id: "m1", generation: 1, type: "save", record: event(), files: [paper] } as Mutation] };
  await editorDelete({ id: "class", scope: "one", at: "2026-11-09T00:00:00.000Z" });
  await pick("Just this one");
  expect(b.state.outbox[1]).toMatchObject({ type: "save", files: [paper] });
});
it("shows the birth record's papers from the calendar, and says they go if it's deleted (#986)", async () => {
  setup([event({ recurrence: null, birth_record: true, attachment_ids: ["paper"] })]);
  mock.params = { id: "class" };
  await mount(EventDetail);
  expect(found("VisitPapers", (p) => p.on === "birth").props.event.id).toBe("class");
  await act(async () => { renderer!.unmount(); });
  await editorDelete({ id: "class" });
  expect(mock.alerts[0][1]).toBe("This removes the birth record and its hospital papers. What’s written on your baby’s profile stays.");
  await act(async () => { renderer!.unmount(); });
  setup([event({ recurrence: null })]);
  mock.params = { id: "class" };
  await mount(EventDetail);
  expect(found("VisitPapers", () => true)).toBeUndefined();
});
it("warns that the papers go on every delete of a birth record, even one an older build made repeat (#986 review)", async () => {
  setup([event({ birth_record: true, attachment_ids: ["paper"] })]);
  await editorDelete({ id: "class", at: "2026-11-02T00:00:00.000Z" });
  expect(mock.alerts[0][1]).toBe("This removes the birth record and its hospital papers. What’s written on your baby’s profile stays.");
  // Nothing goes until she confirms.
  expect(mock.baby.state.outbox).toHaveLength(0);
});
it("shows a caregiver the birth record on the calendar but not Edit or Delete (#986 review)", async () => {
  const b = setup([{ ...event({ recurrence: null, birth_record: true }), space_id: "fam" }]);
  b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "mine", spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "caregiver", generation: 1 }] };
  mock.params = { id: "class" };
  await mount(EventDetail);
  // Not "Edit", which they can't (#1051 review): the phone's calendar is all there is, a button on the page (#909 Q9).
  expect(sheetItem("Edit")).toBeUndefined();
  expect(sheetItem("More actions")).toBeUndefined();
  expect(sheetItem("Edit event")).toBeUndefined();
  expect(sheetItem("Delete event")).toBeUndefined();
  expect(found("Button", (p) => p.title === "Add to my phone’s calendar")).toBeDefined();
  // With no phone calendar there's nothing to do, so no button at all.
  await act(async () => renderer!.unmount());
  mock.phone.available = false;
  try {
    await mount(EventDetail);
    expect(sheetItem("Edit")).toBeUndefined();
    expect(sheetItem("More actions")).toBeUndefined();
    expect(found("Button", (p) => p.title === "Add to my phone’s calendar")).toBeUndefined();
  } finally { mock.phone.available = true; }
});
it("deletes the event when all future starts from its first date, and ends it from a later one", async () => {
  const b = setup([event({ attachment_ids: ["photo"] })]);
  b.state.bootstrap.recently_deleted = { days: 30, deleted_entry_photos: true };
  await editorDelete({ id: "class", scope: "future", at: "2026-11-02T00:00:00.000Z" });
  expect(sheetItem("All future").props.accessibilityLabel).toContain("Recently Deleted for 30 days");
  await pick("All future");
  expect(b.state.outbox[0].type).toBe("delete");
  await act(async () => renderer!.unmount());
  const again = setup([event({ attachment_ids: ["photo"] })]);
  again.state.bootstrap.recently_deleted = { days: 30, deleted_entry_photos: true };
  await editorDelete({ id: "class", scope: "future", at: "2026-11-16T00:00:00.000Z" });
  expect(sheetItem("All future").props.accessibilityLabel).not.toContain("Recently Deleted");
  await pick("All future");
  expect(again.state.outbox[0]).toMatchObject({ type: "save", record: { data: { recurrence: { until: "2026-11-15" }, reminder_minutes: [60] } } });
});
it("adds Baptism with a tap on its kind and Save, with no signal, and queues it through the outbox", async () => {
  const b = setup([], false);
  mock.params = { kind: "event", day: "2026-12-20" };
  await mount(Edit);
  await act(async () => { found("FilterChips", (p) => p.label === "Suggestions").props.onChange("Baptism"); });
  await press("Button", "Save event");
  expect(b.state.outbox).toHaveLength(1);
  expect(b.state.outbox[0]).toMatchObject({ type: "save", record: { kind: "event", title: "Baptism", child_id: null, occurred_at: "2026-12-19T14:00:00.000Z", data: { all_day: true, category: "celebration", timezone: guam } } });
  expect(b.state.outbox[0].record.revision).toBeFalsy();
  expect(b.state.drafts).toEqual({});
  expect(mock.toast.mock.calls[0][0]).toMatch(/^Baptism saved for .*Dec 20/);
  expect(mock.back).toHaveBeenCalled();
});
it("won't save an event with no name, and says so where she can see it", async () => {
  const b = setup([]);
  mock.params = { kind: "event", day: "2026-12-20" };
  await mount(Edit);
  await press("Button", "Save event");
  expect(b.state.outbox).toEqual([]);
  expect(mock.toast).toHaveBeenCalledWith("Give this event a name.");
});
it("says plainly when a new repeat would go over the limit, before she leaves the form", async () => {
  const rows = Array.from({ length: 200 }, (_, n) => event({}, `s${n}`)), b = setup(rows);
  mock.params = { kind: "event", day: "2026-12-20" };
  await mount(Edit);
  await act(async () => { found("FilterChips", (p) => p.label === "Suggestions").props.onChange("Birthday"); });
  await press("Button", "Save event");
  expect(b.state.outbox).toEqual([]);
  expect(mock.toast.mock.calls[0][0]).toContain("You can keep up to 200 repeating events.");
});
it("All future from a later date queues one change that holds both parts, so neither can land alone", async () => {
  const b = setup([event()]);
  mock.params = { kind: "event", id: "class", scope: "future", at: "2026-11-16T00:00:00.000Z" };
  await mount(Edit);
  await act(async () => { found("Field", (p) => p.label === "Name").props.onChange("New class"); });
  const writes = b.commit.mock.calls.length;
  await press("Button", "Save changes");
  expect(b.commit.mock.calls.length).toBe(writes + 1);
  expect(b.state.outbox).toHaveLength(1);
  const [split] = b.state.outbox as any[];
  expect(split).toMatchObject({ type: "event_split", from_start: "2026-11-16T00:00:00.000Z", series: { id: "class", revision: 4, title: "Class", data: { recurrence: { until: "2026-11-15" }, reminder_minutes: [60] } }, event: { title: "New class", occurred_at: "2026-11-16T00:00:00.000Z", data: { reminder_minutes: [60] } } });
  expect(split.id).toBe(split.event.id);
  expect(split.event.data.recurrence.until).toBeUndefined();
  expect(mock.dismissTo).toHaveBeenCalledWith("/(tabs)/tracker");
});
it("All future sends both parts with the baby it shows, when a held draft has one that can't go with the family's event", async () => {
  const b = setup([{ ...event(), child_id: "ours", space_id: "fam" }]);
  Object.assign(b.state.bootstrap, { personal_space_id: "mine", spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }],
    children: [{ id: "ours", name: "Noa", revision: 1, space_id: "fam", generation: 1 }, { id: "test", name: "Test", revision: 1, space_id: "mine", generation: 1 }] });
  mock.params = { kind: "event", id: "class", scope: "future", at: "2026-11-16T00:00:00.000Z" };
  await mount(Edit);
  await act(async () => { found("FilterChips", (p) => p.label === "Who is it for?").props.onChange("test"); });
  expect(found("FilterChips", (p) => p.label === "Who is it for?").props.value).toBe("ours");
  await press("Button", "Save changes");
  const [split] = b.state.outbox as any[];
  expect(split.type).toBe("event_split");
  expect(split.series.child_id).toBe("ours");
  expect(split.event.child_id).toBe("ours");
});
const savedFor = async (child: string) => {
  const b = setup([]);
  Object.assign(b.state.bootstrap, { children: [{ id: "baby", name: "Noa", revision: 1, birth_date: "2026-11-01" }, { id: "sister", name: "Mia", revision: 1, birth_date: "2026-11-01" }] });
  b.state.selectedChild = "baby";
  mock.params = { kind: "event", day: "2026-12-20", child };
  await mount(Edit);
  await act(async () => { found("FilterChips", (p) => p.label === "Suggestions").props.onChange("Baptism"); });
  await press("Button", "Save event");
  return b.state.outbox[0].record.child_id;
};
it("adding from a day that shows one baby is for that baby, whichever is selected", async () => {
  expect(await savedFor("sister")).toBe("sister");
});
it("ignores a baby in the link who isn't on this account", async () => {
  expect(await savedFor("gone")).toBe("baby");
});
it("All future can't start before the date it changes from, which the old series keeps", async () => {
  const b = setup([event()]);
  mock.params = { kind: "event", id: "class", scope: "future", at: "2026-11-16T00:00:00.000Z" };
  await mount(Edit);
  await act(async () => { found("DateField", (p) => p.label === "When").props.onChange("2026-11-09T00:00:00.000Z"); });
  await press("Button", "Save changes");
  expect(b.state.outbox).toEqual([]);
  expect(mock.toast.mock.calls[0][0]).toContain("can’t start before the date you’re changing");
});
it("still says which baby one date of a series is for, where the choice would be", async () => {
  setup([{ ...event(), child_id: "baby" }]);
  mock.params = { kind: "event", id: "class", scope: "one", at: "2026-11-09T00:00:00.000Z" };
  await mount(Edit);
  expect(renderer!.root.findAll((n) => String(n.type) === "FilterChips").map((n) => n.props.label)).not.toContain("Who is it for?");
  expect(renderer!.root.findAll((n) => String(n.type) === "Copy").flatMap((n) => n.children)).toContain("For Noa");
});
it.each(["one", "future"])("offers Discard only for actual changes to a recurring date (%s)", async (scope) => {
  setup([event()]);
  mock.params = { kind: "event", id: "class", scope, at: "2026-11-09T00:00:00.000Z" };
  await mount(Edit);
  const discards = () => renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Discard changes");
  expect(discards()).toHaveLength(0);
  await act(async () => { found("Field", (p) => p.label === "Location (optional)").props.onChange("Clinic"); });
  expect(discards()).toHaveLength(1);
  await act(async () => { found("Field", (p) => p.label === "Location (optional)").props.onChange(""); });
  expect(discards()).toHaveLength(0);
});
it("edits just one date as a change on the series, and offers only what one date can hold", async () => {
  const b = setup([event()]);
  mock.params = { kind: "event", id: "class", scope: "one", at: "2026-11-09T00:00:00.000Z" };
  await mount(Edit);
  expect(renderer!.root.findAll((n) => String(n.type) === "FilterChips").map((n) => n.props.label)).toEqual(["Category"]);
  await act(async () => { found("Field", (p) => p.label === "Location (optional)").props.onChange("Clinic"); });
  await press("Button", "Save changes");
  expect(b.state.outbox[0]).toMatchObject({ record: { title: "Class", occurred_at: "2026-11-02T00:00:00.000Z", revision: 4, data: { reminder_minutes: [60], exceptions: [{ original_start: "2026-11-09T00:00:00.000Z", cancelled: false, overrides: { location: "Clinic" } }] } } });
});

const visit = (extra: Partial<BabyRecord["data"]> = {}) => ({ ...event({ recurrence: null, category: "appointment", location: "Clinic", end: "2026-11-02T00:30:00.000Z", ...extra }), title: "OB visit" });
it("shows an appointment's visit sections and Book next, and leaves other events alone", async () => {
  setup([visit()]);
  mock.params = { id: "class" };
  await mount(EventDetail);
  expect(renderer!.root.findAll((n) => String(n.type) === "VisitSections")).toHaveLength(1);
  await press("Button", "Book next");
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "event", from: "class", at: "2026-11-02T00:00:00.000Z" } });
  await act(async () => renderer!.unmount());
  setup([event({ recurrence: null, category: "family" })]);
  await mount(EventDetail);
  expect(renderer!.root.findAll((n) => String(n.type) === "VisitSections")).toHaveLength(0);
  expect(renderer!.root.findAll((n) => n.props.title === "Book next")).toHaveLength(0);
});
it("gives a visit, with its questions field, the bar's own title so it never stops under Back and Edit (QA build 73 P2)", async () => {
  setup([visit()]);
  mock.params = { id: "class" };
  await mount(EventDetail);
  expect(renderer!.root.findAll((n) => String(n.type) === "VisitSections")).toHaveLength(1);
  expect(mock.compactTitle).toBe(true);
  await act(async () => renderer!.unmount());
  // An event with no field keeps the large title the other detail pages have.
  setup([event({ recurrence: null, category: "family" })]);
  await mount(EventDetail);
  expect(mock.compactTitle).toBe(false);
});
it("says a visit for no baby is a parent's own, not the whole family's", async () => {
  const copy = () => renderer!.root.findAll((n) => String(n.type) === "Copy").flatMap((n) => n.children).join(" ");
  setup([{ ...visit(), child_id: null, created_by: "o" }]);
  mock.params = { id: "class" };
  await mount(EventDetail);
  expect(copy()).toContain("For you");
  await act(async () => renderer!.unmount());
  setup([{ ...visit(), child_id: null, created_by: "partner" }]);
  await mount(EventDetail);
  expect(copy()).toContain("For a parent");
  // A former member's: not hers.
  await act(async () => renderer!.unmount());
  setup([{ ...visit(), child_id: null, created_by: null }]);
  await mount(EventDetail);
  expect(copy()).toContain("For a parent");
  // One booked for a parent by name says whose, on either phone (D3b).
  await act(async () => renderer!.unmount());
  const b = setup([{ ...visit({ for_member: "kami" }), child_id: null, created_by: "o" }]);
  b.state.bootstrap.people = { kami: "Kami" };
  await mount(EventDetail);
  expect(copy()).toContain("For Kami");
  await act(async () => renderer!.unmount());
  setup([{ ...visit({ for_member: "o" }), child_id: null, created_by: "partner" }]);
  await mount(EventDetail);
  expect(copy()).toContain("For you");
});
describe("a parent's own visit is the parents' to change (Dec 10)", () => {
  const copy = () => renderer!.root.findAll((n) => ["Copy", "Notice"].includes(String(n.type))).flatMap((n) => n.children).join(" ");
  /** Auntie's phone: a caregiver in the family, which says who its parents are when the API does. */
  const asCaregiver = (rows: BabyRecord[], parents?: string[], role = "caregiver") => {
    const b = setup(rows);
    b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "mine", people: { kami: "Kami", leon: "Leon", o: "Auntie" }, spaces: [
      { id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 },
      { id: "fam", kind: "family", role, generation: 1, access_version: 1, ...(parents ? { parents } : {}) }] };
    return b;
  };
  const kamis = (extra: Partial<BabyRecord> = {}) => ({ ...visit(), child_id: null, space_id: "fam", created_by: "kami", ...extra }) as BabyRecord;
  const line = "Only Kami and Leon can change their own visits.";
  it("shows a caregiver Kami's own visit with no Edit, Delete or visit buttons, and says who changes it", async () => {
    asCaregiver([kamis()], ["kami", "leon"]);
    mock.params = { id: "class" };
    await mount(EventDetail);
    expect(sheetItem("Edit")).toBeUndefined();
    expect(found("VisitSections", () => true)).toBeUndefined();
    expect(found("Button", (p) => p.title === "Book next" || p.title === "Add a follow-up")).toBeUndefined();
    expect(copy()).toContain(line);
    // The editor, opened by a link: the line, and nothing to save or delete.
    await act(async () => renderer!.unmount());
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    expect(copy()).toContain(line);
    expect(found("Button", (p) => ["Save changes", "Delete event"].includes(p.title))).toBeUndefined();
    // Without every parent's name, it says parents.
    await act(async () => renderer!.unmount());
    asCaregiver([kamis()]);
    mock.params = { id: "class" };
    await mount(EventDetail);
    expect(copy()).toContain("Only parents can change their own visits.");
    await act(async () => renderer!.unmount());
    // A baby's visit, one the caregiver booked, and a parent's phone keep Edit and Delete as before.
    for (const [row, role] of [[kamis({ child_id: "baby" }), "caregiver"], [kamis({ created_by: "o" }), "caregiver"], [kamis(), "parent"]] as const) {
      asCaregiver([row], ["kami", "leon"], role);
      mock.params = { id: "class" };
      await mount(EventDetail);
      expect(sheetItem("Edit")).toBeDefined();
      expect(copy()).not.toContain("can change their own visits");
      await act(async () => renderer!.unmount());
      await editorDelete({ id: "class" });
      await act(async () => renderer!.unmount());
    }
  });
  it("treats a date of Kami's series she made a visit as hers, with no Edit or visit buttons on any of its dates", async () => {
    const date = "2026-11-09T00:00:00.000Z";
    asCaregiver([kamis({ data: { ...event().data, category: "other", exceptions: [{ original_start: date, overrides: { category: "appointment" } }] } })], ["kami", "leon"]);
    for (const at of [date, "2026-11-02T00:00:00.000Z"]) {
      mock.params = { id: "class", at };
      await mount(EventDetail);
      expect(sheetItem("Edit")).toBeUndefined();
      expect(found("VisitSections", () => true)).toBeUndefined();
      expect(copy()).toContain(line);
      await act(async () => renderer!.unmount());
    }
  });
  it("takes the API's word for a visit Kami took as hers, though the caregiver booked it and can't read for whom", async () => {
    asCaregiver([kamis({ created_by: "o", parents_visit: true })], ["kami", "leon"]);
    mock.params = { id: "class" };
    await mount(EventDetail);
    expect(sheetItem("Edit")).toBeUndefined();
    expect(copy()).toContain(line);
    await act(async () => renderer!.unmount());
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    expect(found("Button", (p) => ["Save changes", "Delete event"].includes(p.title))).toBeUndefined();
  });
  it("keeps a baby's visit it had to fetch editable when the caregiver picks Me, and says why at Save", async () => {
    const b = asCaregiver([], ["kami", "leon"]);
    b.api.record = vi.fn(async () => kamis({ child_id: "baby" }));
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    await act(async () => { found("FilterChips", (p) => p.label === "Who is it for?").props.onChange(""); });
    expect(copy()).not.toContain(line);
    await press("Button", "Save changes");
    expect(mock.toast).toHaveBeenCalledWith(line);
    expect(b.state.outbox).toEqual([]);
  });
  it("won't save a caregiver's edit that takes the baby off a baby's visit, which would make it a parent's own", async () => {
    asCaregiver([kamis({ child_id: "baby" })], ["kami", "leon"]);
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    await act(async () => { found("FilterChips", (p) => p.label === "Who is it for?").props.onChange(""); });
    await press("Button", "Save changes");
    expect(mock.toast).toHaveBeenCalledWith(line);
    expect(mock.baby.state.outbox).toEqual([]);
  });
});
it("tells her what stays when she deletes an appointment", async () => {
  setup([visit()]);
  await editorDelete({ id: "class" });
  expect(mock.alerts[0][1]).toContain("Its questions and notes stay in your Journal.");
});
it("shows the next visit she's already booked", async () => {
  setup([visit()]);
  mock.params = { id: "class" };
  const later = { event_id: "next", original_start: "2026-11-16T00:00:00.000Z", occurrence_start: "2026-11-16T00:00:00.000Z", occurrence_end: null, all_day: false, timezone: guam, title: "OB visit", category: "appointment", location: null, attendees: [], child_id: null, repeats: false, changed: false, revision: 1 };
  mock.upcoming = { items: [later] };
  await mount(EventDetail);
  expect(found("Row", (p) => p.title === "Next visit").props.detail).toContain("Nov 16");
  mock.upcoming = { items: [] };
});
it("Book next opens a form already filled in, and saves a new visit through the outbox, offline too", async () => {
  const b = setup([visit()], false);
  mock.params = { kind: "event", from: "class", at: "2026-11-02T00:00:00.000Z" };
  await mount(Edit);
  expect(renderer!.root.findAll((n) => n.props.label === "Suggestions")).toHaveLength(0);
  await press("Button", "Save next visit");
  const [change] = b.state.outbox;
  expect(change).toMatchObject({ type: "save", record: { kind: "event", title: "OB visit", occurred_at: "2026-11-16T00:00:00.000Z", child_id: null,
    data: { category: "appointment", location: "Clinic", reminder_minutes: [60], end: "2026-11-16T00:30:00.000Z" } } });
  expect(change.record.id).not.toBe("class");
  expect(change.record.revision).toBeFalsy();
  expect(change.record.data.recurrence).toBeUndefined();
  expect(mock.back).toHaveBeenCalled();
});

describe("editing one of the extra logs", () => {
  const log = (kind: BabyRecord["kind"], title: string, data: Record<string, unknown>, id = "log") => ({ ...optimisticRecord({ id, kind, title, body: "", child_id: "baby", occurred_at: "2026-11-04T02:00:00.000Z", data: data as never }), revision: 1 });
  const field = (label: string) => found("Field", (p) => p.label === label);
  const saved = (account: any) => account.state.outbox.find((m: Mutation) => m.type === "save")?.record;
  it("won't save a reading on the wrong scale, then saves the fixed one in place of the old", async () => {
    const account = setup([log("temperature", "Temperature", { value: 99.1, unit: "f", method: "armpit" })]);
    mock.params = { id: "log", kind: "temperature" };
    await mount(Edit);
    expect(field("Title")).toBeUndefined();
    await act(async () => field("Temperature").props.onChange("37"));
    await press("Button", "Save changes");
    expect(saved(account)).toBeUndefined();
    expect(String(mock.toast.mock.calls.at(-1)?.[0])).toContain("Check the number");
    await act(async () => field("Temperature").props.onChange("100.2"));
    await press("Button", "Save changes");
    expect(saved(account)).toMatchObject({ kind: "temperature", title: "Temperature", child_id: "baby", data: { value: 100.2, unit: "f", method: "armpit" } });
  });
  it("8: keeps the same fields while she types a word that's another tracker's, then refuses it", async () => {
    const account = setup([log("custom", "Bath", { label: "Bath" })]);
    mock.params = { id: "log", kind: "custom" };
    await mount(Edit);
    await act(async () => field("What is it?").props.onChange("Blood pressure"));
    expect(field("What is it?")).toBeDefined();
    expect(field("Top number")).toBeUndefined();
    await press("Button", "Save changes");
    expect(saved(account)).toBeUndefined();
    expect(String(mock.toast.mock.calls.at(-1)?.[0])).toContain("its own place");
    await act(async () => field("What is it?").props.onChange("Shot"));
    expect(field("Title")).toBeUndefined();
  });
  it("9: keeps her log hers and a baby's log on a baby", async () => {
    setup([log("custom", "118/76", { label: "Blood pressure" }), { ...log("medicine", "Tylenol", { name: "Tylenol" }, "dose") }]);
    const her = { ...mock.baby.state.records[0], child_id: null };
    mock.baby.state.records = [her, mock.baby.state.records[1]];
    mock.params = { id: "log", kind: "custom" };
    await mount(Edit);
    expect(found("Chips", (p) => p.label === "Who is this for?")).toBeUndefined();
    await act(async () => renderer!.unmount());
    mock.params = { id: "dose", kind: "medicine" };
    await mount(Edit);
    expect(found("Chips", (p) => p.label === "Who is this for?").props.options.map((option: any) => option.label)).toEqual(["Noa"]);
  });
  it("doesn't offer a saved family log a baby the API would refuse", async () => {
    setup([{ ...log("feeding", "Feed", {}, "fed"), child_id: "ours", space_id: "fam" }]);
    Object.assign(mock.baby.state.bootstrap, { personal_space_id: "mine", spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }],
      children: [{ id: "ours", name: "Noa", revision: 1, space_id: "fam", generation: 1 }, { id: "test", name: "Test", revision: 1, space_id: "mine", generation: 1 }] });
    mock.params = { id: "fed", kind: "feeding" };
    await mount(Edit);
    expect(found("Chips", (p) => p.label === "Who is this for?").props.options.map((option: any) => option.value)).toEqual(["ours"]);
  });
  it("doesn't offer a saved family event a baby the API would refuse", async () => {
    setup([{ ...event({}, "seen"), child_id: "ours", space_id: "fam" }]);
    Object.assign(mock.baby.state.bootstrap, { personal_space_id: "mine", spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }],
      children: [{ id: "ours", name: "Noa", revision: 1, space_id: "fam", generation: 1 }, { id: "test", name: "Test", revision: 1, space_id: "mine", generation: 1 }] });
    mock.params = { id: "seen", kind: "event" };
    await mount(Edit);
    const chooser = renderer!.root.findAll((n) => JSON.stringify(n.props.options ?? []).includes("ours"));
    expect(chooser.length).toBeGreaterThan(0);
    expect(JSON.stringify(chooser[0].props.options)).not.toContain("test");
  });
  it("tells a caregiver a new post stays with them", async () => {
    setup([]);
    Object.assign(mock.baby.state.bootstrap, { personal_space_id: "mine", spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "caregiver", generation: 1, access_version: 1 }],
      children: [{ id: "baby", name: "Noa", revision: 1, space_id: "fam", generation: 1 }] });
    mock.params = { kind: "source" };
    await mount(Edit);
    expect(JSON.stringify(renderer!.toJSON())).toMatch(/Only you can see this\. It isn’t shared with the family\./);
  });
  it("18: won't save a log at a time that hasn't happened", async () => {
    const account = setup([log("medicine", "Tylenol", { name: "Tylenol" })]);
    mock.params = { id: "log", kind: "medicine" };
    await mount(Edit);
    await act(async () => renderer!.root.findAll((n) => String(n.type) === "DateField").find((n) => n.props.label === "Date and time")!.props.onChange(new Date(Date.now() + 5 * 3600_000).toISOString()));
    await press("Button", "Save changes");
    expect(saved(account)).toBeUndefined();
    expect(String(mock.toast.mock.calls.at(-1)?.[0])).toContain("hasn’t happened yet");
  });
  it("20: an entry of a kind this build doesn't know opens without crashing", async () => {
    setup([log("future_kind" as never, "From a newer build", {})]);
    mock.params = { id: "log", kind: "future_kind" };
    await mount(Edit);
    expect(JSON.stringify(renderer!.toJSON())).not.toContain("undefined");
    expect(found("Button", (p) => p.title === "Save changes")).toBeDefined();
  });
  it("keeps a medicine's title to its name", async () => {
    const account = setup([log("medicine", "Vitamin D", { name: "Vitamin D" })]);
    mock.params = { id: "log", kind: "medicine" };
    await mount(Edit);
    await act(async () => field("Name").props.onChange("Gas drops"));
    await act(async () => field("Dose (optional)").props.onChange("0.3 mL"));
    await press("Button", "Save changes");
    expect(saved(account)).toMatchObject({ title: "Gas drops", data: { name: "Gas drops", dose: "0.3 mL" } });
  });
  it("leaves a shot as it was: its name in the title, its label untouched", async () => {
    const account = setup([log("custom", "Hep B", { label: "Shot" })]);
    mock.params = { id: "log", kind: "custom" };
    await mount(Edit);
    expect(field("What is it?")).toBeUndefined();
    await act(async () => field("Title").props.onChange("Hep B dose 2"));
    await press("Button", "Save changes");
    expect(saved(account)).toMatchObject({ title: "Hep B dose 2", child_id: "baby", data: { label: "Shot" } });
  });
});

describe("from the re-check of #543: typed log input outlives the editor", () => {
  const bp = () => ({ ...optimisticRecord({ id: "bp", kind: "custom", title: "118/76", body: "", child_id: null, occurred_at: "2026-11-04T02:00:00Z", data: { label: "Blood pressure" } }), revision: 1 });
  const top = () => found("Field", (p) => p.label === "Top number");
  it("brings back a cleared number, and still won't save it", async () => {
    const account = setup([bp()]);
    mock.params = { id: "bp", kind: "custom" };
    await mount(Edit);
    await act(async () => top().props.onChange(""));
    await act(async () => renderer!.unmount());
    await mount(Edit);
    expect(top().props.value).toBe("");
    await press("Button", "Save changes");
    expect(account.state.outbox).toEqual([]);
    expect(String(mock.toast.mock.calls.at(-1)?.[0])).toContain("Enter both numbers");
  });
  it("never sends the typed form to the API", async () => {
    const account = setup([bp()]);
    mock.params = { id: "bp", kind: "custom" };
    await mount(Edit);
    await act(async () => top().props.onChange("120"));
    await press("Button", "Save changes");
    const record = account.state.outbox.find((m: Mutation) => m.type === "save")?.record;
    expect(record).toMatchObject({ title: "120/76", data: { label: "Blood pressure" } });
    expect(record).not.toHaveProperty("log_form");
  });
});

describe("the form opens on a name, a date and Save", () => {
  const texts = () => renderer!.root.findAll((n) => typeof n.type === "string").flatMap((n) => n.children.filter((child) => typeof child === "string")).join(" ");
  const nameField = () => found("Field", (p) => p.label === "Name");
  const more = () => renderer!.root.findAll((n) => n.props.accessibilityLabel === "More details" || String(n.props.accessibilityLabel).startsWith("More details"))[0];
  const openNew = async () => { setup([]); mock.params = { kind: "event", day: "2026-11-20" }; await mount(Edit); };
  const remindersOn = (b: any) => { b.state.bootstrap = { ...b.state.bootstrap, reminders: { push: true } }; return b; };

  it("has nothing before the name, and everything else behind one More details", async () => {
    await openNew();
    expect(renderer!.root.findAll((n) => String(n.type) === "Field").map((n) => n.props.label)).toEqual(["Name"]);
    for (const hidden of ["Repeat", "Category", "Location", "Note"]) expect(texts()).not.toContain(hidden);
    // Who it's for is a plain choice, out from under More details.
    expect(found("FilterChips", (p) => p.label === "Who is it for?")).toBeDefined();
    expect(more()).toBeDefined();
    await act(async () => more().props.onPress());
    expect(renderer!.root.findAll((n) => String(n.type) === "Field").map((n) => n.props.label)).toEqual(expect.arrayContaining(["Name", "Location (optional)", "Who’s coming (optional)", "Note (optional)"]));
  });
  it("editing the birth record offers no repeat, kind or other baby (#986 review)", async () => {
    setup([{ ...event({ recurrence: null, birth_record: true, all_day: true, category: "other" }), title: "Birth record", child_id: "baby" }]);
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    await act(async () => more().props.onPress());
    const chips = renderer!.root.findAll((n) => String(n.type) === "FilterChips").map((n) => n.props.label);
    for (const hidden of ["Repeat", "Category", "Who is it for?"]) expect(chips).not.toContain(hidden);
    expect(renderer!.root.findAll((n) => String(n.type) === "Field").map((n) => n.props.label)).toContain("Location (optional)");
  });
  it("a car appointment saves with just a typed name, no kind asked for", async () => {
    await openNew();
    await act(async () => nameField().props.onChange("Car appointment"));
    await press("Button", "Save event");
    const queued = mock.baby.state.outbox[0];
    expect(queued.record).toMatchObject({ kind: "event", title: "Car appointment" });
    expect(queued.record.data.all_day).toBe(true);
    expect(new Date(queued.record.occurred_at).toISOString()).toBe("2026-11-19T14:00:00.000Z");
  });
  it("a suggestion fills the name, and she can still change it", async () => {
    await openNew();
    await act(async () => found("FilterChips", (p) => p.label === "Suggestions").props.onChange("Birthday"));
    expect(nameField().props.value).toBe("Birthday");
    await act(async () => nameField().props.onChange("Noa’s birthday"));
    await press("Button", "Save event");
    expect(mock.baby.state.outbox[0].record).toMatchObject({ title: "Noa’s birthday", data: { recurrence: { frequency: "yearly" }, category: "celebration" } });
  });
  it("says what a suggestion set, while More details stays shut", async () => {
    await openNew();
    await act(async () => found("FilterChips", (p) => p.label === "Suggestions").props.onChange("Birthday"));
    expect(more().props.accessibilityState.expanded).toBe(false);
    expect(texts()).toContain("Every year");
  });
  it("offers the names she's used before, newest first, once each", async () => {
    setup([{ ...event({ category: "other" }, "a"), updated_at: "2026-10-01T00:00:00.000Z" }, { ...event({}, "b"), title: "Dentist", updated_at: "2026-11-05T00:00:00.000Z" }, { ...event({}, "c"), title: "dentist", updated_at: "2026-11-01T00:00:00.000Z" }]);
    mock.params = { kind: "event" };
    await mount(Edit);
    const names = found("FilterChips", (p) => p.label === "Suggestions").props.options.map((o: any) => o.label);
    expect(names.filter((name: string) => /dentist/i.test(name))).toEqual(["Dentist"]);
    expect(names).toContain("Class");
    expect(names.indexOf("Dentist")).toBeLessThan(names.indexOf("Class"));
  });
  it("opens an existing event with what it already has showing", async () => {
    remindersOn(setup([event({ location: "Clinic", attendees: ["Grandma"], reminder_minutes: [1440] })]));
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    expect(more().props.accessibilityState.expanded).toBe(true);
    expect(found("Field", (p) => p.label === "Location (optional)").props.value).toBe("Clinic");
    expect(found("Field", (p) => p.label === "Who’s coming (optional)").props.value).toBe("Grandma");
    expect(found("FilterChips", (p) => p.label === "Reminder").props.value).toBe("1440");
  });
  it("opens a plain event with More details shut", async () => {
    setup([{ ...event(), data: { timezone: guam, all_day: true, category: "other", attendees: [] } }]);
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    expect(more().props.accessibilityState.expanded).toBe(false);
  });
  it("keeps who's coming as names, and never breaks the API's rule on them", async () => {
    await openNew();
    await act(async () => nameField().props.onChange("Baptism"));
    await act(async () => more().props.onPress());
    await act(async () => found("Field", (p) => p.label === "Who’s coming (optional)").props.onChange("Grandma, grandma ,, Auntie Rose,"));
    await press("Button", "Save event");
    expect(mock.baby.state.outbox[0].record.data.attendees).toEqual(["Grandma", "Auntie Rose"]);
  });
  it("sets one reminder, and clears it, once reminders are on", async () => {
    remindersOn(setup([]));
    mock.params = { kind: "event", day: "2026-11-20" };
    await mount(Edit);
    await act(async () => more().props.onPress());
    const reminder = () => found("FilterChips", (p) => p.label === "Reminder");
    await act(async () => reminder().props.onChange("1440"));
    expect(reminder().props.value).toBe("1440");
    await act(async () => reminder().props.onChange(""));
    await act(async () => nameField().props.onChange("Baptism"));
    await press("Button", "Save event");
    expect(mock.baby.state.outbox[0].record.data.reminder_minutes).toEqual([]);
  });
  it("keeps reminders it has no chip for until she picks one", async () => {
    remindersOn(setup([event({ reminder_minutes: [30, 120] })]));
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    await press("Button", "Save changes");
    expect(mock.baby.state.outbox[0].record.data.reminder_minutes).toEqual([30, 120]);
  });
  it("doesn't offer to discard a form nothing has been put in", async () => {
    await openNew();
    expect(renderer!.root.findAll((n) => n.props.title === "Discard draft")).toHaveLength(0);
    await act(async () => nameField().props.onChange("Dentist"));
    expect(renderer!.root.findAll((n) => n.props.title === "Discard draft")).toHaveLength(1);
  });
  it("with reminders off, offers no reminder, and says nothing about one", async () => {
    await openNew();
    await act(async () => more().props.onPress());
    expect(renderer!.root.findAll((n) => n.props.label === "Reminder")).toHaveLength(0);
    expect(texts()).not.toMatch(/Reminder|notifications/);
  });
  it("with reminders off, keeps one she already has, without calling it out or opening More details for it", async () => {
    setup([{ ...event({ recurrence: null, reminder_minutes: [1440] }), data: { timezone: guam, all_day: true, category: "other", attendees: [], reminder_minutes: [1440] } }]);
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    expect(more().props.accessibilityState.expanded).toBe(false);
    expect(more().props.accessibilityLabel).toBe("More details");
    await press("Button", "Save changes");
    expect(mock.baby.state.outbox[0].record.data.reminder_minutes).toEqual([1440]);
  });
  it("with reminders off, the event's own screen doesn't promise one", async () => {
    setup([event({ reminder_minutes: [1440], recurrence: null }, "party")]);
    mock.params = { id: "party" };
    await mount(EventDetail);
    expect(texts()).not.toContain("Reminder");
  });
  it("shows who's coming and the reminder on the event", async () => {
    remindersOn(setup([event({ attendees: ["Grandma", "Auntie Rose"], reminder_minutes: [1440], recurrence: null }, "party")]));
    mock.params = { id: "party" };
    await mount(EventDetail);
    expect(texts()).toContain("Grandma, Auntie Rose");
    expect(texts()).toContain("1 day before");
  });
});

describe("any event works", () => {
  const nameField = () => found("Field", (p) => p.label === "Name");
  const more = () => renderer!.root.findAll((n) => String(n.props.accessibilityLabel).startsWith("More details"))[0];
  const category = () => found("FilterChips", (p) => p.label === "Category");
  const openNew = async (rows: BabyRecord[] = []) => { const b = setup(rows); mock.params = { kind: "event", day: "2026-11-20" }; await mount(Edit); return b; };

  it("types a category once and it's there next time", async () => {
    const b = await openNew();
    await act(async () => nameField().props.onChange("Oil change"));
    await act(async () => more().props.onPress());
    await act(async () => category().props.onChange("new"));
    await act(async () => found("Field", (p) => p.label === "Your category").props.onChange(" Car "));
    await press("Button", "Save event");
    expect(b.state.outbox[0].record.data).toMatchObject({ category: "other", category_label: "Car" });
    await act(async () => renderer!.unmount());
    mock.params = { kind: "event" };
    await mount(Edit);
    await act(async () => more().props.onPress());
    expect(category().props.options.map((o: any) => o.label)).toContain("Car");
  });
  it("a birthday, a dentist visit and a car appointment each save with no type chosen", async () => {
    for (const title of ["Dentist", "Car appointment", "Birthday party"]) {
      const b = await openNew();
      await act(async () => nameField().props.onChange(title));
      await press("Button", "Save event");
      expect(b.state.outbox[0].record).toMatchObject({ title, data: { category: "other" } });
      expect(b.state.outbox[0].record.data.category_label).toBeUndefined();
      await act(async () => renderer!.unmount());
    }
  });
  it("calls only an explicit doctor's appointment one, so a car appointment doesn't open doctor questions", async () => {
    const car = { ...event({ recurrence: null, category: "other", category_label: "Car" }, "car"), title: "Car appointment" };
    setup([car]);
    mock.params = { id: "car" };
    await mount(EventDetail);
    expect(renderer!.root.findAll((n) => n.props.title === "Book next")).toHaveLength(0);
    expect(renderer!.root.findAll((n) => String(n.type) === "VisitSections")).toHaveLength(0);
    await act(async () => renderer!.unmount());
    setup([{ ...event({ recurrence: null, category: "appointment" }, "dr"), title: "Dr. Cruz" }]);
    mock.params = { id: "dr" };
    await mount(EventDetail);
    expect(renderer!.root.findAll((n) => n.props.title === "Book next")).toHaveLength(1);
  });
  it("says what a doctor's appointment brings, once she's chosen it", async () => {
    await openNew();
    await act(async () => found("FilterChips", (p) => p.label === "Suggestions").props.onChange("Doctor’s appointment"));
    const copy = renderer!.root.findAll((n) => String(n.type) === "Copy").flatMap((n) => n.children).join(" ");
    expect(copy).toContain("questions");
  });
  it("names an event without a category plainly, and never Other", async () => {
    setup([{ ...event({ recurrence: null, category: "other" }, "plain"), title: "Picnic" }]);
    mock.params = { id: "plain" };
    await mount(EventDetail);
    expect(mock.title).toBe("Event");
  });
  it("in a family, starts shared and changing from Shared to Just me clears a family baby", async () => {
    const b = setup([]);
    b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }],
      children: [{ id: "baby", name: "Noa", revision: 1, space_id: "fam", generation: 1 }] };
    b.state.selectedChild = "baby";
    mock.params = { kind: "event", day: "2026-11-20" };
    await mount(Edit);
    expect(more().props.accessibilityLabel).toContain("Shared with family");
    await act(async () => nameField().props.onChange("Date night"));
    await act(async () => more().props.onPress());
    const who = () => found("FilterChips", (p) => p.label === "Who can see this");
    expect(who().props.value).toBe("shared");
    await act(async () => who().props.onChange("shared"));
    await act(async () => who().props.onChange("just_me"));
    await press("Button", "Save event");
    expect(b.state.outbox[0]).toMatchObject({ space_id: "me", record: { title: "Date night", child_id: null } });
    expect(b.state.outbox[0].record.data.just_me).toBeUndefined();
  });
  it("in a family, saves shared with no choice made", async () => {
    const b = setup([]);
    b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }],
      children: [{ id: "baby", name: "Noa", revision: 1, space_id: "fam", generation: 1 }] };
    mock.params = { kind: "event", day: "2026-11-20" };
    await mount(Edit);
    await act(async () => nameField().props.onChange("Baptism"));
    await press("Button", "Save event");
    expect(b.state.outbox[0]).toMatchObject({ space_id: "fam", record: { title: "Baptism" } });
  });
  const inFamily = (b: any) => { b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }], children: [] }; };
  it("Book next goes where the form says: a shared visit's next one is shared, a private one's stays private", async () => {
    for (const [space, shown, destination] of [["fam", "Shared with family", "fam"], ["me", "Just me", "me"]]) {
      const b = setup([{ ...event({ recurrence: null, category: "appointment" }, "dr"), title: "Dr. Cruz", space_id: space }]);
      inFamily(b);
      mock.params = { kind: "event", from: "dr", at: "2026-11-02T00:00:00.000Z" };
      await mount(Edit);
      expect(more().props.accessibilityLabel).toContain(shown);
      await press("Button", "Save next visit");
      expect(b.state.outbox[0].space_id).toBe(destination);
      await act(async () => renderer!.unmount());
    }
  });
  it("Book next stamps space_id and space generation on the next-visit draft", async () => {
    const b = setup([{ ...event({ recurrence: null, category: "appointment" }, "dr"), title: "Dr. Cruz", space_id: "fam", generation: undefined }]);
    inFamily(b);
    b.state.bootstrap.spaces[1].generation = 5;
    mock.params = { kind: "event", from: "dr", at: "2026-11-02T00:00:00.000Z" };
    await mount(Edit);
    await act(async () => renderer!.unmount());
    expect(b.saveDraft).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ space_id: "fam", generation: 5, shared: true }));
  });
  const familyWithBaby = (b: any) => { inFamily(b); b.state.bootstrap = { ...b.state.bootstrap, children: [{ id: "baby", name: "Noa", revision: 1, space_id: "fam", generation: 1, birth_date: "2026-11-01" }] }; b.state.selectedChild = "baby"; };
  const who = () => found("FilterChips", (p) => p.label === "Who can see this");
  const words = () => renderer!.root.findAll((n) => String(n.type) === "Copy").flatMap((n) => n.children).join(" ");
  it("says plainly why Just me leaves the family's baby off, and puts her back on Shared", async () => {
    const b = setup([]);
    familyWithBaby(b);
    mock.params = { kind: "event", day: "2026-11-20" };
    await mount(Edit);
    await act(async () => nameField().props.onChange("Check-up"));
    await act(async () => more().props.onPress());
    await act(async () => who().props.onChange("shared"));
    expect(found("FilterChips", (p) => p.label === "Who is it for?").props.value).toBe("baby");
    expect(words()).not.toContain("can’t be on");
    await act(async () => who().props.onChange("just_me"));
    expect(words()).toContain("A Just me event can’t be on the family’s baby.");
    await act(async () => who().props.onChange("shared"));
    expect(words()).not.toContain("can’t be on");
    expect(found("FilterChips", (p) => p.label === "Who is it for?").props.value).toBe("baby");
    await press("Button", "Save event");
    expect(b.state.outbox[0]).toMatchObject({ space_id: "fam", record: { child_id: "baby" } });
  });
  it("doesn't put a baby back if she chose no baby before going to Just me", async () => {
    const b = setup([]);
    familyWithBaby(b);
    mock.params = { kind: "event", day: "2026-11-20" };
    await mount(Edit);
    await act(async () => more().props.onPress());
    await act(async () => who().props.onChange("shared"));
    await act(async () => found("FilterChips", (p) => p.label === "Who is it for?").props.onChange(""));
    await act(async () => who().props.onChange("just_me"));
    await act(async () => who().props.onChange("shared"));
    expect(found("FilterChips", (p) => p.label === "Who is it for?").props.value).toBe("");
  });
  it("shows the baby it's for while More details is shut, on an event with nothing else", async () => {
    setup([{ ...event({}, "e"), child_id: "baby", data: { timezone: guam, all_day: true, category: "other", attendees: [] } }]);
    mock.params = { kind: "event", id: "e" };
    await mount(Edit);
    expect(more().props.accessibilityState.expanded).toBe(false);
    expect(found("FilterChips", (p) => p.label === "Who is it for?").props.value).toBe("baby");
    expect(more().props.accessibilityLabel).toBe("More details");
  });
  it("is for the baby once born, from Add, Today or Tracker, with no baby in the link and none selected", async () => {
    const b = setup([]);
    b.state.bootstrap.children = [{ id: "baby", name: "Noa", revision: 1, birth_date: "2026-11-01" }];
    mock.params = { kind: "event", day: "2026-11-20" };
    await mount(Edit);
    expect(found("FilterChips", (p) => p.label === "Who is it for?").props.value).toBe("baby");
    await act(async () => nameField().props.onChange("Checkup"));
    await press("Button", "Save event");
    expect(b.state.outbox[0].record.child_id).toBe("baby");
  });
  it("is hers while she's expecting, even with the pregnancy selected, and a visit says Me", async () => {
    const b = setup([]);
    b.state.selectedChild = "baby";
    mock.params = { kind: "event", day: "2026-11-20" };
    await mount(Edit);
    await act(async () => { found("FilterChips", (p) => p.label === "Suggestions").props.onChange("Doctor’s appointment"); });
    const chips = found("FilterChips", (p) => p.label === "Who is it for?");
    expect(chips.props.value).toBe("");
    expect(chips.props.options.map((o: { label: string }) => o.label)).toEqual(["Me", "Noa"]);
    expect(found("Choice", (p) => p.label === "Offer this clinic and doctor on future visits for this family")).toBeDefined();
    await press("Button", "Save event");
    expect(b.state.outbox[0].record).toMatchObject({ child_id: null, data: { category: "appointment" } });
  });
  it("choosing who it's for or who can see it moves nothing above either (UI-07)", async () => {
    const b = setup([]);
    familyWithBaby(b);
    mock.params = { kind: "event", day: "2026-11-20" };
    await mount(Edit);
    await act(async () => more().props.onPress());
    const target = (label: string) => (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "FilterChips" && n.props.label === label)[0];
    await expectNothingAboveMoves(renderer!, target("Who is it for?"), () => found("FilterChips", (p) => p.label === "Who is it for?").props.onChange(""));
    await expectNothingAboveMoves(renderer!, target("Who can see this"), () => who().props.onChange("just_me"));
    expect(found("FilterChips", (p) => p.label === "Who is it for?").props.options.map((o: { label: string }) => o.label)).toEqual(["Just me"]);
  });
  it("names no baby on an event for the whole family", async () => {
    setup([{ ...event({}, "e"), child_id: null, data: { timezone: guam, all_day: true, category: "other", attendees: [] } }]);
    mock.params = { kind: "event", id: "e" };
    await mount(Edit);
    expect(more().props.accessibilityLabel).toBe("More details");
  });
  it("keeps a visit's questions and notes in sight after it stops being an appointment, with no Book next", async () => {
    const family = { ...event({ recurrence: null, category: "family" }, "was"), title: "Was a visit" },
      question = optimisticRecord({ id: "q", kind: "question", title: "Ask about sleep", body: "", child_id: null, occurred_at: "2026-11-01T00:00:00.000Z", data: { event_id: "was" } });
    setup([family, question]);
    mock.params = { id: "was" };
    await mount(EventDetail);
    expect(renderer!.root.findAll((n) => String(n.type) === "VisitLinks")[0].props.visit.id).toBe("was");
    expect(renderer!.root.findAll((n) => n.props.title === "Book next")).toHaveLength(0);
    expect(renderer!.root.findAll((n) => String(n.type) === "VisitSections")).toHaveLength(0);
    await act(async () => renderer!.unmount());
    await editorDelete({ id: "was" });
    expect(mock.alerts[0][1]).toContain("Its questions and notes stay in your Journal");
  });
  it("with the family flag off, asks nothing and adds nothing", async () => {
    const b = await openNew();
    await act(async () => more().props.onPress());
    expect(renderer!.root.findAll((n) => n.props.label === "Who can see this")).toHaveLength(0);
    await act(async () => nameField().props.onChange("Baptism"));
    await press("Button", "Save event");
    expect(b.state.outbox[0].space_id).toBeUndefined();
  });
});

describe("adding to the phone's calendar", () => {
  const open = async () => { setup([event({ recurrence: null }, "e")]); mock.params = { id: "e" }; await mount(EventDetail); };
  // A button on the page, with what's copied under it, not behind More actions (#909 Q9).
  const buttons = () => renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Add to my phone’s calendar");
  const tapAdd = () => act(async () => { await buttons()[0].props.onPress(); await Promise.resolve(); });
  beforeEach(() => { mock.phone = { available: true, added: [], result: "saved" }; });
  it("is one tap, and says so when it's saved", async () => {
    await open();
    await tapAdd();
    expect(mock.phone.added).toEqual([{ title: "from-helper" }]);
    expect(mock.toast).toHaveBeenCalledWith("Added to your phone’s calendar.");
  });
  it("says nothing when she cancels the sheet, or the phone can't tell", async () => {
    for (const result of ["canceled", "done"]) {
      await open();
      mock.phone.result = result; mock.toast.mockClear();
      await tapAdd();
      expect(mock.toast).not.toHaveBeenCalled();
      await act(async () => renderer!.unmount());
    }
  });
  it("says so plainly when the sheet won't open", async () => {
    mock.phone.result = "unavailable";
    await open();
    await tapAdd();
    expect(mock.toast).toHaveBeenCalledWith("Your phone’s calendar couldn’t open.");
  });
  it("isn't there on a binary without it", async () => {
    mock.phone.available = false;
    await open();
    expect(buttons()).toHaveLength(0);
  });
  it("copies nothing until she taps", async () => {
    await open();
    expect(mock.phone.added).toEqual([]);
  });
});

it("passes the shown occurrence date to visit capture, including a moved date", async () => {
  const event = { ...optimisticRecord({ id: "visit", kind: "event", title: "Visit", body: "", child_id: "baby", occurred_at: "2026-11-01T00:00:00Z", data: { category: "appointment", timezone: "UTC", recurrence: { frequency: "weekly" }, exceptions: [{ original_start: "2026-11-08T00:00:00Z", overrides: { start: "2026-11-09T00:00:00Z" } }] } }), revision: 1 };
  setup([event]); mock.params = { id: event.id, at: "2026-11-08T00:00:00Z" };
  await mount(EventDetail);
  expect(renderer!.root.findAll((n) => String(n.type) === "VisitSections")[0].props.visit.occurred_at).toBe("2026-11-09T00:00:00.000Z");
});

it("passes a moved date to what's on a recategorized repeating visit, so its shots show there (#996)", async () => {
  const event = { ...optimisticRecord({ id: "visit", kind: "event", title: "Visit", body: "", child_id: "baby", occurred_at: "2026-11-01T00:00:00Z", data: { category: "family", timezone: "UTC", recurrence: { frequency: "weekly" }, exceptions: [{ original_start: "2026-11-08T00:00:00Z", overrides: { start: "2026-11-09T00:00:00Z" } }] } }), revision: 1 };
  setup([event]); mock.params = { id: event.id, at: "2026-11-08T00:00:00Z" };
  await mount(EventDetail);
  expect(renderer!.root.findAll((n) => String(n.type) === "VisitLinks")[0].props.visit).toMatchObject({ id: "visit", occurred_at: "2026-11-09T00:00:00.000Z" });
});

it("passes an occurrence all-day override to what's on a recategorized visit, as to visit capture", async () => {
  const original = "2026-11-09T00:00:00.000Z";
  setup([event({ category: "family", all_day: false, exceptions: [{ original_start: original, overrides: { all_day: true } }] })]);
  mock.params = { id: "class", at: original }; await mount(EventDetail);
  expect(renderer!.root.findAll((n) => String(n.type) === "VisitLinks")[0].props.visit.data.all_day).toBe(true);
});

it("passes an occurrence all-day override to visit capture", async () => {
  const original = "2026-11-09T00:00:00.000Z";
  setup([event({ category: "appointment", all_day: false, exceptions: [{ original_start: original, overrides: { all_day: true } }] })]);
  mock.params = { id: "class", at: original }; await mount(EventDetail);
  expect(renderer!.root.findAll((n) => String(n.type) === "VisitSections")[0].props.visit.data.all_day).toBe(true);
});

it("hides newborn pregnancy labels even for an already-saved snapshot and clears it on save", async () => {
  const row = { ...event({ category: "appointment", recurrence: null, due_date_snapshot: "2026-12-10", clinician_age: "40 weeks" }, "born-visit"), child_id: "baby", occurred_at: "2026-12-14T00:00:00Z" };
  const b = setup([row]);b.state.bootstrap.children = [{ id: "baby", name: "Noa", due_date: "2026-12-10", birth_date: "2026-12-05", revision: 1 }];
  mock.params = { id: row.id };await mount(EventDetail);
  expect(renderer!.root.findAll((n) => String(n.type) === "Copy" && String(n.props.children).includes("Estimated from due date"))).toHaveLength(0);
  expect(JSON.stringify(renderer!.toJSON())).not.toContain("Clinic’s stated week");
  await act(async () => renderer!.unmount());mock.params = { kind: "event", id: row.id };await mount(Edit);
  expect(renderer!.root.findAll((n) => String(n.type) === "Copy" && String(n.props.children).includes("Estimated from due date"))).toHaveLength(0);
  await press("Button", "Save changes");
  expect(b.state.outbox[0].record.data.due_date_snapshot).toBeNull();
});
it("lets the contributor remove original pasted words from a shared visit", async () => {
  const row = { ...event({ category: "appointment", recurrence: null, paste_origin: { text: "original", start: 0, end: 8, original: false } }, "pasted"), created_by: "o" };
  const b = setup([row]);mock.params = { kind: "event", id: row.id };await mount(Edit);
  await press("Button", "Remove original pasted words");await press("Button", "Save changes");
  expect(b.state.outbox[0].record.data.paste_origin).toBeNull();
});
it("does not show cached visit medical words to a caregiver", async () => {
  const row = { ...event({ category: "appointment", recurrence: null, results: "Private results", paste_origin: { text: "Private original", start: 0, end: 16, original: false }, clinician_age: "35 weeks" }, "caregiver-visit"), body: "Private notes", space_id: "fam" };
  const b = setup([row]);b.state.bootstrap.spaces = [{ id: "fam", kind: "family", role: "caregiver", generation: 1 }];
  mock.params = { id: row.id };await mount(EventDetail);
  const rendered = JSON.stringify(renderer!.toJSON());
  expect(rendered).not.toContain("Private");expect(rendered).not.toContain("Clinic’s stated week");
});

it("keeps a recategorized visit private for a caregiver, including cached body text", async () => {
  const row = { ...event({ category: "other", category_label: "Class", recurrence: null, medical_visit: true }, "old-visit"), body: "Medical visit body", space_id: "fam" };
  const b = setup([row]);b.state.bootstrap.spaces = [{ id: "fam", kind: "family", role: "caregiver", generation: 1 }];
  mock.params = { id: row.id };await mount(EventDetail);
  expect(JSON.stringify(renderer!.toJSON())).not.toContain("Medical visit body");
});
it("shows an explicitly pending result without result text", async () => {
  const row = event({ category: "appointment", recurrence: null, result_status: "pending" }, "pending-visit");setup([row]);mock.params = { id: row.id };await mount(EventDetail);
  expect(JSON.stringify(renderer!.toJSON())).toContain("pending");
});
it("offers personal note capture on an ordinary caregiver class", async () => {
  const row = { ...event({ category: "other", category_label: "Class", recurrence: null }, "care-class"), space_id: "fam" };
  const b = setup([row]);b.state.bootstrap.spaces = [{ id: "fam", kind: "family", role: "caregiver", generation: 1 }];
  mock.params = { id: row.id };await mount(EventDetail);
  expect(renderer!.root.findAllByType("EventNotes" as any)).toHaveLength(1);
});

it("normalizes the future replacement snapshot for a born child", async () => {
  const row = { ...event({ category: "appointment", due_date_snapshot: "2026-12-10" }, "born-series"), child_id: "baby" };
  const b = setup([row]);b.state.bootstrap.children = [{ id: "baby", name: "Noa", due_date: "2026-12-10", birth_date: "2026-11-05", revision: 1 }];
  mock.params = { kind: "event", id: row.id, scope: "future", at: "2026-11-16T00:00:00.000Z" };
  await mount(Edit);await press("Button", "Save changes");
  expect(b.state.outbox[0].type).toBe("event_split");
  expect(b.state.outbox[0].event.data.due_date_snapshot).toBeNull();
});

it("hides medical fields when a caregiver creates a family appointment without an explicit space", async () => {
  const b = setup([]);
  b.state.bootstrap.personal_space_id = "personal";
  b.state.bootstrap.spaces = [{ id: "fam", kind: "family", role: "caregiver", generation: 1 }];
  b.state.bootstrap.children = [{ id: "baby", name: "Noa", revision: 1, space_id: "fam" }];
  b.state.drafts.newVisit = { id: "new-visit", kind: "event", title: "Checkup", body: "", child_id: "baby", occurred_at: "2026-11-09T00:00:00Z", files: [], data: { category: "appointment", timezone: guam } };
  mock.params = { kind: "event", draft: "newVisit" };await mount(Edit);
  const labels = renderer!.root.findAll((n) => String(n.type) === "Field").map((n) => n.props.label);
  expect(labels).not.toContain("Results (optional)");expect(labels).not.toContain("Clinic’s stated week (optional)");expect(labels).not.toContain("Doctor (optional)");
  await press("Button", "Save event");
  expect(b.state.outbox[0]).toMatchObject({ space_id: "fam", record: { child_id: "baby" } });
});
it.each([true, false])("saves a follow-up in the original space with a valid child link (family child: %s)", async (familyChild) => {
  const row = { ...event({ category: "appointment", recurrence: null, follow_up: "Bring the report" }, "followup-visit"), child_id: "baby", space_id: familyChild ? "fam" : "personal" };
  const b = setup([row]);b.state.bootstrap.personal_space_id = "personal";
  b.state.bootstrap.spaces = [{ id: "personal", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }];
  b.state.bootstrap.children = [{ id: "baby", name: "Noa", revision: 1, space_id: row.space_id }];
  mock.params = { id: row.id };await mount(EventDetail);await press("Button", "Add a follow-up");
  const target = mock.push.mock.calls.at(-1)![0];await act(async () => renderer!.unmount());mock.params = target.params;await mount(Edit);await press("Button", "Save event");
  expect(b.state.outbox[0]).toMatchObject({ space_id: row.space_id, record: { title: "Follow up: Class", body: "", child_id: "baby", data: { reminder_minutes: [] } } });
});

it("keeps follow_up off the reminder draft and out of caregiver backups", async () => {
  const { backupState } = await import("./family-access");
  const row = { ...event({ category: "appointment", recurrence: null, follow_up: "Private biopsy results" }, "med-visit"), title: "OB checkup", child_id: "baby", space_id: "fam", generation: 1 };
  const b = setup([row]);
  b.state.bootstrap.personal_space_id = "personal";
  b.state.bootstrap.spaces = [{ id: "personal", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }];
  b.state.bootstrap.children = [{ id: "baby", name: "Noa", revision: 1, space_id: "fam" }];
  mock.params = { id: row.id };
  await mount(EventDetail);
  await press("Button", "Add a follow-up");
  const draft = Object.values(b.state.drafts)[0] as EditorDraft;
  expect(draft).toMatchObject({ title: "Follow up: OB checkup", body: "", space_id: "fam", generation: 1 });
  // Demoted to caregiver: backup must carry no follow_up text on either the visit or the follow-up reminder draft.
  const demoted: DeviceState = {
    ...b.state,
    bootstrap: {
      ...b.state.bootstrap,
      spaces: [{ id: "personal", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "caregiver", generation: 1 }],
    },
  };
  expect(JSON.stringify(backupState(demoted))).not.toContain("Private biopsy results");
});

it("drops Book next with a notice when the source family ends before the source read resolves or before Save, never falling back to family B", async () => {
  const famA = { id: "fam-a", kind: "family" as const, role: "parent" as const, generation: 1, access_version: 1 };
  const famB = { id: "fam-b", kind: "family" as const, role: "parent" as const, generation: 1, access_version: 1 };
  const own = { id: "personal", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 };
  const sourceVisit = { ...event({ category: "appointment", recurrence: null, doctor: "Dr. A" }, "visit-a"), title: "Pediatrician A", space_id: "fam-a", generation: 1 };

  // Case 1: source read resolves after access to family A ended and phone holds family B.
  let resolveRecord!: (row: BabyRecord) => void;
  const b = setup([]);
  b.state.bootstrap.personal_space_id = "personal";
  b.state.bootstrap.spaces = [own, famA];
  b.api.record = vi.fn(() => new Promise<BabyRecord>((resolve) => { resolveRecord = resolve; }));
  mock.params = { kind: "event", from: "visit-a" };
  await mount(Edit);
  // Access switches from family A to family B while api.record is in flight.
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap, spaces: [own, famB] } };
  await act(async () => { resolveRecord(sourceVisit); await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(JSON.stringify(renderer!.toJSON())).toMatch(/no longer in this family/i);
  expect(b.state.drafts).toEqual({});
  expect(b.state.outbox).toEqual([]);
  await act(async () => renderer!.unmount());

  // Case 2: Book next draft opened while in family A, then family A ends and family B is held before Save.
  const b2 = setup([sourceVisit]);
  b2.state.bootstrap.personal_space_id = "personal";
  b2.state.bootstrap.spaces = [own, famA];
  mock.params = { kind: "event", from: "visit-a" };
  await mount(Edit);
  b2.state = { ...b2.state, bootstrap: { ...b2.state.bootstrap, spaces: [own, famB] } };
  await press("Button", "Save next visit");
  expect(b2.state.outbox).toEqual([]);
  expect(b2.state.drafts).toEqual({});
  expect(JSON.stringify(renderer!.toJSON())).toMatch(/no longer in this family/i);
});

it("hides follow-up when the event's family is no longer held", async () => {
  const row = { ...event({ category: "appointment", follow_up: "Private instructions" }), space_id: "former", generation: 2 };
  setup([row]);
  mock.params = { id: row.id };
  await mount(EventDetail);
  expect(renderer!.root.findAll((node) => node.props.title === "Add a follow-up")).toHaveLength(0);
  await act(async () => { await sheetItem("Edit").props.onPress(); });
  expect(renderer!.root.findAll((node) => node.props.accessibilityLabel === "Make a follow-up calendar item")).toHaveLength(0);
});

it("falls back to the space generation on follow-up when the visit row omits generation (Nit 1)", async () => {
  const row = { ...event({ category: "appointment", follow_up: "Bring labs" }), space_id: "fam", generation: undefined };
  const b = setup([row]);
  b.state.bootstrap.personal_space_id = "me";
  b.state.bootstrap.spaces = [{ id: "me", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 4, access_version: 1 }];
  mock.params = { id: row.id };
  await mount(EventDetail);
  await press("Button", "Add a follow-up");
  const draft = Object.values(b.state.drafts)[0] as EditorDraft;
  expect(draft).toMatchObject({ space_id: "fam", generation: 4, shared: true });
});

it.each([[false, ""], [true, ""], [false, "1"], [true, "1"]] as const)("hides postpartum weeks and clears old snapshot (stored %s, history %s)", async (stored, history) => {
  const row = { ...event({ category: "appointment", recurrence: null, for_member: "o", clinician_age: "Clinic words", ...(stored ? { due_date_snapshot: "2026-12-10" } : {}) }, "postpartum"), child_id: null, space_id: "fam", occurred_at: "2026-12-17T00:00:00Z" };
  const b = setup([row]);b.state.bootstrap.personal_space_id = "me";
  b.state.bootstrap.spaces = [{ id: "fam", kind: "family", role: "parent", generation: 1 }];
  b.state.bootstrap.children = [{ id: "baby", name: "Noa", space_id: "fam", due_date: "2026-12-10", birth_date: "2026-12-10", revision: 1 }];
  mock.params = { id: row.id, history };await mount(EventDetail);
  expect(JSON.stringify(renderer!.toJSON())).not.toContain("Estimated from due date");
  expect(JSON.stringify(renderer!.toJSON())).not.toContain("Clinic’s stated week");
  await act(async () => renderer!.unmount());mock.params = { kind: "event", id: row.id };await mount(Edit);
  expect(renderer!.root.findAll((n) => String(n.type) === "Field" && n.props.label === "Clinic’s stated week (optional)")).toHaveLength(0);
  expect(renderer!.root.findAll((n) => String(n.type) === "Copy" && String(n.props.children).includes("Estimated from due date"))).toHaveLength(0);
  await press("Button", "Save changes");
  const saved = b.state.outbox[0].record;
  expect(saved.child_id).toBeNull();expect(saved.space_id).toBe("fam");
  expect(saved.data.due_date_snapshot).toBe(stored ? null : undefined);
  expect(saved.data.clinician_age).toBe("Clinic words");
});

describe("the event's ⋯ menu and Ask", () => {
  const labels = () => renderer!.root.findAll((n) => String(n.type) === "Modal")[0]!.findAll((n) => String(n.type) === "PressTarget")
    .map((n) => String(n.props.accessibilityLabel).split(". ")[0]).filter((label) => label !== "Close menu" && label !== "Cancel");
  it("puts the phone's calendar on a visit's page, with Help and Edit in the header and no ⋯, and keeps Book next and a follow-up under Next steps (#909 Q9)", async () => {
    setup([visit({ follow_up: "Bring the report" })]);
    mock.params = { id: "class" };
    await mount(EventDetail);
    expect(sheetItem("Help")).toBeDefined();
    expect(sheetItem("Edit")).toBeDefined();
    expect(sheetItem("More actions")).toBeUndefined();
    expect(renderer!.root.findAll((n) => String(n.type) === "Button" && ["Book next", "Add a follow-up", "Add to my phone’s calendar"].includes(n.props.title))).toHaveLength(3);
    expect(renderer!.root.findAll((n) => String(n.type) === "Button" && ["Edit event", "Delete event"].includes(n.props.title))).toHaveLength(0);
  });
  it("gives a caregiver on a parent's own visit Help alone, with no Edit or ⋯", async () => {
    const b = setup([{ ...visit({ for_member: "kami", follow_up: "Bring the report" }), space_id: "fam", created_by: "kami" }]);
    b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "mine", spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "caregiver", generation: 1, parents: ["kami"] }], people: { kami: "Kami" } };
    mock.params = { id: "class" };
    await mount(EventDetail);
    expect(sheetItem("Help")).toBeDefined();
    expect(sheetItem("Edit")).toBeUndefined();
    expect(sheetItem("More actions")).toBeUndefined();
    expect(renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).toContain("Only Kami can change their own visits.");
  });
  it("keeps ⋯ only for an event that kept follow-up words from before, with Help on every event", async () => {
    setup([event({ recurrence: null, follow_up: "Bring the report" })]);
    mock.params = { id: "class" };
    await mount(EventDetail);
    expect(sheetItem("Help")).toBeDefined();
    expect(sheetItem("More actions")).toBeDefined();
    await act(async () => { await sheetItem("More actions").props.onPress(); });
    expect(labels()).toEqual(["Make a follow-up calendar item"]);
    await act(async () => renderer!.unmount());
    setup([event({ recurrence: null })]);
    await mount(EventDetail);
    expect(sheetItem("More actions")).toBeUndefined();
    expect(sheetItem("Edit")).toBeDefined();
  });
  it("has Ask in the header after Help only with the new Ask, which can open an event", async () => {
    const b = setup([visit()]);
    mock.params = { id: "class" };
    await mount(EventDetail);
    expect(sheetItem("Ask about this")).toBeUndefined();
    await act(async () => renderer!.unmount());
    b.state.bootstrap = { ...b.state.bootstrap!, ask_consent_version: 1, profile: { ...b.state.bootstrap!.profile, ai_consent: true, ai_consent_version: 1 } };
    await mount(EventDetail);
    const names = renderer!.root.findAll((n) => String(n.type) === "PressTarget").map((n) => n.props.accessibilityLabel);
    expect(names.filter((name) => ["Help", "Ask about this", "Edit"].includes(name))).toEqual(["Help", "Ask about this", "Edit"]);
    await act(async () => sheetItem("Ask about this").props.onPress());
    expect(mock.push).toHaveBeenCalledWith({ pathname: "/ask-entry", params: { record_id: "class" } });
    expect(renderer!.root.findAllByType("Text" as React.ElementType).map((n) => n.props.children)).toContain("Ask");
  });
  it("has Help, then Ask, then More actions, then Edit on an event that isn't a visit", async () => {
    const b = setup([event({ recurrence: null, follow_up: "Bring the report" })]);
    mock.params = { id: "class" };
    b.state.bootstrap = { ...b.state.bootstrap!, ask_consent_version: 1, profile: { ...b.state.bootstrap!.profile, ai_consent: true, ai_consent_version: 1 } };
    await mount(EventDetail);
    const names = renderer!.root.findAll((n) => String(n.type) === "PressTarget").map((n) => n.props.accessibilityLabel);
    expect(names.filter((name) => ["Help", "Ask about this", "More actions", "Edit"].includes(name))).toEqual(["Help", "Ask about this", "More actions", "Edit"]);
  });
});

describe("editing a diaper", () => {
  const chips = (label: string) => found("Chips", (props) => props.label === label);
  const note = () => found("Field", (props) => props.label === "Texture note (optional)");
  const openDiaper = async (data: BabyRecord["data"]) => {
    const b = setup([{ ...optimisticRecord({ id: "diaper", kind: "diaper", title: "Diaper", body: "", child_id: "baby",
      occurred_at: "2026-11-02T00:00:00.000Z", data }), revision: 4 }]);
    mock.params = { id: "diaper", kind: "diaper" };
    await mount(Edit);
    return b;
  };

  it("opens Other with a short note and saves it separately from the entry note", async () => {
    const b = await openDiaper({ type: "dirty", color: "yellow" });
    expect(chips("Texture").props.options.map((option: { value: string }) => option.value))
      .toEqual(["", "runny", "seedy", "soft", "formed", "hard", "sticky", "other"]);
    await act(async () => chips("Texture").props.onChange("other"));
    expect(note().props.maxLength).toBe(40);
    await act(async () => note().props.onChange("  stringy  "));
    await press("Button", "Save changes");
    expect(b.state.outbox[0].record).toMatchObject({ revision: 4, body: "",
      data: { type: "dirty", color: "yellow", texture: "other", texture_note: "stringy" } });
  });

  it.each([["Texture", "", "dirty", null], ["Texture", "formed", "dirty", "formed"], ["Diaper", "wet", "wet", null]])(
    "updates %s to %j and drops the Other note", async (label, value, type, texture) => {
      const b = await openDiaper({ type: "dirty", texture: "other", texture_note: "stringy" });
      expect(note().props.value).toBe("stringy");
      await act(async () => chips(label).props.onChange(value));
      expect(note()).toBeUndefined();
      if (type === "wet") expect(chips("Texture")).toBeUndefined();
      await press("Button", "Save changes");
      // A copy that held no photo list sends none, which keeps whatever the API holds (#996).
      expect(b.state.outbox[0].record.data).toEqual({ type, texture });
      expect(b.state.outbox[0].record.data).not.toHaveProperty("texture_note");
    },
  );

  it("clears only the note when the texture stays Other", async () => {
    const b = await openDiaper({ type: "both", texture: "other", texture_note: "stringy" });
    await act(async () => note().props.onChange(" "));
    await press("Button", "Save changes");
    expect(b.state.outbox[0].record.data).toEqual({ type: "both", texture: "other", texture_note: null });
  });
});

describe("Next steps on a visit (D3a)", () => {
  const types = () => renderer!.root.findAll((n) => ["VisitSections", "Button"].includes(String(n.type))).map((n) => n.props.title ?? String(n.type));
  it("goes to the visit's sections, which place it by the visit's day, with the phone's calendar under everything", async () => {
    setup([visit()]);
    mock.params = { id: "class" };
    await mount(EventDetail);
    // The calendar no longer sits between the visit's card and what to do before, at and after it.
    expect(types()).toEqual(["VisitSections", "Book next", "Add a follow-up", "Add to my phone’s calendar"]);
    const sections = renderer!.root.findAll((n) => String(n.type) === "VisitSections")[0];
    expect(sections.findAll((n) => String(n.type) === "Button").map((n) => n.props.title)).toEqual(["Book next", "Add a follow-up"]);
  });
  it("makes a follow-up an all-day reminder from this visit, reminding that morning once reminders are on, and Save keeps the link", async () => {
    const row = { ...event({ category: "appointment", recurrence: null }, "checkup"), title: "2 month checkup", child_id: "baby" };
    const b = setup([row]);
    mock.params = { id: row.id };
    await mount(EventDetail);
    await press("Button", "Add a follow-up");
    expect(Object.values(b.state.drafts)[0]).toMatchObject({ title: "Follow up: 2 month checkup", data: { category: "reminder", all_day: true, reminder_minutes: [], from_visit: "checkup" } });
    const target = mock.push.mock.calls.at(-1)![0];
    await act(async () => renderer!.unmount()); mock.params = target.params; await mount(Edit);
    await press("Button", "Save event");
    expect(b.state.outbox[0]).toMatchObject({ record: { kind: "event", data: { category: "reminder", from_visit: "checkup" } } });
    await act(async () => renderer!.unmount());
    const on = setup([row]); on.state.bootstrap.reminders = { push: true };
    mock.params = { id: row.id };
    await mount(EventDetail);
    await press("Button", "Add a follow-up");
    expect(Object.values(on.state.drafts)[0]).toMatchObject({ data: { reminder_minutes: [0], from_visit: "checkup" } });
  });
  describe("a follow-up whose sharing changes before its first Save", () => {
    const family = (b: any) => {
      b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }],
        children: [{ id: "baby", name: "Noa", revision: 1, space_id: "fam", generation: 1 }] };
    };
    const checkup = { ...event({ category: "appointment", recurrence: null }, "checkup"), title: "Checkup", child_id: "baby", space_id: "fam", generation: 1 };
    const open = async () => {
      const b = setup([checkup]); family(b);
      mock.params = { id: "checkup" };
      await mount(EventDetail);
      await press("Button", "Add a follow-up");
      const target = mock.push.mock.calls.at(-1)![0];
      await act(async () => renderer!.unmount()); mock.params = target.params; await mount(Edit);
      return b;
    };
    const who = () => found("FilterChips", (p) => p.label === "Who can see this");
    const form = () => renderer!.root.findByType(EventFields).props.draft as EditorDraft;
    it("leaves the visit behind on Just me, still a medical item, and saves in her own space; Shared again links it back", async () => {
      const b = await open();
      // More details opens for it, or is a tap away.
      if (!renderer!.root.findAll((n) => String(n.type) === "FilterChips" && n.props.label === "Who can see this").length)
        await act(async () => renderer!.root.findAll((n) => String(n.props.accessibilityLabel).startsWith("More details"))[0].props.onPress());
      await act(async () => who().props.onChange("just_me"));
      expect(form().data.from_visit).toBeUndefined();
      expect(form().data.medical_visit).toBe(true);
      await act(async () => who().props.onChange("shared"));
      expect(form().data.from_visit).toBe("checkup");
      await act(async () => who().props.onChange("just_me"));
      await press("Button", "Save event");
      expect(b.state.outbox[0]).toMatchObject({ space_id: "me", record: { data: { category: "reminder", medical_visit: true } } });
      expect(b.state.outbox[0].record.data.from_visit).toBeUndefined();
    });
    it("keeps the link when it stays in the visit's space", async () => {
      const b = await open();
      await press("Button", "Save event");
      expect(b.state.outbox[0]).toMatchObject({ space_id: "fam", record: { data: { from_visit: "checkup" } } });
      expect(b.state.outbox[0].record.data.medical_visit).toBeUndefined();
    });
    it("checks again at Save, whatever moved the draft to the other space", async () => {
      const b = await open();
      // Held as Just me without the form's switch, the way a restored or older draft can be.
      const [slot, draft] = Object.entries(b.state.drafts)[0] as [string, EditorDraft];
      await act(async () => renderer!.unmount());
      b.state = { ...b.state, drafts: { [slot]: { ...draft, shared: false } } };
      await mount(Edit);
      await press("Button", "Save event");
      expect(b.state.outbox[0]).toMatchObject({ space_id: "me", record: { data: { medical_visit: true } } });
      expect(b.state.outbox[0].record.data.from_visit).toBeUndefined();
    });
  });
  it("leaves an event that's no longer a visit its old follow-up item, which links to no visit", async () => {
    const row = event({ category: "family", recurrence: null, medical_visit: true, follow_up: "Call the clinic" }, "was-visit");
    const b = setup([row]);
    mock.params = { id: row.id };
    await mount(EventDetail);
    expect(renderer!.root.findAll((n) => n.props.title === "Add a follow-up" || n.props.title === "Book next")).toHaveLength(0);
    await menu("Make a follow-up calendar item");
    expect((Object.values(b.state.drafts)[0] as EditorDraft).data.from_visit).toBeUndefined();
  });
});

describe("Me visits (D3b)", () => {
  const more = () => renderer!.root.findAll((n) => String(n.props.accessibilityLabel).startsWith("More details"))[0];
  const forWho = () => found("FilterChips", (p) => p.label === "Who is it for?");
  const fields = () => renderer!.root.findAll((n) => String(n.type) === "Field").map((n) => n.props.label);
  const family = (b: any) => {
    b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "me", people: { o: "Kami", leon: "Leon" },
      spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }],
      children: [{ id: "baby", name: "Noa", revision: 1, space_id: "fam", generation: 1, birth_date: "2026-11-01" }] };
  };
  const members = (...ids: string[]) => ({ items: ids.map((id) => ({ app_user_id: id, role: "parent" as const, status: "active" as const, access_version: 1, display_name: "" })) });
  it("Add → Visit opens the form as a doctor's visit, for Me, the other parent by name or each baby, with every chip there from the first draw (UI-07)", async () => {
    const b = setup([]);
    family(b);
    // The bootstrap read the family's parents.
    b.state.familyParents = { "fam:1": [{ id: "o", name: "" }, { id: "leon", name: "" }] };
    let read!: (value: ReturnType<typeof members>) => void;
    b.api.familyMembers = vi.fn(() => new Promise((resolve) => { read = resolve; }));
    mock.params = { kind: "event", category: "appointment" };
    await mount(Edit);
    expect(mock.title).toBe("Book a visit");
    expect(found("Field", (p) => p.label === "Name").props.value).toBe("Doctor’s appointment");
    expect(forWho().props.options.map((o: { label: string }) => o.label)).toEqual(["Me", "Noa", "Leon"]);
    // A newer read is for the next form: nothing joins this row, or anything above the fields, late.
    await expectNothingAboveMoves(renderer!, (root) => root.findAll((n) => String(n.type) === "Field" && n.props.label === "Doctor (optional)")[0], () => read(members("o", "leon", "lani")));
    expect(forWho().props.options.map((o: { label: string }) => o.label)).toEqual(["Me", "Noa", "Leon"]);
    // Kept for the next form.
    expect(b.state.familyParents["fam:1"].map((one: { id: string }) => one.id)).toEqual(["o", "leon", "lani"]);
    await act(async () => forWho().props.onChange("member:leon"));
    expect(forWho().props.value).toBe("member:leon");
    await press("Button", "Save event");
    expect(b.state.outbox[0]).toMatchObject({ space_id: "fam", record: { child_id: null, data: { category: "appointment", for_member: "leon" } } });
  });
  it("names whose an existing visit is from the bootstrap, and Me takes it back to her", async () => {
    const b = setup([{ ...visit({ for_member: "leon" }), space_id: "fam", created_by: "o" }]);
    family(b);
    b.state.familyParents = { "fam:1": [{ id: "o", name: "" }, { id: "leon", name: "" }] };
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    expect(forWho().props.value).toBe("member:leon");
    expect(forWho().props.options.map((o: { label: string }) => o.label)).toEqual(["Me", "Noa", "Leon"]);
    await act(async () => forWho().props.onChange(""));
    await press("Button", "Save changes");
    expect(b.state.outbox[0].record.data.for_member).toBe("o");
  });
  it("Me on a baby's visit the other parent made makes it hers, not theirs (D3b review)", async () => {
    const b = setup([{ ...visit(), child_id: "baby", space_id: "fam", created_by: "kami" }]);
    family(b);
    b.state.bootstrap.people = { kami: "Kami" };
    b.state.familyParents = { "fam:1": [{ id: "o", name: "Leon" }, { id: "kami", name: "Kami" }] };
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    expect(forWho().props.value).toBe("baby");
    await act(async () => forWho().props.onChange(""));
    expect(forWho().props.value).toBe("");
    await press("Button", "Save changes");
    expect(b.state.outbox[0].record).toMatchObject({ child_id: null, data: { for_member: "o" } });
  });
  it("Me on a visit whose maker has left makes it hers, and Me on an ordinary family event names nobody (CodeRabbit)", async () => {
    const b = setup([{ ...visit(), space_id: "fam", created_by: null }]);
    family(b);
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    await act(async () => forWho().props.onChange(""));
    await press("Button", "Save changes");
    expect(b.state.outbox[0].record).toMatchObject({ child_id: null, data: { for_member: "o" } });
    await act(async () => renderer!.unmount());
    const party = setup([{ ...event({ recurrence: null, category: "celebration" }), child_id: "baby", space_id: "fam", created_by: "kami" }]);
    family(party);
    await mount(Edit);
    await act(async () => forWho().props.onChange(""));
    await press("Button", "Save changes");
    expect(party.state.outbox[0].record.data).not.toHaveProperty("for_member");
  });
  it("tells the visit row when a question draft is one she's reopened, so who it's for stays hers (CodeRabbit)", async () => {
    const b = setup([]);
    mock.params = { kind: "question" };
    await mount(Edit);
    expect(found("QuestionVisit", () => true).props.restored).toBe(false);
    await act(async () => renderer!.unmount());
    b.state.drafts = { "new:question": { id: "q", kind: "question", title: "", body: "Is this rash normal?", child_id: "baby", occurred_at: "2026-11-08T00:00:00.000Z", files: [], data: {} } };
    await mount(Edit);
    expect(found("QuestionVisit", () => true).props).toMatchObject({ restored: true, draft: { child_id: "baby" } });
  });
  it("with siblings, says whose a new doctor question is before Save, for the baby the page opened it on (#1206)", async () => {
    const whose = () => found("Chips", (p) => p.label === "Who is this for?");
    const b = setup([]);
    mock.params = { kind: "question" };
    await mount(Edit);
    // One baby: it's still an optional detail.
    expect(whose()).toBeUndefined();
    await act(async () => renderer!.unmount());
    b.state.bootstrap = { ...b.state.bootstrap, children: [...b.state.bootstrap.children, { id: "kai", name: "Kai", revision: 1 }] };
    mock.params = { kind: "question", child: "kai" };
    await mount(Edit);
    expect(whose().props.value).toBe("kai");
    expect(whose().props.options.map((o: { label: string }) => o.label)).toEqual(["For me / general", "Noa", "Kai"]);
  });
  it("Write from one baby's page starts a new entry for them, and never moves a kept draft, on reopen or reload (#1206)", async () => {
    const whose = () => found("Chips", (p) => p.label === "Who is this for?");
    const b = setup([]);
    b.state.bootstrap = { ...b.state.bootstrap, children: [...b.state.bootstrap.children, { id: "kai", name: "Kai", revision: 1 }] };
    mock.params = { kind: "question", startFor: "kai" };
    await mount(Edit);
    expect(whose().props.value).toBe("kai");
    expect(found("QuestionVisit", () => true).props.child).toBe("kai");
    await act(async () => renderer!.unmount());
    // She changed About to Noa and it autosaved, or a save from another editor landed as this one opened: the route's baby
    // is only where a new one starts, so reopening the same route finds Noa's question as she left it.
    b.state.drafts = { "new:question": { id: "q", kind: "question", title: "", body: "Is this rash normal?", child_id: "baby", occurred_at: "2026-11-08T00:00:00.000Z", files: [], data: {} } };
    for (let reload = 0; reload < 2; reload++) {
      await mount(Edit);
      expect(whose().props.value).toBe("baby");
      await act(async () => renderer!.unmount());
    }
    expect(b.state.drafts["new:question"].child_id).toBe("baby");
  });
  it("checks the roster after a queued write removes the requested child", async () => {
    const b = setup([]);
    const after = { ...b.state, bootstrap: { ...b.state.bootstrap, children: [{ id: "kai", name: "Kai", revision: 1 }] } };
    const pending = Promise.resolve().then(() => { b.latest = () => after; });
    Object.assign(b, { pendingWrites: () => pending });
    mock.params = { kind: "question", startFor: "baby" };
    await mount(Edit);
    expect(found("Notice", (p) => p.error)?.props.children).toMatch(/no longer available/);
    expect(b.state.outbox).toEqual([]);
  });

  it("Write for a baby this account no longer sees starts nothing for anyone else (#1206)", async () => {
    const b = setup([]);
    b.state.bootstrap = { ...b.state.bootstrap, children: [...b.state.bootstrap.children, { id: "kai", name: "Kai", revision: 1 }] };
    mock.params = { kind: "question", startFor: "gone" };
    await mount(Edit);
    expect(found("Notice", (p) => p.error)?.props.children).toMatch(/no longer available/);
    expect(found("Chips", (p) => p.label === "Who is this for?")).toBeUndefined();
    expect(b.state.outbox).toEqual([]);
  });
  /**
   * Saves as the vault keeps them: one after another, each visible only once it's written. The first is held until `land`,
   * as a slow vault write is, and a save's own check runs as its turn comes.
   */
  function slowVault(b: any) {
    let chain: Promise<void> = Promise.resolve(), land!: () => void;
    const held = new Promise<void>((done) => { land = done; });
    let first = true;
    b.pendingWrites = () => chain;
    b.saveDraft = vi.fn((key: string, draft: EditorDraft | null, valid?: () => boolean) => {
      const wait = first ? held : Promise.resolve();
      first = false;
      return chain = chain.then(() => wait).then(() => {
        if (valid && !valid()) return;
        const drafts = { ...b.state.drafts };
        if (draft) drafts[key] = draft; else delete drafts[key];
        b.state = { ...b.state, drafts };
      });
    });
    return () => act(async () => { land(); await chain; });
  }
  it.each([["question", "What would you like to ask?", "body"], ["routine", "Title", "title"]])(
    "a new %s typed for one baby, still being kept, survives Write from another opened and left untouched (#1206)", async (kind, label, field) => {
      const b = setup([]);
      b.state.bootstrap = { ...b.state.bootstrap, children: [...b.state.bootstrap.children, { id: "kai", name: "Kai", revision: 1 }] };
      const land = slowVault(b), slot = `new:${kind}`;
      mock.params = { kind, startFor: "baby" };
      await mount(Edit);
      await act(async () => found("Field", (p) => p.label === label).props.onChange("Ask about the rash"));
      // Back: the page keeps what she typed as it goes, and the vault hasn't finished writing it.
      await act(async () => renderer!.unmount());
      expect(b.state.drafts[slot]).toBeUndefined();
      mock.params = { kind, startFor: "kai" };
      await mount(Edit);
      // Nothing opens on an empty slot while her words are on their way to it.
      expect(found("Field", (p) => p.label === label)).toBeUndefined();
      await land();
      // Her draft opens, still Noa's, and leaving it as it was keeps it.
      expect(found("Field", (p) => p.label === label).props.value).toBe("Ask about the rash");
      expect(b.state.drafts[slot].child_id).toBe("baby");
      await act(async () => renderer!.unmount());
      await act(async () => { await b.pendingWrites(); });
      expect(b.state.drafts[slot]).toMatchObject({ [field]: "Ask about the rash", child_id: "baby" });
    });
  it("leaving before it opens, or untouched over another editor's draft, never clears that draft (#1206)", async () => {
    const b = setup([]);
    b.state.bootstrap = { ...b.state.bootstrap, children: [...b.state.bootstrap.children, { id: "kai", name: "Kai", revision: 1 }] };
    const land = slowVault(b);
    mock.params = { kind: "question", startFor: "baby" };
    await mount(Edit);
    await act(async () => found("Field", (p) => p.label === "What would you like to ask?").props.onChange("Ask about sleep"));
    await act(async () => renderer!.unmount());
    // Opened from Kai's page and left at once, before the slot could be read.
    mock.params = { kind: "question", startFor: "kai" };
    await mount(Edit);
    await act(async () => renderer!.unmount());
    await land();
    expect(b.state.drafts["new:question"]).toMatchObject({ body: "Ask about sleep", child_id: "baby" });
    // An empty one's let go only while the slot still holds that same draft: another kept there meanwhile stays.
    mock.params = { kind: "question", startFor: "kai" };
    b.state = { ...b.state, drafts: {} };
    await mount(Edit);
    b.state = { ...b.state, drafts: { "new:question": { id: "other", kind: "question", title: "Kept elsewhere", body: "", child_id: "baby", occurred_at: "2026-11-08T00:00:00.000Z", files: [], data: {} } } };
    await act(async () => renderer!.unmount());
    await act(async () => { await b.pendingWrites(); });
    expect(b.state.drafts["new:question"]).toMatchObject({ id: "other", title: "Kept elsewhere" });
  });
  it("Write or Create with Everything chosen starts for no baby, never the one Today shows (#1206)", async () => {
    const b = setup([]);
    b.state = { ...b.state, selectedChild: "kai", bootstrap: { ...b.state.bootstrap, children: [...b.state.bootstrap.children, { id: "kai", name: "Kai", revision: 1, birth_date: "2026-01-01" }] } };
    for (const kind of ["question", "routine"]) {
      mock.params = { kind, startFor: "all" };
      await mount(Edit);
      expect(found("Chips", (p) => p.label === "Who is this for?").props.value).toBe("");
      if (kind === "question") expect(found("QuestionVisit", () => true).props).toMatchObject({ child: undefined, restored: true });
      await act(async () => renderer!.unmount());
    }
    // Unscoped, it starts as before, on the one selected.
    mock.params = { kind: "routine" };
    await mount(Edit);
    expect(found("Chips", (p) => p.label === "Who is this for?").props.value).toBe("kai");
  });
  it("names the other parent from what the phone holds, offline, on Edit and Book next as on Add → Visit", async () => {
    for (const params of [{ kind: "event", id: "class" }, { kind: "event", from: "class", at: "2026-11-02T00:00:00.000Z" }] as Record<string, string>[]) {
      const b = setup([{ ...visit(), child_id: "baby", space_id: "fam", created_by: "o" }], false);
      family(b);
      b.state.familyParents = { "fam:1": [{ id: "o", name: "" }, { id: "leon", name: "" }] };
      b.api.familyMembers = vi.fn(async () => { throw Error("Offline"); });
      mock.params = params;
      await mount(Edit);
      expect(forWho().props.options.map((o: { label: string }) => o.label)).toEqual(["Me", "Noa", "Leon"]);
      await act(async () => renderer!.unmount());
    }
  });
  it("keeps an older visit's Results, status, Follow up and Note when only its name and date change", async () => {
    const b = setup([{ ...visit({ results: "Iron is a little low", result_status: "received", follow_up: "Recheck in 6 weeks" }), body: "Bring the card" }]);
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    await act(async () => found("Field", (p) => p.label === "Name").props.onChange("OB checkup, moved"));
    await act(async () => found("DateField", (p) => p.label === "When").props.onChange("2026-11-03T01:00:00.000Z"));
    await press("Button", "Save changes");
    expect(b.state.outbox[0].record).toMatchObject({ title: "OB checkup, moved", body: "Bring the card",
      data: { results: "Iron is a little low", result_status: "received", follow_up: "Recheck in 6 weeks" } });
  });
  it("keeps a pending result with no words in sight on the form, and changeable", async () => {
    const b = setup([visit({ result_status: "pending" })]);
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    if (!more().props.accessibilityState.expanded) await act(async () => more().props.onPress());
    expect(fields()).toContain("Results (optional)");
    await act(async () => found("FilterChips", (p) => p.label === "Result status").props.onChange("received"));
    await press("Button", "Save changes");
    expect(b.state.outbox[0].record.data).toMatchObject({ result_status: "received" });
  });
  it("doesn't keep Add → Visit's filled-in form when she backs out of it untouched, and keeps one she's changed", async () => {
    const b = setup([]);
    mock.params = { kind: "event", category: "appointment" };
    await mount(Edit);
    await act(async () => renderer!.unmount());
    expect(b.saveDraft).toHaveBeenLastCalledWith("new:visit", null, expect.any(Function));
    expect(b.state.drafts).toEqual({});
    await mount(Edit);
    await act(async () => found("Field", (p) => p.label === "Name").props.onChange("OB checkup"));
    await act(async () => renderer!.unmount());
    expect(b.state.drafts["new:visit"]).toMatchObject({ title: "OB checkup", data: { category: "appointment" } });
  });
  it("books for Juniper in her own calendar without opening a newborn sibling's unfinished visit", async () => {
    const b = setup([]);
    family(b);
    b.state.bootstrap.profile.new_entries_shared = false;
    b.state.bootstrap.children.push({ id: "juniper", name: "Juniper", space_id: "fam", generation: 1, revision: 1, birth_date: "2019-10-01" });
    const newbornDraft = { id: "newborn-draft", kind: "event", title: "Newborn checkup", body: "", child_id: "baby",
      space_id: "fam", generation: 1, shared: true, occurred_at: "2026-11-09T00:00:00Z", files: [],
      data: { category: "appointment", timezone: guam } };
    b.state.drafts["new:visit"] = newbornDraft;
    mock.params = { kind: "event", category: "appointment", startFor: "juniper" };
    await mount(Edit);
    expect(forWho().props.value).toBe("juniper");
    expect(found("Field", (p) => p.label === "Name").props.value).toBe("Doctor’s appointment");
    await press("Button", "Save event");
    expect(b.state.outbox[0]).toMatchObject({ space_id: "fam", record: { child_id: "juniper", data: { category: "appointment" } } });
    expect(b.state.drafts["new:visit"]).toEqual(newbornDraft);
  });
  it("lets go of the visit a new question was put on when its person changes after, either way (D3b review)", async () => {
    const rows = [{ ...visit({ for_member: "o" }), id: "kv", space_id: "fam", generation: 1 }, { ...visit(), id: "nv", child_id: "baby", space_id: "fam", generation: 1 }];
    for (const [picked, person, kept] of [["kv", "baby", null], ["nv", null, null], ["kv", null, "kv"]] as const) {
      const b = setup(rows);
      family(b);
      mock.params = { kind: "question" };
      await mount(Edit);
      await act(async () => found("Field", (p) => p.label === "What would you like to ask?").props.onChange("Is this normal?"));
      const asked = found("QuestionVisit", () => true);
      await act(async () => asked.props.change({ child_id: rows.find((row) => row.id === picked)!.child_id, data: { ...asked.props.draft.data, event_id: picked } }));
      await press("Button", "Add photo, title or details");
      await act(async () => found("Chips", (p) => p.label === "Who is this for?").props.onChange(person ?? ""));
      await press("Button", "Save doctor question");
      const saved = b.state.outbox.find((m: Mutation) => m.type === "save" && m.record.kind === "question") as Extract<Mutation, { type: "save" }>;
      expect(saved.record.data.event_id ?? null).toBe(kept);
      await act(async () => renderer!.unmount());
    }
  });
  it("never says whose a visit is for a caregiver, whom the API refuses it", async () => {
    // One the caregiver booked, and a baby's Kami booked: Kami's own is hers and Leon's to change (Dec 10). The phone still
    // holds the family's parents from when it was a parent's, so only the caregiver's role keeps their chips off.
    for (const row of [{ ...visit(), space_id: "fam", created_by: "o" }, { ...visit(), space_id: "fam", child_id: "baby", created_by: "kami" }]) {
      const b = setup([row]);
      family(b);
      b.state.bootstrap.spaces[1].role = "caregiver";
      b.state.familyParents = { "fam:1": [{ id: "kami", name: "Kami" }, { id: "leon", name: "Leon" }] };
      mock.params = { kind: "event", id: "class" };
      await mount(Edit);
      expect(forWho().props.options.map((o: { label: string }) => o.label)).toEqual(["Me", "Noa"]);
      if (!row.child_id) await act(async () => forWho().props.onChange(""));
      await press("Button", "Save changes");
      expect(b.state.outbox[0].record.data).not.toHaveProperty("for_member");
      await act(async () => renderer!.unmount());
    }
  });
  it("no longer asks for Results, Follow up or a Note on a visit", async () => {
    setup([]);
    mock.params = { kind: "event", category: "appointment" };
    await mount(Edit);
    await act(async () => more().props.onPress());
    expect(fields()).not.toContain("Results (optional)");
    expect(fields()).not.toContain("Follow up (optional)");
    expect(fields()).not.toContain("Note (optional)");
    expect(renderer!.root.findAll((n) => n.props.label === "Result status")).toHaveLength(0);
  });
  it("keeps an older visit's words editable while it has them, never takes the box away as it's emptied, and clears nothing", async () => {
    const b = setup([{ ...visit({ results: "Iron is a little low", result_status: "received", follow_up: "" }), body: "Bring the card" }]);
    mock.params = { kind: "event", id: "class" };
    await mount(Edit);
    if (!more().props.accessibilityState.expanded) await act(async () => more().props.onPress());
    expect(fields()).toEqual(expect.arrayContaining(["Results (optional)", "Note (optional)"]));
    expect(fields()).not.toContain("Follow up (optional)");
    await act(async () => found("Field", (p) => p.label === "Results (optional)").props.onChange(""));
    expect(fields()).toContain("Results (optional)");
    await press("Button", "Save changes");
    expect(b.state.outbox[0].record).toMatchObject({ body: "Bring the card", data: { results: "", result_status: "received", follow_up: "" } });
  });
  it("moves an older visit's Results, Follow up and Note out of the hero card: the Note under it, Follow up in Next steps", async () => {
    setup([{ ...visit({ results: "Iron is a little low", result_status: "received", follow_up: "Recheck iron in 6 weeks" }), body: "Bring the card" }]);
    mock.params = { id: "class" };
    await mount(EventDetail);
    const hero = renderer!.root.findAll((n) => String(n.type) === "Card")[0], heroWords = JSON.stringify(hero.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children));
    for (const legacy of ["Iron is a little low", "Recheck iron", "Bring the card"]) expect(heroWords).not.toContain(legacy);
    const order = renderer!.root.findAll((n) => ["Copy", "VisitSections", "Button"].includes(String(n.type))).map((n) => n.props.title ?? (String(n.type) === "Copy" ? [n.props.children].flat().join("") : String(n.type)));
    const at = (item: string) => order.indexOf(item);
    expect(at("Bring the card")).toBeGreaterThan(-1);
    expect(at("Bring the card")).toBeLessThan(at("VisitSections"));
    // Results are the visit's own section's, under What they said.
    expect(found("VisitSections", () => true).props.visit.data).toMatchObject({ results: "Iron is a little low", result_status: "received" });
    expect(at("Recheck iron in 6 weeks")).toBeGreaterThan(at("Next steps"));
    expect(at("Recheck iron in 6 weeks")).toBeLessThan(at("Book next"));
  });
  it("lists the follow-ups made from the visit under Next steps, soonest first, each opening, under Add a follow-up", async () => {
    const reminder = (id: string, at: string, from = "class") => ({ ...event({ recurrence: null, category: "reminder", all_day: true, from_visit: from }, id), title: `Follow up ${id}`, occurred_at: at });
    setup([visit(), reminder("later", "2026-12-20T14:00:00.000Z"), reminder("sooner", "2026-11-20T14:00:00.000Z"), reminder("else", "2026-11-21T14:00:00.000Z", "other")]);
    mock.params = { id: "class" };
    await mount(EventDetail);
    const rows = renderer!.root.findAll((n) => String(n.type) === "Row" && String(n.props.title).startsWith("Follow up"));
    expect(rows.map((n) => n.props.title)).toEqual(["Follow up sooner", "Follow up later"]);
    const order = renderer!.root.findAll((n) => ["Row", "Button"].includes(String(n.type))).map((n) => n.props.title);
    expect(order.indexOf("Follow up sooner")).toBeGreaterThan(order.indexOf("Add a follow-up"));
    await act(async () => rows[0].props.onPress());
    // Opened on the date it shows, as any event row opens one.
    expect(vi.mocked(openEvent)).toHaveBeenLastCalledWith(expect.objectContaining({ event_id: "sooner", original_start: expect.any(String) }));
  });
});

describe("the pregnancy's weeks on a parent's own visit (P3)", () => {
  // Leon ("o") is on this phone; Kami is the one expecting.
  const visit = (forMember: string, child: string | null = null) => ({ ...event({ category: "appointment", recurrence: null, for_member: child ? undefined : forMember, clinician_age: "28w" }, `visit-${forMember}-${child}`), child_id: child, space_id: "fam", created_by: "o" });
  const family = (row: BabyRecord, confirmed = true, older = false) => {
    const b = setup([row]);
    b.state.bootstrap.personal_space_id = "me";
    b.state.bootstrap.spaces = [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }];
    b.state.bootstrap.children = [...(older ? [{ id: "mia", name: "Mia", space_id: "fam", due_date: "2025-01-02", birth_date: "2024-12-30", revision: 1 }] : []),
      { id: "bump", name: "Bump", space_id: "fam", due_date: "2027-01-20", revision: 1, details: { expecting_member: "kami", expecting_confirmed: confirmed } }];
    b.state.bootstrap.people = { kami: "Kami" };
    return b;
  };
  const weeks = () => {
    const page = renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join("")).join("\n");
    return { estimate: page.includes("Estimated from due date"), stated: page.includes("Clinic’s stated week"), field: renderer!.root.findAll((n) => String(n.type) === "Field" && n.props.label === "Clinic’s stated week (optional)").length > 0 };
  };
  it("does not switch to a sibling when a linked visit loses its child during sync", async () => {
    const row = visit("kami", "mia");
    const b = family(row, false, true);
    mock.params = { id: row.id, history: "1" };
    await mount(EventDetail);
    b.state.bootstrap.children = b.state.bootstrap.children.slice(1);
    row.child_id = null;
    mock.upcoming = { items: [{ event_id: "sibling-visit", category: "appointment", child_id: "bump", occurrence_start: "2026-11-16T00:00:00Z" }] };
    await act(async () => { renderer!.update(<EventDetail />); });
    expect(found("Row", p => p.title === "Next visit")).toBeUndefined();
    expect(found("VisitSections", () => true).props.detached).toBe(true);
    mock.upcoming = { items: [] };
    expect(weeks().estimate).toBe(false);
  });
  it("reads the next appointment before matching an uncached personal visit", async () => {
    const row = { ...visit("o"), space_id: "me" };
    const b = family(row);
    for (const space of b.state.bootstrap.spaces) space.access_version = 1;
    b.api.record.mockResolvedValue({ ...row, generation: 1, id: "later", occurred_at: "2026-11-16T00:00:00Z" });
    mock.params = { id: row.id };
    mock.upcoming = { items: [{ event_id: "later", category: "appointment", child_id: null, occurrence_start: "2026-11-16T00:00:00Z" }] };
    await mount(EventDetail);
    expect(b.api.record).toHaveBeenCalledWith("later");
    expect(b.state.records.map((r: BabyRecord) => r.id)).toContain("later");
    await act(async () => renderer!.update(<EventDetail />));
    expect(found("Row", p => p.title === "Next visit")).toBeDefined();
    mock.upcoming = { items: [] };
  });
  it.each([undefined, "o"])("finds the same parent’s next personal appointment without a member field (%s)", async (member) => {
    const row = { ...visit("o"), space_id: "me", data: { ...visit("o").data, for_member: member } };
    const b = family(row);
    b.state.records.push({ ...row, id: "later", data: { ...row.data, for_member: undefined } });
    mock.params = { id: row.id };
    mock.upcoming = { items: [{ event_id: "later", category: "appointment", child_id: null, occurrence_start: "2026-11-16T00:00:00Z" }] };
    await mount(EventDetail);
    expect(found("Row", p => p.title === "Next visit")).toBeDefined();
    mock.upcoming = { items: [] };
  });
  it("keeps the clinic week without borrowing the only remaining child’s birth date", async () => {
    const row = { ...visit("", "mia"), child_id: null };
    const b = family(row, false, true);
    b.state.bootstrap.children = [{ ...b.state.bootstrap.children[0], due_date: null }];
    mock.params = { id: row.id };
    await mount(EventDetail);
    expect(weeks()).toMatchObject({ estimate: false, stated: true });
  });
  it("keeps the visit tools on an explicitly assigned parent appointment", async () => {
    const row = visit("kami");
    family(row);
    mock.params = { id: row.id };
    await mount(EventDetail);
    expect(found("VisitSections", () => true).props.detached).toBe(false);
  });
  it("keeps a detached appointment’s saved estimate when a sibling with the same due date is born", async () => {
    const row = { ...visit("", "mia"), child_id: null, data: { category: "appointment" as const, timezone: guam, due_date_snapshot: "2027-01-20", clinician_age: "28w" } };
    const b = family(row, false);
    mock.params = { id: row.id };
    await mount(EventDetail);
    expect(weeks().estimate).toBe(true);
    b.state.bootstrap.children[0].birth_date = "2026-11-01";
    await act(async () => { renderer!.update(<EventDetail />); });
    expect(weeks().estimate).toBe(true);
  });
  it("keeps a detached visit separate when reopened from a note or Calendar", async () => {
    const row = { ...visit("", "mia"), child_id: null };
    family(row, false);
    mock.params = { id: row.id };
    mock.upcoming = { items: [{ event_id: "personal", category: "appointment", child_id: null, occurrence_start: "2026-11-15T00:00:00Z" }, { event_id: "sibling", category: "appointment", child_id: "bump", occurrence_start: "2026-11-16T00:00:00Z" }] };
    await mount(EventDetail);
    expect(weeks().estimate).toBe(false);
    expect(found("Row", p => p.title === "Next visit")).toBeUndefined();
    expect(found("VisitSections", () => true).props.detached).toBe(true);
    mock.upcoming = { items: [] };
    await editor(row);
    expect(weeks().estimate).toBe(false);
  });
  it("does not infer a sibling’s pregnancy from an unlinked history row", async () => {
    const row = visit("kami");
    family(row);
    mock.params = { id: row.id, history: "1" };
    await mount(EventDetail);
    expect(weeks().estimate).toBe(false);
  });
  it("leaves them off the other parent's Me visit, on its page and in its editor", async () => {
    const row = visit("o");
    family(row);
    mock.params = { id: row.id };
    await mount(EventDetail);
    expect(weeks()).toMatchObject({ estimate: false, stated: false });
    await act(async () => renderer!.unmount());
    mock.params = { kind: "event", id: row.id };
    await mount(Edit);
    expect(weeks()).toEqual({ estimate: false, stated: false, field: false });
  });
  const editor = async (row: BabyRecord, params: Record<string, string> = {}) => {
    await act(async () => renderer?.unmount());
    mock.params = { kind: "event", id: row.id, ...params };
    await mount(Edit);
  };
  it("saves no due date onto the other parent's own visit, and the expecting parent's own still gets it (review)", async () => {
    for (const [who, due] of [["o", undefined], ["kami", "2027-01-20"]] as const) {
      const row = visit(who), b = family(row);
      await editor(row);
      await press("Button", "Save changes");
      expect(b.state.outbox.at(-1).record.data.due_date_snapshot, who).toBe(due);
    }
  });
  it("splits a repeating Me visit without stamping the due date on either part (review)", async () => {
    const row = { ...visit("o"), data: { ...visit("o").data, recurrence: { frequency: "weekly" as const } } }, b = family(row);
    await editor(row, { scope: "future", at: "2026-11-16T00:00:00.000Z" });
    await press("Button", "Save changes");
    const [split] = b.state.outbox as any[];
    expect(split.type).toBe("event_split");
    expect([split.series.data.due_date_snapshot, split.event.data.due_date_snapshot]).toEqual([undefined, undefined]);
  });
  it("keeps them on every visit while who's expecting is unconfirmed, and finds the pregnancy beside an older baby (review)", async () => {
    family(visit("o"), false);
    await editor(visit("o"));
    expect(weeks()).toMatchObject({ estimate: true, field: true });
    family(visit("o"), true, true);
    await editor(visit("o"));
    expect(weeks()).toEqual({ estimate: false, stated: false, field: false });
    family(visit("kami"), true, true);
    await editor(visit("kami"));
    expect(weeks()).toMatchObject({ estimate: true, field: true });
  });
  it("doesn't ask for the clinic's week on a visit no pregnancy applies to, unless it already has one (review)", async () => {
    const mine = { ...visit("o"), space_id: "me", data: { ...visit("o").data, clinician_age: undefined, for_member: undefined } };
    family(mine);
    await editor(mine);
    expect(weeks().field).toBe(false);
    const kept = { ...mine, data: { ...mine.data, clinician_age: "12w" } };
    family(kept);
    await editor(kept);
    expect(weeks().field).toBe(true);
  });
  it("does not infer a pregnancy on an unlinked visit whose maker has left", async () => {
    const left = { ...visit("o"), data: { ...visit("o").data, for_member: undefined }, created_by: null } as unknown as BabyRecord;
    family(left);
    mock.params = { id: left.id };
    await mount(EventDetail);
    const page = weeks().estimate;
    await editor(left);
    expect([page, weeks().estimate]).toEqual([false, false]);
  });
  it("keeps them on the expecting parent's visit and on the baby's", async () => {
    for (const row of [visit("kami"), visit("", "bump")]) {
      family(row);
      mock.params = { id: row.id };
      await mount(EventDetail);
      expect(weeks(), row.id).toMatchObject({ estimate: true, stated: true });
      await act(async () => renderer!.unmount());
      mock.params = { kind: "event", id: row.id };
      await mount(Edit);
      expect(weeks(), row.id).toMatchObject({ estimate: true, field: true });
      await act(async () => renderer!.unmount());
      renderer = undefined;
    }
  });
});
describe("Add → Test: a done test or checkup, kept as the baby's visit", () => {
  const withFamily = (b: any, role = "parent") => {
    b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "me", reminders: { push: true },
      spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role, generation: 1, access_version: 1 }, { id: "other", kind: "family", role: "caregiver", generation: 1, access_version: 1 }],
      children: [{ id: "baby", name: "Noa", revision: 1, space_id: "fam", generation: 1, birth_date: "2026-10-01" }, { id: "kid", name: "Kai", revision: 1, space_id: "other", generation: 1, birth_date: "2026-09-01" }] };
  };
  const route = (child = "baby") => ({ kind: "event", category: "appointment", done: "1", child });
  const more = () => renderer!.root.findAll((n) => String(n.props.accessibilityLabel).startsWith("More details"))[0];
  const fields = () => renderer!.root.findAll((n) => String(n.type) === "Field").map((n) => n.props.label);
  const chips = (label: string) => found("FilterChips", (p) => p.label === label);
  const field = (label: string) => found("Field", (p) => p.label === label);
  const when = () => found("DateField", (p) => p.label === "When");
  it.each(["me", "fam", "other"])("keeps a test on the child’s own calendar (%s) from an empty draft link", async space => {
    const b = setup([]);
    withFamily(b);
    const boot = b.state.bootstrap;
    boot.spaces[2].role = "parent";
    boot.profile.new_entries_shared = space === "me";
    boot.children[0].space_id = space;
    mock.params = { draft: "new:test:baby" };
    await mount(Edit);
    await act(async () => field("Test or checkup").props.onChange("Hearing check"));
    await press("Button", "Save test");
    expect(b.state.outbox[0]).toMatchObject({ space_id: space, generation: 1,
      record: { child_id: "baby", kind: "event", data: { category: "appointment", all_day: false } } });
  });

  it("keeps a pending status on its own and offers Discard", async () => {
    const b = setup([]);
    withFamily(b);
    mock.params = route();
    await mount(Edit);
    await act(async () => chips("Result status").props.onChange("pending"));
    await act(async () => renderer!.unmount());
    await mount(Edit);
    expect(chips("Result status").props.value).toBe("pending");
    expect(found("Button", p => p.title === "Discard draft")).toBeDefined();
  });
  it.each(["role", "move", "generation", "removed"])("refuses a changed test destination during commit (%s)", async change => {
    const b = setup([]);
    withFamily(b);
    mock.params = route();
    await mount(Edit);
    await act(async () => field("Test or checkup").props.onChange("Hearing check"));
    b.commit.mockImplementationOnce(async (write: (s: DeviceState) => DeviceState) => {
      const boot = b.state.bootstrap;
      if (change === "role") boot.spaces[1].role = "caregiver";
      if (change === "move") boot.children[0].space_id = "me";
      if (change === "generation") boot.spaces[1].generation++;
      if (change === "removed") boot.children = [];
      b.state = write(b.state);
    });
    await press("Button", "Save test");
    expect(b.state.outbox).toEqual([]);
    expect(mock.back).not.toHaveBeenCalled();
    expect(mock.toast).toHaveBeenCalledWith(expect.stringContaining("access changed"));
  });

  it("leaves a previously personal draft alone after the baby moves to a family", async () => {
    const b = setup([]);
    withFamily(b);
    b.state.bootstrap.children[0].space_id = "me";
    mock.params = route();
    await mount(Edit);
    await act(async () => field("Results (optional)").props.onChange("Normal"));
    await act(async () => renderer!.unmount());
    const kept = b.state.drafts["new:test:baby"];
    expect(kept).toMatchObject({ space_id: "me", shared: false });
    b.state.bootstrap.children[0].space_id = "fam";
    await mount(Edit);
    expect(field("Results (optional)")).toBeUndefined();
    expect(b.state.drafts["new:test:baby"]).toEqual(kept);
    expect(found("Button", p => p.title === "Discard this draft").props.variant).toBe("discard");
    await press("Button", "Discard this draft");
    await act(async () => { mock.alerts.at(-1)[2][1].onPress(); });
    expect(b.state.drafts["new:test:baby"]).toBeUndefined();
    await act(async () => renderer!.unmount());
    await mount(Edit);
    expect(field("Results (optional)")).toBeDefined();
    expect(b.state.outbox).toEqual([]);
  });

  it("opens now, for this baby only, with the doctor, results, status and follow-up in sight and no reminder, and saves as a visit", async () => {
    const b = setup([]);
    withFamily(b);
    mock.params = route();
    await mount(Edit);
    expect(mock.title).toBe("Log a test");
    expect(when().props.value).toBe("2026-11-08T00:00:00.000Z");
    expect(fields()).toEqual(expect.arrayContaining(["Test or checkup", "Doctor (optional)", "Results (optional)", "Follow up (optional)"]));
    expect(chips("Result status").props.options.map((o: any) => o.label)).toEqual(["Unknown", "Pending", "Received"]);
    // Its baby is said, not offered: a test never moves to another baby or to her.
    expect(chips("Who is it for?")).toBeUndefined();
    expect(chips("Suggestions")).toBeUndefined();
    if (!more().props.accessibilityState?.expanded) await act(async () => more().props.onPress());
    for (const hidden of ["Reminder", "Repeat", "Category", "Who can see this"]) expect(chips(hidden), hidden).toBeUndefined();
    // Nothing typed yet is nothing to keep.
    expect(b.state.drafts["new:test:baby"]).toBeUndefined();
    // A past date and time is hers to choose.
    await act(async () => when().props.onChange("2026-10-20T22:15:00.000Z"));
    await act(async () => field("Test or checkup").props.onChange("Hearing check"));
    await act(async () => field("Doctor (optional)").props.onChange("Dr. Example"));
    await act(async () => field("Follow up (optional)").props.onChange("Call clinic"));
    await act(async () => field("Results (optional)").props.onChange("Passed both ears"));
    await act(async () => chips("Result status").props.onChange("received"));
    await press("Button", "Save test");
    const saved = b.state.outbox.find((m: Mutation) => m.type === "save") as Extract<Mutation, { type: "save" }>;
    expect(saved.space_id).toBe("fam");
    expect(saved.record).toMatchObject({ kind: "event", title: "Hearing check", child_id: "baby", occurred_at: "2026-10-20T22:15:00.000Z",
      data: { completed_test: true, category: "appointment", all_day: false, reminder_minutes: [], doctor: "Dr. Example", results: "Passed both ears", follow_up: "Call clinic", result_status: "received" } });
    expect(saved.record.data.recurrence ?? null).toBeNull();
    expect(saved.record.data.for_member ?? null).toBeNull();
    expect(b.state.drafts["new:test:baby"]).toBeUndefined();
    expect(mock.back).toHaveBeenCalled();
  });
  it("won't save one in the future, and keeps what she typed for next time", async () => {
    const b = setup([]);
    withFamily(b);
    mock.params = route();
    await mount(Edit);
    await act(async () => field("Test or checkup").props.onChange("Blood test"));
    await act(async () => field("Results (optional)").props.onChange("Waiting on the lab"));
    await act(async () => when().props.onChange("2026-11-09T03:00:00.000Z"));
    await press("Button", "Save test");
    expect(mock.toast).toHaveBeenLastCalledWith(expect.stringContaining("already happened"));
    expect(b.state.outbox).toEqual([]);
    await act(async () => renderer!.unmount());
    expect(b.state.drafts["new:test:baby"]).toMatchObject({ title: "Blood test", child_id: "baby", data: { results: "Waiting on the lab" } });
  });
  it("brings back her unfinished test for that baby as she left it, even with only results typed, and leaves Visit's draft alone", async () => {
    const b = setup([]);
    withFamily(b);
    mock.params = route();
    await mount(Edit);
    await act(async () => field("Results (optional)").props.onChange("Normal"));
    await act(async () => chips("Result status").props.onChange("pending"));
    await act(async () => renderer!.unmount());
    const kept = b.state.drafts["new:test:baby"];
    expect(kept).toMatchObject({ title: "", child_id: "baby", data: { results: "Normal", result_status: "pending", category: "appointment" } });
    b.state.drafts["new:visit"] = { ...kept, id: "visit-draft", title: "OB checkup", child_id: null, data: { ...kept.data, results: undefined } };
    vi.setSystemTime(new Date("2026-11-10T00:00:00Z"));
    await mount(Edit);
    // As she left it: the same time and words, not now.
    expect(when().props.value).toBe(kept.occurred_at);
    expect(field("Results (optional)").props.value).toBe("Normal");
    expect(found("Button", p => p.title === "Discard draft")).toBeDefined();
    await act(async () => field("Test or checkup").props.onChange("Weight check"));
    await press("Button", "Save test");
    expect(b.state.drafts["new:visit"]).toMatchObject({ id: "visit-draft", title: "OB checkup" });
    expect(b.state.drafts["new:test:baby"]).toBeUndefined();
    // Saved as the same entry she started.
    expect((b.state.outbox[0] as Extract<Mutation, { type: "save" }>).record).toMatchObject({ id: kept.id, child_id: "baby", title: "Weight check" });
  });
  it("won't open for a baby she isn't a parent of, or one that isn't hers, and never moves a kept test to another baby", async () => {
    for (const [child, role] of [["kid", "parent"], ["nobody", "parent"], ["baby", "caregiver"]] as const) {
      const b = setup([]);
      withFamily(b, role);
      mock.params = route(child);
      await mount(Edit);
      expect(found("Notice", (p) => p.error)?.props.children).toMatch(/Only a parent can log a test/);
      expect(field("Test or checkup")).toBeUndefined();
      await act(async () => renderer!.unmount());
      renderer = undefined;
      expect(b.state.drafts).toEqual({});
    }
    // A test kept for one baby that somehow says another stays as it was, unopened and unmoved.
    const b = setup([]);
    withFamily(b);
    const odd = { ...b.state.drafts, "new:test:baby": { id: "t", kind: "event", title: "Eye check", body: "", child_id: "kid", occurred_at: "2026-11-01T00:00:00.000Z", files: [], data: { category: "appointment", timezone: guam } } };
    b.state.drafts = odd;
    mock.params = route();
    await mount(Edit);
    expect(field("Test or checkup")).toBeUndefined();
    await act(async () => renderer!.unmount());
    renderer = undefined;
    expect(b.state.drafts).toEqual(odd);
  });
  it("leaves Add → Visit and an existing visit's editor as they were", async () => {
    const b = setup([{ ...event({ recurrence: null, category: "appointment", results: "Fine", result_status: "received" }, "dr"), title: "Checkup", child_id: "baby", space_id: "fam", generation: 1, created_by: "o" }]);
    withFamily(b);
    mock.params = { kind: "event", category: "appointment" };
    await mount(Edit);
    expect(mock.title).toBe("Book a visit");
    expect(field("Name").props.value).toBe("Doctor’s appointment");
    expect(chips("Who is it for?")).toBeDefined();
    expect(field("Results (optional)")).toBeUndefined();
    await act(async () => renderer!.unmount());
    renderer = undefined;
    mock.params = { kind: "event", id: "dr" };
    await mount(Edit);
    expect(mock.title).toBe("Edit event");
    expect(chips("Who is it for?")).toBeDefined();
    expect(field("Results (optional)").props.value).toBe("Fine");
  });
});

it.each([{ clinician_age: "12w6d" }, { attendees: ["Aunt"] }])("keeps an unnamed test draft with only visit details %j", data => {
  expect(testWords({ ...event(data), title: "", body: "", files: [] } as EditorDraft)).toBe(true);
});

it("records a backdated spit-up from the editor offline with the same-child feed and note", async () => {
  const at = "2026-11-04T11:30:00.000Z";
  const feed = (id: string, child_id: string, occurred_at: string) =>
    optimisticRecord({ id, kind: "feeding", title: "Bottle", body: "", child_id, occurred_at, data: { method: "bottle", amount: 90, unit: "ml" } });
  setup([feed("before", "baby", "2026-11-04T11:15:00Z"), feed("later", "baby", "2026-11-04T12:00:00Z"),
    feed("other-child", "sibling", "2026-11-04T11:29:00Z")], false);
  mock.baby.state.bootstrap.children[0] = { id: "baby", name: "Juniper", birth_date: "2026-10-05", revision: 1 };
  mock.params = { kind: "spit_up", child: "baby" };
  await mount(Edit);
  await act(async () => found("DateField", props => props.label === "Date and time").props.onChange(at));
  await act(async () => found("Chips", props => props.label === "How much did it look like?").props.onChange("half"));
  await act(async () => found("Field", props => props.label === "Note (optional)").props.onChange("After burping"));
  await press("Button", "Save spit-up");
  const saved = mock.baby.state.outbox.find((change: Mutation) => change.type === "save");
  expect(saved?.record).toMatchObject({ kind: "spit_up", child_id: "baby", occurred_at: at, body: "After burping",
    data: { type: "spit_up", size: "half", feed_id: "before" } });
  expect(mock.back).toHaveBeenCalled();
});

it("keeps a reopened spit-up draft that holds only its choices, with no note or photo", async () => {
  const b = setup([], false);
  mock.baby.state.bootstrap.children[0] = { id: "baby", name: "Juniper", birth_date: "2026-10-05", revision: 1 };
  const kept = () => Object.values(b.state.drafts).find((d: any) => d?.kind === "spit_up") as any;
  mock.params = { kind: "spit_up", child: "baby" };
  await mount(Edit);
  await act(async () => found("Chips", props => props.label === "How much did it look like?").props.onChange("half"));
  await act(async () => renderer!.unmount());
  await act(async () => { await b.pendingWrites?.(); await new Promise(resolve => setTimeout(resolve, 500)); });
  expect(kept()?.data).toMatchObject({ size: "half" });
  for (let round = 0; round < 2; round++) {
    mock.params = { kind: "spit_up", child: "baby" };
    await mount(Edit);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
    await act(async () => renderer!.unmount());
    await act(async () => { await b.pendingWrites?.(); await new Promise(resolve => setTimeout(resolve, 500)); });
    expect(kept()?.data).toMatchObject({ size: "half" });
  }
});

it("opens the recorded feed in the spit-up form, allows None, and shows AAP guidance for a flag", async () => {
  setup([optimisticRecord({ id: "feed", kind: "feeding", title: "Bottle", body: "", child_id: "baby",
    occurred_at: "2026-11-04T11:20:00Z", data: { method: "bottle", amount: 90, unit: "ml" } })], false);
  mock.baby.state.bootstrap.children[0] = { id: "baby", name: "Juniper", birth_date: "2026-10-05", revision: 1 };
  mock.params = { kind: "spit_up", child: "baby", feed: "feed" };
  await mount(Edit);
  const feedChoice = () => found("Row", props => props.title === "After which feed?");
  expect(feedChoice().props.detail).toContain("Bottle");
  expect(feedChoice().props).toMatchObject({ numericDetail: true, expanded: false });
  await act(async () => feedChoice().props.onPress());
  expect(feedChoice().props.expanded).toBe(true);
  const none = found("Choice", p => p.label === "None");
  expect(none.props.radio).toBe(true);
  expect(none.parent!.props.style).toMatchObject({ paddingHorizontal: 16 });
  await act(async () => found("Choice", props => props.label === "None").props.onPress());
  await act(async () => found("Choice", props => props.label === "Blood").props.onPress());
  expect(found("Copy", props => props.children === "Call your pediatrician now")).toBeDefined();
  await act(async () => found("Chips", props => props.label === "How much did it look like?").props.onChange("small"));
  await press("Button", "Save spit-up");
  expect(mock.baby.state.outbox.find((change: Mutation) => change.type === "save")?.record.data).toEqual({ type: "spit_up", size: "small", feed_id: null, blood: true });
  await acknowledgeSpitUpCall();
  expect(mock.replace).toHaveBeenLastCalledWith({ pathname: "/record/[id]", params: { id: expect.any(String), saved: "1" } });
});

const acknowledgeSpitUpCall = () => act(async () => {
  const [title, message, buttons] = mock.alerts.at(-1) ?? [];
  expect(title).toBe("Call your pediatrician now");
  expect(message).toContain("repeated forceful vomiting");
  expect(mock.replace).not.toHaveBeenCalled();
  buttons.find((one: { text: string }) => one.text === "OK").onPress();
});
const spitEntry = (id: string, occurred_at: string, child_id: string | null = "baby") =>
  optimisticRecord({ id, kind: "spit_up", child_id, occurred_at, title: "Spit-up", body: "", data: { type: "vomit", size: "half" } });
const whenCall = () => found("Copy", props => props.children === "Call your pediatrician now");
const spitType = () => found("Chips", props => props.label === "What happened?");
const spitSize = () => found("Chips", props => props.label === "How much did it look like?");
function openSpitUp(records: BabyRecord[] = [], online = false) {
  const b = setup(records, online);
  b.state.bootstrap.children = [{ id: "baby", name: "Juniper", birth_date: "2026-10-05", revision: 1 }];
  mock.params = { kind: "spit_up", child: "baby" };
  return b;
}

it("asks for the amount first, and brings it into view when Save finds none", async () => {
  openSpitUp();
  await mount(Edit);
  const order = renderer!.root.findAll(node => ["Chips", "DateField"].includes(String(node.type))).map(node => node.props.label);
  expect(order[0]).toBe("How much did it look like?");
  expect(mock.shown).not.toHaveBeenCalled();
  for (const times of [1, 2]) {
    await press("Button", "Save spit-up");
    expect(mock.shown).toHaveBeenCalledTimes(times);
  }
  expect(mock.baby.state.outbox).toEqual([]);
  await act(async () => spitSize().props.onChange("small"));
  await press("Button", "Save spit-up");
  expect(mock.baby.state.outbox).toHaveLength(1);
  expect(mock.shown).toHaveBeenCalledTimes(2);
});

it("shows and retries a failed feed picker read without moving the editor controls", async () => {
  mock.focus = true;
  const b = openSpitUp([], true);
  const feed = optimisticRecord({ id: "feed", kind: "feeding", title: "Bottle", body: "", child_id: "baby",
    occurred_at: "2026-11-07T23:00Z", data: { method: "bottle", amount: 90, unit: "ml" } });
  let failRead!: (error: Error) => void;
  let finishRetry!: (page: RecordPage) => void;
  const empty = { items: [], total: 0, has_more: false };
  const records = vi.fn()
    .mockImplementationOnce(() => new Promise<RecordPage>((_, reject) => { failRead = reject; }))
    .mockImplementationOnce(() => new Promise<RecordPage>(resolve => { finishRetry = resolve; }));
  b.api.records = ({ kinds }: { kinds: string[] }) => kinds.includes("feeding") ? records() : Promise.resolve(empty);
  await mount(Edit);
  const note = () => found("Field", p => p.label === "Note (optional)");
  await expectNothingAboveMoves(renderer!, note, () => failRead(Error("Feeds are temporarily unavailable.")));
  const notice = () => found("Notice", p => p.error && String(p.children).includes("Feeds are temporarily unavailable."));
  expect(notice()).toBeDefined();
  b.online = false;
  await act(async () => renderer!.update(<Edit />));
  expect(notice()).toBeUndefined();
  b.online = true;
  await act(async () => renderer!.update(<Edit />));
  const retry = () => found("Button", p => p.title === "Try loading feeds again");
  await expectNothingAboveMoves(renderer!, retry, () => retry().props.onPress());
  expect(notice()).toBeDefined();
  expect(retry().props.busy).toBe(true);
  await expectNothingAboveMoves(renderer!, note, () => finishRetry({ ...empty, items: [feed], total: 1 }));
  expect(notice()).toBeUndefined();
  expect(retry()).toBeUndefined();
  expect(found("Row", p => p.title === "After which feed?").props.detail).toContain("Bottle");
});

it("does not count a cached vomit deleted on another device", async () => {
  mock.focus = true;
  const first = spitEntry("a", "2026-11-07T23:00Z");
  const stale = spitEntry("b", "2026-11-07T22:00Z");
  const b = openSpitUp([{ ...stale, revision: 1 }], true);
  let answer!: (page: RecordPage) => void;
  const response = new Promise<RecordPage>(resolve => { answer = resolve; });
  b.api.records = ({ kinds }: { kinds: string[] }) => kinds.includes("spit_up") ? response : Promise.resolve({ items: [], has_more: false });
  await mount(Edit);
  await act(async () => spitType().props.onChange("vomit"));
  await act(async () => spitSize().props.onChange("half"));
  await press("Button", "Save spit-up");
  await act(async () => answer({ items: [first], total: 1, has_more: false }));
  expect(mock.alerts).toEqual([]);
  expect(mock.back).toHaveBeenCalled();
});

it.each([
  { cachedType: "vomit", serverType: "spit_up", shouldAlert: false },
  { cachedType: "spit_up", serverType: "vomit", shouldAlert: true },
] as const)("uses revision 2 ($serverType) over cached revision 1 ($cachedType) for the reminder", async ({ cachedType, serverType, shouldAlert }) => {
  mock.focus = true;
  const first = { ...spitEntry("a", "2026-11-07T23:00Z"), revision: 1 };
  const second = spitEntry("b", "2026-11-07T22:00Z");
  const cached = { ...second, revision: 1, data: { ...second.data, type: cachedType } };
  const updated = { ...second, revision: 2, data: { ...second.data, type: serverType } };
  const b = openSpitUp([first, cached], true);
  let answer!: (page: RecordPage) => void;
  const response = new Promise<RecordPage>(resolve => { answer = resolve; });
  b.api.records = ({ kinds }: { kinds: string[] }) => kinds.includes("spit_up") ? response : Promise.resolve({ items: [], has_more: false });
  await mount(Edit);
  await act(async () => { spitType().props.onChange("vomit"); spitSize().props.onChange("half"); });
  await press("Button", "Save spit-up");
  expect(mock.alerts).toEqual([]);
  expect(mock.back).not.toHaveBeenCalled();
  await act(async () => answer({ items: [first, updated], total: 2, has_more: false }));
  if (shouldAlert) {
    await acknowledgeSpitUpCall();
    expect(mock.replace).toHaveBeenCalledOnce();
  } else {
    expect(mock.alerts).toEqual([]);
    expect(mock.back).toHaveBeenCalledOnce();
  }
});

it("counts a queued vomit that finishes syncing after the history read and before Save", async () => {
  mock.focus = true;
  const first = { ...spitEntry("a", "2026-11-07T23:00Z"), revision: 1 };
  const second = spitEntry("b", "2026-11-07T22:00Z");
  const b = openSpitUp([first], true);
  await b.queue({ type: "save", id: "local-vomit", generation: 1, record: second, files: [] });
  const server_now = "2026-11-07T23:58:00Z";
  b.api.records = vi.fn(async ({ kinds }: { kinds: string[] }) => {
    const items = kinds.includes("spit_up") ? [first] : [];
    return { items, total: items.length, has_more: false, server_now };
  });
  await mount(Edit);
  // The POST settled without a new history read. Its update time cannot qualify it as a change-feed arrival.
  b.state = { ...b.state, outbox: [], records: [first, { ...second, revision: 1, updated_at: server_now }] };
  await act(async () => { spitType().props.onChange("vomit"); spitSize().props.onChange("half"); });
  expect(whenCall()).toBeDefined();
  expect(b.api.records.mock.calls.filter(([query]: [{ kinds: string[] }]) => query.kinds.includes("spit_up"))).toHaveLength(1);
  await press("Button", "Save spit-up");
  await acknowledgeSpitUpCall();
  expect(mock.replace).toHaveBeenCalledOnce();
});

it("counts a vomit from /changes newer than the history read's server time", async () => {
  mock.focus = true;
  const first = { ...spitEntry("a", "2026-11-07T23:00Z"), revision: 1 };
  const b = openSpitUp([first], true);
  const server_now = "2026-11-07T23:58:00Z";
  b.api.records = async ({ kinds }: { kinds: string[] }) => {
    const items = kinds.includes("spit_up") ? [first] : [];
    return { items, total: items.length, has_more: false, server_now };
  };
  await mount(Edit);
  await act(async () => { spitType().props.onChange("vomit"); spitSize().props.onChange("half"); });
  expect(whenCall()).toBeUndefined();
  // /changes updated the provider cache, before the editor's quiet reread can see it.
  const second = { ...spitEntry("b", "2026-11-07T22:00Z"), revision: 1, updated_at: "2026-11-07T23:59:00Z" };
  await act(async () => {
    b.state = { ...b.state, records: [first, second] };
    renderer!.update(<Edit />);
  });
  expect(whenCall()).toBeDefined();
  await press("Button", "Save spit-up");
  await acknowledgeSpitUpCall();
  expect(mock.replace).toHaveBeenCalledOnce();
});

it("includes spit-up in the guidance when a non-forceful entry is marked green or yellow", async () => {
  openSpitUp();
  await mount(Edit);
  await act(async () => found("Choice", p => p.label === "Green or yellow").props.onPress());
  expect(whenCall()).toBeDefined();
  expect(found("Copy", p => String(p.children).includes("green or yellow spit-up or vomit"))).toBeDefined();
});

it("keeps the editor Note and Photos controls in place when remote vomiting guidance arrives", async () => {
  mock.focus = true;
  const b = openSpitUp([], true);
  let answer!: (page: RecordPage) => void;
  const response = new Promise<RecordPage>(resolve => { answer = resolve; });
  b.api.records = ({ kinds }: { kinds: string[] }) => kinds.includes("spit_up") ? response : Promise.resolve({ items: [], has_more: false });
  await mount(Edit);
  await act(async () => spitType().props.onChange("vomit"));
  const note = () => found("Field", p => p.label === "Note (optional)");
  const photos = () => found("Button", p => p.title === "Choose photos");
  const rows = [spitEntry("a", "2026-11-07T23:00Z"), spitEntry("b", "2026-11-07T22:00Z")];
  expect(whenCall()).toBeUndefined();
  await expectNothingAboveMoves(renderer!, note, () => expectNothingAboveMoves(renderer!, photos, () => answer({ items: rows, total: 2, has_more: false })));
  expect(whenCall()).toBeDefined();
});

it.each([false, true])("checks the eager remote window and the latest pending rows after saving (one pending: %s)", async pending => {
  mock.focus = true;
  const b = openSpitUp([], true);
  const cachedView: BabyRecord[] = [];
  // React is still showing the old provider snapshot during this save.
  Object.defineProperty(b, "records", { value: cachedView });
  let answer!: (page: RecordPage) => void;
  const response = new Promise<RecordPage>(resolve => { answer = resolve; });
  b.api.records = vi.fn(({ kinds }: { kinds: string[] }) => kinds.includes("spit_up") ? response : Promise.resolve({ items: [], has_more: false }));
  await mount(Edit);
  const readsBeforeChoosingVomit = b.api.records.mock.calls.filter(([query]: [{ kinds: string[] }]) => query.kinds.includes("spit_up")).length;
  await act(async () => spitType().props.onChange("vomit"));
  await act(async () => spitSize().props.onChange("half"));
  const first = spitEntry("a", "2026-11-07T23:00Z"), second = spitEntry("b", "2026-11-07T22:00Z");
  if (pending) await b.queue({ type: "save", id: "local-vomit", generation: 1, record: second, files: [] });
  await press("Button", "Save spit-up");
  expect(mock.alerts).toEqual([]);
  const rows = pending ? [first] : [first, second];
  await act(async () => answer({ items: rows, total: rows.length, has_more: false }));
  await acknowledgeSpitUpCall();
  expect(mock.replace).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "uuid-1", saved: "1" } });
  expect(readsBeforeChoosingVomit).toBe(1);
});

it.each(["blood", "repeated vomiting"])("does not repeat the pediatrician alert on a note edit for %s", async reason => {
  const entry = spitEntry("edit", "2026-11-07T23:00Z");
  if (reason === "blood") entry.data = { ...entry.data, type: "spit_up", blood: true };
  openSpitUp([entry, spitEntry("a", "2026-11-07T21:00Z"), spitEntry("b", "2026-11-07T22:00Z")]);
  mock.params = { kind: "spit_up", id: entry.id };
  await mount(Edit);
  await act(async () => found("Field", p => p.label === "Note (optional)").props.onChange("After burping"));
  await press("Button", "Save changes");
  expect(mock.alerts).toEqual([]);
  expect(mock.dismissTo).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: entry.id } });
});

it.each(["new bile flag", "new vomiting cluster"])("alerts on edit for a %s", async reason => {
  const entry = spitEntry("edit", "2026-11-07T23:00Z");
  entry.data = { ...entry.data, type: "spit_up", ...(reason === "new bile flag" && { blood: true }) };
  openSpitUp([entry, spitEntry("a", "2026-11-07T21:00Z"), spitEntry("b", "2026-11-07T22:00Z")]);
  mock.params = { kind: "spit_up", id: entry.id };
  await mount(Edit);
  await act(async () => {
    if (reason === "new bile flag") found("Choice", p => p.label === "Green or yellow").props.onPress();
    else spitType().props.onChange("vomit");
  });
  await press("Button", "Save changes");
  expect(mock.dismissTo).not.toHaveBeenCalled();
  await acknowledgeSpitUpCall();
  expect(mock.dismissTo).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: entry.id } });
});

it.each(["timeout", "unreachable", "offline"])("finishes a vomit save from local rows with a pending read (%s)", async connection => {
  vi.useRealTimers();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-08T00:00:00Z"));
  mock.focus = true;
  const rows = [spitEntry("a", "2026-11-07T23:00Z"), spitEntry("b", "2026-11-07T22:00Z")];
  const b = openSpitUp(rows, true);
  b.api.records = ({ kinds }: { kinds: string[] }) => kinds.includes("spit_up") ? new Promise<RecordPage>(() => {}) : Promise.resolve({ items: [], has_more: false });
  await mount(Edit);
  await act(async () => { spitType().props.onChange("vomit"); spitSize().props.onChange("half"); });
  if (connection === "unreachable") b.unreachable = true;
  if (connection === "offline") b.online = false;
  await press("Button", "Save spit-up");
  if (connection === "timeout") {
    expect(mock.alerts).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  }
  await acknowledgeSpitUpCall();
  expect(mock.replace).toHaveBeenCalledOnce();
});

it("does not navigate after leaving the editor during the vomiting read", async () => {
  mock.focus = true;
  const b = openSpitUp([], true);
  let answer!: (page: RecordPage) => void;
  const response = new Promise<RecordPage>(resolve => { answer = resolve; });
  b.api.records = ({ kinds }: { kinds: string[] }) => kinds.includes("spit_up") ? response : Promise.resolve({ items: [], has_more: false });
  await mount(Edit);
  await act(async () => { spitType().props.onChange("vomit"); spitSize().props.onChange("half"); });
  await press("Button", "Save spit-up");
  expect(b.state.outbox).toHaveLength(1);
  await act(async () => { renderer!.unmount(); renderer = undefined; });
  await act(async () => answer({ items: [], total: 0, has_more: false }));
  expect(mock.alerts).toEqual([]);
  expect(mock.back).not.toHaveBeenCalled();
  expect(mock.replace).not.toHaveBeenCalled();
  expect(mock.dismissTo).not.toHaveBeenCalled();
});

it.each(["blood", "a third vomit"])("still says to call about %s when she leaves while it saves, and takes her nowhere", async reason => {
  mock.focus = true;
  const earlier = [spitEntry("a", "2026-11-07T22:00Z"), spitEntry("b", "2026-11-07T23:00Z")], b = openSpitUp(reason === "blood" ? [] : earlier, true);
  let answer!: (page: RecordPage) => void, land!: () => void;
  const response = new Promise<RecordPage>(resolve => { answer = resolve; }), commit = b.commit;
  b.api.records = ({ kinds }: { kinds: string[] }) => kinds.includes("spit_up") ? response : Promise.resolve({ items: [], has_more: false });
  await mount(Edit);
  await act(async () => { spitType().props.onChange(reason === "blood" ? "spit_up" : "vomit"); spitSize().props.onChange("half"); });
  if (reason === "blood") {
    await act(async () => found("Choice", p => p.label === "Blood").props.onPress());
    b.commit = async (next: Parameters<typeof commit>[0]) => { await new Promise<void>(resolve => { land = resolve; }); return commit(next); };
  }
  await press("Button", "Save spit-up");
  expect(mock.alerts).toEqual([]);
  await act(async () => { renderer!.unmount(); renderer = undefined; });
  await act(async () => { if (land) land(); else answer({ items: earlier, total: 2, has_more: false }); });
  await act(async () => {});
  expect(mock.alerts.at(-1)[0]).toBe("Call your pediatrician now");
  expect(mock.alerts.at(-1)[2].at(-1)).toMatchObject({ text: "OK", onPress: undefined });
  for (const move of [mock.back, mock.replace, mock.dismissTo]) expect(move).not.toHaveBeenCalled();
});

it("reads feed and spit-up history on open without starting polling intervals", async () => {
  mock.focus = true;
  const b = openSpitUp([], true);
  b.api.records = vi.fn().mockResolvedValue({ items: [], has_more: false });
  const intervals = vi.spyOn(globalThis, "setInterval");
  await mount(Edit);
  expect(b.api.records).toHaveBeenCalledWith(expect.objectContaining({ kinds: ["feeding"] }));
  expect(b.api.records).toHaveBeenCalledWith(expect.objectContaining({ kinds: ["spit_up"] }));
  expect(intervals.mock.calls.filter(([, delay]) => delay === carePollMs)).toHaveLength(0);
});

it("resumes a different day's spit-up draft with its original time clearly named", async () => {
  const b = openSpitUp();
  const kept = { ...spitEntry("kept", "2026-11-05T01:00:00Z"), files: [], body: "After burping" };
  b.state.drafts["new:spit-up:baby"] = kept;
  mock.params.day = "2026-11-03";
  await mount(Edit);
  expect(found("DateField", p => p.label === "Date and time").props.value).toBe(kept.occurred_at);
  expect(found("Notice", p => String(p.children).includes("unfinished spit-up") && String(p.children).includes("Nov 5"))).toBeDefined();
  expect(found("Field", p => p.label === "Note (optional)").props.value).toBe("After burping");
});

it.each(["Assign", "Edit"])("keeps the spit-up child picker visible after the first selection from %s", async route => {
  const unassigned = { ...spitEntry("unassigned", "2026-11-05T01:00:00Z", null), revision: 1 };
  const b = openSpitUp([unassigned]);
  b.state.bootstrap.children.push({ id: "second", name: "Juniper", birth_date: "2026-10-06", revision: 1 });
  mock.params = { kind: "spit_up", id: unassigned.id, ...(route === "Assign" && { assign: "1" }) };
  const who = () => found("Chips", p => p.label === "Who is this for?");
  await mount(Edit);
  const options = who().props.options;
  await expectNothingAboveMoves(renderer!, () => found("DateField", p => p.label === "Date and time"), () => who().props.onChange("baby"));
  expect(who()?.props.value).toBe("baby");
  expect(who().props.options).toEqual(options);
  await act(async () => who().props.onChange("second"));
  await press("Button", "Save changes");
  const confirm = mock.alerts.at(-1)?.[2]?.at(-1);
  expect(confirm).toBeDefined();
  await act(async () => confirm.onPress());
  expect(b.state.outbox).toContainEqual(expect.objectContaining({ assignment: true, record: expect.objectContaining({ id: unassigned.id, child_id: "second" }) }));
});
