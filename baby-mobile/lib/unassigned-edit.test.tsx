import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Alert } from "react-native";
import { emptyState, type BabyRecord, type DeviceState, type EditorDraft, type Mutation } from "./models";
import { pendingRecords } from "./outbox";

const mock = vi.hoisted(() => ({ baby: null as any, params: {} as Record<string, string>, dismissTo: vi.fn(), back: vi.fn(), toast: vi.fn(), ids: 0 }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("react-native", () => ({ View: "View", TextInput: "TextInput", Image: "Image", Text: "Text", Pressable: "Pressable", useWindowDimensions: () => ({ fontScale: 1 }), Alert: { alert: vi.fn() }, AppState: { addEventListener: () => ({ remove() {} }) }, Platform: { OS: "ios" }, Modal: "Modal", useColorScheme: () => "light", AccessibilityInfo: { isScreenReaderEnabled: async () => false } }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, useNavigation: () => ({ addListener: (_: string, arrive: () => void) => { queueMicrotask(arrive); return () => {}; } }), useNavigationContainerRef: () => ({ getRootState: () => undefined }), useLocalSearchParams: () => mock.params, router: { push: vi.fn(), back: mock.back, dismissTo: mock.dismissTo, canGoBack: () => true } }));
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
vi.mock("@/components/log-fields", () => ({ LogFields: "LogFields", formFrom: () => ({}), formData: () => ({}) }));
vi.mock("../components/journal-composer", () => ({ JournalComposer: "JournalComposer", ComposerOpening: "ComposerOpening", Row: "Row", RowLine: "RowLine", SwitchRow: "SwitchRow" }));
vi.mock("../components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
vi.mock("@/components/date-field", () => import("../components/date-field"));
const ui = vi.hoisted(() => ({ fonts: {}, KeyboardDone: "KeyboardDone", typeScale: {}, radii: {}, tap: () => undefined, Icon: "Icon", PressTarget: "PressTarget", Button: "Button", Card: "Card", Chips: "Chips", FilterChips: "FilterChips", Choice: "Choice", Copy: "Copy", Field: "Field", Loading: "Loading", Notice: "Notice", Section: "Section",
  Screen: ({ children, footer }: { children: unknown; footer?: unknown }) => [children, footer], useClosingToast: () => mock.toast, useToast: () => mock.toast, useColors: () => ({}) }));
vi.mock("@/components/ui", () => ui);
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: () => ({}) }));
vi.mock("../components/ui", () => ui);
vi.mock("../components/delete-entry", () => ({ useDeleteEntry: () => null, screensToLeave: () => 1 }));
import Edit from "../app/edit";

/** A synthetic family: two babies and one older sleep saved on no baby. */
const older: BabyRecord = { id: "sleep-1", kind: "sleep", title: "Sleep", body: "", child_id: null, occurred_at: "2026-12-01T01:00:00.000Z",
  data: { end_at: "2026-12-01T02:00:00.000Z" }, revision: 4, created_at: "", updated_at: "", space_id: "fam", generation: 7, created_by: "o" };
let renderer: ReactTestRenderer | undefined;
function setup() {
  const account: any = {
    owner: "o", online: true,
    state: { ...emptyState(), records: [older], bootstrap: { generation: 1, active: true, ai_available: false, personal_space_id: "mine",
      spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 7, access_version: 1 }],
      children: [{ id: "older", name: "Synthetic Older", revision: 1, space_id: "fam", birth_date: "2022-03-01" }, { id: "newborn", name: "Synthetic Newborn", revision: 1, space_id: "fam", birth_date: "2026-11-20" }],
      profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false } } } as unknown as DeviceState,
    get records() { return pendingRecords(account.state); }, latest: () => account.state, current: () => true, sync: vi.fn(), api: { record: vi.fn() },
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { account.state = change(account.state); }),
    queue: vi.fn(async (change: Mutation) => { account.state = { ...account.state, outbox: [...account.state.outbox, change] }; }),
    saveDraft: vi.fn(async (key: string, draft: EditorDraft | null) => { const drafts = { ...account.state.drafts }; if (draft) drafts[key] = draft; else delete drafts[key]; account.state = { ...account.state, drafts }; }),
  };
  mock.baby = account;
  return account;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const who = () => all("Chips").find((n) => n.props.label === "Who is this for?")!;
