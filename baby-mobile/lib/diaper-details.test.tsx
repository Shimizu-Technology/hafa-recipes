import React from "react";
import TestRenderer, { act, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type EditorDraft } from "./models";
import { diaperDetailsSlot, doorFor } from "./entry-shape";
import { stoolLines } from "./medical-wording";

// A diaper with its photo and details, from a quick log's Add photo & details: one page, one Save.
const scope = vi.hoisted(() => ({
  account: null as any, params: {} as Record<string, string>, dismiss: vi.fn(), back: vi.fn(), push: vi.fn(), toast: vi.fn(), show: vi.fn(),
  alert: vi.fn(), pickPhotos: vi.fn(), camera: vi.fn(), permission: vi.fn(),
  // As expo-router does: the route's params change, and a page mounted on it again reads them.
  setParams: vi.fn((next: Record<string, string | undefined>) => {
    scope.params = Object.fromEntries(Object.entries({ ...scope.params, ...next }).filter(([, value]) => value !== undefined)) as Record<string, string>;
  }),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" }, View: "View", Image: "Image", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", FlatList: "FlatList", TextInput: "TextInput", Modal: "Modal",
  ActivityIndicator: "ActivityIndicator", KeyboardAvoidingView: "KeyboardAvoidingView",
  useWindowDimensions: () => ({ fontScale: 1 }), useColorScheme: () => "dark",
  Alert: { alert: scope.alert },
  AppState: { addEventListener: () => ({ remove() {} }) },
  AccessibilityInfo: { isScreenReaderEnabled: async () => false },
  Keyboard: { dismiss: vi.fn(), addListener: () => ({ remove() {} }) },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView", useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));
vi.mock("expo-image", () => ({ Image: "ExpoImage" }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: () => ({}) }));
vi.mock("expo-router", () => ({ useNavigation: () => ({ addListener: () => () => {}, isFocused: () => true }), useLocalSearchParams: () => scope.params, Stack: { Screen: () => null },
  router: { push: scope.push, dismissTo: scope.dismiss, back: scope.back, canGoBack: () => true, setParams: (next: Record<string, string | undefined>) => scope.setParams(next) } }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `fixture-${++id}` }; });
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-image-picker", () => ({ launchImageLibraryAsync: (...args: unknown[]) => scope.pickPhotos(...args), launchCameraAsync: (...args: unknown[]) => scope.camera(...args),
  requestCameraPermissionsAsync: () => scope.permission() }));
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
vi.mock("../lib/photo-selection", () => ({ openSelection: vi.fn(async () => null) }));
// A spit-up's editor reads the feeds before it; none here.
vi.mock("../lib/today-care", () => ({ useTodayCare: () => ({ all: [], rows: [], read: true, loading: false, error: "", refresh: vi.fn() }) }));
const files = vi.hoisted(() => ({ preserveFile: vi.fn(), removeLocal: vi.fn(), fileDigest: vi.fn(async (_uri: string): Promise<string | null> => null),
  sendablePhoto: vi.fn(async <T,>(photo: T) => photo), dropTemporary: vi.fn(async () => undefined), freeBytes: vi.fn(async (): Promise<number | null> => null) }));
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
  Button: "Button", Card: "Card", Chips: "Chips", Choice: "Choice", Copy: "Copy", Field: "Field", Grouped: "Grouped", Row: "Row", KeyboardDone: "KeyboardDone", FilterChips: "FilterChips", Icon: "Icon", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget",
  Screen: "Screen", Section: "Section", TopBar: () => null, fonts: {}, radii: {}, space: { header: 16 }, sectionHeadingLimit: 2.2, typeScale: { title1: {}, title2: {}, body: {}, caption: {} }, tap: vi.fn(),
  useColors: () => ({}), useShowOnPage: () => scope.show, useClosingToast: () => scope.toast, useToast: () => scope.toast,
}));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("./ui", () => ui);
vi.mock("../components/delete-entry", () => ({ useDeleteEntry: () => null, screensToLeave: () => 1 }));
import Edit from "../app/edit";

