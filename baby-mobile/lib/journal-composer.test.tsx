import React from "react";
import TestRenderer, { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type DeviceState, type EditorDraft } from "./models";
import { stampedDraft } from "./spaces";
import { pendingRecords, privateBabyMessage } from "./outbox";
import { sanitizeFamilyAccess } from "./family-access";
const scope = vi.hoisted(() => ({
  account: null as any, params: { kind: "journal" } as Record<string, string>, fontScale: 1, dismiss: vi.fn(), back: vi.fn(), push: vi.fn(), toast: vi.fn(),
  arrive: null as null | (() => void), holdArrival: false, deleting: null as null | { title: string; ask: () => void; sheet: null },
  sheet: vi.fn(), pickPhotos: vi.fn(), alerts: [] as { title: string; buttons: { text: string; onPress?: () => void }[] }[],
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" }, View: "View", Image: "Image", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", FlatList: "FlatList", TextInput: "TextInput", Modal: "Modal",
  ActivityIndicator: "ActivityIndicator", KeyboardAvoidingView: "KeyboardAvoidingView",
  useWindowDimensions: () => ({ fontScale: scope.fontScale }), useColorScheme: () => "dark",
  ActionSheetIOS: { showActionSheetWithOptions: scope.sheet },
  Alert: { alert: (title: string, _message: string, buttons = []) => scope.alerts.push({ title, buttons }) },
  AppState: { addEventListener: () => ({ remove() {} }) },
  Keyboard: { dismiss: vi.fn(), addListener: () => ({ remove() {} }) },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView", useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));
vi.mock("expo-image", () => ({ Image: "ExpoImage" }));
vi.mock("expo-router", () => ({ useNavigation: () => ({ addListener: (_: string, arrive: () => void) => { scope.arrive = arrive; if (!scope.holdArrival) queueMicrotask(arrive); return () => {}; } }), useLocalSearchParams: () => scope.params, Stack: { Screen: () => null }, router: { push: scope.push, dismissTo: scope.dismiss, back: scope.back, canGoBack: () => true } }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `fixture-${++id}` }; });
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-image-picker", () => ({ launchImageLibraryAsync: (...args: unknown[]) => scope.pickPhotos(...args) }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/care-glance", () => import("./care-glance"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/events", () => import("./events"));
vi.mock("@/lib/visits", () => import("./visits"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
const openSelection = vi.hoisted(() => vi.fn(async (_token: string, _register: (close: () => Promise<void>) => void): Promise<any> => null));
vi.mock("../lib/photo-selection", () => ({ openSelection }));
const files = vi.hoisted(() => ({ preserveFile: vi.fn(), removeLocal: vi.fn(), fileDigest: vi.fn(async (_uri: string): Promise<string | null> => null),
  sendablePhoto: vi.fn(async <T,>(photo: T) => photo), dropTemporary: vi.fn(async (_: { uri: string; temporary?: boolean }) => undefined),
  freeBytes: vi.fn(async (): Promise<number | null> => null) }));
vi.mock("@/lib/files", () => files);
vi.mock("@/lib/reminders", () => ({ requestReminders: vi.fn() }));
vi.mock("@/components/date-field", () => ({ DateField: "DateField" }));
vi.mock("../components/date-field", () => ({ DateField: "DateField" }));
vi.mock("./date-field", () => ({ DateField: "DateField" }));
vi.mock("@/components/event-fields", () => ({ EventFields: "EventFields" }));
vi.mock("@/components/visit-sections", () => ({ QuestionVisit: "QuestionVisit" }));
vi.mock("@/components/collection-sources", () => ({ CollectionSources: "CollectionSources" }));
vi.mock("../components/log-fields", () => ({ LogFields: "LogFields" }));
vi.mock("../lib/use-open-journal", () => ({ useOpenJournal: () => vi.fn() }));
const ui = vi.hoisted(() => ({
  Button: "Button", Card: "Card", Chips: "Chips", Choice: "Choice", Copy: "Copy", Field: "Field", FilterChips: "FilterChips", Icon: "Icon", KeyboardDone: "KeyboardDone", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget",
  Screen: "Screen", Section: "Section", TopBar: ({ trailing }: { trailing: unknown }) => trailing, fonts: {}, radii: {}, space: { header: 16 }, sectionHeadingLimit: 2.2, typeScale: { title1: {}, title2: {}, body: {}, caption: {} }, tap: vi.fn(),
  useColors: () => ({ accentText: "clay", muted: "muted", text: "text", background: "ground", soft: "soft", border: "line", action: "cocoa", onAction: "sand", scrim: "scrim" }),
  useToast: () => scope.toast,
}));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("./ui", () => ui);
// Delete in the editor has its own tests (record-menu, event-screen).
vi.mock("../components/delete-entry", () => ({ useDeleteEntry: (id?: string) => (id ? scope.deleting : null), screensToLeave: () => 1 }));
import Edit from "../app/edit";
import { doctorNote, doctorNoteTitle } from "./contractions";
import { expectNothingAboveMoves } from "./expect-ui07";
import { stripHeight } from "../components/journal-composer";
import { oldSlot, type EditRoute } from "./entry-shape";
import { applyChanges, reportRemovals } from "./changes";
import { forgetUploadDigests, rememberUploadDigest } from "./upload-digests";
import { BannerShown, OfflineAccount } from "./offline-account";

/** A retired door's route (D2), opened on its old slot: the editor a draft already kept there still opens in. */
const legacy = (route: EditRoute & Record<string, string>) => ({ ...route, draft: oldSlot(route) });

let renderer: ReactTestRenderer | undefined;
const entry = (over: Partial<BabyRecord> = {}): BabyRecord => ({ id: "old", kind: "journal", title: "First day felt good", body: "First day felt good", child_id: null,
  occurred_at: "2026-11-04T09:52:00.000Z", data: {}, revision: 2, created_at: "", updated_at: "", ...over } as BabyRecord);
function setup(records: BabyRecord[] = [], drafts: Record<string, EditorDraft> = {}, children: { id: string; name: string; revision: number }[] = []) {
  let writes = Promise.resolve();
  const account: any = {
    owner: "parent", online: true, records, current: () => true, sync: vi.fn(),
    state: { ...emptyState(), records, drafts, bootstrap: { generation: 1, active: true, ai_available: false, children, profile: { ai_consent: false, timezone: "Pacific/Guam", display_name: "Kai" } } } as DeviceState,
    api: { record: vi.fn(async (id: string) => records.find((row) => row.id === id)) },
    commit: vi.fn((update: (state: DeviceState) => DeviceState) => { writes = writes.then(() => { account.state = update(account.state); }); return writes; }),
    saveDraft: vi.fn((key: string, draft: EditorDraft | null) => { writes = writes.then(() => {
      const next = { ...account.state.drafts }; if (draft) next[key] = draft; else delete next[key];
      account.state = { ...account.state, drafts: next };
    }); return writes; }),
    drain: () => writes,
  };
  scope.account = account;
  return account;
}
const input = (label: string) => renderer!.root.findAll((node) => String(node.type) === "TextInput" && node.props.accessibilityLabel === label)[0];
const control = (label: string) => renderer!.root.findAll((node) => (String(node.type) === "PressTarget" || String(node.type) === "Pressable") && node.props.accessibilityLabel === label)[0];
const texts = () => renderer!.root.findAll((node) => String(node.type) === "Text").map((node) => node.props.children);
/** Shared with family or Just me, as the write screen shows it on the page (#989). */
const sharingChips = () => renderer!.root.findAll((node) => String(node.type) === "FilterChips" && node.props.label === "Who can see this")[0];
const shown = () => sharingChips() && (sharingChips().props.value === "shared" ? "Shared" : "Just me");
const share = (value: "shared" | "just_me") => act(async () => sharingChips().props.onChange(value));
async function open() { await act(async () => { renderer = TestRenderer.create(<Edit />); }); }
async function type(label: string, text: string) { await act(async () => input(label).props.onChangeText(text)); }
async function save(account: any) {
  await act(async () => control(account.state.drafts && scope.params.id ? "Save changes" : "Save journal entry").props.onPress());
  await act(async () => { await account.drain(); });
  return account.state.outbox.at(-1)?.record;
}
beforeEach(() => {
  vi.clearAllMocks(); files.fileDigest.mockImplementation(async () => null); vi.useFakeTimers(); scope.holdArrival = false; scope.params = { kind: "journal" }; scope.fontScale = 1; scope.alerts = []; scope.deleting = null;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); });

it("keeps Back available while a direct journal read is pending and after it fails", async () => {
  const account = setup();
  scope.params = { id: "old", kind: "journal" };
  let fail!: (reason: Error) => void;
  account.api.record.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
  await open();
  const props = (type: unknown) => renderer!.root.find(node => node.type === type).props;
  expect(props(ui.TopBar).back).toBe(true);
  expect(props(ui.Loading).label).toBe("Opening your journal entry…");
  await act(async () => fail(new Error("Offline")));
  expect(props(ui.Screen).back).toBe(true);
  expect(props(ui.Notice).error).toBe(true);
  expect(account.saveDraft).not.toHaveBeenCalled();
});

it("opens a new entry as a page: title first, then the body with the keyboard already there", async () => {
  setup();
  await open();
  const inputs = renderer!.root.findAll((node) => String(node.type) === "TextInput");
  expect(inputs.map((node) => node.props.accessibilityLabel)).toEqual(["Title, optional", "Your entry"]);
  expect(input("Your entry").props.autoFocus).toBe(true);
  expect(input("Title, optional").props).toMatchObject({ placeholder: "Title (optional)", returnKeyType: "next", submitBehavior: "submit" });
  expect(input("Title, optional").props.style.borderWidth).toBeUndefined();
  expect(input("Your entry").props.selectionColor).toBe("clay");
  // Nothing to say yet, so nothing sits in the top bar to tap.
  expect(renderer!.root.findAll((node) => String(node.type) === "Pressable" && node.props.accessibilityLabel === "Details")).toHaveLength(0);
});
it("leaves the top inset to offline mode's banner while it's up", async () => {
  setup();
  await open();
  expect(renderer!.root.findByType("SafeAreaView" as React.ElementType).props.edges).toContain("top");
  await act(async () => renderer!.unmount());
  await act(async () => { renderer = TestRenderer.create(<BannerShown.Provider value={true}><Edit /></BannerShown.Provider>); });
  expect(renderer!.root.findByType("SafeAreaView" as React.ElementType).props.edges).toEqual(["left", "right"]);
});
it("saves what she just typed at once, inside the autosave's pause, when Clerk is about to reload under it offline", async () => {
  const account = setup();
  const saves: (() => Promise<unknown>)[] = [];
  const session = { account: { instance: "i", userId: "u", sessionId: "s" }, end: async () => {}, settles: () => () => {},
    flushes: (save: () => Promise<unknown>) => { saves.push(save); return () => {}; } };
  await act(async () => { renderer = TestRenderer.create(<OfflineAccount.Provider value={session}><Edit /></OfflineAccount.Provider>); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  await type("Your entry", "Words inside the pause");
  account.saveDraft.mockClear();
  // Before the 400 ms autosave: the reload's save.
  expect(saves).toHaveLength(1);
  await act(async () => { await saves[0](); });
  expect(account.saveDraft).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ body: "Words inside the pause" }));
  // A write that fails stops the reload (lib/offline-account.ts beforeReload).
  account.saveDraft.mockRejectedValueOnce(Error("disk full"));
  await expect(saves[0]()).rejects.toThrow("disk full");
});
it("starts the page the same gap under its Back bar as every other screen (UI-08)", async () => {
  setup();
  await open();
  expect(renderer!.root.findByType("ScrollView" as React.ElementType).props.contentContainerStyle.paddingTop).toBe(16);
});
it("stores no title of its own for an entry she didn't title, so nothing can go stale", async () => {
  const account = setup();
  await open();
  await type("Your entry", "Felt the first real kick tonight\nRight after dinner");
  const record = await save(account);
  expect(record).toMatchObject({ title: "Journal entry", body: "Felt the first real kick tonight\nRight after dinner" });
  expect(scope.dismiss).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: record.id } });
});
it("keeps a title she typed, and turns a pasted line break into a space", async () => {
  const account = setup();
  await open();
  await type("Title, optional", "First\nkick");
  expect(input("Title, optional").props.value).toBe("First kick");
  await type("Your entry", "After dinner");
  expect((await save(account)).title).toBe("First kick");
});
it("doesn't show the same words twice, whether the title was typed or an older build's cut", async () => {
  const long = "We went for a walk this morning, and the whole neighbourhood stopped to say hello";
  for (const row of [entry(), entry({ title: long.slice(0, 59) + "…", body: long }), entry({ title: "FIRST KICK!", body: "First kick." }), entry({ title: "Journal entry", body: "Something" })]) {
    setup([row]);
    scope.params = { id: row.id };
    await open();
    expect(input("Title, optional").props.value).toBe("");
    expect(input("Your entry").props.value).toBe(row.body);
    expect(input("Your entry").props.autoFocus).toBe(false);
    await act(async () => renderer!.unmount());
  }
  renderer = undefined;
});
it("never rewrites a title because the body changed: first reproduction", async () => {
  const account = setup([entry({ title: "First kick", body: "First kick" })]);
  scope.params = { id: "old" };
  await open();
  expect(input("Title, optional").props.value).toBe("");
  await type("Your entry", "Second kick");
  expect(await save(account)).toMatchObject({ title: "First kick", body: "Second kick", revision: 2 });
});
it("sends a title with different case and punctuation back exactly as stored, with no body change", async () => {
  const account = setup([entry({ title: "FIRST KICK!", body: "First kick." })]);
  scope.params = { id: "old" };
  await open();
  expect((await save(account)).title).toBe("FIRST KICK!");
});
it("keeps a chosen ellipsis title, even over a long line it opens", async () => {
  const body = "Our first Christmas together with everyone at grandma's house and the whole street singing";
  for (const title of ["Our first Christmas together…", "  Spaced as it was  "]) {
    const account = setup([entry({ title, body })]);
    scope.params = { id: "old" };
    await open();
    expect((await save(account)).title).toBe(title);
    await act(async () => renderer!.unmount());
  }
  renderer = undefined;
});
it("keeps the timer's doctor note findable after its opening is edited in Journal", async () => {
  const note = entry({ title: doctorNoteTitle, body: "What my doctor told me is to rest", child_id: "baby", data: { provenance: "clinician_instruction" } });
  const account = setup([note], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
  scope.params = { id: "old" };
  await open();
  expect(input("Title, optional").props.value).toBe(doctorNoteTitle);
  // In plain words, whose instruction it is (#909).
  expect(renderer!.root.findAll((node) => String(node.type) === "Copy").map((node) => node.props.children)).toContain("From your doctor · marked by you");
  await type("Your entry", "Rest and fluids");
  const record = await save(account);
  expect(record.title).toBe(doctorNoteTitle);
  expect(doctorNote([{ ...note, ...record }], "baby")?.body).toBe("Rest and fluids");
  // And when the body is word for word its title, so the page hides it.
  const same = entry({ title: doctorNoteTitle, body: doctorNoteTitle, child_id: "baby", data: { provenance: "clinician_instruction" } });
  await act(async () => renderer!.unmount());
  const second = setup([same], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
  await open();
  expect(input("Title, optional").props.value).toBe("");
  await type("Your entry", "Now different");
  const kept = await save(second);
  expect(doctorNote([{ ...same, ...kept }], "baby")?.body).toBe("Now different");
});
it("changes a stored title only when she does", async () => {
  // Typing into the blank box replaces it.
  let account = setup([entry({ title: "First kick", body: "First kick" })]);
  scope.params = { id: "old" };
  await open();
  await type("Title, optional", "The real one");
  expect((await save(account)).title).toBe("The real one");
  await act(async () => renderer!.unmount());
  // Clearing a title she can see leaves the entry with none, which is stored as the kind's name.
  account = setup([entry({ title: "A real title", body: "Other words" })]);
  await open();
  expect(input("Title, optional").props.value).toBe("A real title");
  await type("Title, optional", "");
  expect((await save(account)).title).toBe("Journal entry");
  await act(async () => renderer!.unmount());
  // An old title stays and shows once the body has moved on from it: she can see it and change it.
  account = setup([entry({ title: "First day felt good", body: "Today was hard" })]);
  await open();
  expect(input("Title, optional").props.value).toBe("First day felt good");
  expect((await save(account)).title).toBe("First day felt good");
  renderer!.unmount();
  renderer = undefined;
});
it("keeps a title-only draft called Journal entry through cleanup, and shows it", async () => {
  const draft: EditorDraft = { id: "new-2", kind: "journal", title: "Journal entry", body: "", child_id: null, occurred_at: "2026-11-04T09:52:00.000Z", data: {}, files: [] };
  const account = setup([], { "new:journal": draft });
  await open();
  expect(input("Title, optional").props.value).toBe("Journal entry");
  await act(async () => { await vi.advanceTimersByTimeAsync(500); renderer!.unmount(); await account.drain(); });
  renderer = undefined;
  expect(account.state.drafts["new:journal"].title).toBe("Journal entry");
  await open();
  expect((await save(account)).title).toBe("Journal entry");
});
it("keeps the raw title in a draft while the box is blank", async () => {
  const account = setup([entry({ title: "First kick", body: "First kick" })]);
  scope.params = { id: "old" };
  await open();
  await type("Your entry", "First kick and more");
  await act(async () => { await vi.advanceTimersByTimeAsync(500); renderer!.unmount(); await account.drain(); });
  renderer = undefined;
  expect(account.state.drafts["record:old"].title).toBe("First kick");
  await open();
  expect(input("Title, optional").props.value).toBe("");
  expect((await save(account)).title).toBe("First kick");
});
it("keeps every pasted word, says what's over, and doesn't save until it fits", async () => {
  const account = setup();
  await open();
  expect(input("Your entry").props.maxLength).toBeUndefined();
  expect(input("Title, optional").props.maxLength).toBeUndefined();
  const long = "a".repeat(100001);
  await type("Your entry", long);
  expect(input("Your entry").props.value).toBe(long);
  const notice = () => renderer!.root.findAll((node) => String(node.type) === "Notice").map((node) => node.props.children);
  expect(notice()).toEqual(["This entry is 1 character too long to save. Nothing has been cut. Shorten it to save."]);
  await save(account);
  expect(account.state.outbox).toHaveLength(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(500); await account.drain(); });
  expect(account.state.drafts["new:journal"].body).toBe(long);
  // 60,000 emoji are 120,000 to iOS and 60,000 to the API.
  await type("Your entry", "😀".repeat(60000));
  expect(notice()).toEqual([]);
  await type("Title, optional", "x".repeat(241));
  expect(notice()).toEqual(["This title is 1 character too long to save. Nothing has been cut. Shorten it to save."]);
  await type("Title, optional", "x".repeat(240));
  expect((await save(account))).toMatchObject({ title: "x".repeat(240) });
});
it("opens an older build's draft without the first-line title, even after the body moved on", async () => {
  const draft: EditorDraft = { ...entry(), body: "First day felt good and then some", files: [], existing: true, base: { after: [] } };
  setup([entry()], { "record:old": draft });
  scope.params = { id: "old" };
  await open();
  expect(input("Title, optional").props.value).toBe("");
  expect(input("Your entry").props.value).toBe("First day felt good and then some");
});
it("doesn't leave an unfinished draft behind when an entry was only opened", async () => {
  const account = setup([entry()]);
  scope.params = { id: "old" };
  await open();
  await act(async () => { await vi.advanceTimersByTimeAsync(500); renderer!.unmount(); await account.drain(); });
  renderer = undefined;
  expect(account.state.drafts).toEqual({});
  await open();
  await type("Your entry", "Changed");
  await act(async () => { await vi.advanceTimersByTimeAsync(500); renderer!.unmount(); await account.drain(); });
  renderer = undefined;
  expect(account.state.drafts["record:old"].body).toBe("Changed");
  // And coming back to it without touching it keeps it.
  await open();
  await act(async () => { await vi.advanceTimersByTimeAsync(500); renderer!.unmount(); await account.drain(); });
  renderer = undefined;
  expect(account.state.drafts["record:old"].body).toBe("Changed");
});
it("keeps a draft's own title through coming back to it offline", async () => {
  const draft: EditorDraft = { id: "new-1", kind: "journal", title: "Hospital bag", body: "Socks", child_id: null, occurred_at: "2026-11-04T09:52:00.000Z", data: {}, files: [] };
  const account = setup([], { "new:journal": draft });
  account.online = false;
  await open();
  expect(input("Title, optional").props.value).toBe("Hospital bag");
  expect(input("Your entry").props.autoFocus).toBe(true);
  expect((await save(account)).title).toBe("Hospital bag");
  expect(scope.toast).toHaveBeenCalledWith("Saved privately on this device.", expect.objectContaining({ label: "See journal" }));
});
it("says what's missing, right by Save, when there's nothing to keep", async () => {
  const account = setup();
  await open();
  await save(account);
  expect(account.state.outbox).toHaveLength(0);
  expect(renderer!.root.findAll((node) => String(node.type) === "Notice")[0].props.children).toBe("Write something or add a photo to keep.");
});
it("tucks the rest away, and only offers Discard once there's something to throw away", async () => {
  setup([], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
  await open();
  expect(renderer!.root.findAll((node) => String(node.type) === "Choice")).toHaveLength(0);
  await act(async () => control("Details").props.onPress());
  expect(renderer!.root.findAll((node) => String(node.type) === "Choice").map((node) => node.props.label)).toContain("My clinician told me this");
  expect(renderer!.root.findAll((node) => String(node.type) === "Chips")).toHaveLength(1);
  const buttons = () => renderer!.root.findAll((node) => String(node.type) === "Button").map((node) => node.props.title);
  expect(buttons()).not.toContain("Discard draft");
  await type("Your entry", "Something");
  expect(buttons()).toContain("Discard draft");
  await act(async () => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === "Discard draft")[0].props.onPress());
  // It asks once the sheet has gone, as iOS says when it has: an alert over a sheet still closing would be dropped (#1056).
  const modal = renderer!.root.findAll((node) => String(node.type) === "Modal")[0];
  expect(modal.props.visible).toBe(false);
  expect(scope.alerts).toHaveLength(0);
  await act(async () => modal.props.onDismiss());
  expect(scope.alerts.at(-1)?.title).toBe("Discard this draft?");
  // The fallback that follows doesn't ask a second time.
  await act(async () => { vi.advanceTimersByTime(400); });
  expect(scope.alerts).toHaveLength(1);
  expect(renderer!.root.findAll((node) => String(node.type) === "Modal")).toHaveLength(0);
});
it("offers the photo, camera and file through one small control", async () => {
  setup();
  await open();
  await act(async () => control("Add a photo or file").props.onPress());
  expect(scope.sheet.mock.calls[0][0].options).toEqual(["Cancel", "Photo library", "Take a photo", "Choose a file"]);
});
it.each(["link", "entry", "link behind queued edit", "entry behind queued edit"])("withdraws a saved preview when sync removes the %s even if another entry still uses the photo", async (removed) => {
  const account = setup([entry({ data: { attachment_ids: ["pic"] } })]);
  account.api.attachment = vi.fn(async () => ({ mime_type: "image/jpeg" }));
  account.api.attachmentUrl = () => "https://api/pic";
  account.api.fileHeaders = () => ({});
  account.getToken = async () => "token";
  scope.params = { id: "old" };
  await open();
  expect(control("View photo full screen, Photo 1")).toBeDefined();
  const other = entry({ id: "other", data: { attachment_ids: ["pic"] } });
  account.state.records = removed.startsWith("entry") ? [other] : [other, entry({ revision: 3 })];
  if (!removed.includes("queued")) account.records = account.state.records;
  await act(async () => renderer!.update(<Edit />));
  expect(account.api.attachment).toHaveBeenCalledTimes(1);
  expect(control("View photo full screen, Photo 1")).toBeUndefined();
  expect(control("Remove saved attachment 1")).toBeDefined();
});
it("shows a photo once, however far along its upload is, from the copy on this phone, and removing it lets go of its upload", async () => {
  const file = { id: "f1", uri: "file:///a.jpg", name: "a.jpg", mime_type: "image/jpeg", uploaded_id: "up-1" };
  const draft: EditorDraft = { ...entry({ data: { attachment_ids: ["up-1", "up-2"] } }), files: [file], existing: true };
  const account = setup([entry()], { "record:old": draft });
  account.api.attachment = vi.fn(() => new Promise(() => undefined));
  scope.params = { id: "old" };
  await open();
  expect(control("Add a photo or file. 2 added.")).toBeDefined();
  expect(account.api.attachment).toHaveBeenCalledTimes(1);
  expect(account.api.attachment).toHaveBeenCalledWith("up-2");
  await act(async () => control("Remove a.jpg").props.onPress());
  await act(async () => { await vi.advanceTimersByTimeAsync(500); await account.drain(); });
  expect(account.state.drafts["record:old"]).toMatchObject({ files: [], data: { attachment_ids: ["up-2"] } });
  await act(async () => control("Remove saved attachment 1").props.onPress());
  await act(async () => { await vi.advanceTimersByTimeAsync(500); await account.drain(); });
  expect(account.state.drafts["record:old"].data.attachment_ids).toEqual([]);
});
it("refuses to keep an entry with nothing in it, even with the kind's name stored", async () => {
  const account = setup([entry({ title: "Journal entry", body: "Something" })]);
  scope.params = { id: "old" };
  await open();
  await type("Your entry", "");
  await save(account);
  expect(account.state.outbox).toHaveLength(0);
  expect(renderer!.root.findAll((node) => String(node.type) === "Notice")[0].props.children).toBe("Write something or add a photo to keep.");
  await type("Your entry", "Back");
  expect(renderer!.root.findAll((node) => String(node.type) === "Notice")).toHaveLength(0);
});
it("still saves a photo-only entry whose title was only the kind's name", async () => {
  const account = setup([entry({ title: "Journal entry", body: "", data: { attachment_ids: ["up-1"] } })]);
  account.api.attachment = vi.fn(() => new Promise(() => undefined));
  scope.params = { id: "old" };
  await open();
  expect(input("Title, optional").props.value).toBe("");
  expect((await save(account)).title).toBe("Journal entry");
});
it("keeps every control reachable at the largest text, with the date moved into a labelled calendar", async () => {
  setup();
  await open();
  expect(texts().join(" ")).toContain("Save");
  await act(async () => renderer!.unmount());
  scope.fontScale = 3.1;
  await open();
  const when = renderer!.root.findAll((node) => String(node.type) === "PressTarget" && String(node.props.accessibilityLabel).startsWith("Date and time"));
  expect(when).toHaveLength(1);
  expect(when[0].props.style.width).toBe(44);
  expect(input("Title, optional").props.maxFontSizeMultiplier).toBe(1.6);
  expect(input("Your entry").props.maxFontSizeMultiplier).toBe(0);
  expect(control("Save journal entry").findAll((node) => String(node.type) === "Text")[0].props.maxFontSizeMultiplier).toBe(1.6);
  expect(control("Details")).toBeDefined();
});
it("shows who can see it on the page, for a parent in a family, and a new entry starts shared (#989)", async () => {
  const account = setup();
  account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
  await open();
  expect(sharingChips().props.options.map((option: { label: string }) => option.label)).toEqual(["Family", "Just me"]);
  expect(shown()).toBe("Shared");
  await share("just_me");
  expect(shown()).toBe("Just me");
  // Nothing behind the ⋯ sheet says it again.
  await act(async () => control("Details").props.onPress());
  expect(renderer!.root.findAll((node) => String(node.type) === "Choice" && node.props.label === "Family")).toHaveLength(0);
  await type("Your entry", "Just for me");
  await act(async () => control("Save journal entry").props.onPress());
  await act(async () => { await account.drain(); });
  expect(account.state.outbox.at(-1).space_id).toBe("me");
});
it("starts Just me when she's set that in Settings, and Shared is still a tap (#989)", async () => {
  const account = setup();
  account.state.bootstrap = { ...account.state.bootstrap, profile: { ...account.state.bootstrap.profile, new_entries_shared: false }, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
  await open();
  expect(shown()).toBe("Just me");
  await share("shared");
  await type("Your entry", "For both of us");
  await act(async () => control("Save journal entry").props.onPress());
  await act(async () => { await account.drain(); });
  expect(account.state.outbox.at(-1)).toMatchObject({ space_id: "fam", record: { data: {} } });
});
it.each([["shared", "fam", { event_id: "v" }], ["just_me", "me", { event_id: null, own_event_id: "v" }]] as const)(
  "puts a note from a family visit back on it when Shared, and keeps her own link when Just me (%s)", async (choice, space, link) => {
    const visit = entry({ id: "v", kind: "event", title: "Checkup", space_id: "fam", data: { category: "appointment" } }),
      draft = { ...entry({ id: "note", title: "", body: "Feed every 3 hours", revision: undefined }), files: [], ...(choice === "shared"
        ? { space_id: "me", generation: 1, shared: false, data: { provenance: "clinician_instruction" as const, event_id: null, own_event_id: "v", just_me: true } }
        : { space_id: "fam", generation: 1, shared: true, data: { provenance: "clinician_instruction" as const, event_id: "v" } }) };
    const account = setup([visit], { "visit-note:note": draft as EditorDraft });
    account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
      { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
    scope.params = { draft: "visit-note:note", kind: "journal" };
    await open();
    await share(choice);
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    expect(account.state.outbox.at(-1)).toMatchObject({ space_id: space, record: { data: link } });
    // A family copy has no key at all: an API from before it refuses one even as null.
    expect("own_event_id" in account.state.outbox.at(-1).record.data).toBe(choice === "just_me");
  });
it("keeps her own link when a shared visit note was switched to Just me, closed and reopened", async () => {
  // Autosave keeps the personal space and the family's event_id it started with.
  const visit = entry({ id: "v", kind: "event", title: "Checkup", space_id: "fam", data: { category: "appointment" } }),
    draft = { ...entry({ id: "note", title: "", body: "Feed every 3 hours", revision: undefined }), files: [], space_id: "me", generation: 1, shared: false,
      data: { provenance: "clinician_instruction" as const, event_id: "v" } };
  const account = setup([visit], { "visit-note:note": draft as EditorDraft });
  account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
  scope.params = { draft: "visit-note:note", kind: "journal" };
  await open();
  await act(async () => control("Save journal entry").props.onPress());
  await act(async () => { await account.drain(); });
  expect(account.state.outbox.at(-1)).toMatchObject({ space_id: "me", record: { data: { event_id: null, own_event_id: "v" } } });
});
it("sends a photo removal still held on the entry as Edit opens, so the edit can't be built on one Undo takes back (Neon, #1038)", async () => {
  const withPhoto = entry({ data: { attachment_ids: ["p1"] } }), account = setup([withPhoto]);
  account.api.attachment = vi.fn(() => new Promise(() => undefined));
  account.state.outbox = [{ id: "off", generation: 1, type: "save", files: [], photo_removal: ["p1"], hold_until: new Date(Date.now() + 8000).toISOString(),
    record: { ...withPhoto, data: { attachment_ids: [] } } }];
  scope.params = { id: "old" };
  await open();
  await act(async () => { await account.drain(); });
  expect(new Date(account.state.outbox[0].hold_until).getTime()).toBeLessThanOrEqual(Date.now());
  expect(account.sync).toHaveBeenCalled();
});
it("trusts the saved row over a draft kept from before the entry moved", async () => {
  const account = setup([entry({ space_id: "fam" })], { "record:old": { ...entry({ space_id: "me" }), files: [], existing: true } });
  account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
  scope.params = { id: "old" };
  await open();
  expect(texts().flat()).toContain("Family");
});
it("says who can see a saved entry too, even one only just fetched, and where a new one goes", async () => {
  const account = setup([], { "record:old": { ...entry({ space_id: "fam" }), files: [], existing: true } });
  account.api.record.mockResolvedValue(entry({ space_id: "fam" }));
  account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
  scope.params = { id: "old" };
  await open();
  expect(texts().flat()).toContain("Family");
  await act(async () => renderer!.unmount());
  scope.params = { kind: "journal" };
  setup();
  await open();
  await act(async () => control("Details").props.onPress());
  expect(renderer!.root.findAll((node) => String(node.type) === "Copy").map((node) => node.props.children)).toContain("Goes in your Journal. Only you can see it.");
});

it("puts a saved entry's Delete last in its details, and closes them as it asks (#1054)", async () => {
  setup([entry()]);
  scope.deleting = { title: "Delete entry", ask: vi.fn(), sheet: null };
  scope.params = { kind: "journal", id: "old" };
  await open();
  await act(async () => control("Details").props.onPress());
  const sheet = renderer!.root.findAll((node) => String(node.type) === "ScrollView").at(-1)!,
    titles = sheet.findAll((node) => String(node.type) === "Button").map((node) => node.props.title);
  expect(titles.at(-1)).toBe("Delete entry");
  await act(async () => sheet.findAll((node) => String(node.type) === "Button" && node.props.title === "Delete entry")[0].props.onPress());
  // Not while the sheet is still closing: iOS would drop the alert, and the entry couldn't be deleted (#1056).
  expect(renderer!.root.findAll((node) => String(node.type) === "Modal")[0].props.visible).toBe(false);
  expect(scope.deleting.ask).not.toHaveBeenCalled();
  // iOS didn't say it had gone: it asks just after anyway, once.
  await act(async () => { vi.advanceTimersByTime(400); });
  expect(scope.deleting.ask).toHaveBeenCalledOnce();
  expect(control("Close details")).toBeUndefined();
});
describe("the details sheet's wait (#1056 review)", () => {
  const deleteIn = () => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === "Delete entry")[0];
  const openSaved = async () => {
    setup([entry()]);
    scope.deleting = { title: "Delete entry", ask: vi.fn(), sheet: null };
    scope.params = { kind: "journal", id: "old" };
    await open();
    await act(async () => control("Details").props.onPress());
  };
  it("asks nothing from an editor she has left before the sheet's wait was over", async () => {
    await openSaved();
    await act(async () => deleteIn().props.onPress());
    await act(async () => renderer!.unmount());
    renderer = undefined;
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(scope.deleting!.ask).not.toHaveBeenCalled();
  });
  it("doesn't let the last close's wait run the next close's choice early", async () => {
    await openSaved();
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === "Done")[0].props.onPress());
    await act(async () => { vi.advanceTimersByTime(200); });
    await act(async () => control("Details").props.onPress());
    await act(async () => deleteIn().props.onPress());
    // 400 ms after the first close, but only 200 after this one: still closing.
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(scope.deleting!.ask).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(scope.deleting!.ask).toHaveBeenCalledOnce();
  });
});
it.each(["parent", "other"])("offers original-word removal on a shared moment only to its contributor (%s)", async (creator) => {
  const row = entry({ space_id: "fam", generation: 7, created_by: creator, data: { paste_origin: { text: "Original words", start: 0, end: 14, original: false } } });
  const b = setup([row]);b.state.bootstrap.personal_space_id = "me";
  b.state.bootstrap.spaces = [{ id: "me", kind: "personal", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 7 }];
  scope.params = { kind: "journal", id: row.id };await open();
  await act(async () => control("Details").props.onPress());
  const buttons = renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Remove original words");
  expect(buttons).toHaveLength(creator === "parent" ? 1 : 0);
  if (creator === "parent") {
    await act(async () => buttons[0].props.onPress());
    expect(b.state.outbox).toHaveLength(0);
    const saved = await save(b);
    expect(saved.data.paste_origin).toBeNull();expect(saved.body).toBe(row.body);
    expect(saved.space_id).toBe("fam");expect(b.state.outbox.at(-1).generation).toBe(7);
  }
});
it("#977: opens a health concern for the baby, shared with the family, in its own draft, asking what she noticed", async () => {
  const account = setup([], { "new:journal": { id: "half", kind: "journal", title: "", body: "Half a diary entry", child_id: null, occurred_at: "2026-11-04T09:52:00.000Z", data: {}, files: [] } },
    [{ id: "baby", name: "Mia", revision: 1, space_id: "fam" } as never]);
  account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
  scope.params = legacy({ kind: "journal", concern: "1", child: "baby" });
  await open();
  expect(input("What you noticed").props.placeholder).toBe("What did you notice?");
  expect(input("What you noticed").props.autoFocus).toBe(true);
  expect(shown()).toBe("Shared");
  await type("What you noticed", "Looks yellow");
  await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
  // The unfinished journal entry is still there, untouched.
  expect(account.state.drafts["new:journal"].body).toBe("Half a diary entry");
  expect(account.state.drafts["new:concern:baby"]).toMatchObject({ title: "Looks yellow", child_id: "baby", data: { concern: true } });
  await act(async () => control("Save journal entry").props.onPress());
  await act(async () => { await account.drain(); });
  const saved = account.state.outbox.at(-1);
  expect(saved.record).toMatchObject({ kind: "journal", title: "Looks yellow", child_id: "baby", data: { concern: true } });
  expect(saved.space_id).toBe("fam");
});
it("#977: keeps a new diaper's photo behind its details, shows an existing one's, and takes a photo off out loud", async () => {
  const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
  const photos = () => renderer!.root.findAll((node) => String(node.type) === "Section" && node.props.title === "Photos");
  setup([], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
  scope.params = { kind: "diaper" };
  await open();
  expect(photos()).toHaveLength(0);
  await act(async () => button("Add a photo, label or note").props.onPress());
  expect(photos()).toHaveLength(1);
  // Photos only, from the library or the camera: no files for a diaper.
  expect(["Take photo", "Choose photos"].every((title) => photos()[0].findAll((node) => node.props.title === title).length)).toBe(true);
  expect(photos()[0].findAll((node) => node.props.title === "Files")).toHaveLength(0);
  await act(async () => renderer!.unmount());
  const diaper = entry({ id: "d", kind: "diaper", title: "Diaper", body: "", child_id: "baby", data: { type: "dirty", attachment_ids: ["p1"] } });
  const account = setup([diaper], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
  scope.params = { id: "d", kind: "diaper" };
  await open();
  expect(photos()).toHaveLength(1);
  await act(async () => button("Remove saved attachment 1 from this entry").props.onPress());
  const footer = renderer!.root.findAll((node) => String(node.type) === "Screen")[0].props.footer;
  expect(footer.props.title).toBe("Save changes");
  await act(async () => footer.props.onPress());
  await act(async () => { await account.drain(); });
  expect(account.state.outbox.at(-1).record.data).toMatchObject({ type: "dirty", attachment_ids: [] });
});
it("#977: keeps a concern's draft with its baby, so another baby's starts empty", async () => {
  const twins = [{ id: "a", name: "Ana", revision: 1 }, { id: "b", name: "Bea", revision: 1 }];
  const account = setup([], {}, twins);
  scope.params = legacy({ kind: "journal", concern: "1", child: "a" });
  await open();
  await type("What you noticed", "Ana looks yellow");
  await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
  await act(async () => renderer!.unmount());
  renderer = undefined;
  scope.params = legacy({ kind: "journal", concern: "1", child: "b" });
  await open();
  expect(input("What you noticed").props.value).toBe("");
  await act(async () => { await account.drain(); });
  expect(account.state.drafts["new:concern:a"]).toMatchObject({ title: "Ana looks yellow", child_id: "a", data: { concern: true } });
  expect(account.state.drafts["new:concern:b"]?.title ?? "").toBe("");
});
it("#977: taking off a diaper photo that already uploaded takes its upload off what's saved too", async () => {
  const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
  const diaper = entry({ id: "d", kind: "diaper", title: "Diaper", body: "", child_id: "baby", data: { type: "dirty", attachment_ids: ["kept"] } });
  const draft: EditorDraft = { ...diaper, existing: true, files: [{ id: "f", uri: "file:///f", name: "f.jpg", mime_type: "image/jpeg", uploaded_id: "up" }],
    data: { type: "dirty", attachment_ids: ["kept", "up"] } };
  const account = setup([diaper], { "record:d": draft }, [{ id: "baby", name: "Mia", revision: 1 }]);
  scope.params = { id: "d", kind: "diaper" };
  await open();
  // The uploaded copy shows once, from this phone, and isn't also offered as a saved attachment.
  expect(renderer!.root.findAll((node) => String(node.type) === "Button" && /^Remove saved attachment/.test(node.props.title))).toHaveLength(1);
  await act(async () => button("Remove attachment").props.onPress());
  await act(async () => { await account.drain(); });
  const footer = renderer!.root.findAll((node) => String(node.type) === "Screen")[0].props.footer;
  await act(async () => footer.props.onPress());
  await act(async () => { await account.drain(); });
  const saved = account.state.outbox.at(-1);
  expect(saved.files).toEqual([]);
  expect(saved.record.data.attachment_ids).toEqual(["kept"]);
});
describe("#1242: a saved bottle's album", () => {
  const titled = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title);
  const labelled = (label: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.accessibilityLabel === label)[0];
  const photos = () => renderer!.root.findAll((node) => String(node.type) === "Section" && node.props.title === "Photos");
  const feed = (data: BabyRecord["data"], over: Partial<BabyRecord> = {}) => entry({ id: "f", kind: "feeding", title: "", body: "Finished it slowly",
    child_id: "baby", data, ...over });
  const save = async (account: any) => {
    const footer = renderer!.root.findAll((node) => String(node.type) === "Screen")[0].props.footer;
    await act(async () => footer.props.onPress());
    await act(async () => { await account.drain(); });
  };
  const pictures = (account: any) => Object.assign(account.api, { attachment: vi.fn(async () => ({ mime_type: "image/jpeg" })),
    attachmentUrl: () => "https://api/pic", fileHeaders: () => ({}) }, account.getToken = async () => "token");
  it("keeps the order she sets, takes one off out loud, and leaves the feed and its note as they were", async () => {
    const account = setup([feed({ method: "bottle", amount: 90, unit: "ml", attachment_ids: ["p1", "p2", "p3"] })], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
    pictures(account);
    scope.params = { id: "f", kind: "feeding" };
    await open();
    expect(photos()).toHaveLength(1);
    expect(["Take photo", "Choose photos"].every((title) => photos()[0].findAll((node) => node.props.title === title).length)).toBe(true);
    expect(photos()[0].findAll((node) => node.props.title === "Files")).toHaveLength(0);
    // Every photo keeps a Move earlier in the same place, the first one's disabled, so nothing shifts after a tap.
    expect(titled("Move earlier").map((node) => node.props.disabled)).toEqual([true, false, false]);
    await act(async () => labelled("Move photo 3 earlier").props.onPress());
    await act(async () => labelled("Remove photo 1 from this feed").props.onPress());
    expect(titled("Move earlier").map((node) => node.props.disabled)).toEqual([true, false]);
    await save(account);
    expect(account.state.outbox.at(-1).record).toMatchObject({ kind: "feeding", body: "Finished it slowly",
      data: { method: "bottle", amount: 90, unit: "ml", attachment_ids: ["p3", "p2"] } });
  });
  it("offers none on a nursing feed or to a caregiver, and won't turn a pictured bottle into a nursing feed", async () => {
    setup([feed({ method: "breast", side: "left" })], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
    scope.params = { id: "f", kind: "feeding" };
    await open();
    expect(photos()).toHaveLength(0);
    await act(async () => renderer!.unmount());
    const helper = setup([feed({ method: "bottle", amount: 90, unit: "ml" }, { space_id: "fam" })], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
    helper.state.bootstrap = { ...helper.state.bootstrap, spaces: [{ id: "fam", kind: "family", role: "caregiver", generation: 1 }] };
    await open();
    expect(photos()).toHaveLength(0);
    await act(async () => renderer!.unmount());
    const account = setup([feed({ method: "bottle", amount: 90, unit: "ml", attachment_ids: ["p1"] })], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
    pictures(account);
    await open();
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Feeding method")[0].props.onChange("breast"));
    await save(account);
    expect(account.state.outbox).toHaveLength(0);
    expect(scope.toast).toHaveBeenLastCalledWith("Take this feed’s photos off before changing it from a bottle.");
  });
  it("shows, moves and saves saved and new photos in one order: saved first, an uploaded one in its place, new ones after", async () => {
    const saved = feed({ method: "bottle", amount: 90, unit: "ml", attachment_ids: ["p1", "p2"] });
    const files = [{ id: "f1", uri: "file:///f1", name: "f1.jpg", mime_type: "image/jpeg", uploaded_id: "up" },
      { id: "f2", uri: "file:///f2", name: "f2.jpg", mime_type: "image/jpeg" }, { id: "f3", uri: "file:///f3", name: "f3.jpg", mime_type: "image/jpeg" }];
    const draft: EditorDraft = { ...saved, existing: true, files, data: { ...saved.data, attachment_ids: ["p1", "up", "p2"] } };
    const account = setup([saved], { "record:f": draft }, [{ id: "baby", name: "Mia", revision: 1 }]);
    pictures(account);
    scope.params = { id: "f", kind: "feeding" };
    await open();
    const shown = () => photos()[0].findAll((node) => String(node.type) === "ExpoImage" && String(node.props.source?.uri).startsWith("file://")).map((node) => [node.props.accessibilityLabel, node.props.source.uri]);
    // The uploaded copy shows once, in its place in the saved list, and the new ones follow, as the save will put them.
    expect(shown()).toEqual([["Photo 2", "file:///f1"], ["Photo 4", "file:///f2"], ["Photo 5", "file:///f3"]]);
    expect(photos()[0].findAll((node) => node.props.title === "Remove attachment")).toHaveLength(0);
    // A new photo can't go before a saved one yet; among new ones, and among saved ones, it swaps with the one above.
    expect(titled("Move earlier").map((node) => node.props.disabled)).toEqual([true, false, false, true, false]);
    await act(async () => labelled("Move photo 3 earlier").props.onPress());
    await act(async () => labelled("Move photo 5 earlier").props.onPress());
    expect(shown()).toEqual([["Photo 3", "file:///f1"], ["Photo 4", "file:///f3"], ["Photo 5", "file:///f2"]]);
    expect(photos()[0].findAll((node) => String(node.type) === "Copy").map((node) => node.props.children))
      .toContain("New photos go after the saved ones. Save, then move them.");
    await act(async () => labelled("Remove photo 4 from this feed").props.onPress());
    await act(async () => { await account.drain(); });
    await save(account);
    const queued = account.state.outbox.at(-1);
    expect(queued.record.data.attachment_ids).toEqual(["p1", "p2", "up"]);
    expect(queued.files.map((file: { id: string }) => file.id)).toEqual(["f1", "f2"]);
  });
  it("keeps a pictured bottle's photos and Remove in place when she switches it from Bottle, and saves once they're off", async () => {
    const account = setup([feed({ method: "bottle", amount: 90, unit: "ml", attachment_ids: ["p1"] })], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
    pictures(account);
    scope.params = { id: "f", kind: "feeding" };
    await open();
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Feeding method")[0].props.onChange("breast"));
    expect(photos()).toHaveLength(1);
    expect(["Take photo", "Choose photos"].map((title) => titled(title)[0].props.disabled)).toEqual([true, true]);
    expect(photos()[0].findAll((node) => String(node.type) === "Copy").map((node) => node.props.children))
      .toContain("Only a bottle keeps photos. Remove them to save this as another feed.");
    await act(async () => labelled("Remove photo 1 from this feed").props.onPress());
    expect(photos()).toHaveLength(0);
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Side")[0]?.props.onChange("left"));
    await save(account);
    expect(account.state.outbox.at(-1)?.record.data).toMatchObject({ method: "breast", attachment_ids: [] });
  });
  it("tells a caregiver only a parent changes a bottle to another feed, pictured or not, and queues nothing", async () => {
    const helper = setup([feed({ method: "bottle", amount: 90, unit: "ml" }, { space_id: "fam" })], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
    helper.state.bootstrap = { ...helper.state.bootstrap, spaces: [{ id: "fam", kind: "family", role: "caregiver", generation: 1 }] };
    scope.params = { id: "f", kind: "feeding" };
    await open();
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Feeding method")[0].props.onChange("breast"));
    await save(helper);
    expect(helper.state.outbox).toHaveLength(0);
    expect(scope.toast).toHaveBeenLastCalledWith("Only a parent can change a bottle to another feed.");
  });
  it("tells a caregiver the same about a bottle opened from a link and fetched, not yet on the device", async () => {
    const helper = setup([], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
    helper.api.record.mockResolvedValue(feed({ method: "bottle", amount: 90, unit: "ml" }, { space_id: "fam" }));
    helper.state.bootstrap = { ...helper.state.bootstrap, spaces: [{ id: "fam", kind: "family", role: "caregiver", generation: 1 }] };
    scope.params = { id: "f", kind: "feeding" };
    await open();
    expect(helper.api.record).toHaveBeenCalledWith("f");
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Feeding method")[0].props.onChange("breast"));
    await save(helper);
    expect(helper.state.outbox).toHaveLength(0);
    expect(scope.toast).toHaveBeenLastCalledWith("Only a parent can change a bottle to another feed.");
  });
});
describe("#996: a photo taken off a milestone edit that kept no list", () => {
  const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
  const first = entry({ id: "m", kind: "milestone", title: "First bath", body: "", child_id: "baby", data: {} });
  const photo = { id: "f", uri: "file:///f.jpg", name: "f.jpg", mime_type: "image/jpeg", uploaded_id: "up" };
  /** An earlier edit added the photo; its sync failed after the upload, so it waits to go again. She opens Edit and takes it off. */
  async function takeOff(error = "Couldn’t save this change.") {
    const account = setup([first], {}, [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-10-01" } as never]);
    account.state = { ...account.state, outbox: [{ id: "m1", generation: 1, type: "save", record: first, files: [photo], error }] };
    account.records = pendingRecords(account.state);
    scope.params = { id: "m", kind: "milestone" };
    await open();
    await act(async () => button("Remove attachment").props.onPress());
    await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
    return account;
  }
  const untouched = (account: any) => {
    expect(account.state.outbox).toEqual([expect.objectContaining({ id: "m1", files: [photo], error: "Couldn’t save this change." })]);
    expect(account.state.fileReleases ?? []).toEqual([]);
  };
  async function saveNow(account: any) {
    const footer = renderer!.root.findAll((node) => String(node.type) === "Screen")[0].props.footer;
    await act(async () => footer.props.onPress());
    await act(async () => { await account.drain(); });
  }
  it("comes out of the earlier save still to deliver it once she saves, and its upload is let go", async () => {
    const account = await takeOff();
    // Nothing leaves the earlier save until Save.
    untouched(account);
    await saveNow(account);
    const [earlier, later] = account.state.outbox;
    expect([earlier.files, later.files]).toEqual([[], []]);
    expect(earlier.error).toBeUndefined();
    expect(later.record.data.attachment_ids).toBeUndefined();
    expect(account.state.fileReleases).toEqual(["up"]);
  });
  it("stays in the earlier save if she discards the edit", async () => {
    const account = await takeOff();
    await act(async () => button("Discard changes").props.onPress());
    await act(async () => scope.alerts.at(-1)!.buttons.find((one) => one.text === "Discard changes")!.onPress!());
    await act(async () => { await account.drain(); });
    untouched(account);
  });
  it("stays in the earlier save if she goes back without saving", async () => {
    const account = await takeOff();
    await act(async () => renderer!.unmount());
    renderer = undefined;
    await act(async () => { await account.drain(); });
    untouched(account);
  });
  it("leaves a save Sync stopped for her review stopped", async () => {
    const account = await takeOff(privateBabyMessage);
    await saveNow(account);
    expect(account.state.outbox[0]).toMatchObject({ files: [], error: privateBabyMessage });
  });
});
it("#996: a caregiver's text-only edit of a milestone with photos from her other phone sends no photo list", async () => {
  const caregiving = { personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "caregiver", generation: 1 }] };
  // The parents' P, her A from this phone, and her B from her other phone, which this phone doesn't know is hers yet.
  const first = entry({ id: "m", kind: "milestone", title: "First bath", body: "", child_id: "baby", space_id: "fam", data: { attachment_ids: ["P", "A", "B"] } } as Partial<BabyRecord>);
  const account = setup([first], {}, [{ id: "baby", name: "Mia", revision: 1, space_id: "fam", birth_date: "2026-10-01" } as never]);
  account.state = { ...account.state, fileUploads: { local: "A" }, bootstrap: { ...account.state.bootstrap, ...caregiving } };
  account.records = sanitizeFamilyAccess(account.state).records;
  expect(account.records[0].data.attachment_ids).toBeUndefined();
  scope.params = { id: "m", kind: "milestone" };
  await open();
  await act(async () => renderer!.root.findAll((node) => String(node.type) === "Field" && node.props.label === "What was it?")[0].props.onChange("First real bath"));
  const footer = renderer!.root.findAll((node) => String(node.type) === "Screen")[0].props.footer;
  await act(async () => footer.props.onPress());
  await act(async () => { await account.drain(); });
  const saved = account.state.outbox.at(-1).record;
  expect(saved.title).toBe("First real bath");
  expect(saved.data).not.toHaveProperty("attachment_ids");
});
describe("#977 round 1: a concern's draft follows its baby", () => {
  const twins = [{ id: "a", name: "Ana", revision: 1 }, { id: "b", name: "Bea", revision: 1 }];
  async function choose(id: string) {
    const details = renderer!.root.findAll((node) => (String(node.type) === "Pressable" || String(node.type) === "PressTarget") && /Details$/.test(node.props.accessibilityLabel ?? ""))[0];
    await act(async () => details.props.onPress());
    const who = renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Who is this for?")[0];
    await act(async () => who.props.onChange(id));
  }
  it("moves to the chosen baby's slot, so what she wrote is kept with that baby", async () => {
    const account = setup([], {}, twins);
    scope.params = legacy({ kind: "journal", concern: "1", child: "a" });
    await open();
    await type("What you noticed", "Bea has a rash");
    await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
    await choose("b");
    await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
    expect(account.state.drafts["new:concern:a"]).toBeUndefined();
    expect(account.state.drafts["new:concern:b"]).toMatchObject({ title: "Bea has a rash", child_id: "b", data: { concern: true } });
    // And it saves from there, for that baby, leaving nothing behind.
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    expect(account.state.outbox.at(-1).record).toMatchObject({ title: "Bea has a rash", child_id: "b" });
    expect(Object.keys(account.state.drafts).filter((key) => key.startsWith("new:concern"))).toEqual([]);
  });
  it("never overwrites the other baby's unfinished concern", async () => {
    const theirs: EditorDraft = { id: "held", kind: "journal", title: "Bea's cough", body: "", child_id: "b", occurred_at: "2026-11-04T09:52:00.000Z", data: { concern: true }, files: [] };
    const account = setup([], { "new:concern:b": theirs }, twins);
    scope.params = legacy({ kind: "journal", concern: "1", child: "a" });
    await open();
    await type("What you noticed", "Ana looks yellow");
    await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
    await choose("b");
    await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
    expect(account.state.drafts["new:concern:b"]).toMatchObject({ id: "held", title: "Bea's cough" });
    expect(account.state.drafts["new:concern:a"]).toMatchObject({ title: "Ana looks yellow", child_id: "a" });
    // Said in the sheet she chose from, not behind it.
    const sheet = renderer!.root.findAll((node) => String(node.type) === "Modal")[0];
    expect(sheet.findAll((node) => String(node.type) === "Notice").map((node) => [node.props.children].flat().join(""))
      .some((text) => text.includes("Bea already has an unfinished health concern"))).toBe(true);
  });
  it("is placed afresh for the new baby: begun for a baby who's only hers, it goes Shared in the family", async () => {
    const account = setup([], {}, [{ id: "a", name: "Ana", revision: 1, space_id: "me" } as never, { id: "b", name: "Bea", revision: 1, space_id: "fam" } as never]);
    account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
      { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
    scope.params = legacy({ kind: "journal", concern: "1", child: "a" });
    await open();
    expect(shown()).toBe("Just me");
    await type("What you noticed", "Bea looks yellow");
    await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
    await choose("b");
    await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
    expect(account.state.drafts["new:concern:b"]).toMatchObject({ child_id: "b", space_id: "fam", shared: true });
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    expect(account.state.outbox.at(-1)).toMatchObject({ space_id: "fam", record: { child_id: "b", title: "Bea looks yellow" } });
  });
  it("keeps a draft from before the family Just me, as the page showed it, when she picks another family baby", async () => {
    const before: EditorDraft = { id: "pre", kind: "journal", title: "Before the family", body: "", child_id: "a", occurred_at: "2026-11-04T09:52:00.000Z",
      data: { concern: true }, files: [], space_id: "me", generation: 1 };
    const account = setup([], { "new:concern:a": before }, [{ id: "a", name: "Ana", revision: 1, space_id: "fam" } as never, { id: "b", name: "Bea", revision: 1, space_id: "fam" } as never]);
    account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
      { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
    scope.params = legacy({ kind: "journal", concern: "1", child: "a" });
    await open();
    expect(shown()).toBe("Just me");
    await choose("b");
    await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
    expect(account.state.drafts["new:concern:b"]).toMatchObject({ id: "pre", child_id: "b", space_id: "me", shared: false });
    expect(shown()).toBe("Just me");
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    const saved = account.state.outbox.at(-1);
    expect(saved.space_id ?? "me").toBe("me");
    expect(saved.record).toMatchObject({ child_id: "b", title: "Before the family" });
  });
  it("stores no blank draft while moving one she hasn't written in", async () => {
    const account = setup([], {}, twins);
    scope.params = legacy({ kind: "journal", concern: "1", child: "a" });
    await open();
    await choose("b");
    await act(async () => { await account.drain(); });
    expect(Object.keys(account.state.drafts).filter((key) => key.startsWith("new:concern"))).toEqual([]);
  });
  it("keeps Just me when she chose it herself", async () => {
    const account = setup([], {}, [{ id: "a", name: "Ana", revision: 1, space_id: "fam" } as never, { id: "b", name: "Bea", revision: 1, space_id: "fam" } as never]);
    account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
      { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
    scope.params = legacy({ kind: "journal", concern: "1", child: "a" });
    await open();
    await type("What you noticed", "Just between us");
    await share("just_me");
    const details = renderer!.root.findAll((node) => (String(node.type) === "Pressable" || String(node.type) === "PressTarget") && /Details$/.test(node.props.accessibilityLabel ?? ""))[0];
    await act(async () => details.props.onPress());
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Who is this for?")[0].props.onChange("b"));
    await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
    expect(account.state.drafts["new:concern:b"]).toMatchObject({ child_id: "b", space_id: "me", shared: false });
  });
});
it("#977 round 2: a new diaper moved to a baby whose family she helps in lets go of its picked photos, and says so", async () => {
  const photo = { id: "f", uri: "file:///f.jpg", name: "f.jpg", mime_type: "image/jpeg" };
  const draft: EditorDraft = { id: "nd", kind: "diaper", title: "", body: "", child_id: "a", occurred_at: "2026-11-04T09:52:00.000Z", data: { type: "dirty" }, files: [photo] };
  const account = setup([], { "new:diaper": draft }, [{ id: "a", name: "Ana", revision: 1, space_id: "me" } as never, { id: "b", name: "Bea", revision: 1, space_id: "fam" } as never]);
  account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "caregiver", generation: 1 }] };
  scope.params = { kind: "diaper" };
  await open();
  const who = renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Who is this for?")[0];
  await act(async () => who.props.onChange("b"));
  await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
  expect(account.state.drafts["new:diaper"]).toMatchObject({ child_id: "b", files: [] });
  expect(renderer!.root.findAll((node) => String(node.type) === "Notice").map((node) => [node.props.children].flat().join(""))
    .some((text) => text.includes("Photos aren’t added to Bea’s diapers"))).toBe(true);
  expect(renderer!.root.findAll((node) => String(node.type) === "Section" && node.props.title === "Photos")).toHaveLength(0);
});

it("#977 round 1: offers a caregiver no diaper photo controls, in a family's diaper they can still edit", async () => {
  const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
  const photos = () => renderer!.root.findAll((node) => String(node.type) === "Section" && node.props.title === "Photos");
  const caregiving = (account: any) => { account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "caregiver", generation: 1 }] }; };
  const kid = { id: "baby", name: "Mia", revision: 1, space_id: "fam" } as never;
  caregiving(setup([], {}, [kid]));
  scope.params = { kind: "diaper" };
  await open();
  expect(button("Add a label or note")).toBeDefined();
  expect(button("Add a photo, label or note")).toBeUndefined();
  await act(async () => button("Add a label or note").props.onPress());
  expect(photos()).toHaveLength(0);
  await act(async () => renderer!.unmount());
  const diaper = entry({ id: "d", kind: "diaper", title: "Diaper", body: "", child_id: "baby", space_id: "fam", data: { type: "dirty" } } as Partial<BabyRecord>);
  caregiving(setup([diaper], {}, [kid]));
  scope.params = { id: "d", kind: "diaper" };
  await open();
  expect(photos()).toHaveLength(0);
  expect(renderer!.root.findAll((node) => String(node.type) === "Button" && ["Photos", "Camera", "Take photo", "Choose photos", "Files"].includes(node.props.title))).toHaveLength(0);
  // Her copy holds no photo list, so her edit sends none: if she's a parent by the time it syncs, the parents' photo stays (#996).
  const footer = renderer!.root.findAll((node) => String(node.type) === "Screen")[0].props.footer;
  await act(async () => footer.props.onPress());
  await act(async () => { await scope.account.drain(); });
  expect(scope.account.state.outbox.at(-1).record.data).not.toHaveProperty("attachment_ids");
});
it("#977 round 2: a photo added, saved, taken off and saved again offline stays off when Edit opens again", async () => {
  const diaper = entry({ id: "d", kind: "diaper", title: "Diaper", body: "", child_id: "baby", data: { type: "dirty" } });
  const photo = { id: "f", uri: "file:///f.jpg", name: "f.jpg", mime_type: "image/jpeg" };
  const account = setup([diaper], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
  account.state = { ...account.state, outbox: [
    { id: "m1", generation: 1, type: "save", record: { ...diaper, data: { type: "dirty", attachment_ids: [] } }, files: [photo] },
    { id: "m2", generation: 1, type: "save", record: { ...diaper, data: { type: "dirty", attachment_ids: [] } }, files: [] },
  ] };
  // What the app shows, as it opens Edit from: the queued saves over the stored row.
  account.records = pendingRecords(account.state);
  scope.params = { id: "d", kind: "diaper" };
  await open();
  expect(renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === "Remove attachment")).toHaveLength(0);
  const footer = renderer!.root.findAll((node) => String(node.type) === "Screen")[0].props.footer;
  await act(async () => footer.props.onPress());
  await act(async () => { await account.drain(); });
  const saved = account.state.outbox.at(-1);
  expect(saved.files).toEqual([]);
  expect(saved.record.data.attachment_ids).toEqual([]);
  // The first save still holds the photo it was given, to deliver in order.
  expect(account.state.outbox.find((m: { id: string }) => m.id === "m1").files).toEqual([photo]);
});

describe("#988: good moments and firsts", () => {
  const family = (account: any, role = "parent") => { account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role, generation: 1 }] }; };
  const kid = { id: "baby", name: "Mia", revision: 1, space_id: "fam" } as never;
  const choices = (label: string) => renderer!.root.findAll((node) => String(node.type) === "Choice" && node.props.label === label);
  const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
  const name = (text: string) => act(async () => renderer!.root.findAll((node) => String(node.type) === "Field" && node.props.label === "What was it?")[0].props.onChange(text));
  async function stored() {
    await act(async () => { vi.advanceTimersByTime(500); await scope.account.drain(); });
    return scope.account.state.drafts["new:milestone"];
  }
  it("a moment opened for its photos raises no keyboard behind the photo picker", async () => {
    setup([], {}, [kid]);
    family(scope.account);
    scope.params = legacy({ kind: "journal", moment: "1", photo: "1", child: "baby" });
    await open();
    expect(input("What happened").props.autoFocus).toBe(false);
  });
  it("opens a moment asking what happened, shared with both parents, with caregivers a plain choice on the page", async () => {
    const account = setup([], {}, [kid]);
    family(account);
    scope.params = legacy({ kind: "journal", moment: "1", child: "baby" });
    await open();
    expect(input("What happened").props.placeholder).toBe("What happened?");
    expect(input("What happened").props.autoFocus).toBe(true);
    expect(shown()).toBe("Shared");
    // On the page itself, before any sheet opens, and off to start with.
    expect(choices("Also show to caregivers")).toHaveLength(1);
    expect(choices("Also show to caregivers")[0].props.selected).toBe(false);
    await type("What happened", "Laughed at the dog");
    await act(async () => choices("Also show to caregivers")[0].props.onPress());
    expect(choices("Also show to caregivers")[0].props.selected).toBe(true);
    await act(async () => choices("Also show to caregivers")[0].props.onPress());
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    const saved = account.state.outbox.at(-1);
    // Taken back out loud, so an edit can't leave an earlier yes in place.
    expect(saved.record).toMatchObject({ kind: "journal", title: "Laughed at the dog", child_id: "baby", data: { moment: true, caregivers: false } });
    expect(saved.space_id).toBe("fam");
  });
  it("keeps a moment in its own draft, apart from a half-written journal entry and a concern", async () => {
    const account = setup([], { "new:journal": { id: "half", kind: "journal", title: "", body: "Half a diary entry", child_id: null, occurred_at: "2026-11-04T09:52:00.000Z", data: {}, files: [] } }, [kid]);
    scope.params = legacy({ kind: "journal", moment: "1", child: "baby" });
    await open();
    await type("What happened", "First swim");
    await act(async () => { vi.advanceTimersByTime(500); await account.drain(); });
    expect(account.state.drafts["new:journal"].body).toBe("Half a diary entry");
    expect(account.state.drafts["new:moment"]).toMatchObject({ title: "First swim", data: { moment: true } });
    expect(account.state.drafts["new:moment"].data.concern).toBeUndefined();
  });
  it("keeps photos of the baby from the birth on the birth day, in a draft of their own, shared and caregivers off (Dec 9)", async () => {
    const account = setup([], { "new:moment": { id: "half", kind: "journal", title: "", body: "Yesterday's smile", child_id: "baby", occurred_at: "2026-12-09T09:52:00.000Z", data: { moment: true }, files: [] } },
      [{ ...(kid as object), birth_date: "2026-12-08", details: { birth_time: "23:40" } } as never]);
    family(account);
    scope.params = legacy({ kind: "journal", moment: "1", born: "1", child: "baby" });
    await open();
    // Not the everyday moment she left half-written: that one waits where it was.
    expect(input("What happened").props.value).toBe("");
    expect(shown()).toBe("Shared");
    expect(choices("Also show to caregivers")[0].props.selected).toBe(false);
    await type("What happened", "Hello, Mia");
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    const saved = account.state.outbox.at(-1);
    // 11:40 PM on Dec 8 in Guam, from the birth time she gave.
    expect(saved.record).toMatchObject({ kind: "journal", child_id: "baby", occurred_at: "2026-12-08T13:40:00.000Z", data: { moment: true } });
    expect(saved.record.data.caregivers).toBeFalsy();
    expect(saved.space_id).toBe("fam");
    expect(account.state.drafts["new:moment"].body).toBe("Yesterday's smile");
  });
  it("asks nobody about caregivers without a family, and never calls a moment a clinician's instruction", async () => {
    setup([], {}, [{ id: "baby", name: "Mia", revision: 1 }]);
    scope.params = legacy({ kind: "journal", moment: "1", child: "baby" });
    await open();
    expect(choices("Also show to caregivers")).toHaveLength(0);
    await act(async () => control("Details").props.onPress());
    expect(choices("My clinician told me this")).toHaveLength(0);
  });
  it("adds a first with a name, a day and photos, and asks about caregivers beside the photos", async () => {
    const account = setup([], {}, [kid]);
    family(account);
    scope.params = legacy({ kind: "milestone", child: "baby" });
    await open();
    const screen = renderer!.root.findAll((node) => String(node.type) === "Screen")[0];
    expect(screen.props.title).toBe("Add a first");
    const photos = renderer!.root.findAll((node) => String(node.type) === "Section" && node.props.title === "Photos");
    expect(photos).toHaveLength(1);
    expect(photos[0].findAll((node) => node.props.title === "Files")).toHaveLength(0);
    expect(photos[0].findAll((node) => String(node.type) === "Choice" && node.props.label === "Also show to caregivers")).toHaveLength(1);
    const day = renderer!.root.findAll((node) => String(node.type) === "DateField")[0];
    expect(day.props.dateOnly).toBe(true);
    await act(async () => screen.props.footer.props.onPress());
    expect(account.state.outbox).toHaveLength(0);
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Field" && node.props.label === "What was it?")[0].props.onChange("First bath"));
    await act(async () => day.props.onChange("2026-11-02"));
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Screen")[0].props.footer.props.onPress());
    await act(async () => { await account.drain(); });
    const saved = account.state.outbox.at(-1);
    expect(saved.record).toMatchObject({ kind: "milestone", title: "First bath", child_id: "baby" });
    expect(saved.record.data.milestone_id).toBeUndefined();
    // Noon on the family's clock, so it stays on that day.
    expect(saved.record.occurred_at).toBe("2026-11-02T02:00:00.000Z");
    expect(saved.space_id).toBe("fam");
  });
  it("offers a caregiver no milestone photos and no caregiver choice", async () => {
    const milestone = entry({ id: "m", kind: "milestone", title: "First tooth", body: "", child_id: "baby", space_id: "fam", data: {} } as Partial<BabyRecord>);
    family(setup([milestone], {}, [kid]), "caregiver");
    scope.params = { id: "m", kind: "milestone" };
    await open();
    expect(renderer!.root.findAll((node) => String(node.type) === "Section" && node.props.title === "Photos")).toHaveLength(0);
    expect(choices("Also show to caregivers")).toHaveLength(0);
    expect(button("Photos")).toBeUndefined();
  });
  it("round 2: Just me takes the caregiver choice off, since only the family's entries have caregivers", async () => {
    const account = setup([], {}, [kid]);
    family(account);
    scope.params = legacy({ kind: "journal", moment: "1", child: "baby" });
    await open();
    await type("What happened", "First swim");
    await act(async () => choices("Also show to caregivers")[0].props.onPress());
    await share("just_me");
    expect(choices("Also show to caregivers")).toHaveLength(0);
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    const saved = account.state.outbox.at(-1);
    expect(saved.space_id).toBe("me");
    expect(saved.record.data.caregivers).toBe(false);
  });
  it("round 2: a first moved to a baby who's only hers starts unshown again", async () => {
    const account = setup([], {}, [kid, { id: "solo", name: "Ana", revision: 1, space_id: "me" } as never]);
    family(account);
    scope.params = legacy({ kind: "milestone", child: "baby" });
    await open();
    await name("First bath");
    await act(async () => choices("Also show to caregivers")[0].props.onPress());
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Who is this for?")[0].props.onChange("solo"));
    expect(choices("Also show to caregivers")).toHaveLength(0);
    expect((await stored()).data.caregivers).toBe(false);
  });
  it("round 2: a first starts at noon today, refuses a day ahead, and says so without moving the fields (UI-07)", async () => {
    const account = setup([], {}, [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-01-01" } as never]);
    scope.params = legacy({ kind: "milestone", child: "baby" });
    await open();
    const day = renderer!.root.findAll((node) => String(node.type) === "DateField")[0];
    await name("First tooth");
    expect((await stored()).occurred_at).toMatch(/T02:00:00\.000Z$/);
    await act(async () => day.props.onChange("2099-01-01"));
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Screen")[0].props.footer.props.onPress());
    expect(account.state.outbox).toHaveLength(0);
    expect(scope.toast).toHaveBeenCalledWith("Choose a day from the birth to today.");
    expect(renderer!.root.findAll((node) => String(node.type) === "Notice")).toHaveLength(0);
  });
  it("says the same problem again on a second Save, not just the first time (#1009)", async () => {
    setup([], {}, [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-01-01" } as never]);
    scope.params = legacy({ kind: "milestone", child: "baby" });
    await open();
    await name("First tooth");
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "DateField")[0].props.onChange("2099-01-01"));
    const saveTap = () => act(async () => renderer!.root.findAll((node) => String(node.type) === "Screen")[0].props.footer.props.onPress());
    await saveTap();
    await saveTap();
    expect(scope.toast.mock.calls.filter(([words]) => words === "Choose a day from the birth to today.")).toHaveLength(2);
  });
  it("round 2: refuses a photo too big to save before it waits on this phone, and lets the copy go", async () => {
    setup([], {}, [kid]);
    scope.params = legacy({ kind: "milestone", child: "baby" });
    scope.pickPhotos.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///big.jpg", fileName: "big.jpg", mimeType: "image/jpeg", fileSize: 9 * 1024 * 1024 }] });
    files.preserveFile.mockResolvedValue({ id: "big", uri: "file:///kept/big.jpg", name: "big.jpg", mime_type: "image/jpeg", size: 9 * 1024 * 1024 });
    await open();
    await act(async () => button("Photos").props.onPress());
    expect(files.removeLocal).toHaveBeenCalledWith(scope.account.owner, "file:///kept/big.jpg");
    expect(renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === "Remove attachment")).toHaveLength(0);
    expect(scope.toast).toHaveBeenCalledWith(expect.stringContaining("over 8 MB"));
  });
  it("round 3: a moment begun for a baby who's only hers goes Shared when moved to the family's baby", async () => {
    const account = setup([], {}, [{ id: "solo", name: "Ana", revision: 1, space_id: "me" } as never, kid]);
    family(account);
    scope.params = legacy({ kind: "journal", moment: "1", child: "solo" });
    await open();
    const status = shown;
    expect(status()).toMatch(/Just me$/);
    const details = renderer!.root.findAll((node) => String(node.type) === "Pressable" && String(node.props.accessibilityLabel).endsWith("Details"))[0];
    await act(async () => details.props.onPress());
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Who is this for?")[0].props.onChange("baby"));
    expect(status()).toMatch(/Shared$/);
  });
});


describe("#989: a journal photo from Add", () => {
  const family = (account: any) => { account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] }; };
  const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); vi.advanceTimersByTime(500); await scope.account.drain(); });
  const kept = { id: "p1", uri: "file:///kept/p1.jpg", name: "p1.jpg", mime_type: "image/jpeg", size: 1024 };
  it("opens her photos for one photo straight away, with no keyboard behind them, and Save keeps it Shared with family", async () => {
    const account = setup();
    family(account);
    scope.params = legacy({ kind: "journal", photo: "1" });
    scope.pickPhotos.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///p1.jpg", fileName: "p1.jpg", mimeType: "image/jpeg", fileSize: 1024 }] });
    files.preserveFile.mockResolvedValue(kept);
    await open();
    await settle();
    // One tap on a photo hands it back: no multiple selection, and photos only.
    expect(scope.pickPhotos).toHaveBeenCalledTimes(1);
    expect(scope.pickPhotos.mock.calls[0][0]).toMatchObject({ mediaTypes: ["images"], allowsMultipleSelection: false, selectionLimit: 1 });
    expect(input("Your entry").props.autoFocus).toBe(false);
    expect(shown()).toBe("Shared");
    expect(account.state.drafts["new:photo"].files).toEqual([kept]);
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    expect(account.state.outbox.at(-1)).toMatchObject({ space_id: "fam", files: [kept], record: { kind: "journal" } });
  });
  it("opens her photos only once the page has arrived, since iOS drops a picker over a page still sliding in", async () => {
    setup();
    scope.holdArrival = true;
    scope.params = legacy({ kind: "journal", photo: "1" });
    scope.pickPhotos.mockResolvedValue({ canceled: true, assets: [] });
    await open();
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(scope.pickPhotos).not.toHaveBeenCalled();
    await act(async () => { scope.arrive!(); for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(scope.pickPhotos).toHaveBeenCalledTimes(1);
  });
  it("still opens them if the page never says it arrived", async () => {
    setup();
    scope.holdArrival = true;
    scope.params = legacy({ kind: "journal", photo: "1" });
    scope.pickPhotos.mockResolvedValue({ canceled: true, assets: [] });
    await open();
    await settle();
    expect(scope.pickPhotos).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1200); for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(scope.pickPhotos).toHaveBeenCalledTimes(1);
  });
  it("leaves a blank page to write on if she closes her photos", async () => {
    setup();
    scope.params = legacy({ kind: "journal", photo: "1" });
    scope.pickPhotos.mockResolvedValue({ canceled: true, assets: [] });
    await open();
    await settle();
    expect(scope.pickPhotos).toHaveBeenCalledTimes(1);
    expect(scope.account.state.drafts["new:photo"]).toBeUndefined();
    expect(control("Save journal entry")).toBeDefined();
  });
  it("opens a photo draft she left as it was, without asking for another", async () => {
    setup([], { "new:photo": { id: "left", kind: "journal", title: "", body: "", child_id: null, occurred_at: "2026-11-04T09:52:00.000Z", data: {}, files: [kept] } });
    scope.params = legacy({ kind: "journal", photo: "1" });
    await open();
    await settle();
    expect(scope.pickPhotos).not.toHaveBeenCalled();
  });
  it("refuses a journal photo too big to save before it waits on this phone, and lets the copy go", async () => {
    setup();
    scope.params = legacy({ kind: "journal", photo: "1" });
    scope.pickPhotos.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///big.jpg", fileName: "big.jpg", mimeType: "image/jpeg", fileSize: 9 * 1024 * 1024 }] });
    files.preserveFile.mockResolvedValue({ ...kept, id: "big", uri: "file:///kept/big.jpg", size: 9 * 1024 * 1024 });
    await open();
    await settle();
    expect(files.removeLocal).toHaveBeenCalledWith(scope.account.owner, "file:///kept/big.jpg");
    expect(scope.account.state.drafts["new:photo"]).toBeUndefined();
    expect(renderer!.root.findAll((node) => String(node.type) === "Notice").map((node) => [node.props.children].flat().join("")).join(" ")).toMatch(/over 8 MB/);
  });
});