const words = () => all("Copy").map((n) => [n.props.children].flat().join("")).join(" | ");
/** Save, answering the confirmation with the button at `answer`, or leaving it open. */
async function save(answer?: number) {
  vi.mocked(Alert.alert).mockImplementation((_title, _body, buttons) => { if (answer !== undefined) buttons![answer].onPress!(); });
  await act(async () => { await all("Button").find((n) => n.props.title === "Save changes")!.props.onPress(); });
}

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.spyOn(console, "error").mockImplementation(() => undefined); vi.clearAllMocks(); mock.ids = 0; mock.params = { id: "sleep-1", kind: "sleep", assign: "1" }; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const mount = () => act(async () => { renderer = create(React.createElement(Edit)); });

it("can open the growth editor before the profile bootstrap is available", async () => {
  const b = setup();
  const bootstrap = b.state.bootstrap;
  const pending = Promise.withResolvers<void>();
  b.state = { ...b.state, bootstrap: undefined };
  b.pendingWrites = () => b.state.bootstrap ? undefined : pending.promise;
  mock.params = { kind: "growth" };
  await mount();
  expect(all("Loading")).toHaveLength(1);
  b.state = { ...b.state, bootstrap };
  await act(async () => pending.resolve());
  expect(renderer!.root.findAll((node) => node.props.id === "growth" && typeof node.props.onChange === "function")).not.toHaveLength(0);
});

it("opens on no baby, and says nothing changes until she confirms", async () => {
  setup();
  await mount();
  expect(who().props.value).toBe("");
  expect(who().props.options.map((o: { value: string }) => o.value)).toEqual(["", "older", "newborn"]);
  expect(words()).toContain("You’ll confirm before anything changes.");
});

it("Cancel saves nothing and keeps her choice on the page", async () => {
  const b = setup();
  await mount();
  await act(async () => who().props.onChange("newborn"));
  await save(0);
  expect(vi.mocked(Alert.alert).mock.calls[0][0]).toBe("Save this to Synthetic Newborn?");
  expect(b.state.outbox).toEqual([]);
  expect(b.records.find((r: BabyRecord) => r.id === "sleep-1").child_id).toBeNull();
  expect(who().props.value).toBe("newborn");
  expect(mock.dismissTo).not.toHaveBeenCalled();
});

it("confirmed, it saves the same entry for that baby at its revision, in its own space", async () => {
  const b = setup();
  await mount();
  await act(async () => who().props.onChange("older"));
  await save(1);
  expect(b.state.outbox).toHaveLength(1);
  const [sent] = b.state.outbox as [Extract<Mutation, { type: "save" }>];
  expect(sent.record).toMatchObject({ id: "sleep-1", child_id: "older", revision: 4, kind: "sleep" });
  expect(sent.record.space_id ?? "fam").toBe("fam");
  // Asked once, for this one save.
  expect(vi.mocked(Alert.alert)).toHaveBeenCalledTimes(1);
});

it("an edit that leaves it on no baby saves without asking", async () => {
  const b = setup();
  await mount();
  await save();
  expect(vi.mocked(Alert.alert)).not.toHaveBeenCalled();
  expect(b.state.outbox).toHaveLength(1);
});

const photo: BabyRecord = { id: "photo-1", kind: "journal", title: "", body: "", child_id: null, occurred_at: "2026-11-01T01:00:00.000Z",
  data: { moment: true, attachment_ids: ["f1"] }, revision: 2, created_at: "", updated_at: "", space_id: "mine", generation: 1, created_by: "o" };
/** The baby chips, rendered or handed to the (mocked) composer as an element in its props. */
function chips(node: unknown): { props: { options: { value: string }[] } } | undefined {
  if (Array.isArray(node)) for (const one of node) { const found = chips(one); if (found) return found; }
  if (!node || typeof node !== "object" || !("props" in node)) return undefined;
  const element = node as { type: unknown; props: Record<string, unknown> };
  if ((element.type === "FilterChips" && element.props.label === "About") || (element.type === "Chips" && element.props.label === "Who is this for?")) return element as never;
  for (const value of Object.values(element.props)) { const found = chips(value); if (found) return found; }
  return undefined;
}
const offered = () => {
  const composer = all("JournalComposer")[0];
  return (composer ? chips({ type: "x", props: composer.props }) : who())!.props.options.map((o: { value: string }) => o.value).filter(Boolean);
};