const now = new Date("2026-11-04T10:00:00.000Z"), earlier = "2026-11-04T09:40:00.000Z";
const twins = [{ id: "a", name: "Ana", revision: 1 }, { id: "b", name: "Bea", revision: 1 }];
const photo = { id: "p", uri: "file:///kept/p.jpg", name: "poo.jpg", mime_type: "image/jpeg" };
let renderer: ReactTestRenderer | undefined;
function setup(drafts: Record<string, EditorDraft> = {}, children: object[] = twins, records: BabyRecord[] = []) {
  let writes = Promise.resolve();
  const account: any = {
    owner: "parent", online: true, records, current: () => true, sync: vi.fn(), latest: () => account.state,
    state: { ...emptyState(), records, drafts, bootstrap: { generation: 1, active: true, ai_available: false, children, profile: { ai_consent: false, timezone: "Pacific/Guam", display_name: "Kai" } } } as DeviceState,
    api: { record: vi.fn() },
    commit: vi.fn((update: (state: DeviceState) => DeviceState) => { writes = writes.then(() => { account.state = update(account.state); }); return writes; }),
    saveDraft: vi.fn((key: string, draft: EditorDraft | null, keep?: () => boolean) => { writes = writes.then(() => {
      if (!draft && keep && !keep()) return;
      const next = { ...account.state.drafts }; if (draft) next[key] = draft; else delete next[key];
      account.state = { ...account.state, drafts: next };
    }); return writes; }),
    drain: () => writes,
  };
  scope.account = account;
  return account;
}
const all = (type: string) => renderer!.root.findAll((node) => String(node.type) === type);
const button = (title: string) => all("Button").find((node) => node.props.title === title);
const chips = (label: string) => all("Chips").find((node) => node.props.label === label);
const field = (label: string) => all("Field").find((node) => node.props.label === label);
const words = () => [...all("Copy"), ...all("Notice")].map((node) => [node.props.children].flat().join(""));
const footer = () => all("Screen")[0].props.footer;
const saves = () => scope.account.state.outbox.filter((m: { type: string }) => m.type === "save");
async function open(params: Record<string, string>) {
  scope.params = params;
  await act(async () => { renderer = TestRenderer.create(<Edit />); });
  await act(async () => { await scope.account.drain(); });
}
async function settle() { await act(async () => { vi.advanceTimersByTime(500); await scope.account.drain(); }); }
const route = (child = "a", when = earlier) => ({ kind: "diaper", details: "1", child, when });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  scope.permission.mockResolvedValue({ granted: true });
  scope.pickPhotos.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///p.jpg", fileName: "poo.jpg", mimeType: "image/jpeg", fileSize: 1024 }] });
  scope.camera.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///c.jpg", fileName: "c.jpg", mimeType: "image/jpeg", fileSize: 1024 }] });
  files.preserveFile.mockResolvedValue(photo);
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); });

it("keeps one draft per baby, apart from Edit's own", () => {
  expect(doorFor(route("a"), {})).toEqual({ slot: diaperDetailsSlot("a"), details: true });
  expect(doorFor({ kind: "diaper" }, {}).slot).toBe("new:diaper");
});

it("shows photos, colour, texture and notes with no toggle, then saves the diaper once, with its photo, for the baby and time chosen", async () => {
  const account = setup();
  await open(route());
  expect(button("Add a photo, label or note")).toBeUndefined();
  expect(button("Hide optional notes")).toBeUndefined();
  expect(button("Take photo")).toBeDefined();
  expect(button("Choose photos")).toBeDefined();
  // Save takes its own room below the page, so Choose photos can never sit half under it.
  expect(all("Screen")[0].props.footerBelow).toBe(true);
  expect(field("Notes")).toBeDefined();
  // For the baby she logged for, said, not a choice that could move it.
  expect(chips("Who is this for?")).toBeUndefined();
  expect(words()).toContain("For Ana");
  expect(words()).toContain("Only you see these photos.");
  // Nothing chosen for her: no type until she picks one.
  expect(chips("Diaper")!.props.value).toBe("");
  expect(chips("Color")).toBeUndefined();
  await act(async () => chips("Diaper")!.props.onChange("dirty"));
  expect(chips("Color")).toBeDefined();
  expect(chips("Texture")).toBeDefined();
  await act(async () => chips("Color")!.props.onChange("white"));
  expect(words()).toContain(stoolLines.white);
  await act(async () => chips("Color")!.props.onChange("yellow"));
  expect(words()).not.toContain(stoolLines.white);
  await act(async () => chips("Texture")!.props.onChange("seedy"));
  await act(async () => field("Notes")!.props.onChange("After the bottle"));
  await act(async () => button("Choose photos")!.props.onPress());
  expect(scope.pickPhotos.mock.calls[0][0]).toMatchObject({ mediaTypes: ["images"] });
  expect(all("ExpoImage")).toHaveLength(1);
  expect(button("Remove attachment")).toBeDefined();
  await settle();
  expect(account.state.drafts[diaperDetailsSlot("a")]).toMatchObject({ child_id: "a", files: [photo] });
  await act(async () => footer().props.onPress());
  await act(async () => { await account.drain(); });
  expect(saves()).toHaveLength(1);
  expect(saves()[0].files).toEqual([photo]);
  expect(saves()[0].record).toMatchObject({ kind: "diaper", child_id: "a", occurred_at: earlier, body: "After the bottle",
    data: { type: "dirty", color: "yellow", texture: "seedy" } });
  expect(saves()[0].record.data).not.toHaveProperty("attachment_ids");
  expect(account.state.drafts[diaperDetailsSlot("a")]).toBeUndefined();
  expect(account.state.todayPending ?? []).toEqual([]);
  // Back where she tapped it (Today, Tracker's day, or under Add), with Undo.
  expect(scope.back).toHaveBeenCalledOnce();
  expect(scope.dismiss).not.toHaveBeenCalled();
  expect(scope.toast.mock.calls.at(-1)![1]).toMatchObject({ label: "Undo" });
  // A second tap on Save, as it leaves, saves nothing more.
  await act(async () => footer()?.props.onPress());
  await act(async () => { await account.drain(); });
  expect(saves()).toHaveLength(1);
});