describe("Photos you can find: a moment of new photos, and Today", () => {
  const family = (account: any) => { account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] }; account.latest = () => account.state; };
  const kid = { id: "baby", name: "Mia", revision: 1, space_id: "fam" } as never;
  const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); vi.advanceTimersByTime(500); await scope.account.drain(); });
  const photo = (id: string) => ({ id, uri: `file:///kept/${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg", size: 1024 });
  it("from Today's tile: several photos at once, as many as Today has room for, kept as one shared moment and put on Today", async () => {
    const account = setup([], {}, [kid]);
    family(account);
    account.state.bootstrap.profile.today_photos = Array.from({ length: 9 }, (_, n) => ({ id: `p${n}`, child: "baby" }));
    scope.params = legacy({ kind: "journal", moment: "1", photo: "many", today: "1", child: "baby" });
    scope.pickPhotos.mockResolvedValue({ canceled: false, assets: [1, 2].map((n) => ({ uri: `file:///p${n}.jpg`, fileName: `p${n}.jpg`, mimeType: "image/jpeg", fileSize: 1024 })) });
    files.preserveFile.mockResolvedValueOnce(photo("a")).mockResolvedValueOnce(photo("b"));
    await open();
    await settle();
    expect(scope.pickPhotos.mock.calls[0][0]).toMatchObject({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 3 });
    // Its own draft, so a half-written moment from Add never stops the picker opening.
    expect(account.state.drafts["new:moment:photos"].files).toHaveLength(2);
    expect(shown()).toBe("Shared");
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    const saved = account.state.outbox.at(-1);
    expect(saved).toMatchObject({ space_id: "fam", record: { child_id: "baby", data: { moment: true } } });
    // Caregivers off, as every new moment starts (#994).
    expect(saved.record.data.caregivers).toBeFalsy();
    expect(saved.files).toHaveLength(2);
    expect(account.state.todayPending).toEqual([{ record: saved.record.id, child: "baby" }]);
    expect(scope.toast).toHaveBeenCalledWith("Saved · on Today", undefined);
    // Back where she started, where the strip now shows them.
    expect(scope.back).toHaveBeenCalled();
    expect(scope.dismiss).not.toHaveBeenCalled();
  });
  it("from Today's tile on a Today of 40, from an API that keeps more: the picker still offers its usual 8, and they go on Today (Dec 14)", async () => {
    const account = setup([], {}, [kid]);
    family(account);
    const ids = Array.from({ length: 40 }, (_, n) => `p${n}`);
    account.state.bootstrap = { ...account.state.bootstrap, shared_today: true,
      children: [{ ...(kid as object), generation: 1, today_photos: ids.slice(0, 12), today_more: ids.slice(12), today_revision: 1 }] };
    scope.params = legacy({ kind: "journal", moment: "1", photo: "many", today: "1", child: "baby" });
    scope.pickPhotos.mockResolvedValue({ canceled: false, assets: [1, 2].map((n) => ({ uri: `file:///p${n}.jpg`, fileName: `p${n}.jpg`, mimeType: "image/jpeg", fileSize: 1024 })) });
    files.preserveFile.mockResolvedValueOnce(photo("a")).mockResolvedValueOnce(photo("b"));
    await open();
    await settle();
    expect(scope.pickPhotos.mock.calls[0][0]).toMatchObject({ allowsMultipleSelection: true, selectionLimit: 8 });
    await type("What happened", "Beach day");
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    const saved = account.state.outbox.at(-1);
    expect(account.state.todayPending).toEqual([{ record: saved.record.id, child: "baby" }]);
    expect(scope.toast).toHaveBeenCalledWith("Saved · on Today", undefined);
  });
  it("from Add, a moment with photos offers Show on Today on its toast, which says if Today filled up since", async () => {
    const account = setup([], {}, [kid]);
    family(account);
    scope.params = legacy({ kind: "journal", moment: "1", child: "baby" });
    await open();
    await type("What happened", "First smile");
    scope.pickPhotos.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///p.jpg", fileName: "p.jpg", mimeType: "image/jpeg", fileSize: 1024 }] });
    files.preserveFile.mockResolvedValue(photo("c"));
    await act(async () => { await (renderer!.root.findAll((n) => typeof n.props.onAttach === "function")[0].props.onAttach("photo")); });
    await settle();
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    const [, action] = scope.toast.mock.calls.at(-1)!;
    expect(action.label).toBe("Show on Today");
    // Filled from another screen while the toast showed.
    account.state.bootstrap.profile.today_photos = Array.from({ length: 12 }, (_, n) => ({ id: `p${n}`, child: "baby" }));
    await act(async () => { await action.onPress(); });
    expect(scope.toast).toHaveBeenLastCalledWith("Today is full. Take one off in Photos for Today first.");
    expect(account.state.todayPending).toBeUndefined();
    // Room again: one tap and it's on its way to Today.
    account.state.bootstrap.profile.today_photos = [];
    await act(async () => { await action.onPress(); });
    expect(account.state.todayPending).toEqual([{ record: account.state.outbox.at(-1).record.id, child: "baby" }]);
    expect(scope.dismiss).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: account.state.outbox.at(-1).record.id } });
  });
  it("from Today's tile with Today shared, a moment kept Just me is saved, and she's told it can't go on Today (review, Dec 11)", async () => {
    const account = setup([], {}, [kid]);
    family(account);
    account.state.bootstrap = { ...account.state.bootstrap, shared_today: true, profile: { ...account.state.bootstrap.profile, new_entries_shared: false } };
    scope.params = legacy({ kind: "journal", moment: "1", photo: "many", today: "1", child: "baby" });
    scope.pickPhotos.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///p1.jpg", fileName: "p1.jpg", mimeType: "image/jpeg", fileSize: 1024 }] });
    files.preserveFile.mockResolvedValueOnce(photo("a"));
    await open();
    await settle();
    expect(shown()).toBe("Just me");
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    expect(account.state.outbox.at(-1)).toMatchObject({ space_id: "me" });
    expect(account.state.todayPending).toBeUndefined();
    expect(scope.toast.mock.calls.at(-1)![0]).toBe("Saved. Just me photos can’t go on Today. Share the moment with the family first.");
  });
  it("with Today already full, the save toast doesn't offer Show on Today", async () => {
    const account = setup([], {}, [kid]);
    family(account);
    account.state.bootstrap.profile.today_photos = Array.from({ length: 12 }, (_, n) => ({ id: `p${n}`, child: "baby" }));
    scope.params = legacy({ kind: "journal", moment: "1", child: "baby" });
    await open();
    await type("What happened", "First smile");
    scope.pickPhotos.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///p.jpg", fileName: "p.jpg", mimeType: "image/jpeg", fileSize: 1024 }] });
    files.preserveFile.mockResolvedValue(photo("d"));
    await act(async () => { await (renderer!.root.findAll((n) => typeof n.props.onAttach === "function")[0].props.onAttach("photo")); });
    await settle();
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await account.drain(); });
    expect(scope.toast.mock.calls.at(-1)![1]?.label).not.toBe("Show on Today");
  });
});