it("a Just me journal photo is offered no family baby from here, though the ordinary editor would", async () => {
  const b = setup();
  b.state = { ...b.state, records: [photo] };
  mock.params = { id: "photo-1", kind: "journal", assign: "1" };
  await mount();
  expect(offered()).toEqual([]);
  await act(async () => renderer?.unmount());
  // Opened as an ordinary journal entry, it still may name a family baby, and stays Just me (unchanged flow).
  mock.params = { id: "photo-1", kind: "journal" };
  await mount();
  expect(offered()).toEqual(["older", "newborn"]);
});

it("a caregiver in that family is offered no baby", async () => {
  const b = setup();
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap, spaces: b.state.bootstrap.spaces.map((s: { kind: string }) => s.kind === "family" ? { ...s, role: "caregiver" } : s) } };
  await mount();
  expect(offered()).toEqual([]);
});

it("asks again after she confirms: the other phone's save meanwhile stops it, and nothing is sent", async () => {
  const b = setup();
  await mount();
  await act(async () => who().props.onChange("older"));
  vi.mocked(Alert.alert).mockImplementation((_title, _body, buttons) => {
    // While the question is open, the other parent gives it a baby first; that revision arrives here.
    b.state = { ...b.state, records: [{ ...older, child_id: "newborn", revision: 5 }] };
    buttons![1].onPress!();
  });
  await act(async () => { await all("Button").find((n) => n.props.title === "Save changes")!.props.onPress(); });
  expect(vi.mocked(Alert.alert)).toHaveBeenCalledTimes(1);
  expect(b.state.outbox).toEqual([]);
  expect(mock.dismissTo).not.toHaveBeenCalled();
});

it("asks again after she confirms: removed from the family meanwhile, nothing is sent", async () => {
  const b = setup();
  await mount();
  await act(async () => who().props.onChange("newborn"));
  vi.mocked(Alert.alert).mockImplementation((_title, _body, buttons) => {
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap, spaces: b.state.bootstrap.spaces.filter((s: { kind: string }) => s.kind !== "family") } };
    buttons![1].onPress!();
  });
  await act(async () => { await all("Button").find((n) => n.props.title === "Save changes")!.props.onPress(); });
  expect(b.state.outbox).toEqual([]);
});

it("identifies same-name siblings by birthday in the choice and the confirmation", async () => {
  const b = setup();
  for (const child of b.state.bootstrap.children) child.name = "Mia";
  await mount();
  const labels = who().props.options.map((option: { label: string }) => option.label);
  expect(labels[1]).toContain("2022-03-01");
  expect(labels[2]).toContain("2026-11-20");
  await act(async () => who().props.onChange("older"));
  await save(0);
  expect(vi.mocked(Alert.alert).mock.calls[0][0]).toContain(labels[1]);
});

it("drops an offline assignment when the parent returns as a caregiver", async () => {
  const { sanitizeFamilyAccess } = await import("./family-access");
  const b = setup();
  b.online = false;
  await mount();
  await act(async () => who().props.onChange("older"));
  await save(1);
  expect(b.state.outbox).toHaveLength(1);
  b.state.bootstrap.spaces[1].role = "caregiver";
  const after = sanitizeFamilyAccess(b.state, { strict: true });
  expect(after.outbox).toEqual([]);
  expect(pendingRecords(after).find(row => row.id === older.id)?.child_id).toBeNull();
});

it("does not guess when both the name and birthday match", async () => {
  const b = setup();
  for (const child of b.state.bootstrap.children) {
    child.name = "Mia";
    child.birth_date = "2022-03-01";
  }
  await mount();
  await act(async () => who().props.onChange("older"));
  await save();
  expect(vi.mocked(Alert.alert).mock.calls[0][1]).toContain("nickname");
  expect(b.state.outbox).toEqual([]);
});

it("reopens an older entry outside the cache and assigns its server revision", async () => {
  const b = setup();
  b.state.records = [];
  b.api.record.mockResolvedValue(older);
  await mount();
  await act(async () => who().props.onChange("older"));
  await save(1);
  expect(b.state.outbox[0]).toMatchObject({ assignment: true, record: { id: older.id, revision: 4, child_id: "older" } });
});

it.each([true, false])("keeps private recoveries read-only through assignment links (cached %s)", async cached => {
  const b = setup();
  const recovered = { ...photo, space_id: "fam", generation: 7, data: { private_recovery: true, attachment_ids: ["f"] } };
  mock.params = { id: recovered.id, kind: recovered.kind, assign: "1" };
  if (cached) b.state.records = [recovered];
  else b.api.record.mockResolvedValue(recovered);
  await mount();
  expect(all("JournalComposer")).toHaveLength(0);
  expect(all("Notice")[0].props.children).toContain("read-only");
  expect(b.saveDraft).not.toHaveBeenCalled();
  expect(b.state.outbox).toEqual([]);
});