it("asks for Pee, Poo, Both or Dry before saving, and never a time still to come", async () => {
  const account = setup();
  await open(route("a", "2026-11-04T12:00:00.000Z"));
  await act(async () => footer().props.onPress());
  expect(scope.toast).toHaveBeenCalledWith("Choose Pee, Poo, Both or Dry.");
  await act(async () => chips("Diaper")!.props.onChange("wet"));
  await act(async () => footer().props.onPress());
  await act(async () => { await account.drain(); });
  // The future time was held to now when it opened.
  expect(saves()[0].record).toMatchObject({ occurred_at: now.toISOString(), data: { type: "wet" } });
});

it("keeps her draft when the camera is off, and says how to go on", async () => {
  const account = setup();
  scope.permission.mockResolvedValue({ granted: false });
  await open(route());
  await act(async () => chips("Diaper")!.props.onChange("dirty"));
  await act(async () => button("Take photo")!.props.onPress());
  expect(scope.camera).not.toHaveBeenCalled();
  expect(scope.toast).toHaveBeenCalledWith("Camera access is off. You can enable it in Settings or choose an existing photo.");
  await settle();
  expect(account.state.drafts[diaperDetailsSlot("a")]).toMatchObject({ child_id: "a", data: { type: "dirty" }, files: [] });
  expect(account.state.outbox).toEqual([]);
});

it("offers a caregiver the details with no photo controls or photo words", async () => {
  const account = setup({}, [{ id: "a", name: "Ana", revision: 1, space_id: "fam" }]);
  account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "caregiver", generation: 1 }] };
  await open(route());
  expect(all("Section").filter((node) => node.props.title === "Photos")).toHaveLength(0);
  expect(button("Take photo")).toBeUndefined();
  expect(button("Choose photos")).toBeUndefined();
  expect(words().some((text) => /photo/i.test(text))).toBe(false);
  expect(field("Notes")).toBeDefined();
  await act(async () => chips("Diaper")!.props.onChange("dirty"));
  await act(async () => footer().props.onPress());
  await act(async () => { await account.drain(); });
  expect(saves()).toHaveLength(1);
  expect(saves()[0]).toMatchObject({ space_id: "fam", files: [], record: { kind: "diaper", child_id: "a" } });
});