describe("#989 round 2: what the page shows is what Save sends", () => {
  const spaces = [{ id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }];
  const place = (account: any, shared?: boolean, listed = spaces) => {
    // Kept the way the app keeps a draft: placed from what the phone holds when it's written.
    const store = account.saveDraft.getMockImplementation();
    if (!account.stamping) account.saveDraft.mockImplementation((key: string, draft: EditorDraft | null) =>
      store(key, draft && stampedDraft(account.state, account.state.drafts[key], draft)));
    account.stamping = true;
    account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, personal_space_id: "me", spaces: listed,
      profile: { ...account.state.bootstrap.profile, ...(shared === undefined ? {} : { new_entries_shared: shared }) } } };
  };
  const autosave = () => act(async () => { vi.advanceTimersByTime(500); await scope.account.drain(); });
  const saveNow = async () => {
    await act(async () => control("Save journal entry").props.onPress());
    await act(async () => { await scope.account.drain(); });
    return scope.account.state.outbox.at(-1);
  };
  it.each([[true, false, "Shared", "fam"], [false, true, "Just me", "me"]])(
    "keeps the choice it opened with (cached shared=%s) when a newer bootstrap says shared=%s, and saves that", async (cached, fresh, word, space) => {
      const account = setup();
      place(account, cached);
      await open();
      expect(shown()).toBe(word);
      await type("Your entry", "Morning walk");
      await autosave();
      expect(account.state.drafts["new:journal"].shared).toBe(cached);
      place(account, fresh);
      await act(async () => { renderer!.update(<Edit />); });
      expect(shown()).toBe(word);
      expect((await saveNow()).space_id).toBe(space);
    });
  it("keeps a draft kept before the family Just me once the family is listed, on the page and when saved", async () => {
    const account = setup();
    place(account, undefined, [spaces[0]]);
    await open();
    expect(sharingChips()).toBeUndefined();
    await type("Your entry", "Before the family");
    await autosave();
    expect(account.state.drafts["new:journal"].space_id).toBe("me");
    place(account);
    await act(async () => { renderer!.update(<Edit />); });
    expect(shown()).toBe("Just me");
    expect((await saveNow()).space_id ?? "me").toBe("me");
  });
  const babies = [{ id: "a", name: "Ana", revision: 1, space_id: "me" } as never, { id: "b", name: "Bea", revision: 1, space_id: "fam" } as never];
  const pickBaby = async (id: string) => {
    await act(async () => control("Details").props.onPress());
    await act(async () => renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Who is this for?")[0].props.onChange(id));
  };
  it("a baby switch after autosave shows the new baby's starting choice and saves it", async () => {
    const account = setup([], {}, babies);
    place(account);
    scope.params = { kind: "journal", child: "a" };
    await open();
    expect(shown()).toBe("Just me");
    await type("Your entry", "Bea rolled over");
    await autosave();
    await pickBaby("b");
    expect(shown()).toBe("Shared");
    expect(await saveNow()).toMatchObject({ space_id: "fam", record: { child_id: "b" } });
  });
  it.each([["moment", { moment: "1" }], ["concern", { concern: "1" }]])("#1001: a %s she made Just me stays Just me after switching babies and back", async (_, kind) => {
    const account = setup([], {}, babies);
    place(account);
    scope.params = legacy({ kind: "journal", child: "b", ...kind });
    await open();
    expect(shown()).toBe("Shared");
    await share("just_me");
    for (const id of ["a", "b"]) {
      await act(async () => renderer!.root.findAll((node) => String(node.type) === "Pressable" && String(node.props.accessibilityLabel).endsWith("Details"))[0].props.onPress());
      await act(async () => renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Who is this for?")[0].props.onChange(id));
      expect(shown()).toBe("Just me");
    }
    await act(async () => { await account.drain(); });
  });
  it("#1001: a moment she made Just me and left as a draft stays Just me after switching babies and back", async () => {
    const account = setup([], {}, babies);
    place(account);
    scope.params = legacy({ kind: "journal", child: "b", moment: "1" });
    await open();
    await share("just_me");
    await type("What happened", "Laughed at the dog");
    await autosave();
    await act(async () => renderer!.unmount());
    await open();
    expect(shown()).toBe("Just me");
    for (const id of ["a", "b"]) {
      await act(async () => renderer!.root.findAll((node) => String(node.type) === "Pressable" && String(node.props.accessibilityLabel).endsWith("Details"))[0].props.onPress());
      await act(async () => renderer!.root.findAll((node) => String(node.type) === "Chips" && node.props.label === "Who is this for?")[0].props.onChange(id));
      expect(shown()).toBe("Just me");
    }
    await act(async () => { await account.drain(); });
  });
  it("a baby switch never changes a choice she made herself", async () => {
    const account = setup([], {}, babies);
    place(account);
    scope.params = { kind: "journal", child: "b" };
    await open();
    expect(shown()).toBe("Shared");
    await share("just_me");
    await type("Your entry", "Just mine");
    await autosave();
    await pickBaby("a");
    expect(shown()).toBe("Just me");
    expect((await saveNow()).space_id).toBe("me");
  });
});