it.each(["journal", "direct"])("lets a parent read and discard an older recovery draft via %s", async route => {
  const b = setup();
  const recovered = { ...photo, data: { private_recovery: true, attachment_ids: ["f"] } };
  const slot = "record:" + recovered.id;
  mock.params = route === "journal" ? { draft: slot, kind: "journal" } : { id: recovered.id, kind: recovered.kind };
  b.state.records = [recovered];
  b.state.drafts[slot] = { ...recovered, existing: true, files: [], title: "My title", body: "My notes" };
  await mount();
  expect(all("JournalComposer")).toHaveLength(0);
  expect(all("Copy").filter(n => n.props.selectable).map(n => n.props.children)).toEqual(["My title", "My notes"]);
  const discard = all("Button").find(n => n.props.title === "Discard this draft")!;
  expect(discard.props).toMatchObject({ variant: "discard", icon: "arrow-undo-outline" });
  vi.mocked(Alert.alert).mockImplementationOnce((_title, _body, buttons) => buttons![0].onPress?.());
  await act(async () => discard.props.onPress());
  expect(b.state.drafts[slot].body).toBe("My notes");
  vi.mocked(Alert.alert).mockImplementationOnce((_title, _body, buttons) => buttons![1].onPress!());
  await act(async () => discard.props.onPress());
  expect(b.state.drafts[slot]).toBeUndefined();
  expect(b.state.records).toEqual([recovered]);
  expect(b.state.outbox).toEqual([]);
});

it.each(["journal", "direct"])("checks a missing original before opening an unmarked %s draft", async route => {
  const b = setup(), slot = "record:" + photo.id;
  mock.params = route === "journal" ? { draft: slot, kind: "journal" } : { id: photo.id, kind: photo.kind };
  b.state.drafts[slot] = { ...photo, existing: true, files: [], body: "Older text" };
  b.api.record.mockResolvedValue({ ...photo, data: { ...photo.data, private_recovery: true } });
  await mount();
  expect(b.api.record).toHaveBeenCalledWith(photo.id);
  expect(all("JournalComposer")).toHaveLength(0);
  expect(all("Copy").some(n => n.props.selectable && n.props.children === "Older text")).toBe(true);
  expect(b.state.outbox).toEqual([]);
});

it("keeps text available offline until an uncached original can be checked", async () => {
  const b = setup(), slot = "record:" + photo.id;
  mock.params = { draft: slot, kind: "journal" };
  b.online = false;
  b.state.drafts[slot] = { ...photo, existing: true, files: [], body: "Offline notes" };
  await mount();
  expect(b.api.record).not.toHaveBeenCalled();
  expect(all("JournalComposer")).toHaveLength(0);
  expect(all("Copy").some(n => n.props.selectable && n.props.children === "Offline notes")).toBe(true);
  expect(all("Notice")[0].props.children).toContain("Reopen");
  expect(all("Button").find(n => n.props.title === "Discard this draft")?.props)
    .toMatchObject({ variant: "discard", icon: "arrow-undo-outline" });
  await act(async () => renderer!.unmount());
  expect(b.state.drafts[slot].body).toBe("Offline notes");
  b.online = true;
  b.api.record.mockResolvedValue(photo);
  await mount();
  expect(all("JournalComposer")).toHaveLength(1);
});

it.each(["journal", "direct"])("preserves a newer draft while checking the original via %s", async route => {
  const b = setup(), slot = "record:" + photo.id;
  mock.params = route === "journal" ? { draft: slot, kind: "journal" } : { id: photo.id, kind: photo.kind };
  const draft = { ...photo, existing: true, files: [], body: "Earlier" };
  b.state.drafts[slot] = draft;
  let finish!: (row: BabyRecord) => void;
  b.api.record.mockReturnValue(new Promise<BabyRecord>(resolve => { finish = resolve; }));
  await mount();
  expect(b.api.record).toHaveBeenCalledWith(photo.id);
  b.state = { ...b.state, drafts: { [slot]: { ...draft, body: "Newer" } } };
  await act(async () => finish(photo));
  expect(all("JournalComposer")).toHaveLength(0);
  expect(all("Notice").find(n => n.props.error)?.props.children).toMatch(/draft changed.*open/i);
  await act(async () => renderer!.unmount());
  expect(b.saveDraft).not.toHaveBeenCalled();
  expect(b.state.drafts[slot].body).toBe("Newer");
});