it("tells a family's parent who sees the photos before saving", async () => {
  const account = setup({}, [{ id: "a", name: "Ana", revision: 1, space_id: "fam" }]);
  account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
    { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
  await open(route());
  expect(words()).toContain("Both parents see these photos. Caregivers don’t.");
});

it("never takes over or moves a draft already kept: Edit's own, or another baby's", async () => {
  const kept = (id: string, child: string): EditorDraft => ({ id, kind: "diaper", title: "", body: "Kept", child_id: child, occurred_at: "2026-11-04T08:00:00.000Z", data: { type: "wet" }, files: [] });
  const account = setup({ "new:diaper": kept("edit", "a"), [diaperDetailsSlot("b")]: kept("bea", "b") });
  await open(route("a"));
  await act(async () => chips("Diaper")!.props.onChange("dirty"));
  await act(async () => footer().props.onPress());
  await act(async () => { await account.drain(); });
  expect(saves()).toHaveLength(1);
  expect(saves()[0].record).toMatchObject({ child_id: "a", occurred_at: earlier, body: "" });
  expect(saves()[0].record.id).not.toBe("edit");
  expect(account.state.drafts["new:diaper"]).toEqual(kept("edit", "a"));
  expect(account.state.drafts[diaperDetailsSlot("b")]).toEqual(kept("bea", "b"));
});

it("opens one she left for this baby as she left it, its own time and all, and says so", async () => {
  const left: EditorDraft = { id: "left", kind: "diaper", title: "", body: "Half done", child_id: "a", occurred_at: "2026-11-04T08:00:00.000Z", data: { type: "dirty" }, files: [photo] };
  const account = setup({ [diaperDetailsSlot("a")]: left });
  await open(route("a"));
  expect(field("Notes")!.props.value).toBe("Half done");
  expect(words().some((text) => text.startsWith("Your unfinished diaper from") && text.includes("is open as you left it"))).toBe(true);
  await act(async () => footer().props.onPress());
  await act(async () => { await account.drain(); });
  expect(saves()).toHaveLength(1);
  expect(saves()[0].record).toMatchObject({ id: "left", occurred_at: left.occurred_at, body: "Half done" });
});

it("doesn't move a draft in this baby's slot that says it's for someone else", async () => {
  const odd: EditorDraft = { id: "odd", kind: "diaper", title: "", body: "Bea's", child_id: "b", occurred_at: earlier, data: { type: "wet" }, files: [] };
  const account = setup({ [diaperDetailsSlot("a")]: odd });
  await open(route("a"));
  expect(words()).toContain("This unfinished diaper isn’t for this baby. Discard it to start a new one.");
  expect(button("Discard this draft")).toBeDefined();
  await settle();
  expect(account.state.drafts[diaperDetailsSlot("a")]).toEqual(odd);
  expect(account.state.outbox).toEqual([]);
});

it("starts nothing for a baby no longer on the account, and never picks another", async () => {
  const account = setup({}, [{ id: "b", name: "Bea", revision: 1 }]);
  await open(route("a"));
  expect(words()).toContain("That baby’s profile isn’t on this account now, so nothing can be logged for them here. Nothing has changed.");
  expect(footer).toBeDefined();
  await settle();
  expect(account.state.drafts).toEqual({});
  expect(account.state.outbox).toEqual([]);
});

it("lets an empty page go on Back, keeping nothing", async () => {
  const account = setup();
  await open(route());
  await settle();
  await act(async () => renderer!.unmount());
  renderer = undefined;
  await act(async () => { await account.drain(); });
  expect(account.state.drafts).toEqual({});
  expect(account.state.outbox).toEqual([]);
});

it("keeps what she chose on Back, for that baby, to finish later", async () => {
  const account = setup();
  await open(route());
  await act(async () => chips("Diaper")!.props.onChange("dirty"));
  await act(async () => button("Choose photos")!.props.onPress());
  await act(async () => renderer!.unmount());
  renderer = undefined;
  await act(async () => { await account.drain(); });
  expect(account.state.drafts[diaperDetailsSlot("a")]).toMatchObject({ child_id: "a", occurred_at: earlier, data: { type: "dirty" }, files: [photo] });
  expect(account.state.outbox).toEqual([]);
});

it("queues the photo and diaper together offline and distinguishes identical names", async () => {
  const account = setup({}, twins.map(c => ({ ...c, name: "Ana" })));
  account.online = false;
  await open(route("b"));
  expect(words().some(line => line.includes("Profile 2"))).toBe(true);
  await act(async () => chips("Diaper")!.props.onChange("wet"));
  await act(async () => button("Choose photos")!.props.onPress());
  await settle();
  await act(async () => footer().props.onPress());
  await act(async () => { await account.drain(); });
  expect(saves()).toHaveLength(1);
  expect(saves()[0]).toMatchObject({ files: [photo], record: { child_id: "b", data: { type: "wet" } } });
});

it.each(["removed", "caregiver"])("blocks a pending photo save after access changes to %s", async change => {
  const account = setup({}, [{ ...twins[0], space_id: "fam" }]);
  const personal = { id: "me", kind: "personal", role: "owner", generation: 1 };
  const family = { id: "fam", kind: "family", role: "parent", generation: 1 };
  const boot = { ...account.state.bootstrap, personal_space_id: "me", spaces: [personal, family] };
  account.state.bootstrap = boot;
  await open(route());
  await act(async () => chips("Diaper")!.props.onChange("dirty"));
  await act(async () => button("Choose photos")!.props.onPress());
  await settle();
  const save = footer().props.onPress;
  account.state = { ...account.state, bootstrap: change === "removed" ? { ...boot, children: [twins[1]], spaces: [personal] }
    : { ...boot, spaces: [personal, { ...family, role: "caregiver" }] } };
  await act(async () => save());
  await act(async () => { await account.drain().catch(() => {}); renderer!.update(<Edit />); });
  expect(saves()).toHaveLength(0);
  expect(button("Choose photos")).toBeUndefined();
  expect(all("ExpoImage")).toHaveLength(0);
  expect(scope.back).not.toHaveBeenCalled();
});

it("removes a prepared image if the baby disappears while the picker is open", async () => {
  const account = setup();
  await open(route());
  files.preserveFile.mockImplementationOnce(async () => {
    account.state.bootstrap = { ...account.state.bootstrap, children: [twins[1]] };
    return photo;
  });
  await act(async () => button("Choose photos")!.props.onPress());
  expect(files.removeLocal).toHaveBeenCalledWith("parent", photo.uri);
  expect(account.state.drafts[diaperDetailsSlot("a")]?.files ?? []).toEqual([]);
  expect(saves()).toHaveLength(0);
});

it("rejects an oversized image before it can hold up a diaper offline", async () => {
  const account = setup();
  await open(route());
  await act(async () => chips("Diaper")!.props.onChange("wet"));
  files.preserveFile.mockResolvedValueOnce({ ...photo, size: 9 * 1024 * 1024 });
  await act(async () => button("Choose photos")!.props.onPress());
  expect(scope.toast).toHaveBeenCalledWith(expect.stringContaining("over 8 MB"));
  await settle();
  expect(account.state.drafts[diaperDetailsSlot("a")]).toMatchObject({ data: { type: "wet" }, files: [] });
});

it.each(["new generation", "removed baby", "changed space"])("lets a parent discard only the blocked draft after %s", async reason => {
  const slot = diaperDetailsSlot("a"), other = diaperDetailsSlot("b");
  const kept: EditorDraft = { id: "left", kind: "diaper", child_id: "a", title: "", body: "Private", occurred_at: earlier,
    generation: 1, data: { type: "dirty" }, files: [photo] };
  const sibling = { ...kept, id: "other", child_id: "b", files: [], body: "Sibling",
    generation: reason === "new generation" ? 2 : 1, space_id: reason === "changed space" ? "me" : undefined };
  const account = setup({ [slot]: kept, [other]: sibling }, reason === "removed baby" ? [twins[1]] : twins);
  if (reason === "new generation") account.state.bootstrap.generation = 2;
  if (reason === "changed space") Object.assign(account.state.bootstrap, {
    children: [{ ...twins[0], space_id: "fam" }, { ...twins[1], space_id: "me" }], personal_space_id: "me",
    spaces: [{ id: "me", kind: "personal", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }],
  });
  await open(route());
  await settle();
  expect(all("ExpoImage")).toHaveLength(0);
  expect(account.state.drafts[slot]).toEqual(kept);
  await act(async () => button("Discard this draft")!.props.onPress());
  const actions = scope.alert.mock.calls.at(-1)![2];
  expect(actions[0].style).toBe("cancel");
  expect(account.state.drafts[slot]).toEqual(kept);
  await act(async () => { actions[1].onPress(); await account.drain(); });
  expect(account.state.drafts).toEqual({ [other]: sibling });
  expect(scope.back).toHaveBeenCalledOnce();
  expect(saves()).toHaveLength(0);
  await act(async () => renderer!.unmount());
  renderer = undefined;
  await open(route("b"));
  expect(field("Notes")!.props.value).toBe("Sibling");
  if (reason !== "removed baby") {
    await act(async () => renderer!.unmount());
    renderer = undefined;
    await open(route());
    expect(chips("Diaper")!.props.value).toBe("");
    expect(all("ExpoImage")).toHaveLength(0);
  }
});

it("keeps only the details she chose through an untouched reopen and Back, but no blank draft", async () => {
  const account = setup(), key = diaperDetailsSlot("a");
  await open(route());
  await settle();
  expect(account.state.drafts[key]).toBeUndefined();
  await act(async () => chips("Diaper")!.props.onChange("dirty"));
  await act(async () => chips("Color")!.props.onChange("yellow"));
  await act(async () => chips("Texture")!.props.onChange("seedy"));
  await settle();
  const left = account.state.drafts[key];
  expect(left.data).toMatchObject({ type: "dirty", color: "yellow", texture: "seedy" });
  await act(async () => renderer!.unmount());
  await open(route());
  await settle();
  expect(account.state.drafts[key]).toEqual(left);
  await act(async () => renderer!.unmount());
  await account.drain();
  expect(account.state.drafts[key]).toEqual(left);
});

const pictured = (count: number): EditorDraft => ({
  id: "left", kind: "diaper", title: "", body: "", child_id: "a", occurred_at: earlier, data: { type: "wet" },
  files: Array.from({ length: count }, (_, i) => ({ ...photo, id: "photo-" + i, uri: "file:///kept/" + i + ".jpg" })),
});

it("offers the last free place, refuses another pick and queues all 20 photos together", async () => {
  const account = setup({ [diaperDetailsSlot("a")]: pictured(19) });
  await open(route());
  await act(async () => button("Choose photos")!.props.onPress());
  expect(scope.pickPhotos.mock.calls[0][0].selectionLimit).toBe(1);
  await act(async () => button("Take photo")!.props.onPress());
  expect(scope.camera).not.toHaveBeenCalled();
  expect(scope.toast).toHaveBeenCalledWith(expect.stringContaining("up to 20 photos"));
  await act(async () => footer().props.onPress());
  await account.drain();
  expect(saves()[0].files).toHaveLength(20);
});

it("keeps an oversized restored diaper for correction instead of queuing an unsyncable record", async () => {
  const key = diaperDetailsSlot("a"), account = setup({ [key]: pictured(21) });
  await open(route());
  await act(async () => footer().props.onPress());
  await settle();
  expect(scope.toast).toHaveBeenCalledWith(expect.stringContaining("Remove extra photos"));
  expect(saves()).toHaveLength(0);
  expect(account.state.drafts[key].files).toHaveLength(21);
});

describe("a log's Add a photo (its long press), on a saved entry", () => {
  const juniper = [{ id: "j", name: "Juniper", revision: 1, birth_date: "2026-10-01", space_id: "fam" }];
  const saved = (kind: BabyRecord["kind"], data: BabyRecord["data"]): BabyRecord =>
    ({ ...optimisticRecord({ id: `saved-${kind}`, kind, title: "", body: "", child_id: "j", occurred_at: earlier, data }), revision: 2, space_id: "fam", generation: 1 });
  function family(role: "parent" | "caregiver", records: BabyRecord[], drafts: Record<string, EditorDraft> = {}) {
    const account = setup(drafts, juniper, records);
    account.state.bootstrap = { ...account.state.bootstrap, personal_space_id: "me", spaces: [
      { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role, generation: 1 }] };
    return account;
  }
  /** Past the page's own arrival (1.2 s without a transitionEnd), when the picker may open. */
  const arrive = () => act(async () => { vi.advanceTimersByTime(1300); await scope.account.drain(); });

  it("opens her photos once the page is in, for a diaper, a spit-up and a bottle, with room for 20", async () => {
    for (const record of [saved("diaper", { type: "wet" }), saved("spit_up", { type: "spit_up" }), saved("feeding", { method: "bottle", amount: 4, unit: "oz" })]) {
      scope.pickPhotos.mockClear();
      family("parent", [record]);
      await open({ id: record.id, kind: record.kind, photo: "1" });
      // Not over a page still sliding in: iOS drops the picker (#989).
      expect(scope.pickPhotos).not.toHaveBeenCalled();
      await arrive();
      expect(scope.pickPhotos).toHaveBeenCalledTimes(1);
      expect(scope.pickPhotos.mock.calls[0][0]).toMatchObject({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 20 });
      await act(async () => renderer?.unmount()); renderer = undefined;
    }
  });

  it("opens nothing for a nursing feed, for a caregiver, or without being asked", async () => {
    family("parent", [saved("feeding", { method: "breast" })]);
    await open({ id: "saved-feeding", kind: "feeding", photo: "1" });
    await arrive();
    await act(async () => renderer?.unmount()); renderer = undefined;
    family("caregiver", [saved("diaper", { type: "wet" })]);
    await open({ id: "saved-diaper", kind: "diaper", photo: "1" });
    await arrive();
    await act(async () => renderer?.unmount()); renderer = undefined;
    family("parent", [saved("diaper", { type: "wet" })]);
    await open({ id: "saved-diaper", kind: "diaper" });
    await arrive();
    expect(scope.pickPhotos).not.toHaveBeenCalled();
    // The same diaper, asked, is the parent's to add to.
    await act(async () => renderer?.unmount()); renderer = undefined;
    family("parent", [saved("diaper", { type: "wet" })]);
    await open({ id: "saved-diaper", kind: "diaper", photo: "1" });
    await arrive();
    expect(scope.pickPhotos).toHaveBeenCalledTimes(1);
  });

  it("opens them once: the page mounted again on the same route doesn't open them again", async () => {
    const record = saved("diaper", { type: "wet" });
    family("parent", [record]);
    await open({ id: record.id, kind: "diaper", photo: "1" });
    await arrive();
    expect(scope.pickPhotos).toHaveBeenCalledTimes(1);
    expect(scope.params).toEqual({ id: record.id, kind: "diaper" });
    await act(async () => renderer?.unmount());
    await act(async () => { renderer = TestRenderer.create(<Edit />); });
    await act(async () => { await scope.account.drain(); });
    await arrive();
    expect(scope.pickPhotos).toHaveBeenCalledTimes(1);
  });

  it("opens nothing on a copy this phone holds only in part, with a draft she left or without", async () => {
    const record = saved("diaper", { type: "wet" }), partial = { ...record, cache_partial: true };
    // Cached in part: the page reads it whole, but the long press asked of the part.
    const account = family("parent", [partial]);
    account.api.record.mockResolvedValue(record);
    await open({ id: record.id, kind: "diaper", photo: "1" });
    await arrive();
    await act(async () => renderer?.unmount()); renderer = undefined;
    // A draft she left over a copy held in part.
    family("parent", [partial], { [`record:${record.id}`]: { ...record, existing: true, files: [] } });
    await open({ id: record.id, kind: "diaper", photo: "1" });
    await arrive();
    expect(scope.pickPhotos).not.toHaveBeenCalled();
  });

  it("opens nothing when she's become a caregiver since the page was drawn", async () => {
    const record = saved("diaper", { type: "wet" }), account = family("parent", [record]),
      parent = account.state, caregiver = { ...parent, bootstrap: { ...parent.bootstrap, spaces: parent.bootstrap.spaces.map((space: { id: string }) =>
        space.id === "fam" ? { ...space, role: "caregiver" } : space) } };
    // What the page drew from says parent; the account as it is now says caregiver.
    account.latest = () => caregiver;
    await open({ id: record.id, kind: "diaper", photo: "1" });
    await arrive();
    expect(scope.pickPhotos).not.toHaveBeenCalled();
  });

  it("adds to the draft she left for it, counting the photos already on that draft", async () => {
    const record = saved("diaper", { type: "dirty" }),
      left: EditorDraft = { ...record, existing: true, body: "Kept note", files: Array.from({ length: 18 }, (_, i) => ({ ...photo, id: `kept-${i}` })) };
    family("parent", [record], { [`record:${record.id}`]: left });
    await open({ id: record.id, kind: "diaper", photo: "1" });
    await arrive();
    expect(field("Notes")!.props.value).toBe("Kept note");
    expect(scope.pickPhotos.mock.calls[0][0].selectionLimit).toBe(2);
  });
});

it("asks before a second dose from the editor too, where Ask's Edit and a medicine link end", async () => {
  const dose = { ...optimisticRecord({ id: "new-dose", kind: "medicine", title: "Tylenol", body: "", child_id: "a", occurred_at: now.toISOString(), data: { name: "Tylenol" } }), files: [] } as unknown as EditorDraft,
    given = { ...optimisticRecord({ id: "given", kind: "medicine", title: "tylenol", body: "", child_id: "a", occurred_at: earlier, data: { name: "tylenol" } }), revision: 1 };
  setup({ "ask:1": dose }, twins, [given]);
  let answer = "Don’t log";
  scope.alert.mockImplementation((_title: string, _words: string, buttons: { text: string; onPress: () => void }[]) => buttons.find((one) => one.text === answer)?.onPress());
  await open({ draft: "ask:1", kind: "medicine" });
  const save = () => act(async () => { await footer().props.onPress(); await scope.account.drain(); });
  await save();
  expect(scope.alert.mock.calls[0].slice(0, 2)).toEqual(["Logged 20\u00A0min ago.", "Log another dose of Tylenol?"]);
  expect(saves()).toHaveLength(0);
  expect(scope.back).not.toHaveBeenCalled();
  answer = "Log another dose";
  await save();
  expect(saves()).toMatchObject([{ record: { kind: "medicine", title: "Tylenol" } }]);
});

/** A saved log's form, as Edit opens it. */
const savedLog = (kind: BabyRecord["kind"], data: BabyRecord["data"]): BabyRecord => ({ id: "log", kind, title: "", body: "", child_id: "a", occurred_at: earlier, data, revision: 2, created_at: "", updated_at: "" });
const order = () => renderer!.root.findAll((node) => ["DateField", "Chips", "Field"].includes(String(node.type))).map((node) => node.props.label);
it.each([
  ["a bottle", "feeding", { method: "bottle", amount: 60, unit: "ml" }, "Date and time"],
  ["a finished breast feed", "feeding", { method: "breast", side: "left", end_at: "2026-11-04T09:55:00.000Z" }, "Started"],
  ["a sleep", "sleep", { end_at: "2026-11-04T09:55:00.000Z" }, "Sleep started"],
  ["a diaper", "diaper", { type: "wet" }, "Date and time"],
] as const)("edits %s with its time first, once, and says a draft is saved only after a change", async (_name, kind, data, label) => {
  setup({}, twins, [savedLog(kind, data)]);
  await open({ id: "log", kind });
  await settle();
  expect(order()[0]).toBe(label);
  expect(order().filter((one) => one === label)).toHaveLength(1);
  if (kind === "sleep") expect(order()[1]).toBe("Sleep ended");
  const subtitle = () => all("Screen")[0].props.subtitle;
  expect(subtitle()).toBe("Your draft stays here while you write.");
  await act(async () => all("DateField")[0].props.onChange("2026-11-04T09:30:20.000Z"));
  await settle();
  expect(subtitle()).toBe("Draft saved privately on this device.");
  await act(async () => footer().props.onPress());
  await act(async () => { await scope.account.drain(); });
  expect(saves()[0].record.occurred_at.slice(0, 16)).toBe("2026-11-04T09:30");
});
it("keeps the first field where it is when a saved breast feed becomes a bottle (UI-07)", async () => {
  setup({}, twins, [savedLog("feeding", { method: "breast", side: "left", end_at: "2026-11-04T09:55:00.000Z" })]);
  await open({ id: "log", kind: "feeding" });
  expect(order().slice(0, 2)).toEqual(["Started", "Who is this for?"]);
  await act(async () => chips("Feeding method")!.props.onChange("bottle"));
  expect(order().slice(0, 2)).toEqual(["Date and time", "Who is this for?"]);
});
it("asks for a new log's details first, its time after them", async () => {
  setup();
  await open({ kind: "diaper" });
  expect(order().indexOf("Date and time")).toBeGreaterThan(order().indexOf("Diaper"));
});
it("shows the start \"It just ended\" works out, and none while there's no length, with the fixes still drawn (UI-07)", async () => {
  setup({}, twins, [savedLog("feeding", { method: "breast", side: "left", duration_minutes: 2 })]);
  await open({ id: "log", kind: "feeding" });
  const started = () => all("DateField")[0].props;
  await act(async () => started().onChange("2026-11-04T09:58:40.000Z"));
  // A care log's start is kept to the minute.
  expect(started()).toMatchObject({ label: "Started", value: "2026-11-04T09:58:00.000Z", keepsSteps: true });
  await act(async () => button("It just ended")!.props.onPress());
  expect(started()).toMatchObject({ label: "Started", value: null, keepsSteps: true });
  await act(async () => renderer!.root.findAll((node) => node.props.accessibilityLabel === "15 minutes")[0].props.onPress());
  expect(started().value).toBe("2026-11-04T09:45:00.000Z");
  await act(async () => footer().props.onPress());
  await act(async () => { await scope.account.drain(); });
  expect(saves()[0].record).toMatchObject({ occurred_at: "2026-11-04T09:45:00.000Z", data: { duration_minutes: 15 } });
});
it("keeps a timed feed's pauses and end when only its start is corrected", async () => {
  const actions = [{ id: "1", at: earlier, action: "start", side: "left" }, { id: "2", at: "2026-11-04T09:45:00.000Z", action: "pause" }, { id: "3", at: "2026-11-04T09:50:00.000Z", action: "resume" }, { id: "4", at: "2026-11-04T09:55:00.000Z", action: "finish" }];
  setup({}, twins, [savedLog("feeding", { method: "breast", state: "finished", side: "left", end_at: "2026-11-04T09:55:00.000Z", duration_minutes: 10, actions } as never)]);
  await open({ id: "log", kind: "feeding" });
  await act(async () => all("DateField")[0].props.onChange("2026-11-04T09:35:00.000Z"));
  await act(async () => footer().props.onPress());
  await act(async () => { await scope.account.drain(); });
  expect(saves()[0].record).toMatchObject({ occurred_at: "2026-11-04T09:35:00.000Z", data: { end_at: "2026-11-04T09:55:00.000Z", duration_minutes: 15 } });
});