describe("D1: one Photo editor and one Note editor", () => {
  const mia = { id: "mia", name: "Mia", revision: 1, space_id: "fam", birth_date: "2026-12-01" } as never,
    bump = { id: "bump", name: "Bump", revision: 1, space_id: "fam", birth_date: null, due_date: "2027-03-01" } as never;
  /** A family, with drafts kept the way the app keeps them: placed from what the phone holds when each is written. */
  function family(babies: never[], role = "parent") {
    const account = setup([], {}, babies), store = account.saveDraft.getMockImplementation();
    account.saveDraft.mockImplementation((key: string, draft: EditorDraft | null) => store(key, draft && stampedDraft(account.state, account.state.drafts[key], draft)));
    account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
      { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role, generation: 3 }] };
    account.latest = () => account.state;
    return account;
  }
  const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); vi.advanceTimersByTime(500); await scope.account.drain(); });
  const picks = (...ids: string[]) => {
    scope.pickPhotos.mockResolvedValueOnce({ canceled: false, assets: ids.map((id) => ({ uri: `file:///${id}.jpg`, fileName: `${id}.jpg`, mimeType: "image/jpeg", fileSize: 1024 })) });
    for (const id of ids) files.preserveFile.mockResolvedValueOnce({ id, uri: `file:///kept/${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg", size: 1024 });
  };
  const toggle = (label: string) => act(async () => control(label).props.onPress());
  const isOn = (label: string) => control(label)?.props.accessibilityState.checked;
  const about = () => renderer!.root.findAll((node) => String(node.type) === "FilterChips" && node.props.label === "About")[0];
  const lines = () => renderer!.root.findAll((node) => node.props.testID === "entry-row").flatMap((row) => row.findAll((node) => String(node.type) === "Copy").map((node) => node.props.children));
  const fixed = (node: { props: { testID?: string } }) => node.props.testID === "entry-row" || node.props.testID === "photo-strip";
  const saveAs = async (label: string) => {
    await act(async () => control(label).props.onPress());
    await act(async () => { await scope.account.drain(); });
    return scope.account.state.outbox.at(-1);
  };
  const photoMode = (over: Record<string, string> = {}) => { scope.params = { kind: "journal", mode: "photo", child: "mia", ...over }; };

  describe("Add a milestone", () => {
    const juniper = { id: "juniper", name: "Juniper", revision: 1, space_id: "fam", birth_date: "2019-12-20" } as never;
    const screen = () => renderer!.root.findByType("Screen" as never);
    const field = (label: string) => renderer!.root.findAllByType("Field" as never).find((node) => node.props.label === label)!;
    const date = () => renderer!.root.findByType("DateField" as never);
    const photos = () => renderer!.root.findAllByType("Section" as never).find((node) => node.props.title === "Photos (optional)");
    const saveMilestone = async () => {
      await act(async () => screen().props.footer.props.onPress());
      await act(async () => { await scope.account.drain(); });
      return scope.account.state.outbox.at(-1);
    };
    beforeEach(() => {
      vi.setSystemTime(new Date("2026-12-19T23:00:00Z")); // December 20 on the family's clock.
      scope.params = { kind: "milestone", child: "juniper", milestoneForm: "1" };
      scope.pickPhotos.mockReset();
    });
    it("shows a text form dated today and saves just a title for the named child", async () => {
      const account = family([mia, juniper]);
      account.state.selectedChild = "mia";
      await open();
      expect(screen().props.title).toBe("Add a milestone");
      expect(renderer!.root.findAllByType("Copy" as never).map((node) => node.props.children)).toContain("For Juniper");
      expect(renderer!.root.findAllByType("Chips" as never)).toHaveLength(0);
      expect(date().props).toMatchObject({
        dateOnly: true, value: "2026-12-20", minimumDate: new Date(2019, 11, 20), maximumDate: new Date(2026, 11, 20),
      });
      expect(field("Note (optional)").props.value).toBe("");
      expect(photos()).toBeTruthy();
      await saveMilestone();
      expect(scope.toast).toHaveBeenCalledWith("Give this milestone a title.");
      expect(account.state.outbox).toHaveLength(0);
      await act(async () => field("Title").props.onChange("  Rode a bike  "));
      await act(async () => date().props.onChange("2026-12-21"));
      await saveMilestone();
      expect(account.state.outbox).toHaveLength(0);
      expect(scope.toast).toHaveBeenCalledWith("Choose a day from the birth to today.");
      await act(async () => date().props.onChange("2026-12-20"));
      expect(await saveMilestone()).toMatchObject({ space_id: "fam", files: [], record: {
        kind: "milestone", child_id: "juniper", title: "Rode a bike", body: "", occurred_at: "2026-12-20T02:00:00.000Z", data: {},
      } });
      expect(scope.pickPhotos).not.toHaveBeenCalled();
      expect(scope.back).toHaveBeenCalled();
    });
    it("resumes a past-dated note draft and adds a photo only when requested", async () => {
      const account = family([mia, juniper]);
      await open();
      await act(async () => field("Title").props.onChange("First school play"));
      await act(async () => date().props.onChange("2024-06-05"));
      await act(async () => field("Note (optional)").props.onChange("Remembered every line."));
      await act(async () => renderer!.unmount());
      await open();
      expect(date().props.value).toBe("2024-06-05");
      expect(field("Note (optional)").props.value).toBe("Remembered every line.");
      expect(scope.pickPhotos).not.toHaveBeenCalled();
      picks("play");
      await act(async () => photos()!.findAllByType("Button" as never).find((node) => node.props.title === "Choose photos")!.props.onPress());
      expect(scope.pickPhotos).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: ["images"] }));
      expect(await saveMilestone()).toMatchObject({ files: [{ id: "play" }], record: {
        kind: "milestone", child_id: "juniper", title: "First school play", body: "Remembered every line.", occurred_at: "2024-06-05T02:00:00.000Z",
      } });
      expect(account.state.drafts["new:milestone:juniper"]).toBeUndefined();
    });
    it("lets a caregiver add their own photo without managing who can see it", async () => {
      family([mia, juniper], "caregiver");
      await open();
      expect(renderer!.root.findAllByType("Choice" as never).some((node) => node.props.label === "Also show to caregivers")).toBe(false);
      expect(scope.pickPhotos).not.toHaveBeenCalled();
      await act(async () => field("Title").props.onChange("Learned to skate"));
      picks("skates");
      await act(async () => photos()!.findAllByType("Button" as never).find((node) => node.props.title === "Choose photos")!.props.onPress());
      const saved = await saveMilestone();
      expect(saved).toMatchObject({ space_id: "fam", files: [{ id: "skates" }], record: {
        kind: "milestone", child_id: "juniper", title: "Learned to skate",
      } });
      expect(saved.record.data.caregivers).toBeUndefined();
    });
    it("bounds a saved milestone's date from the birth to today when it's edited", async () => {
      const account = family([mia, juniper]);
      const at = "2024-06-05T02:00:00.000Z";
      const saved = { id: "m1", kind: "milestone", title: "First school play", body: "", child_id: "juniper", space_id: "fam",
        occurred_at: at, data: {}, revision: 1, created_at: at, updated_at: at };
      account.state.records = [saved as never];
      account.api.record?.mockResolvedValue?.(saved);
      scope.params = { id: "m1", kind: "milestone" };
      await open();
      expect(date().props).toMatchObject({ dateOnly: true, value: "2024-06-05", minimumDate: new Date(2019, 11, 20), maximumDate: new Date(2026, 11, 20) });
    });
    it("does not open a newborn sibling's form when the named profile is gone", async () => {
      const account = family([mia]);
      await open();
      expect(renderer!.root.findByType("Notice" as never).props.children).toContain("child profile or draft changed");
      expect(field("Title")).toBeUndefined();
      expect(account.state.outbox).toHaveLength(0);
      expect(scope.pickPhotos).not.toHaveBeenCalled();
    });
  });

  it("Photo: the same library photo picked twice, at once or again later, is added once and says so (#1030)", async () => {
    const account = family([mia]);
    photoMode();
    // a2 is a as picked again: the same bytes.
    files.fileDigest.mockImplementation(async (uri: string) => (uri.includes("/a") ? "sha-a" : `sha-${uri}`));
    picks("a", "a2", "b");
    files.preserveFile.mockReset();
    for (const id of ["a", "b"]) files.preserveFile.mockResolvedValueOnce({ id, uri: `file:///kept/${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg", size: 1024 });
    await open();
    await settle();
    expect(account.state.drafts["new:photo-mode"].files.map((file: { id: string; sha256?: string }) => [file.id, file.sha256])).toEqual([["a", "sha-a"], ["b", "sha-file:///b.jpg"]]);
    expect(scope.toast).toHaveBeenLastCalledWith("That photo is already here, so it wasn’t added again.");
    picks("a");
    files.preserveFile.mockReset();
    await act(async () => { await control("Add photos").props.onPress(); });
    expect(files.preserveFile).not.toHaveBeenCalled();
    expect(account.state.drafts["new:photo-mode"].files).toHaveLength(2);
  });
  it("Photo: each photo is made the size it's sent before it's hashed and kept, and the smaller copy is what's kept", async () => {
    const account = family([mia]);
    scope.params = { draft: "new:photo-mode", kind: "journal" };
    await open();
    await settle();
    picks("a", "b");
    files.sendablePhoto.mockClear().mockImplementation(async (photo: any) => ({ ...photo, uri: photo.uri.replace("file:///", "file:///small/"), fileName: "small.jpg", temporary: true }));
    files.fileDigest.mockClear().mockImplementation(async (uri: string) => `sha-${uri}`);
    try {
      await act(async () => { await control("Add photos").props.onPress(); });
      await settle();
    } finally { files.sendablePhoto.mockImplementation(async (photo: any) => photo); }
    expect(files.sendablePhoto.mock.calls.map(([photo]: any[]) => photo.uri)).toEqual(["file:///a.jpg", "file:///b.jpg"]);
    expect(files.fileDigest.mock.calls.map(([uri]) => uri)).toEqual(["file:///small/a.jpg", "file:///small/b.jpg"]);
    expect(files.preserveFile.mock.calls.slice(-2).map(([, file]: any[]) => [file.uri, file.name, file.temporary])).toEqual([
      ["file:///small/a.jpg", "small.jpg", true], ["file:///small/b.jpg", "small.jpg", true]]);
    expect(account.state.drafts["new:photo-mode"].files.map((file: { sha256?: string }) => file.sha256)).toEqual(["sha-file:///small/a.jpg", "sha-file:///small/b.jpg"]);
  });
  it("Photo: a smaller copy that isn't kept, as a photo already here or one that can't be kept, is let go", async () => {
    family([mia]);
    photoMode();
    // b is a as picked again: made smaller to the same bytes.
    files.fileDigest.mockImplementation(async (uri: string) => (uri.includes("/a") || uri.includes("/b") ? "sha-a" : `sha-${uri}`));
    picks("a", "b");
    files.preserveFile.mockReset().mockResolvedValueOnce({ id: "a", uri: "file:///kept/a.jpg", name: "a.jpg", mime_type: "image/jpeg", size: 1024 });
    files.sendablePhoto.mockImplementation(async (photo: any) => ({ ...photo, uri: photo.uri.replace("file:///", "file:///small/"), temporary: true }));
    files.dropTemporary.mockClear();
    try {
      await open();
      await settle();
      expect(files.preserveFile).toHaveBeenCalledTimes(1);
      expect(files.dropTemporary).toHaveBeenCalledWith(expect.objectContaining({ uri: "file:///small/b.jpg", temporary: true }));
      // One that can't be kept is let go too.
      picks("c");
      files.preserveFile.mockReset().mockRejectedValueOnce(Error("Disk full"));
      files.dropTemporary.mockClear();
      await act(async () => { await control("Add photos").props.onPress(); });
      await settle();
      expect(files.dropTemporary).toHaveBeenCalledWith(expect.objectContaining({ uri: "file:///small/c.jpg", temporary: true }));
    } finally { files.sendablePhoto.mockImplementation(async (photo: any) => photo); }
  });
  it("Photo: one the library already gave this entry isn't made smaller before it's passed over", async () => {
    forgetUploadDigests();
    const account = family([mia]);
    Object.assign(account.api, { attachment: vi.fn(() => new Promise(() => undefined)), attachmentUrl: (id: string) => `https://api/${id}`, fileHeaders: () => ({}) });
    account.state.drafts["new:photo-mode"] = { id: "kept", kind: "journal", title: "", body: "", child_id: "mia", occurred_at: "2026-12-09T09:30:00.000Z",
      data: { moment: true, attachment_ids: ["saved-a"] }, files: [], on_today: true };
    rememberUploadDigest(account, account.state, "saved-a", "sha-a", "LIB-A/L0/001");
    scope.params = { draft: "new:photo-mode", kind: "journal" };
    await open();
    await settle();
    scope.pickPhotos.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///again.jpg", assetId: "LIB-A/L0/001", fileName: "a.jpg", mimeType: "image/jpeg", fileSize: 1024 }] });
    files.sendablePhoto.mockClear();
    files.preserveFile.mockReset();
    await act(async () => { await control("Add photos").props.onPress(); });
    await settle();
    expect(files.sendablePhoto).not.toHaveBeenCalled();
    expect(files.preserveFile).not.toHaveBeenCalled();
    expect(scope.toast).toHaveBeenLastCalledWith("That photo is already here, so it wasn’t added again.");
    forgetUploadDigests();
  });
  it("Photo: a photo kept on the draft before hashes were stored is still matched, and a pick of only repeats changes nothing (#1030)", async () => {
    const account = family([mia]);
    // Kept by an earlier build: no hash on it.
    account.state.drafts["new:photo-mode"] = { id: "kept", kind: "journal", title: "", body: "", child_id: "mia", occurred_at: "2026-12-09T09:30:00.000Z",
      data: { moment: true }, files: [{ id: "a", uri: "file:///kept/a.jpg", name: "a.jpg", mime_type: "image/jpeg", size: 1 }], on_today: true };
    files.fileDigest.mockImplementation(async (uri: string) => (uri.endsWith("/a.jpg") ? "sha-a" : `sha-${uri}`));
    scope.params = { draft: "new:photo-mode", kind: "journal" };
    await open();
    await settle();
    const writes = account.saveDraft.mock.calls.length;
    picks("a");
    files.preserveFile.mockReset();
    await act(async () => { await control("Add photos").props.onPress(); });
    await settle();
    expect(files.preserveFile).not.toHaveBeenCalled();
    expect(account.state.drafts["new:photo-mode"].files).toHaveLength(1);
    expect(account.saveDraft.mock.calls.length).toBe(writes);
    expect(scope.toast).toHaveBeenLastCalledWith("That photo is already here, so it wasn’t added again.");
  });
  it("Photo: a photo this phone uploaded and saved on the entry is caught when picked again (#1054)", async () => {
    forgetUploadDigests();
    const account = family([mia]);
    // Its saved picture never loads here.
    Object.assign(account.api, { attachment: vi.fn(() => new Promise(() => undefined)), attachmentUrl: (id: string) => `https://api/${id}`, fileHeaders: () => ({}) });
    // Saved: only its id is on the entry. This phone noted its hash when it uploaded it.
    account.state.drafts["new:photo-mode"] = { id: "kept", kind: "journal", title: "", body: "", child_id: "mia", occurred_at: "2026-12-09T09:30:00.000Z",
      data: { moment: true, attachment_ids: ["saved-a"] }, files: [], on_today: true };
    rememberUploadDigest(account, account.state, "saved-a", "sha-a");
    files.fileDigest.mockImplementation(async (uri: string) => (uri.endsWith("/a.jpg") ? "sha-a" : `sha-${uri}`));
    scope.params = { draft: "new:photo-mode", kind: "journal" };
    await open();
    await settle();
    picks("a", "b");
    files.preserveFile.mockReset();
    files.preserveFile.mockResolvedValueOnce({ id: "b", uri: "file:///kept/b.jpg", name: "b.jpg", mime_type: "image/jpeg", size: 1024 });
    await act(async () => { await control("Add photos").props.onPress(); });
    await settle();
    expect(files.preserveFile).toHaveBeenCalledTimes(1);
    expect(account.state.drafts["new:photo-mode"].files.map((file: { id: string }) => file.id)).toEqual(["b"]);
    expect(scope.toast).toHaveBeenLastCalledWith("That photo is already here, so it wasn’t added again.");
    forgetUploadDigests();
  });
  it("Photo: a saved photo this phone uploaded is caught by the library's name for it when the picker hands back other bytes (F1)", async () => {
    forgetUploadDigests();
    const account = family([mia]);
    Object.assign(account.api, { attachment: vi.fn(() => new Promise(() => undefined)), attachmentUrl: (id: string) => `https://api/${id}`, fileHeaders: () => ({}) });
    account.state.drafts["new:photo-mode"] = { id: "kept", kind: "journal", title: "", body: "", child_id: "mia", occurred_at: "2026-12-09T09:30:00.000Z",
      data: { moment: true, attachment_ids: ["saved-a"] }, files: [], on_today: true };
    rememberUploadDigest(account, account.state, "saved-a", "sha-a", "LIB-A/L0/001");
    // Picked again, the same photo comes back as other bytes: only its library name still matches.
    files.fileDigest.mockImplementation(async (uri: string) => `sha-${uri}`);
    scope.params = { draft: "new:photo-mode", kind: "journal" };
    await open();
    await settle();
    scope.pickPhotos.mockResolvedValueOnce({ canceled: false, assets: [{ uri: "file:///again.jpg", assetId: "LIB-A/L0/001", fileName: "a.jpg", mimeType: "image/jpeg", fileSize: 1024 }] });
    files.preserveFile.mockReset();
    await act(async () => { await control("Add photos").props.onPress(); });
    await settle();
    expect(files.preserveFile).not.toHaveBeenCalled();
    expect(account.state.drafts["new:photo-mode"].files).toEqual([]);
    expect(scope.toast).toHaveBeenLastCalledWith("That photo is already here, so it wasn’t added again.");
    forgetUploadDigests();
  });
  it("Photo: one picked onto the draft is caught by its library name when picked again as other bytes, every time (F1)", async () => {
    forgetUploadDigests();
    const account = family([mia]);
    photoMode();
    let read = 0;
    files.fileDigest.mockImplementation(async () => `sha-${++read}`);
    const pick = () => scope.pickPhotos.mockResolvedValueOnce({ canceled: false, assets: [{ uri: `file:///pick-${read}.jpg`, assetId: "LIB-A/L0/001", fileName: "a.jpg", mimeType: "image/jpeg", fileSize: 1024 }] });
    pick();
    files.preserveFile.mockResolvedValueOnce({ id: "a", uri: "file:///kept/a.jpg", name: "a.jpg", mime_type: "image/jpeg", size: 1024 });
    await open();
    await settle();
    expect(account.state.drafts["new:photo-mode"].files.map((file: { id: string }) => file.id)).toEqual(["a"]);
    // A second and a third pick of the same photo: neither is added, and each says so.
    for (const _ of [2, 3]) {
      pick();
      scope.toast.mockClear();
      await act(async () => { await control("Add photos").props.onPress(); });
      await settle();
      expect(account.state.drafts["new:photo-mode"].files).toHaveLength(1);
      expect(scope.toast).toHaveBeenLastCalledWith("That photo is already here, so it wasn’t added again.");
    }
    forgetUploadDigests();
  });
  it("Photo: her library opens for the system photo limit and nothing else, and they sit in a fixed strip with Add photos", async () => {
    const account = family([mia]);
    photoMode();
    picks("a", "b", "c");
    await open();
    await settle();
    expect(scope.pickPhotos.mock.calls[0][0]).toMatchObject({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 0 });
    const strip = renderer!.root.findAll((node) => node.props.testID === "photo-strip" && String(node.type) === "ScrollView")[0];
    expect(strip.props.horizontal).toBe(true);
    expect(strip.props.style.height).toBe(stripHeight);
    expect(strip.findAll((node) => String(node.type) === "ExpoImage")).toHaveLength(3);
    expect(strip.findAll((node) => node.props.accessibilityLabel === "Add photos").length).toBeGreaterThan(0);
    expect(account.state.drafts["new:photo-mode"].files).toHaveLength(3);
    // One line to write, no page, and the rows in order, each off but Show on Today.
    expect(renderer!.root.findAll((node) => String(node.type) === "TextInput").map((node) => node.props.accessibilityLabel)).toEqual(["What happened"]);
    expect(input("What happened").props.autoFocus).toBe(false);
    expect(renderer!.root.findAll((node) => node.props.accessibilityRole === "switch").map((node) => [node.props.accessibilityLabel, node.props.accessibilityState.checked]))
      .toEqual([["First", false], ["Also show to caregivers", false], ["Show on Today", true]]);
    expect(about().props.value).toBe("mia");
    expect(shown()).toBe("Shared");
    expect(control("Save photo")).toBeDefined();
    // More from the dock: photos or the camera, never a file.
    await act(async () => control("Add photos. 3 added.").props.onPress());
    expect(scope.sheet.mock.calls[0][0].options).toEqual(["Cancel", "Photo library", "Take a photo"]);
    // The next pick also uses the system limit.
    picks("d");
    await act(async () => { await control("Add photos").props.onPress(); });
    expect(scope.pickPhotos.mock.calls[1][0]).toMatchObject({ mediaTypes: ["images"], selectionLimit: 0 });
  });
  it("Photo: closing her library leaves the editor with its Add photos tile, and no blank draft", async () => {
    family([mia]);
    photoMode();
    scope.pickPhotos.mockResolvedValueOnce({ canceled: true, assets: [] });
    await open();
    await settle();
    expect(control("Add photos")).toBeDefined();
    expect(scope.account.state.drafts["new:photo-mode"]).toBeUndefined();
  });
  it("Photo: Just me plus First saves a first to the baby's family space, every photo with it, and puts them on Today", async () => {
    const account = family([mia]);
    photoMode();
    picks("a", "b");
    await open();
    await settle();
    await share("just_me");
    await settle();
    expect(account.state.drafts["new:photo-mode"]).toMatchObject({ space_id: "me", shared: false });
    await toggle("First");
    await type("What happened", "First smile");
    await settle();
    // Flipping First kept the draft where it was, photos and all, so no upload was let go.
    expect(account.state.drafts["new:photo-mode"]).toMatchObject({ kind: "journal", first: true, files: [{ id: "a" }, { id: "b" }] });
    expect(lines()).toContain("Shared with family, like all of Mia’s firsts");
    const saved = await saveAs("Save photo");
    expect(saved).toMatchObject({ space_id: "fam", generation: 3, files: [{ id: "a" }, { id: "b" }], record: { kind: "milestone", title: "First smile", child_id: "mia" } });
    expect(saved.record.data).not.toHaveProperty("moment");
    expect(saved.record.data.milestone_id).toBeUndefined();
    expect("first" in saved.record || "on_today" in saved.record).toBe(false);
    expect(account.state.todayPending).toEqual([{ record: saved.record.id, child: "mia" }]);
    expect(scope.toast).toHaveBeenLastCalledWith("Saved · on Today", expect.objectContaining({ label: "Undo" }), expect.objectContaining({ label: "Open album" }));
    expect(scope.back).toHaveBeenCalled();
    expect(scope.dismiss).not.toHaveBeenCalled();
  });
  it("Photo: a first with no name asks what it was beside Save, and saves nothing", async () => {
    const account = family([mia]);
    photoMode();
    picks("a");
    await open();
    await settle();
    await toggle("First");
    await act(async () => control("Save photo").props.onPress());
    expect(account.state.outbox).toHaveLength(0);
    expect(renderer!.root.findAll((node) => String(node.type) === "Notice").map((node) => node.props.children)).toContain("What was the first?");
  });
  it("Photo: First is a line while expecting and on Me, and choosing Me takes it off without moving the rows under it (UI-07)", async () => {
    family([mia, bump]);
    photoMode({ child: "bump" });
    scope.pickPhotos.mockResolvedValueOnce({ canceled: true, assets: [] });
    await open();
    await settle();
    // A bump photo is the baby's too.
    expect(about().props.value).toBe("bump");
    expect(control("First")).toBeUndefined();
    expect(lines()).toContain("Firsts start once Bump is here");
    await act(async () => about().props.onChange("mia"));
    await toggle("First");
    expect(isOn("First")).toBe(true);
    // The sharing row's own room: First, then it.
    const sharingRow = (root: ReactTestInstance) => root.findAll((node) => node.props.testID === "entry-row" && String(node.type) === "View")[1];
    await expectNothingAboveMoves(renderer!, sharingRow, () => about().props.onChange(""), { fixed });
    expect(about().props.value).toBe("");
    expect(control("First")).toBeUndefined();
    expect(lines()).toContain("Only a baby’s photos go on Today");
    await expectNothingAboveMoves(renderer!, sharingRow, () => about().props.onChange("mia"), { fixed });
    expect(isOn("First")).toBe(false);
  });
  it("Photo: First on and off, and photos arriving, never move anything above what she taps (UI-07)", async () => {
    family([mia]);
    photoMode();
    scope.pickPhotos.mockResolvedValueOnce({ canceled: true, assets: [] });
    await open();
    await settle();
    const today = (root: ReactTestInstance) => root.findAll((node) => node.props.accessibilityLabel === "Show on Today" && node.props.accessibilityRole === "switch")[0];
    await expectNothingAboveMoves(renderer!, today, () => control("First").props.onPress(), { fixed });
    expect(shown()).toBeUndefined();
    await expectNothingAboveMoves(renderer!, today, () => control("First").props.onPress(), { fixed });
    expect(shown()).toBe("Shared");
    picks("a", "b");
    await expectNothingAboveMoves(renderer!, (root) => root.findAll((node) => String(node.type) === "TextInput")[0], async () => {
      await control("Add photos").props.onPress();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }, { fixed });
    expect(renderer!.root.findAll((node) => String(node.type) === "ExpoImage")).toHaveLength(2);
  });
  it("Photo: a caregiver's own photo is theirs alone, and their first goes to the family with their photos", async () => {
    for (const first of [false, true]) {
      const account = family([mia], "caregiver");
      photoMode();
      picks("own");
      await open();
      await settle();
      expect(sharingChips()).toBeUndefined();
      expect(control("Also show to caregivers")).toBeUndefined();
      if (first) { await toggle("First"); await type("What happened", "First laugh"); }
      expect(lines()).toContain(first ? "Shared with family, like all of Mia’s firsts" : "Only you can see this");
      const saved = await saveAs("Save photo");
      expect(saved).toMatchObject(first ? { space_id: "fam", record: { kind: "milestone", title: "First laugh" }, files: [{ id: "own" }] }
        : { space_id: "me", record: { kind: "journal", data: { moment: true } }, files: [{ id: "own" }] });
      await act(async () => renderer?.unmount());
      renderer = undefined;
    }
  });
  it("Photo: with Today shared, a caregiver's first goes to the family with no Today switch and nothing waiting for Today (review, Dec 11)", async () => {
    const account = family([mia], "caregiver");
    account.state.bootstrap = { ...account.state.bootstrap, shared_today: true };
    photoMode();
    picks("own");
    await open();
    await settle();
    await toggle("First");
    await type("What happened", "First laugh");
    expect(control("Show on Today")).toBeUndefined();
    const saved = await saveAs("Save photo");
    expect(saved).toMatchObject({ space_id: "fam", record: { kind: "milestone", child_id: "mia" } });
    expect(account.state.todayPending).toBeUndefined();
    expect(scope.toast.mock.calls.at(-1)![0]).toBe("Saved");
  });
  it("Photo: with Show on Today off it saves without Today; its toast's Undo takes it back, and Open album opens the album (Leon, Dec 10)", async () => {
    const account = family([mia]);
    photoMode();
    picks("a");
    await open();
    await settle();
    await toggle("Show on Today");
    expect(isOn("Show on Today")).toBe(false);
    const saved = await saveAs("Save photo");
    expect(saved.record).toMatchObject({ kind: "journal", data: { moment: true } });
    expect(account.state.todayPending).toBeUndefined();
    const [message, action] = scope.toast.mock.calls.at(-1)!;
    expect(message).toBe("Saved");
    const [, , albumAction] = scope.toast.mock.calls.at(-1)!;
    expect([action.label, albumAction.label]).toEqual(["Undo", "Open album"]);
    await act(async () => { await albumAction.onPress(); });
    expect(scope.push).toHaveBeenCalledWith({ pathname: "/photos", params: { child: "mia" } });
    // Opening the album keeps the save; Undo is what takes it back.
    expect(account.state.outbox.some((m: { record?: { id: string } }) => m.record?.id === saved.record.id)).toBe(true);
    await act(async () => { await action.onPress(); });
    expect(account.state.outbox.some((m: { type: string }) => m.type === "delete") || !account.state.outbox.some((m: { record?: { id: string } }) => m.record?.id === saved.record.id)).toBe(true);
  });
  it("Note: about Me while expecting, Worried makes it a concern without moving anything, and Save goes back with See in Journal", async () => {
    const account = family([bump]);
    scope.params = { kind: "journal", mode: "note" };
    await open();
    expect(about().props.value).toBe("");
    expect(about().props.options.map((option: { label: string }) => option.label)).toEqual(["Bump", "Me"]);
    expect(isOn("Worried about this")).toBe(false);
    expect(shown()).toBe("Shared");
    const writing = (root: ReactTestInstance) => root.findAll((node) => String(node.type) === "TextInput")[1];
    await expectNothingAboveMoves(renderer!, writing, () => control("Worried about this").props.onPress(), { fixed });
    expect(input("What you noticed").props.placeholder).toBe("What did you notice?");
    await type("Your entry", "Headache since this morning");
    const saved = await saveAs("Save note");
    expect(saved).toMatchObject({ space_id: "fam", record: { kind: "journal", child_id: null, data: { concern: true } } });
    expect(scope.toast).toHaveBeenLastCalledWith("Saved", expect.objectContaining({ label: "See in Journal" }));
    expect(scope.back).toHaveBeenCalled();
    expect(account.state.drafts["new:note"]).toBeUndefined();
  });
  describe("Neon round: drafts reopened from Journal, and which baby a first is for", () => {
    const ana = { id: "ana", name: "Ana", revision: 1, space_id: "me", birth_date: "2026-11-20" } as never;
    const kept = (over: Partial<EditorDraft>): EditorDraft => ({ id: "kept", kind: "journal", title: "", body: "", child_id: "mia", occurred_at: "2026-12-09T09:30:00.000Z",
      data: { moment: true }, files: [{ id: "a", uri: "file:///kept/a.jpg", name: "a.jpg", mime_type: "image/jpeg", size: 1 }], on_today: true, ...over });
    const strip = () => renderer!.root.findAll((node) => node.props.testID === "photo-strip" && String(node.type) === "ScrollView")[0];
    it.each(["new:photo-mode", "new:photo-mode:born"])("reopens %s from Journal as a Photo, its hidden First on the page, and never opens her library again", async (slot) => {
      const account = family([mia]);
      account.state.drafts[slot] = kept({ first: true, shared: false, space_id: "me", generation: 1 });
      scope.params = { draft: slot, kind: "journal" };
      await open();
      await settle();
      expect(scope.pickPhotos).not.toHaveBeenCalled();
      expect(strip()).toBeDefined();
      expect(isOn("First")).toBe(true);
      expect(lines()).toContain("Shared with family, like all of Mia’s firsts");
      expect(isOn("Show on Today")).toBe(true);
      // An unnamed first asks for its name, and the switch is right there to fix it either way.
      await act(async () => control("Save photo").props.onPress());
      expect(account.state.outbox).toHaveLength(0);
      await type("What happened", "First bath");
      const saved = await saveAs("Save photo");
      expect(saved).toMatchObject({ space_id: "fam", record: { kind: "milestone", title: "First bath", child_id: "mia" } });
    });
    it("reopens a Note from Journal as a Note, Worried and all", async () => {
      const account = family([mia]);
      account.state.drafts["new:note"] = kept({ data: { concern: true }, files: [], body: "Fever since lunch", on_today: undefined });
      scope.params = { draft: "new:note", kind: "journal" };
      await open();
      expect(isOn("Worried about this")).toBe(true);
      expect(about().props.value).toBe("mia");
      expect((await saveAs("Save note")).record).toMatchObject({ kind: "journal", data: { concern: true } });
      expect(scope.back).toHaveBeenCalled();
    });
    it("keeps a first for a baby who's only hers with that baby, in her own space, even from a draft kept Shared", async () => {
      const account = family([mia, ana]);
      account.state.drafts["new:photo-mode"] = kept({ child_id: "ana", first: true, title: "First step", shared: true });
      scope.params = { draft: "new:photo-mode", kind: "journal", mode: "photo" };
      await open();
      await settle();
      expect(about().props.value).toBe("ana");
      expect(lines()).toContain("Just me, like all of Ana’s firsts");
      const saved = await saveAs("Save photo");
      expect(saved).toMatchObject({ space_id: "me", record: { kind: "milestone", child_id: "ana", title: "First step" } });
    });
    it("places a Shared draft afresh when it's opened for a baby who's only hers: Just me, First off, and saved for that baby", async () => {
      const account = family([mia, ana]);
      account.state.drafts["new:photo-mode"] = kept({ first: true, title: "First step", shared: true, space_id: "fam", generation: 3, data: { moment: true, caregivers: true } });
      scope.params = { draft: "new:photo-mode", kind: "journal", mode: "photo", child: "ana" };
      await open();
      await settle();
      expect(about().props.value).toBe("ana");
      expect(isOn("First")).toBe(false);
      expect(shown()).toBe("Just me");
      await toggle("First");
      expect(lines()).toContain("Just me, like all of Ana’s firsts");
      const saved = await saveAs("Save photo");
      expect(saved).toMatchObject({ space_id: "me", record: { kind: "milestone", child_id: "ana" } });
      expect(saved.record.data.caregivers).toBeFalsy();
    });
    it("keeps a draft from before the family Just me when it's opened for a family baby", async () => {
      const account = family([mia, ana]);
      // Kept before there was a family: in her own space, with no choice of its own (#999).
      account.state.drafts["new:photo-mode"] = kept({ child_id: "ana", title: "Before the family", space_id: "me", generation: 1 });
      scope.params = { draft: "new:photo-mode", kind: "journal", mode: "photo", child: "mia" };
      await open();
      await settle();
      expect(about().props.value).toBe("mia");
      expect(shown()).toBe("Just me");
      const saved = await saveAs("Save photo");
      expect(saved).toMatchObject({ space_id: "me", record: { kind: "journal", child_id: "mia" } });
    });
    it("lets a draft kept as a first for one baby be saved for a baby on the way, as the moment it now is", async () => {
      const account = family([mia, bump]);
      account.state.drafts["new:photo-mode"] = kept({ first: true, title: "Kicks", shared: true });
      scope.params = { draft: "new:photo-mode", kind: "journal", mode: "photo", child: "bump" };
      await open();
      await settle();
      expect(control("First")).toBeUndefined();
      expect(lines()).toContain("Firsts start once Bump is here");
      const saved = await saveAs("Save photo");
      expect(saved).toMatchObject({ space_id: "fam", record: { kind: "journal", child_id: "bump", data: { moment: true } } });
    });
    it("takes First off when About moves to another baby", async () => {
      family([mia, { ...(ana as object), space_id: "fam" } as never]);
      photoMode();
      scope.pickPhotos.mockResolvedValueOnce({ canceled: true, assets: [] });
      await open();
      await settle();
      await toggle("First");
      await act(async () => about().props.onChange("ana"));
      expect(isOn("First")).toBe(false);
    });
    it("holds ten photos at most for a first: the dock says so and opens nothing, from the library or the camera", async () => {
      const account = family([mia]);
      // Milestones' Add a first: a first is one entry, so it keeps one entry's ten.
      scope.params = { kind: "milestone", child: "mia" };
      picks(..."abcdefghij".split(""));
      await open();
      await settle();
      expect(account.state.drafts["new:photo-mode"].files).toHaveLength(10);
      expect(control("Add photos")).toBeUndefined();
      const dock = control("10 photos, as many as one entry holds");
      expect(dock.props.disabled).toBe(true);
      await act(async () => { await renderer!.root.findAll((node) => typeof node.props.onAttach === "function")[0].props.onAttach("camera"); });
      await act(async () => { await renderer!.root.findAll((node) => typeof node.props.onAttach === "function")[0].props.onAttach("photo"); });
      expect(scope.pickPhotos).toHaveBeenCalledTimes(1);
      expect(renderer!.root.findAll((node) => String(node.type) === "Notice")).toHaveLength(0);
      expect(account.state.drafts["new:photo-mode"].files).toHaveLength(10);
    });
  });
  describe("CodeRabbit round", () => {
    it("keeps the last of a first's ten slots usable, counts saved photos toward them, and keeps no more than fit", async () => {
      const account = family([mia]);
      // Their thumbnails load on their own time.
      account.api.attachment = vi.fn(() => new Promise(() => {}));
      // Eight already saved on the draft, one new one waiting to upload: room for one more.
      account.state.drafts["new:photo-mode"] = { id: "kept", kind: "journal", title: "", body: "", child_id: "mia", occurred_at: "2026-12-09T09:30:00.000Z", on_today: true, first: true,
        data: { moment: true, attachment_ids: "12345678".split("").map((n) => `saved-${n}`) }, files: [{ id: "w", uri: "file:///kept/w.jpg", name: "w.jpg", mime_type: "image/jpeg", size: 1 }] };
      scope.params = { draft: "new:photo-mode", kind: "journal" };
      await open();
      await settle();
      expect(control("Add photos. 9 added.")?.props.disabled).toBeFalsy();
      picks("x", "y");
      await act(async () => { await control("Add photos").props.onPress(); for (let i = 0; i < 5; i++) await Promise.resolve(); });
      expect(scope.pickPhotos.mock.calls[0][0]).toMatchObject({ selectionLimit: 1 });
      expect(files.preserveFile).toHaveBeenCalledTimes(1);
      await settle();
      expect(account.state.drafts["new:photo-mode"].files.map((file: { id: string }) => file.id)).toEqual(["w", "x"]);
      expect(control("10 photos, as many as one entry holds").props.disabled).toBe(true);
    });
    it("confirms the save and leaves even if Today can't be written separately: Show on Today goes in the same write as the entry", async () => {
      const account = family([mia]);
      photoMode();
      picks("a");
      await open();
      await settle();
      const write = account.commit.getMockImplementation();
      let writes = 0;
      account.commit.mockImplementation((update: (state: DeviceState) => DeviceState) => (++writes > 1 ? Promise.reject(Error("disk full")) : write(update)));
      const saved = await saveAs("Save photo");
      expect(writes).toBe(1);
      expect(saved.record).toMatchObject({ kind: "journal", data: { moment: true } });
      expect(account.state.todayPending).toEqual([{ record: saved.record.id, child: "mia" }]);
      expect(scope.toast).toHaveBeenLastCalledWith("Saved · on Today", expect.objectContaining({ label: "Undo" }), expect.objectContaining({ label: "Open album" }));
      expect(scope.back).toHaveBeenCalled();
    });
    it("says Today is full and still saves when it is", async () => {
      const account = family([mia]);
      account.state.bootstrap.profile.today_photos = Array.from({ length: 12 }, (_, n) => ({ id: `p${n}`, child: "mia" }));
      photoMode();
      picks("a");
      await open();
      await settle();
      await saveAs("Save photo");
      expect(account.state.todayPending).toBeUndefined();
      expect(scope.toast).toHaveBeenLastCalledWith("Today is full. Take one off in Photos for Today first.", expect.objectContaining({ label: "Undo" }), expect.objectContaining({ label: "Open album" }));
      expect(scope.back).toHaveBeenCalled();
    });
    it("gives every row one room at any text size, so a long line in a switch's place moves nothing under it (UI-07)", async () => {
      family([{ ...(mia as object), name: "Maria Josefina de los Santos" } as never]);
      scope.fontScale = 3;
      photoMode();
      scope.pickPhotos.mockResolvedValueOnce({ canceled: true, assets: [] });
      await open();
      await settle();
      const rows = () => renderer!.root.findAll((node) => node.props.testID === "entry-row" && String(node.type) === "View");
      expect(new Set(rows().map((row) => row.props.style.height))).toEqual(new Set([76]));
      const today = (root: ReactTestInstance) => root.findAll((node) => node.props.accessibilityLabel === "Show on Today" && node.props.accessibilityRole === "switch")[0];
      await expectNothingAboveMoves(renderer!, today, () => control("First").props.onPress(), { fixed });
      const line = rows()[1].findAll((node) => String(node.type) === "Copy")[0];
      expect(line.props).toMatchObject({ children: "Shared with family, like all of Maria Josefina de los Santos’s firsts", lines: 2, limit: 1.4 });
      expect(rows().every((row) => row.props.style.height === 76)).toBe(true);
      expect(renderer!.root.findAll((node) => node.props.accessibilityRole === "switch").flatMap((node) => node.findAll((inner) => String(inner.type) === "Text"))
        .every((text) => text.props.numberOfLines === 2 && text.props.maxFontSizeMultiplier === 1.4)).toBe(true);
    });
  });
  it.each(["photo", "note"])("%s: starts where her setting says, Just me when she's chosen that (#989)", async (mode) => {
    const account = family([mia]);
    account.state.bootstrap.profile = { ...account.state.bootstrap.profile, new_entries_shared: false };
    scope.params = { kind: "journal", mode, child: "mia" };
    scope.pickPhotos.mockResolvedValueOnce({ canceled: true, assets: [] });
    await open();
    await settle();
    expect(shown()).toBe("Just me");
  });
  it("Note: about the baby once born, and a caregiver's note is theirs alone with Worried still offered", async () => {
    family([mia], "caregiver");
    scope.params = { kind: "journal", mode: "note" };
    await open();
    expect(about().props.value).toBe("mia");
    expect(sharingChips()).toBeUndefined();
    expect(lines()).toContain("Only you can see this");
    await toggle("Worried about this");
    await type("Your entry", "Rash on her arm");
    const saved = await saveAs("Save note");
    expect(saved).toMatchObject({ space_id: "me", record: { kind: "journal", child_id: "mia", data: { concern: true } } });
  });
  describe("D2: the retired doors' routes", () => {
    // A pick queued for a page that never asked (a Note) isn't this page's.
    beforeEach(() => { scope.pickPhotos.mockReset(); });
    const held = (data: EditorDraft["data"]): EditorDraft => ({ id: "kept", kind: "journal", title: "Beach day", body: "Beach day with Mia", child_id: "mia",
      occurred_at: "2026-12-09T09:30:00.000Z", data, files: [] });
    it("Today's strip and Photos & papers' Add photos open Photo, on Today, with the system picker limit", async () => {
      const account = family([mia]);
      scope.params = { kind: "journal", moment: "1", photo: "many", today: "1", child: "mia" };
      picks("a");
      await open();
      await settle();
      expect(scope.pickPhotos.mock.calls[0][0]).toMatchObject({ mediaTypes: ["images"], selectionLimit: 0 });
      expect(isOn("Show on Today")).toBe(true);
      expect(account.state.drafts["new:photo-mode"].files).toHaveLength(1);
      expect(account.state.drafts["new:moment:photos"]).toBeUndefined();
    });
    it("Milestones' Add a first opens Photo with First on, and Save sends a first and goes back", async () => {
      family([mia]);
      scope.params = { kind: "milestone", child: "mia" };
      picks("a");
      await open();
      await settle();
      expect(isOn("First")).toBe(true);
      await type("What happened", "First smile");
      const saved = await saveAs("Save photo");
      expect(saved).toMatchObject({ space_id: "fam", record: { kind: "milestone", title: "First smile", child_id: "mia" } });
      expect(scope.back).toHaveBeenCalled();
    });
    it("the Welcome card's old link is a Photo on the birth day, in its own draft", async () => {
      const account = family([mia]);
      scope.params = { kind: "journal", moment: "1", photo: "1", born: "1", child: "mia" };
      picks("a");
      await open();
      await settle();
      expect(account.state.drafts["new:photo-mode:born:mia"]).toMatchObject({ child_id: "mia", data: { moment: true }, born_on: "2026-12-01" });
      expect(account.state.drafts["new:photo-mode:born:mia"].occurred_at.slice(0, 10)).toBe("2026-12-01");
      expect(isOn("First")).toBe(false);
    });
    it("takes a photo from the birth to the other twin's own draft when About changes, and lets the first twin's go (#1017)", async () => {
      const ana = { id: "ana", name: "Ana", revision: 1, space_id: "fam", birth_date: "2026-12-01" } as never, account = family([mia, ana]);
      scope.params = { kind: "journal", mode: "photo", born: "1", child: "mia" };
      picks("a");
      await open();
      await settle();
      expect(account.state.drafts["new:photo-mode:born:mia"]).toMatchObject({ child_id: "mia", born_on: "2026-12-01" });
      await act(async () => about().props.onChange("ana"));
      await settle();
      expect(account.state.drafts["new:photo-mode:born:mia"]).toBeUndefined();
      expect(account.state.drafts["new:photo-mode:born:ana"]).toMatchObject({ child_id: "ana", files: [{ id: "a" }] });
      expect(account.state.drafts["new:photo-mode:born:ana"].born_on).toBeUndefined();
    });
    it("moves a photo from the birth to the other twin's draft in one write, before any autosave (#1054)", async () => {
      const ana = { id: "ana", name: "Ana", revision: 1, space_id: "fam", birth_date: "2026-12-01" } as never, account = family([mia, ana]);
      scope.params = { kind: "journal", mode: "photo", born: "1", child: "mia" };
      picks("a");
      await open();
      await settle();
      account.saveDraft.mockClear();
      await act(async () => about().props.onChange("ana"));
      // No timer has run: the move alone wrote it.
      await act(async () => { await account.drain(); });
      expect(account.saveDraft).not.toHaveBeenCalled();
      expect(account.state.drafts["new:photo-mode:born:mia"]).toBeUndefined();
      // Placed for Ana's family as it's written, as the autosave would place it (#1058).
      expect(account.state.drafts["new:photo-mode:born:ana"]).toMatchObject({ child_id: "ana", files: [{ id: "a" }], space_id: "fam", generation: 3 });
    });
    it.each([
      ["Ana has unfinished photos from the birth by the time it's written", (account: any) => { account.state.drafts["new:photo-mode:born:ana"] = { id: "theirs", kind: "journal", title: "Ana's first nap", body: "", child_id: "ana",
        occurred_at: "2026-12-01T02:00:00.000Z", data: { moment: true }, files: [{ id: "b", uri: "file:///kept/b.jpg", name: "b.jpg", mime_type: "image/jpeg", size: 1 }] }; }, "theirs"],
      ["her place in the family is gone by the time it's written", (account: any) => { account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, active: false } }; }, undefined],
    ])("leaves a photo from the birth where it was when %s (#1058)", async (_when, between, anas) => {
      const ana = { id: "ana", name: "Ana", revision: 1, space_id: "fam", birth_date: "2026-12-01" } as never, account = family([mia, ana]);
      scope.params = { kind: "journal", mode: "photo", born: "1", child: "mia" };
      picks("a");
      await open();
      await settle();
      const mine = account.state.drafts["new:photo-mode:born:mia"];
      // Between her tap and the write.
      await act(async () => { about().props.onChange("ana"); between(account); });
      await act(async () => { await account.drain(); });
      expect(account.state.drafts["new:photo-mode:born:mia"]).toEqual(mine);
      expect(account.state.drafts["new:photo-mode:born:ana"]?.id).toBe(anas);
      // The page goes back to Mia and says why, so the autosave that follows keeps Mia's photo as Mia's (#1058 review).
      await settle();
      expect(account.state.drafts["new:photo-mode:born:mia"]).toMatchObject({ id: mine.id, child_id: "mia", files: [{ id: "a" }] });
      expect(account.state.drafts["new:photo-mode:born:ana"]?.id).toBe(anas);
      expect(about().props.value).toBe("mia");
      expect(scope.toast).toHaveBeenLastCalledWith(anas ? "Ana already has unfinished photos from the birth. Save or discard these first, then open that one."
        : "You’re no longer in this family, so these photos can’t be for that baby.");
    });
    it("says in a toast, and moves nothing, when her place in the family has gone before she taps (#1058 review)", async () => {
      const ana = { id: "ana", name: "Ana", revision: 1, space_id: "fam", birth_date: "2026-12-01" } as never, account = family([mia, ana]);
      scope.params = { kind: "journal", mode: "photo", born: "1", child: "mia" };
      picks("a");
      await open();
      await settle();
      const mine = account.state.drafts["new:photo-mode:born:mia"];
      account.state = { ...account.state, bootstrap: { ...account.state.bootstrap, active: false } };
      await act(async () => about().props.onChange("ana"));
      await settle();
      expect(scope.toast).toHaveBeenLastCalledWith("You’re no longer in this family, so these photos can’t be for that baby.");
      expect(about().props.value).toBe("mia");
      expect(account.state.drafts["new:photo-mode:born:mia"]).toMatchObject({ id: mine.id, child_id: "mia" });
      expect(account.state.drafts["new:photo-mode:born:ana"]).toBeUndefined();
    });
    it("keeps First on when the move to the other twin is refused (#1058 review)", async () => {
      const ana = { id: "ana", name: "Ana", revision: 1, space_id: "fam", birth_date: "2026-12-01" } as never, account = family([mia, ana]);
      account.state.drafts["new:photo-mode:born:ana"] = { id: "theirs", kind: "journal", title: "Ana's first nap", body: "", child_id: "ana", occurred_at: "2026-12-01T02:00:00.000Z",
        data: { moment: true }, files: [{ id: "b", uri: "file:///kept/b.jpg", name: "b.jpg", mime_type: "image/jpeg", size: 1 }] };
      scope.params = { kind: "journal", mode: "photo", born: "1", child: "mia" };
      picks("a");
      await open();
      await settle();
      await toggle("First");
      await act(async () => about().props.onChange("ana"));
      await settle();
      expect(about().props.value).toBe("mia");
      expect(isOn("First")).toBe(true);
    });
    it("takes First off a photo from the birth moved to the other twin, in the same write (#1058)", async () => {
      const ana = { id: "ana", name: "Ana", revision: 1, space_id: "fam", birth_date: "2026-12-01" } as never, account = family([mia, ana]);
      scope.params = { kind: "journal", mode: "photo", born: "1", child: "mia" };
      picks("a");
      await open();
      await settle();
      await toggle("First");
      expect(isOn("First")).toBe(true);
      await act(async () => about().props.onChange("ana"));
      await act(async () => { await account.drain(); });
      expect(account.state.drafts["new:photo-mode:born:ana"].first).toBeFalsy();
      await settle();
      expect(isOn("First")).toBe(false);
    });
    it("takes a photo from the birth out of the baby's draft when About is Me, so the baby's link doesn't take it back (#1054)", async () => {
      const account = family([mia]);
      scope.params = { kind: "journal", mode: "photo", born: "1", child: "mia" };
      picks("a");
      await open();
      await settle();
      await act(async () => about().props.onChange(""));
      await settle();
      expect(account.state.drafts["new:photo-mode:born:mia"]).toBeUndefined();
      expect(account.state.drafts["new:photo-mode"]).toMatchObject({ child_id: null, files: [{ id: "a" }] });
      expect(account.state.drafts["new:photo-mode"].born_on).toBeUndefined();
      // Mia's link starts a new draft, and the photo she moved to Me stays hers.
      const moved = account.state.drafts["new:photo-mode"].id;
      await act(async () => renderer!.unmount());
      picks("b");
      await open();
      await settle();
      expect(account.state.drafts["new:photo-mode:born:mia"]).toMatchObject({ child_id: "mia" });
      expect(account.state.drafts["new:photo-mode:born:mia"].id).not.toBe(moved);
      expect(account.state.drafts["new:photo-mode"]).toMatchObject({ id: moved, child_id: null, files: [{ id: "a" }] });
    });
    it("never puts a photo from the birth over the other twin's unfinished one", async () => {
      const ana = { id: "ana", name: "Ana", revision: 1, space_id: "fam", birth_date: "2026-12-01" } as never, account = family([mia, ana]);
      account.state.drafts["new:photo-mode:born:ana"] = { id: "theirs", kind: "journal", title: "Ana's first nap", body: "", child_id: "ana", occurred_at: "2026-12-01T02:00:00.000Z",
        data: { moment: true }, files: [{ id: "b", uri: "file:///kept/b.jpg", name: "b.jpg", mime_type: "image/jpeg", size: 1 }] };
      scope.params = { kind: "journal", mode: "photo", born: "1", child: "mia" };
      picks("a");
      await open();
      await settle();
      await act(async () => about().props.onChange("ana"));
      await settle();
      expect(account.state.drafts["new:photo-mode:born:ana"]).toMatchObject({ id: "theirs", title: "Ana's first nap" });
      expect(account.state.drafts["new:photo-mode:born:mia"]).toMatchObject({ child_id: "mia" });
      expect(scope.toast).toHaveBeenLastCalledWith("Ana already has unfinished photos from the birth. Save or discard these first, then open that one.");
      expect(about().props.value).toBe("mia");
    });
    it("puts a photo from the birth on a birth date corrected while the page is open (#1017)", async () => {
      const account = family([mia]);
      scope.params = { kind: "journal", mode: "photo", born: "1", child: "mia" };
      picks("a");
      await open();
      await settle();
      // The other phone corrects the birth date while she's still writing.
      account.state.bootstrap = { ...account.state.bootstrap, children: [{ ...(mia as object), birth_date: "2026-11-30" }] };
      await type("What happened", "Hello, Mia");
      const saved = await saveAs("Save photo");
      expect(saved.record.occurred_at.slice(0, 10)).toBe("2026-11-30");
    });
    it("moves an unfinished photo from the birth to a corrected birth date, and never one she put on another day (#1017)", async () => {
      for (const [day, expected] of [["2026-12-01", "2026-11-30"], ["2026-12-03", "2026-12-03"]] as const) {
        const account = family([{ ...(mia as object), birth_date: "2026-11-30" } as never]);
        account.state.drafts["new:photo-mode:born:mia"] = { id: `kept-${day}`, kind: "journal", title: "", body: "", child_id: "mia", occurred_at: `${day}T02:00:00.000Z`, born_on: "2026-12-01",
          data: { moment: true }, files: [{ id: "a", uri: "file:///kept/a.jpg", name: "a.jpg", mime_type: "image/jpeg", size: 1 }], shared: true, space_id: "fam", generation: 3 };
        scope.params = { kind: "journal", mode: "photo", born: "1", child: "mia" };
        await open();
        await settle();
        await type("What happened", "Hello, Mia");
        const saved = await saveAs("Save photo");
        expect(saved.record.occurred_at.slice(0, 10)).toBe(expected);
        expect(saved.record).not.toHaveProperty("born_on");
        await act(async () => renderer!.unmount());
      }
    });
    it("an old Health concern link opens a Note about that baby with Worried on", async () => {
      family([mia]);
      scope.params = { kind: "journal", concern: "1", child: "mia" };
      await open();
      expect(about().props.value).toBe("mia");
      expect(isOn("Worried about this")).toBe(true);
      expect(scope.pickPhotos).not.toHaveBeenCalled();
    });
    it.each([
      ["a moment", { kind: "journal", moment: "1", child: "mia" }, "new:moment", { moment: true }],
      ["a journal photo", { kind: "journal", photo: "1" }, "new:photo", {}],
      ["a health concern", { kind: "journal", concern: "1", child: "mia" }, "new:concern:mia", { concern: true }],
    ])("%s she left in its old slot opens as it was, from its old route or Journal's list, and saves", async (_, route, slot, data) => {
      for (const params of [route, { draft: slot, kind: "journal" }]) {
        const account = family([mia]);
        account.state.drafts = { [slot]: held(data) };
        scope.pickPhotos.mockClear();
        scope.params = params as Record<string, string>;
        await open();
        await settle();
        // The editor it was written in: no About row, no picker opened over it.
        expect(about()).toBeUndefined();
        expect(scope.pickPhotos).not.toHaveBeenCalled();
        const saved = await saveAs("Save journal entry");
        expect(saved).toMatchObject({ type: "save", record: { id: "kept", kind: "journal", data } });
        // Drawn again once the old slot is empty, as the app is when its state changes.
        await act(async () => renderer!.update(<Edit />));
        await settle();
        // Saved and gone, and the page on its way out didn't turn into a new Photo or Note.
        expect(Object.keys(account.state.drafts)).toEqual([]);
        expect(about()).toBeUndefined();
        expect(scope.pickPhotos).not.toHaveBeenCalled();
        act(() => renderer!.unmount());
        renderer = undefined;
      }
    });
  });
  describe("Add's Photo: a big pick", () => {
    const many = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `p${String(from + i).padStart(2, "0")}`);
    /** Library photos, each with the library's own name for it, kept as they're asked for. */
    const library = (ids: string[]) => scope.pickPhotos.mockResolvedValueOnce({ canceled: false,
      assets: ids.map((id) => ({ uri: `file:///${id}.jpg`, assetId: `LIB/${id}`, fileName: `${id}.jpg`, mimeType: "image/jpeg", fileSize: 1024 })) });
    const keptAs = (id: string) => ({ id, uri: `file:///kept/${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg", size: 1024 });
    const idOf = (file: { uri: string }) => file.uri.replace("file:///", "").replace(".jpg", "");
    const draftIds = (account: any) => account.state.drafts["new:photo-mode"].files.map((file: { id: string }) => file.id);
    // Picks and kept files queued by an earlier test that never asked for them aren't this one's.
    beforeEach(() => { scope.pickPhotos.mockReset(); files.preserveFile.mockReset(); });
    afterEach(() => { files.preserveFile.mockReset(); files.freeBytes.mockReset(); forgetUploadDigests(); });

    it("keeps the rest when native export fails midway and releases the picker", async () => {
      const account = family([mia]);
      photoMode();
      const close = vi.fn();
      openSelection.mockResolvedValueOnce({
        assets: many(12).map(assetId => ({ assetId, type: "image" })), close,
        prepare: async (index: number) => index === 6 ? null : { uri: "file:///" + many(12)[index] + ".jpg", temporary: true },
      });
      files.preserveFile.mockImplementation(async (_owner: string, file: { uri: string }) => keptAs(idOf(file)));
      await open(); await settle();
      expect(draftIds(account)).toEqual(many(12).filter(id => id !== "p07"));
      expect(close).toHaveBeenCalledOnce();
    });
    it("reports only the room left on a legacy Today", async () => {
      const account = family([mia]);
      account.state.bootstrap.profile.today_photos = Array.from({ length: 11 }, (_, n) => ({ id: "prev" + n, child: "mia" }));
      scope.params = { kind: "journal", moment: "1", photo: "many", today: "1", child: "mia" };
      picks(...many(20));
      await open(); await settle();
      await saveAs("Save photo");
      expect(scope.toast.mock.calls.at(-1)![0]).toContain("Only 1 more photo fits");
      expect(account.state.outbox).toHaveLength(2);
    });
    it("queues every batch from Photos & papers on Today beyond 100 photos", async () => {
      const account = family([mia]);
      scope.params = { kind: "journal", moment: "1", photo: "many", today: "1", child: "mia" };
      picks(...many(103));
      await open(); await settle();
      expect(draftIds(account)).toEqual(many(103));
      expect(renderer!.root.findByType("FlatList" as React.ElementType).props.data).toHaveLength(103);
      await saveAs("Save photo");
      const saves = account.state.outbox.filter((m: { type: string }) => m.type === "save");
      expect(saves).toHaveLength(11);
      expect(account.state.todayPending).toEqual(saves.map((m: { record: BabyRecord }) => ({ record: m.record.id, child: "mia", batch: saves[0].record.id })));
    });
    it("allows a full Undo window after a slow vault write", async () => {
      const account = family([mia]);
      photoMode();
      picks(...many(11));
      await open(); await settle();
      const original = account.commit.getMockImplementation();
      account.commit.mockImplementationOnce(async (...args: unknown[]) => {
        await original(...args);
        vi.setSystemTime(Date.now() + 9000);
      });
      await saveAs("Save photo");
      const undo = scope.toast.mock.calls.at(-1)!.find((arg: { label?: string }) => arg?.label === "Undo");
      expect(undo.until - Date.now()).toBeGreaterThanOrEqual(7900);
      await act(async () => { await undo.onPress(); await scope.account.drain(); });
      expect(account.state.outbox).toEqual([]);
    });
    it("honors an Undo tap queued behind another vault write", async () => {
      const account = family([mia]);
      photoMode();
      picks(...many(11));
      await open(); await settle();
      await saveAs("Save photo");
      const undo = scope.toast.mock.calls.at(-1)!.find((arg: { label?: string }) => arg?.label === "Undo");
      vi.setSystemTime(undo.until - 250);
      const original = account.commit.getMockImplementation();
      account.commit.mockImplementationOnce(async (...args: unknown[]) => {
        vi.setSystemTime(undo.until + 1000);
        await original(...args);
      });
      await act(async () => { await undo.onPress(); await scope.account.drain(); });
      expect(account.state.outbox).toEqual([]);
    });
    it("does not open Photos after leaving during the storage check", async () => {
      const account = family([mia]);
      photoMode();
      let resume!: (bytes: number) => void;
      files.freeBytes.mockImplementationOnce(() => new Promise<number>(done => { resume = done; }));
      await open(); await settle();
      await act(async () => renderer!.unmount());
      renderer = undefined;
      await act(async () => { resume(2_000_000_000); await account.drain(); });
      expect(openSelection).not.toHaveBeenCalled();
    });
    it("closes Photos while the native selection is still open", async () => {
      family([mia]);
      photoMode();
      let resume!: () => void;
      const close = vi.fn(async () => { resume(); });
      openSelection.mockImplementationOnce(async (_, register) => {
        register(close);
        await new Promise<void>(done => { resume = done; });
        return null;
      });
      await open(); await settle();
      await act(async () => renderer!.unmount());
      renderer = undefined;
      expect(close).toHaveBeenCalledOnce();
    });
    it("releases the native picker before a stalled export finishes", async () => {
      const account = family([mia]);
      photoMode();
      const close = vi.fn(async () => undefined);
      let resume!: () => void;
      openSelection.mockResolvedValueOnce({
        assets: many(12).map(assetId => ({ assetId, type: "image" })), close,
        prepare: async (index: number) => {
          if (index === 5) await new Promise<void>(done => { resume = done; });
          return { uri: "file:///" + many(12)[index] + ".jpg", temporary: true };
        },
      });
      files.preserveFile.mockImplementation(async (_owner: string, file: { uri: string }) => keptAs(idOf(file)));
      await open(); await settle();
      expect(draftIds(account)).toEqual(many(5));
      await act(async () => renderer!.unmount());
      renderer = undefined;
      expect(close).toHaveBeenCalledOnce();
      await act(async () => { resume(); await account.drain(); });
      expect(close).toHaveBeenCalledOnce();
    });
    it("drops a late native file move after reopening the same draft", async () => {
      const account = family([mia]);
      photoMode();
      let release!: () => void;
      openSelection.mockResolvedValueOnce({
        assets: [{ assetId: "old", type: "image" }], close: vi.fn(),
        prepare: async () => ({ uri: "file:///old.jpg", temporary: true }),
      });
      files.preserveFile.mockImplementationOnce(async () => {
        await new Promise<void>(done => { release = done; });
        return keptAs("old");
      });
      await open(); await settle();
      await act(async () => renderer!.unmount());
      renderer = undefined;
      picks("new");
      await open(); await settle();
      await act(async () => { release(); await scope.account.drain(); });
      await settle();
      expect(draftIds(account)).toEqual(["new"]);
      expect(files.removeLocal).toHaveBeenCalledWith("parent", "file:///kept/old.jpg");
    });
    it("takes 32 at once, keeps them a few at a time, and saves them in order as entries of ten in one write", async () => {
      const account = family([mia]);
      photoMode();
      picks(...many(32));
      await open();
      await settle();
      expect(scope.pickPhotos.mock.calls[0][0]).toMatchObject({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 0 });
      expect(draftIds(account)).toEqual(many(32));
      // Kept on the draft five at a time, with the phone's space looked at before each five.
      const kept = account.saveDraft.mock.calls.filter(([key, draft]: [string, EditorDraft | null]) => key === "new:photo-mode" && draft).map(([, draft]: [string, EditorDraft]) => draft.files.length);
      expect(kept).toEqual(expect.arrayContaining([5, 10, 15, 20, 25, 30, 32]));
      expect(files.freeBytes).toHaveBeenCalledTimes(8);
      expect(lines().some((line) => String(line).startsWith("Getting photos ready"))).toBe(false);
      expect(control("Add photos. 32 added.")).toBeTruthy();
      expect(control("Add photos. 32 added.")!.props.disabled).toBeFalsy();
      await type("What happened", "Beach day");
      const writes = account.commit.mock.calls.length;
      await saveAs("Save photo");
      expect(account.commit.mock.calls.length).toBe(writes + 1);
      const saves = account.state.outbox.filter((m: { type: string }) => m.type === "save");
      expect(saves.map((m: { files: { id: string }[] }) => m.files.map((file) => file.id))).toEqual([many(10), many(10, 11), many(10, 21), many(2, 31)]);
      expect(new Set(saves.map((m: { id: string }) => m.id)).size).toBe(4);
      expect(new Set(saves.map((m: { record: { id: string } }) => m.record.id)).size).toBe(4);
      for (const m of saves) expect(m).toMatchObject({ space_id: "fam", record: { kind: "journal", title: "Beach day", child_id: "mia", data: { moment: true } } });
      // Newest first is the order she picked them, all on the day she chose.
      const at = saves.map((m: { record: { occurred_at: string } }) => m.record.occurred_at);
      expect([...at].sort().reverse()).toEqual(at);
      expect(new Set(at.map((one: string) => one.slice(0, 10))).size).toBe(1);
      expect(account.state.drafts["new:photo-mode"]).toBeUndefined();
      expect(scope.back).toHaveBeenCalled();
      expect(scope.toast.mock.calls.at(-1)![0]).toContain("Saved as 4 entries.");
      // Undo takes back every entry it was saved as.
      const undo = scope.toast.mock.calls.at(-1)!.find((arg: { label?: string }) => arg?.label === "Undo");
      await act(async () => { await undo.onPress(); await scope.account.drain(); });
      expect(undo.held).toBe(true);
      expect(account.commit.mock.calls.length).toBe(writes + 2);
      expect(account.state.outbox).toEqual([]);
      expect(account.state.todayPending ?? []).toEqual([]);
    });
    it("leaving while a big pick is made ready keeps what's on the draft, and picking again adds only what's missing", async () => {
      const account = family([mia]);
      photoMode();
      let release!: () => void, held = true;
      library(many(12));
      files.preserveFile.mockImplementation(async (_owner: string, file: { uri: string }) => {
        const id = idOf(file);
        if (id === "p08" && held) { held = false; await new Promise<void>((done) => { release = done; }); }
        return keptAs(id);
      });
      await open();
      await settle();
      expect(lines()).toContain("Getting photos ready · 5 of 12");
      expect(draftIds(account)).toEqual(many(5));
      await act(async () => renderer!.unmount());
      renderer = undefined;
      await act(async () => { release(); for (let i = 0; i < 10; i++) await Promise.resolve(); await scope.account.drain(); });
      // The page kept its five. The three made ready after it went aren't on any draft, so they aren't kept on the phone.
      expect(draftIds(account)).toEqual(many(5));
      expect(files.removeLocal.mock.calls.map((call: unknown[]) => call[1])).toEqual(many(3, 6).map((id) => `file:///kept/${id}.jpg`));
      expect(files.preserveFile).toHaveBeenCalledTimes(8);
      // She opens the draft from Journal and picks the same twelve: only the seven missing are added, after the five.
      scope.params = { draft: "new:photo-mode", kind: "journal" };
      library(many(12));
      await open();
      await settle();
      scope.toast.mockClear();
      await act(async () => { await control("Add photos").props.onPress(); });
      await settle();
      expect(draftIds(account)).toEqual(many(12));
      expect(scope.toast).toHaveBeenLastCalledWith("5 of those are already here, so they weren’t added again.");
    });
    it("prepares a smaller group when only two photos fit", async () => {
      const account = family([mia]);
      photoMode();
      library(many(12));
      files.preserveFile.mockImplementation(async (_owner: string, file: { uri: string }) => keptAs(idOf(file)));
      files.freeBytes.mockResolvedValueOnce(206 * 1024 ** 2).mockResolvedValueOnce(206 * 1024 ** 2).mockResolvedValueOnce(200 * 1024 ** 2);
      await open();
      await settle();
      expect(draftIds(account)).toEqual(many(2));
    });
    it("stops when the phone is nearly full, keeps what's ready, and says how many to add again", async () => {
      const account = family([mia]);
      photoMode();
      library(many(12));
      files.preserveFile.mockImplementation(async (_owner: string, file: { uri: string }) => keptAs(idOf(file)));
      files.freeBytes.mockResolvedValueOnce(2_000_000_000).mockResolvedValueOnce(2_000_000_000).mockResolvedValueOnce(210_000_000);
      await open();
      await settle();
      expect(draftIds(account)).toEqual(many(5));
      expect(files.preserveFile).toHaveBeenCalledTimes(5);
      expect(scope.toast).toHaveBeenCalledWith("Your phone is almost out of space, so 7 photos weren’t added. Free up some space, then add them again.");
    });
    it("passes over a photo that can't be made ready, or is too big to send, and keeps the rest in order", async () => {
      const account = family([mia]);
      photoMode();
      library(many(12));
      files.preserveFile.mockImplementation(async (_owner: string, file: { uri: string }) => {
        const id = idOf(file);
        if (id === "p03") throw Error("disk error");
        return id === "p09" ? { ...keptAs(id), size: 9 * 1024 * 1024 } : keptAs(id);
      });
      await open();
      await settle();
      expect(draftIds(account)).toEqual(many(12).filter((id) => id !== "p03" && id !== "p09"));
      expect(files.removeLocal).toHaveBeenCalledWith("parent", "file:///kept/p09.jpg");
      expect(scope.toast).toHaveBeenCalledWith("2 photos couldn’t be added. Add them again to try once more.");
      expect(renderer!.root.findAll((node) => String(node.type) === "Notice")).toHaveLength(0);
    });
    it("asks a first with more than ten to take some off or turn First off, and saves nothing", async () => {
      const account = family([mia]);
      photoMode();
      picks(...many(12));
      await open();
      await settle();
      await toggle("First");
      await type("What happened", "First beach");
      await act(async () => control("Save photo").props.onPress());
      await settle();
      expect(account.state.outbox).toHaveLength(0);
      expect(renderer!.root.findAll((node) => String(node.type) === "Notice").map((node) => node.props.children))
        .toContain("A first holds up to 10 photos. Take some off, or turn off First to keep them all.");
      expect(draftIds(account)).toHaveLength(12);
    });
  });
});
describe("Save, Discard and Delete on a saved record (#1236)", () => {
  const baby = [{ id: "baby", name: "Mia", revision: 1 }];
  const feed = entry({ id: "f", kind: "feeding", title: "Bottle", body: "", child_id: "baby", data: { method: "bottle", amount_ml: 90 } });
  const diaper = entry({ id: "d", kind: "diaper", title: "Diaper", body: "", child_id: "baby", data: { type: "wet" } });
  const photo = { id: "p", uri: "file:///p.jpg", name: "p.jpg", mime_type: "image/jpeg" };
  /** The page's Discard and Delete, in order, with how each looks. */
  const actions = () => renderer!.root.findAll((node) => String(node.type) === "Button" && /^(Discard|Delete)/.test(node.props.title))
    .map((node) => [node.props.title, node.props.variant]);
  const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
  const footer = () => renderer!.root.findAll((node) => String(node.type) === "Screen")[0].props.footer;
  const notes = () => renderer!.root.findAll((node) => String(node.type) === "Field" && node.props.label === "Notes")[0];
  const deleting = (title: string) => (scope.deleting = { title, ask: vi.fn(), sheet: null });

  it("gives a saved feed one filled Save and a named, outlined Delete, and Discard only while something differs", async () => {
    setup([feed], {}, baby);
    const remove = deleting("Delete feed");
    scope.params = { id: "f", kind: "feeding" };
    await open();
    expect(footer().props).toMatchObject({ title: "Save changes", icon: "checkmark" });
    expect(footer().props.variant).toBeUndefined();
    expect(footer().props.secondary).toBeFalsy();
    expect(actions()).toEqual([["Delete feed", "delete"]]);
    expect(button("Delete feed").props.icon).toBe("trash-outline");
    await act(async () => notes().props.onChange("Changed formula"));
    expect(actions()).toEqual([["Discard changes", "discard"], ["Delete feed", "delete"]]);
    // Back to how it was saved: nothing to lose, so nothing to discard.
    await act(async () => notes().props.onChange(""));
    expect(actions()).toEqual([["Delete feed", "delete"]]);
    await act(async () => button("Delete feed").props.onPress());
    expect(remove.ask).toHaveBeenCalledOnce();
  });
  it("does not offer Discard when a saved diaper photo finishes uploading while open", async () => {
    const logged = { ...diaper, data: { ...diaper.data, source: "widget" as const } };
    const account = setup([logged], {}, baby);
    account.state.outbox = [{ id: "save", type: "save", record: logged, files: [photo] }];
    scope.params = { id: "d", kind: "diaper" };
    await open();
    expect(button("Discard changes")).toBeUndefined();
    const landed = { ...diaper, data: { ...diaper.data, attachment_ids: ["server-p"] } };
    account.records = [landed];
    account.state = { ...account.state, records: [landed], outbox: [], fileUploads: { p: "server-p" } };
    await act(async () => renderer!.update(<Edit />));
    expect(button("Discard changes")).toBeUndefined();
    await act(async () => notes().props.onChange("Changed"));
    expect(button("Discard changes")).toBeDefined();
  });
  it("counts a staged photo as the only change; Cancel keeps it, and Discard drops it without deleting the diaper", async () => {
    const account = setup([diaper], { "record:d": { ...diaper, existing: true, files: [photo] } }, baby);
    const remove = deleting("Delete diaper");
    scope.params = { id: "d", kind: "diaper" };
    await open();
    expect(actions()).toEqual([["Discard changes", "discard"], ["Delete diaper", "delete"]]);
    await act(async () => button("Discard changes").props.onPress());
    expect(scope.alerts.at(-1)!.title).toBe("Discard your changes?");
    expect(scope.alerts.at(-1)!.buttons.map((one) => one.text)).toEqual(["Keep writing", "Discard changes"]);
    // Cancel is the alert's own: nothing runs, and the photo stays staged.
    expect(scope.alerts.at(-1)!.buttons[0].onPress).toBeUndefined();
    expect(account.state.drafts["record:d"].files).toEqual([photo]);
    await act(async () => button("Discard changes").props.onPress());
    await act(async () => scope.alerts.at(-1)!.buttons[1].onPress!());
    await act(async () => { await account.drain(); });
    expect(account.state.drafts["record:d"]).toBeUndefined();
    expect(account.state.outbox).toEqual([]);
    expect(remove.ask).not.toHaveBeenCalled();
    expect(scope.back).toHaveBeenCalledOnce();
  });
  it("never offers a saved entry's Delete on a new log, even once it has a draft to discard", async () => {
    setup([], {}, baby);
    deleting("Delete diaper");
    scope.params = { kind: "diaper" };
    await open();
    expect(actions()).toEqual([]);
    await act(async () => button("Add a photo, label or note").props.onPress());
    await act(async () => notes().props.onChange("Rash cream"));
    expect(actions()).toEqual([["Discard draft", "discard"]]);
  });
  it("rests Discard and Delete while Save is on its way, and keeps them where they were", async () => {
    const account = setup([diaper], { "record:d": { ...diaper, existing: true, files: [photo] } }, baby);
    deleting("Delete diaper");
    scope.params = { id: "d", kind: "diaper" };
    await open();
    const before = actions();
    account.commit = vi.fn(() => new Promise(() => {}));
    await act(async () => { void footer().props.onPress(); });
    expect(footer().props.busy).toBe(true);
    expect(actions()).toEqual(before);
    expect([button("Discard changes").props.disabled, button("Delete diaper").props.disabled]).toEqual([true, true]);
  });
  it.each([0, 299])("detects a new removal after restoring a journal with %i intervening markers", async (count) => {
    const account = setup([], {}, baby);
    account.api.record.mockResolvedValue(entry({ space_id: "personal" }));
    const pull = (id: string, seq: number, reset = false) => {
      const answer: Parameters<typeof applyChanges>[1] = {
        spaces: [{ id, generation: 1, access_version: 1, cursor: seq, reset, has_more: false,
          items: reset ? [] : [{ id: "old", seq, removed: true }] }],
        cursor: { [id]: seq }, has_more: false, removed_space_ids: [],
      };
      account.state = applyChanges(account.state, answer, () => "unused").state;
      reportRemovals(account.api, answer);
    };
    pull("personal", 1);
    account.state = { ...account.state, removed: [...account.state.removed, ...Array.from({ length: count }, (_, i) => `personal:${i}`)] };
    scope.params = { id: "old", kind: "journal" };
    await open();
    await act(async () => control("Details").props.onPress());
    expect(button("Discard changes")).toBeUndefined();
    pull("family", 2, true);
    await act(async () => renderer!.update(<Edit />));
    expect(button("Discard changes")).toBeUndefined();
    await act(async () => pull("personal", 301));
    await act(async () => renderer!.update(<Edit />));
    expect(button("Discard changes")).toBeDefined();
  });
  it("remembers removal during a slow direct read even after 300 other deletions", async () => {
    const account = setup([], {}, baby);
    let deliver!: (row: BabyRecord) => void;
    account.api.record.mockImplementation(() => new Promise(resolve => { deliver = resolve; }));
    scope.params = { id: "old", kind: "journal" };
    await open();
    await act(async () => {
      const answer: Parameters<typeof applyChanges>[1] = {
        spaces: [{ id: "personal", generation: 1, access_version: 1, cursor: 301, reset: false, has_more: false,
          items: Array.from({ length: 301 }, (_, i) => ({ id: i ? String(i) : "old", seq: i + 1, removed: true as const })) }],
        cursor: { personal: 301 }, has_more: false, removed_space_ids: [],
      };
      account.state = applyChanges(account.state, answer, () => "unused").state;
      expect(account.state.removed).not.toContain("personal:old");
      reportRemovals(account.api, answer);
      deliver(entry({ space_id: "personal" }));
    });
    await type("Your entry", "Temporary edit");
    await type("Your entry", entry().body);
    await act(async () => control("Details").props.onPress());
    expect(button("Discard changes")).toBeDefined();
  });
  it("keeps Discard available when a reverted journal draft loses its original during sync", async () => {
    const account = setup([entry()], {}, baby);
    scope.params = { id: "old", kind: "journal" };
    await open();
    await type("Your entry", "Temporary edit");
    await type("Your entry", entry().body);
    await act(async () => control("Details").props.onPress());
    expect(button("Discard changes")).toBeUndefined();
    account.records = [];
    account.state = { ...account.state, records: [] };
    await act(async () => renderer!.update(<Edit />));
    expect(button("Discard changes")).toBeDefined();
  });
  it("in a saved journal entry's details, offers Discard changes only once it differs, above its outlined Delete", async () => {
    setup([entry()], {}, baby);
    deleting("Delete journal entry");
    scope.params = { id: "old", kind: "journal" };
    await open();
    await act(async () => control("Details").props.onPress());
    expect(actions()).toEqual([["Delete journal entry", "delete"]]);
    await type("Your entry", "First day felt good, and we napped");
    expect(actions()).toEqual([["Discard changes", "discard"], ["Delete journal entry", "delete"]]);
  });
});