it.each([false, true])("waits for draft persistence when another write is ahead of it (%s)", async queued => {
  const b = setup(), slot = "record:" + photo.id;
  mock.params = { draft: slot, kind: "journal" };
  const draft = { ...photo, existing: true, files: [], body: "Earlier" };
  b.state.drafts[slot] = draft;
  let persist!: () => void;
  const writing = new Promise<void>(resolve => { persist = resolve; }).then(() => {
    b.state = { ...b.state, drafts: { [slot]: { ...draft, body: "Newer" } } };
  });
  let finishFirst!: () => void;
  let tail = queued ? new Promise<void>(resolve => { finishFirst = resolve; }) : writing;
  b.pendingWrites = () => tail;
  b.api.record.mockResolvedValue(photo);
  await mount();
  // Nothing is read, from the slot or the API, until every save ahead of it has landed (#1206).
  expect(b.api.record).not.toHaveBeenCalled();
  expect(all("JournalComposer")).toHaveLength(0);
  if (queued) {
    tail = tail.then(() => writing);
    await act(async () => finishFirst());
    expect(all("JournalComposer")).toHaveLength(0);
  }
  await act(async () => { persist(); await tail; });
  // It opens what the last editor kept, checked against its original, and leaving it keeps the newer words.
  expect(b.api.record).toHaveBeenCalledWith(photo.id);
  expect(all("JournalComposer")).toHaveLength(1);
  await act(async () => renderer!.unmount());
  expect(b.state.drafts[slot].body).toBe("Newer");
});

it("keeps Discard above a vault error so retry stays in place", async () => {
  const b = setup(), slot = "record:" + photo.id;
  mock.params = { draft: slot, kind: "journal" };
  b.state.drafts[slot] = { ...photo, existing: true, files: [], data: { private_recovery: true } };
  await mount();
  b.commit.mockRejectedValueOnce(new Error("Draft storage unavailable"));
  vi.mocked(Alert.alert).mockImplementationOnce((_title, _body, buttons) => buttons![1].onPress!());
  const discard = all("Button").find(n => n.props.title === "Discard this draft")!;
  await act(async () => discard.props.onPress());
  const error = all("Notice").find(n => n.props.error)!;
  expect(error.props.children).toBe("Draft storage unavailable");
  const controls = renderer!.root.findAll(n => n === discard || n === error);
  expect(controls[0] === discard).toBe(true);
  expect(b.state.drafts[slot]).toBeDefined();
});

it("explains a superseded discard while preserving the replacement draft", async () => {
  const b = setup(), slot = "record:" + photo.id;
  mock.params = { draft: slot, kind: "journal" };
  const draft = { ...photo, existing: true, files: [], data: { private_recovery: true } };
  b.state.drafts[slot] = draft;
  await mount();
  vi.mocked(Alert.alert).mockImplementationOnce((_title, _body, buttons) => {
    b.state.drafts[slot] = { ...draft, body: "Newer text" };
    buttons![1].onPress!();
  });
  await act(async () => all("Button").find(n => n.props.title === "Discard this draft")!.props.onPress());
  expect(b.state.drafts[slot].body).toBe("Newer text");
  expect(all("Notice").find(n => n.props.error)?.props.children).toMatch(/draft changed.*open/i);
  expect(b.state.outbox).toEqual([]);
});

it("keeps family choices off an uncached personal photo on reload", async () => {
  const b = setup();
  mock.params = { id: photo.id, kind: photo.kind, assign: "1" };
  b.api.record.mockResolvedValue(photo);
  await mount();
  expect(offered()).toEqual([]);
});

it("a new family generation ahead of the queued save stops attribution", async () => {
  const b = setup();
  await mount();
  await act(async () => who().props.onChange("older"));
  b.commit.mockImplementationOnce(async (change: (s: DeviceState) => DeviceState) => {
    const boot = b.state.bootstrap;
    b.state = change({ ...b.state, bootstrap: { ...boot, spaces: [boot.spaces[0], { ...boot.spaces[1], generation: 8 }] } });
  });
  await save(1);
  expect(b.state.outbox).toEqual([]);
  expect(mock.dismissTo).not.toHaveBeenCalled();
});

it("keeps an ordinary family calendar edit when a caregiver picks a child", async () => {
  const b = setup();
  b.state.bootstrap.spaces[1].role = "caregiver";
  b.state.records = [{ ...older, kind: "event", title: "Park", data: { category: "reminder", timezone: "Pacific/Guam" } }];
  mock.params = { id: older.id, kind: "event" };
  await mount();
  await act(async () => all("EventFields")[0].props.change({ child_id: "older" }));
  await save(1);
  const { sanitizeFamilyAccess } = await import("./family-access");
  expect(sanitizeFamilyAccess(b.state, { strict: true }).outbox[0]).toMatchObject({ record: { kind: "event", child_id: "older" } });
});

it("discards only the stale draft and reopens the other parent's newer time", async () => {
  const b = setup();
  await mount();
  await act(async () => renderer!.unmount());
  expect(b.state.drafts["record:sleep-1"]).toMatchObject({ revision: 4 });
  const revised = { ...older, revision: 5, occurred_at: "2026-12-01T01:15:00.000Z" };
  b.state = { ...b.state, records: [revised] };
  await mount();
  vi.mocked(Alert.alert).mockImplementation((_title, _body, buttons) => buttons![1].onPress!());
  await act(async () => all("Button").find(n => n.props.title === "Discard this draft")!.props.onPress());
  expect(b.state.drafts["record:sleep-1"]).toBeUndefined();
  expect(b.state.records).toEqual([revised]);
  expect(b.state.outbox).toEqual([]);
  await act(async () => renderer!.unmount());
  await mount();
  await act(async () => who().props.onChange("older"));
  await save(1);
  expect(b.state.outbox[0].record).toMatchObject({ revision: 5, child_id: "older", occurred_at: revised.occurred_at });
});

it.each([false, true])("only accepts an unstamped uncached record without family spaces (spaces %s)", async spaces => {
  const b = setup();
  b.state.records = [];
  if (!spaces) {
    delete b.state.bootstrap.spaces;
    delete b.state.bootstrap.personal_space_id;
    b.state.bootstrap.children = b.state.bootstrap.children.map((child: object) => ({ ...child, space_id: undefined }));
  }
  b.api.record.mockResolvedValue({ ...older, space_id: undefined, generation: undefined, created_by: undefined });
  await mount();
  if (spaces) {
    expect(b.state.records).toEqual([]);
    expect(who()).toBeUndefined();
    return;
  }
  await act(async () => who().props.onChange("older"));
  await save(1);
  expect(b.state.outbox[0]).toMatchObject({ generation: 1, record: { id: older.id, revision: 4, child_id: "older" } });
});

it("edits the saved breastfeed by start and end on the same record without sending form state", async () => {
  const b = setup();
  mock.params = { kind: "feeding", id: "feed-1" };
  b.state.records = [{ ...older, id: "feed-1", kind: "feeding", title: "Feeding", child_id: "newborn",
    data: { method: "breast", side: "left", duration_minutes: 5 } }];
  await mount();
  expect(words()).toContain("Started");
  expect(words()).not.toContain("Date and time");
  await act(async () => all("PressTarget").find(n => n.props.accessibilityLabel === "End time")!.props.onPress());
  const end = () => renderer!.root.findByProps({ label: "Ended" });
  expect(end().props.value).toBe("2026-12-01T01:05:00.000Z");
  await act(async () => end().props.onChange("2026-12-01T01:18:00.000Z"));
  expect(words()).toContain("18\u00A0min");
  expect(all("Button").some(n => n.props.title === "Discard changes")).toBe(true);
  await save();
  expect(b.state.outbox).toHaveLength(1);
  const record = b.state.outbox[0].record;
  expect(record).toMatchObject({ id: "feed-1", revision: 4, occurred_at: older.occurred_at,
    child_id: "newborn", data: { method: "breast", side: "left", duration_minutes: 18 } });
  expect(record).not.toHaveProperty("feed_timing");
});

it("a just-logged Both can be corrected by length without a row of disabled durations", async () => {
  const b = setup(), at = Date.now();
  mock.params = { kind: "feeding", id: "feed-2" };
  b.state.records = [{ ...older, id: "feed-2", kind: "feeding", title: "Feeding", child_id: "newborn",
    occurred_at: new Date(at).toISOString(), data: { method: "breast", side: "both" } }];
  await mount();
  const preset = () => all("PressTarget").find(n => n.props.accessibilityLabel?.startsWith("15 minutes"));
  expect(preset()).toBeUndefined();
  await act(async () => all("Button").find(n => n.props.title === "It just ended")!.props.onPress());
  await act(async () => preset()!.props.onPress());
  await save();
  const record = b.state.outbox[0].record;
  expect(record.data.duration_minutes).toBe(15);
  expect(Date.parse(record.occurred_at) + 15 * 60_000).toBeGreaterThanOrEqual(at);
  expect(Date.parse(record.occurred_at) + 15 * 60_000).toBeLessThanOrEqual(Date.now());
});

it("moves an edited timer while keeping fractional minutes and queues the explicit new end", async () => {
  const b = setup(), at = older.occurred_at, end = "2026-12-01T01:12:24.000Z";
  mock.params = { kind: "feeding", id: "timer" };
  b.state.records = [{ ...older, id: "timer", kind: "feeding", title: "Feeding", child_id: "newborn",
    data: { method: "breast", side: "left", state: "finished", duration_minutes: 12.4, end_at: end,
      actions: [{ id: "start", action: "start", at, side: "left" }, { id: "end", action: "finish", at: end }] } }];
  await mount();
  await act(async () => all("PressTarget").find(n => n.props.accessibilityLabel === "Duration")!.props.onPress());
  expect(all("TextInput").find(n => n.props.accessibilityLabel === "Minutes, exact")!.props.value).toBe("");
  await act(async () => all("Button").find(n => n.props.title === "Keep duration and move end")!.props.onPress());
  await act(async () => renderer!.root.findByProps({ label: "Started" }).props.onChange("2026-12-01T01:05:00.000Z"));
  await save();
  expect(b.state.outbox[0].record).toMatchObject({ id: "timer", feed_end_at: "2026-12-01T01:17:24.000Z",
    data: { duration_minutes: 12.4, end_at: "2026-12-01T01:17:24.000Z" } });
});

it("keeps the finish and pauses when changing only Started in Duration mode", async () => {
  const b = setup(), start = "2026-11-30T23:50:00.000Z", end = "2026-12-01T00:10:00.000Z";
  const earlier = "2026-11-30T23:45:00.000Z";
  mock.params = { kind: "feeding", id: "paused" };
  const actions = [
    { id: "start", action: "start", at: start, side: "left" },
    { id: "pause", action: "pause", at: "2026-11-30T23:55:00.000Z" },
    { id: "resume", action: "resume", at: "2026-12-01T00:00:00.000Z" },
    { id: "finish", action: "finish", at: end },
  ] as const;
  b.state.records = [{ ...older, id: "paused", kind: "feeding", title: "Feeding", child_id: "newborn",
    occurred_at: start, data: { method: "breast", side: "left", state: "finished", duration_minutes: 15,
      end_at: end, actions: [...actions] } }];
  await mount();
  await act(async () => all("PressTarget").find(n => n.props.accessibilityLabel === "Duration")!.props.onPress());
  await act(async () => renderer!.root.findByProps({ label: "Started" }).props.onChange(earlier));
  await save();
  const record = b.state.outbox[0].record;
  expect(record).not.toHaveProperty("feed_end_at");
  expect(record).toMatchObject({ occurred_at: earlier, data: { end_at: end, duration_minutes: 20 } });
  expect(record.data.actions).toEqual([{ ...actions[0], at: earlier }, ...actions.slice(1)]);
});

it("a feed logged as a new bottle can be the rest of an earlier one, and its own bottle again", async () => {
  const b = setup(), feed = (id: string, at: string, data = {}): BabyRecord => ({ ...older, id, kind: "feeding", title: "Feeding", child_id: "newborn", occurred_at: at,
    data: { method: "bottle", amount: 30, unit: "ml", contents: "formula", made: { amount: 60, unit: "ml" }, ...data } }),
    which = () => all("Chips").find((n) => n.props.label === "Which bottle"), sent = () => (b.state.outbox as Extract<Mutation, { type: "save" }>[]).at(-1)!.record.data;
  b.state = { ...b.state, records: [feed("late", "2026-12-01T02:30:00.000Z"), feed("first", "2026-12-01T01:00:00.000Z")] };
  mock.params = { id: "late", kind: "feeding" };
  await mount();
  expect(which()!.props).toMatchObject({ value: "", options: [{ value: "", label: "Its own bottle" }, { value: "first", label: expect.stringMatching(/^Same as .*11:00/) }] });
  await act(async () => which()!.props.onChange("first"));
  expect(which()!.props.value).toBe("first");
  await act(async () => which()!.props.onChange(""));
  await act(async () => which()!.props.onChange("first"));
  await save();
  // Nothing was made for it, so it can't start an hour of its own.
  expect(sent()).toMatchObject({ amount: 30, from_bottle: "first", made: null });
});

it("asks which bottle only of formula, and keeps the one it has when that's gone from this phone", async () => {
  const b = setup(), feed = (data: object): BabyRecord => ({ ...older, id: "late", kind: "feeding", title: "Feeding", child_id: "newborn", data: { method: "bottle", amount: 30, unit: "ml", ...data } }),
    which = () => all("Chips").find((n) => n.props.label === "Which bottle");
  mock.params = { id: "late", kind: "feeding" };
  b.state = { ...b.state, records: [feed({ contents: "breast_milk" })] };
  await mount();
  expect(which()).toBeUndefined();
  await act(async () => renderer!.unmount());
  b.state = { ...b.state, drafts: {}, records: [feed({ contents: "formula", from_bottle: "gone" })] };
  await mount();
  expect(which()!.props).toMatchObject({ value: "gone", options: [{ value: "", label: "Its own bottle" }, { value: "gone", label: "An earlier bottle" }] });
});

it("its own bottle again keeps what was made for a feed this phone had to fetch", async () => {
  const b = setup(), made = { amount: 60, unit: "ml" }, feed = (id: string, at: string): BabyRecord => ({ ...older, id, kind: "feeding", title: "Feeding", child_id: "newborn", occurred_at: at,
    data: { method: "bottle", amount: 30, unit: "ml", contents: "formula", made } as BabyRecord["data"] }),
    which = () => all("Chips").find((n) => n.props.label === "Which bottle")!;
  b.state = { ...b.state, records: [feed("first", "2026-12-01T01:00:00.000Z")] };
  b.api.record = vi.fn(async () => feed("late", "2026-12-01T02:30:00.000Z"));
  mock.params = { id: "late", kind: "feeding" };
  await mount();
  await act(async () => which().props.onChange("first"));
  await act(async () => which().props.onChange(""));
  await save();
  expect((b.state.outbox as Extract<Mutation, { type: "save" }>[]).at(-1)!.record.data).toMatchObject({ from_bottle: null, made });
});

it("a feed moved to the other baby no longer says it's from the first one's bottle", async () => {
  const b = setup(), feed = (id: string, at: string, more = {}): BabyRecord => ({ ...older, id, kind: "feeding", title: "Feeding", child_id: "newborn", occurred_at: at,
    data: { method: "bottle", amount: 30, unit: "ml", contents: "formula", ...more } as BabyRecord["data"] }),
    which = () => all("Chips").find((n) => n.props.label === "Which bottle");
  b.state = { ...b.state, records: [feed("late", "2026-12-01T02:30:00.000Z", { from_bottle: "first" }), feed("first", "2026-12-01T01:00:00.000Z")] };
  mock.params = { id: "late", kind: "feeding" };
  await mount();
  expect(which()!.props.value).toBe("first");
  await act(async () => who().props.onChange("older"));
  expect(which()).toBeUndefined();
  // Back to the first baby, nothing was lost.
  await act(async () => who().props.onChange("newborn"));
  expect(which()!.props.value).toBe("first");
  await act(async () => who().props.onChange("older"));
  await save(1);
  expect((b.state.outbox as Extract<Mutation, { type: "save" }>[]).at(-1)!.record).toMatchObject({ child_id: "older", data: { from_bottle: null, amount: 30 } });
});

it("its own bottle again never says nothing was made when this phone can't tell", async () => {
  const b = setup(), feed = (id: string, at: string, data = {}): BabyRecord => ({ ...older, id, kind: "feeding", title: "Feeding", child_id: "newborn", occurred_at: at,
    data: { method: "bottle", amount: 30, unit: "ml", contents: "formula", ...data } as BabyRecord["data"] }), late = feed("late", "2026-12-01T02:30:00.000Z", { from_bottle: "first", made: null });
  b.state = { ...b.state, records: [feed("first", "2026-12-01T01:00:00.000Z")] };
  // A draft she left with the earlier bottle picked: what the entry has isn't here any more.
  mock.params = { id: "late", kind: "feeding" };
  b.state.drafts = { ["record:late"]: { ...late, files: [], existing: true } as unknown as EditorDraft };
  await mount();
  await act(async () => all("Chips").find((n) => n.props.label === "Which bottle")!.props.onChange(""));
  await save();
  const { data } = (b.state.outbox as Extract<Mutation, { type: "save" }>[]).at(-1)!.record;
  expect(JSON.parse(JSON.stringify(data))).toMatchObject({ from_bottle: null });
  expect(JSON.parse(JSON.stringify(data))).not.toHaveProperty("made");
});
