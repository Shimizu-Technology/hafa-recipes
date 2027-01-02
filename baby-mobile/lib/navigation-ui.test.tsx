import React, { useEffect } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  fontScale: 1, width: 390, ask: {} as any, keyboard: {} as Record<string, () => void>, removed: [] as string[],
  params: {} as Record<string, string>, stack: [] as any[], baby: null as any, views: [] as any[], picker: null as any, toasts: [] as any[], hidden: [] as string[], childFilter: null as any,
  /** Every search Journal's field and its history were drawn with, render by render. */
  searched: [] as string[], histories: [] as string[],
  /** What Saved's list has loaded, and whether there's more. */
  history: {} as any,
}));
vi.mock("@/lib/weekly-content", () => import("./weekly-content"));
vi.mock("@/lib/waiting-shares", () => ({ confirmSignOut: (signOut: () => void) => signOut(), waitingShareCount: async () => 0, removedWarning: () => "" }));
vi.mock("@/lib/care-widget", () => ({ careTapCount: () => 0 }));
vi.mock("@/lib/share-session-state", () => ({ revokeShareSession: vi.fn() }));
vi.mock("@/lib/account-deletion", () => ({ confirmAccountDeletion: vi.fn() }));
vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  RefreshControl: "RefreshControl", View: "View", Image: "Image", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", TextInput: "TextInput", Modal: "Modal", Share: { share: vi.fn(async () => ({})) },
  ActivityIndicator: "ActivityIndicator", InputAccessoryView: "InputAccessoryView", KeyboardAvoidingView: "KeyboardAvoidingView",
  Platform: { OS: "ios" }, Keyboard: { dismiss: vi.fn(), metrics: () => undefined, addListener: (event: string, fn: () => void) => { mock.keyboard[event] = fn; return { remove() { mock.removed.push(event); } }; } }, Alert: { alert: vi.fn() },
  useColorScheme: () => "light", useWindowDimensions: () => ({ fontScale: mock.fontScale, height: 844, width: mock.width }),
  AccessibilityInfo: { isReduceMotionEnabled: async () => true, isScreenReaderEnabled: async () => false, announceForAccessibility: vi.fn(), addEventListener: () => ({ remove() {} }) },
  Easing: { bezier: vi.fn() }, Animated: {
    Value: class { setValue() {} stopAnimation() {} interpolate() { return 0; } }, createAnimatedComponent: () => "AnimatedPressable", View: "AnimatedView",
    timing: () => ({}), parallel: () => ({ start() {} }),
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView", useSafeAreaInsets: () => ({ top: 62, bottom: 34, left: 0, right: 0 }) }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Icon", MaterialCommunityIcons: "CareIcon" }));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("expo-router", () => ({
  Redirect: "Redirect",
  Stack: { Screen: ({ options }: any) => options?.headerRight?.() ?? options?.unstable_headerRightItems?.()[0]?.element ?? null },
  useLocalSearchParams: () => mock.params,
  useNavigationContainerRef: () => ({ getRootState: () => ({ routes: mock.stack.map((route) => ({ name: String(route.pathname).replace(/^\//, "") })) }) }),
  useFocusEffect: (callback: () => void) => useEffect(callback, [callback]),
  router: {
    push: (route: any) => { mock.stack.push(route); mock.params = route.params ?? {}; },
    navigate: (route: any) => { if (mock.stack.at(-1) !== route) mock.stack.push(route); },
    canGoBack: () => mock.stack.length > 1,
    back: () => { mock.stack.pop(); mock.params = mock.stack.at(-1)?.params ?? {}; },
    replace: (route: any) => { mock.stack[mock.stack.length - 1] = route; },
    dismissTo: (path: string) => { mock.stack.length = mock.stack.findIndex((route) => route.pathname === path) + 1; },
    setParams: (params: Record<string, string | undefined>) => { mock.params = { ...mock.params, ...params } as Record<string, string>; const top = mock.stack.at(-1); if (top) top.params = mock.params; },
  },
}));
vi.mock("../components/brand-mark", () => ({ BrandMark: "BrandMark" }));
vi.mock("@/lib/input-purpose", () => ({ inputTraits: () => ({}) }));
vi.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true, NavigationContext: React.createContext(undefined) }));
vi.mock("@/lib/ask-sources", async () => await import("./ask-sources"));
vi.mock("@/lib/models", async () => await import("./models"));
vi.mock("@/lib/ai-consent", () => ({ ASK_CONSENT_BODY: "", ASK_UPDATE_TITLE: "", acknowledgeAsk: vi.fn(), needsAskAcknowledgment: () => false, needsSearchAgeChoice: () => false, ensureAiConsent: async () => true }));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/components/child-filter", () => ({ ChildFilter: (props: any) => { mock.childFilter = props; return null; }, everyBaby: "all" }));
vi.mock("@/components/sync-status", () => ({ SyncStatus: (props: { reserve?: boolean }) => React.createElement("SyncStatus", props) }));
vi.mock("@/components/motion", () => ({ Swell: ({ children }: { children: React.ReactNode }) => children, FadeUp: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/record-row", () => ({ RecordRow: "RecordRow", kindIcon: {} }));
// Care logs' rows carry the long-press menu (row-menu.test.tsx); here they're the plain row.
vi.mock("../components/row-menu", () => ({ RecordMenuRow: "RecordRow" }));
vi.mock("@/components/private-attachment", () => ({ PrivateAttachment: "PrivateAttachment" }));
vi.mock("@/components/share-toggle", () => ({ ShareToggle: () => null }));
vi.mock("@/components/source-content", async () => ({ ...(await import("../components/source-content")), SourceContent: "SourceContent" }));
vi.mock("./use-dictation", () => ({ useDictation: () => ({ state: { phase: "idle", takes: [], current: 0, levels: [], nearCeiling: false, sendAfter: false }, available: false }) }));
vi.mock("../components/dictation-bar", () => ({ DictationBar: "DictationBar", MicButton: "MicButton" }));
vi.mock("@/lib/use-ask-session", () => ({ askDraftKey: (context: unknown, conversation?: string) => JSON.stringify([context, conversation ?? null]), useAskSession: (record_id: string) => ({
  context: { scope: "all", record_id, child_id: null }, focusedTitle: "Saved source", question: "", messages: [],
  history: [], showHistory: false, resolving: false, busy: false, error: "", openHistory() {}, ...mock.ask,
}) }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/feed-reducer", () => import("./feed-reducer"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/history", () => import("./history"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/components/more-logs", () => ({ MoreLogs: () => null }));
vi.mock("@/lib/chat-citations", () => import("./chat-citations"));
vi.mock("@/components/header-search", async () => {
  const real = await import("../components/header-search");
  return { ...real, HeaderSearch: (props: any) => (mock.searched.push(props.value), React.createElement(real.HeaderSearch, props)) };
});
vi.mock("./use-history-page", async () => {
  const real = await vi.importActual<typeof import("./use-history-page")>("./use-history-page");
  return { useHistoryPage: (filter: string, q: string, child?: string | null) => (mock.histories.push(q), real.useHistoryPage(filter, q, child)) };
});
vi.mock("@/components/tab-stack", () => import("../components/tab-stack"));
vi.mock("@/components/ui", async () => ({ ...(await import("../components/ui")), useToast: () => (message: string, action?: unknown) => { mock.toasts.push([message, action]); return () => mock.hidden.push(message); } }));
vi.mock("@/components/disclosure", () => import("../components/disclosure"));
vi.mock("./ai-consent", () => ({ ensureAiConsent: async () => true }));
vi.mock("../components/ask-changes", () => ({ AskChanges: "AskChanges" }));
vi.mock("@/components/ask-screen", () => import("../components/ask-screen"));
vi.mock("@/components/visit-sections", () => ({ LinkQuestions: "LinkQuestions", RecordVisit: "RecordVisit" }));
vi.mock("../components/visit-sections", () => ({ RecordVisit: "RecordVisit" }));
vi.mock("@/lib/source-title", () => import("./source-title"));
vi.mock("@/lib/use-library-history", () => ({ useLibraryHistory: (view: { kind: string }, enabled = true) => (enabled && mock.views.push(view), {
  rows: mock.baby.records.filter((record: any) => record.kind === view.kind), loading: false, error: "", more: false,
  refresh: () => {}, loadMore: async () => {}, ...(view.kind === "source" ? mock.history : {}),
}) }));
vi.mock("@/lib/categories", () => import("./categories"));
vi.mock("@/components/category-picker", () => ({ CategoryPicker: (props: any) => (mock.picker = props, null) }));
vi.mock("@/components/import-updates", () => ({ ImportUpdates: () => null }));
vi.mock("@/components/tips", () => import("../components/tips"));
vi.mock("@/components/timing-editor", () => import("../components/timing-editor"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/suggestions", () => import("./suggestions"));
vi.mock("@/lib/care-glance", () => import("./care-glance"));
vi.mock("@/components/saved-post-row", () => import("../components/saved-post-row"));
vi.mock("@/components/source-recovery", () => import("../components/source-recovery"));
vi.mock("@/lib/spaces", () => import("./spaces"));
import Library from "../app/(tabs)/library";
import Journal, { JournalContent } from "../app/journal";
import CareHistory from "../app/care-history";
import CareLogs from "../app/care-logs";
import { expectNothingAboveMoves } from "./expect-ui07";
import RecordDetail from "../app/record/[id]";
import { undoneHere } from "./undone-here";
import { Grouped, Notice, Row, Screen } from "../components/ui";
import AskEntry from "../app/ask-entry";
import AskTab from "../app/(tabs)/ask/index";
import { ApiError } from "./api";
import { emptyState, optimisticRecord, type BabyRecord } from "./models";
import { getDockedFooterHeight } from "./bottom-overlay";
import { recordMenuTitle } from "../components/record-menu";
import { clearSearches, pruneSearches } from "./journal-search";
import { profileToday } from "./timing";
import { CareActions, HeaderIconButton, TabActions } from "../components/tab-stack";
let renderer: ReactTestRenderer | undefined;
const row = (id: string, kind: "journal" | "feeding" | "question" | "source" | "sleep") => optimisticRecord({
  id, kind, title: id, body: `Observation ${id}`, child_id: null, data: {}, occurred_at: "2026-10-30T00:00:00Z",
});
async function mount(element: React.ReactElement) { await act(async () => { renderer = create(element); }); }
/** Opens a Disclosure, which is a plain Pressable. */
async function expand(label: string) {
  const target = renderer!.root.findAllByType("Pressable" as React.ElementType).find(n => n.props.accessibilityLabel === label);
  expect(target, label).toBeDefined();
  await act(async () => target!.props.onPress());
}
/** A chip, found again after each tap, for UI-07's expectNothingAboveMoves. */
const chip = (label: string) => (root: ReactTestRenderer["root"]) =>
  root.findAllByType("AnimatedPressable" as React.ElementType).find(n => n.props.accessibilityLabel === label);
async function press(label: string) {
  const target = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType)
    .find(n => n.props.accessibilityLabel === label || n.props.accessibilityLabel?.startsWith(label + ". "));
  expect(target, label).toBeDefined();
  await act(async () => target!.props.onPress());
}
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.params = {}; mock.stack = []; mock.views = []; mock.picker = null; mock.toasts = []; mock.hidden = []; mock.searched = []; mock.histories = []; mock.history = {};
  mock.fontScale = 1; mock.width = 390; mock.ask = {}; mock.keyboard = {}; mock.removed = [];
  const records = [row("Journal observation", "journal"), row("Bottle observation", "feeding"), row("Doctor question", "question"), row("Saved source", "source")];
  mock.baby = {
    owner: "owner", records, online: true, current: () => true, latest: () => mock.baby.state,
    state: { ...emptyState(), records, bootstrap: { generation: 1, children: [], profile: { timezone: "Pacific/Guam", ai_consent: true }, ai_available: true } },
    api: { lease: () => 1, assertLease() {}, records: async ({ kinds }: any) => ({ items: records.filter(r => kinds.includes(r.kind)), total: records.length, has_more: false }) },
    commit: async () => {},
  };
});
afterEach(async () => { if (renderer) await act(async () => renderer!.unmount()); renderer = undefined; vi.unstubAllGlobals(); });
it("shows active totals in feeding history, including both left segments around a pause", async () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 9, 30, 0, minutes)).toISOString();
  const feed = { ...row("feed", "feeding"), data: { method: "breast", side: "both", duration_minutes: 9, state: "finished",
    actions: [{ id: "s", action: "start", side: "left", at: at(0) }, { id: "p", action: "pause", at: at(3) },
      { id: "r", action: "resume", at: at(10) }, { id: "x", action: "switch", side: "right", at: at(12) },
      { id: "f", action: "finish", at: at(16) }] } };
  mock.baby.records = [feed];
  mock.baby.state = { ...mock.baby.state, records: [feed] };
  mock.params = { id: "feed" };
  await mount(<RecordDetail />);
  const words = renderer!.root.findAll(n => typeof n.props.children === "string").map(n => n.props.children);
  expect(words).toEqual(expect.arrayContaining(["Breastfeeding · Both sides · 9\u00A0min", "Left 05:00 · Right 04:00"]));
});
it("reads a sleep's times on the family's clock, as Tracker does", async () => {
  const sleep = { ...row("nap", "sleep"), data: { end_at: "2026-10-30T01:00:00Z" } };
  mock.baby.records = [sleep];
  mock.baby.state = { ...mock.baby.state, records: [sleep], bootstrap: { ...mock.baby.state.bootstrap, profile: { timezone: "Pacific/Kiritimati", ai_consent: true } } };
  mock.params = { id: "nap" };
  await mount(<RecordDetail />);
  const texts = renderer!.root.findAll((n) => n.props?.numeric === true).map((n) => [n.props.children].flat().join("")).join(" | ");
  expect(texts).toMatch(/Started.*2:00\sPM/);
  expect(texts).toMatch(/Ended.*3:00\sPM/);
});
it("opens a growth record's baby's chart from its page, and offers it nowhere else", async () => {
  const growth = { ...row("weighed", "feeding"), kind: "growth" as const, title: "Growth", body: "", child_id: "mia", data: { weight: 7.5, weight_unit: "lb" } };
  mock.baby.records = [growth];
  mock.baby.state = { ...mock.baby.state, records: [growth], bootstrap: { ...mock.baby.state.bootstrap, children: [{ id: "mia", name: "Mia", birth_date: "2026-10-01" }] } };
  mock.params = { id: "weighed" };
  await mount(<RecordDetail />);
  await press("Growth chart");
  expect(mock.stack.at(-1)).toEqual({ pathname: "/growth", params: { child: "mia" } });
  await act(async () => renderer!.unmount());
  mock.params = { id: "nap" };
  mock.baby.records = [row("nap", "sleep")];
  mock.baby.state = { ...mock.baby.state, records: mock.baby.records };
  await mount(<RecordDetail />);
  expect(renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).some((n) => String(n.props.accessibilityLabel).startsWith("Growth chart"))).toBe(false);
});
it("finishes a running sleep from its page the same way as End on Today: held while Undo shows, and Undo takes it back", async () => {
  const sleep = { ...row("nap", "sleep"), occurred_at: "2026-10-30T00:00:00Z", data: {} };
  mock.baby = { ...mock.baby, records: [sleep], state: { ...mock.baby.state, records: [sleep], outbox: [] }, sync: async () => undefined,
    commit: async (change: (state: any) => any) => { mock.baby.state = change(mock.baby.state); } };
  mock.params = { id: "nap" };
  await mount(<RecordDetail />);
  await press("Finish this sleep now");
  const [end] = mock.baby.state.outbox;
  expect(end).toMatchObject({ type: "save", sleep_end: true, record: { id: "nap" } });
  expect(Date.parse(end.hold_until) - Date.now()).toBeGreaterThan(8000);
  const [message, action] = mock.toasts.at(-1)!;
  expect(message).toBe("Sleep ended.");
  expect(action).toMatchObject({ label: "Undo" });
  await act(async () => { await action.onPress(); });
  expect(mock.baby.state.outbox).toEqual([]);
  expect(mock.toasts.at(-1)![0]).toBe("Undone.");
});
it("leaves with the entry when Undo takes back what she just saved, and otherwise says plainly it's gone", async () => {
  const bled = { ...row("bled", "feeding"), kind: "spit_up" as const, data: { type: "spit_up", size: "small", blood: true } };
  const open = async (gone: () => object, undone: boolean) => {
    mock.baby = { ...mock.baby, records: [bled], state: { ...mock.baby.state, records: [bled], outbox: [] },
      api: { ...mock.baby.api, record: async () => bled }, commit: async (change: (state: any) => any) => { mock.baby.state = change(mock.baby.state); } };
    mock.params = { id: "bled" }; mock.stack = [{ pathname: "/(tabs)/(today)" }, { pathname: "/record/[id]", params: mock.params }];
    await mount(<RecordDetail />);
    const go = async () => {
      mock.baby = { ...mock.baby, records: [], state: { ...mock.baby.state, records: [], ...gone() } };
      await act(async () => { renderer!.update(<RecordDetail />); });
    };
    await (undone ? undoneHere("bled", go) : go());
  };
  // The row goes, and the delete waits to be sent, so the service still has it.
  const deleting = () => ({ outbox: [{ id: "d", type: "delete", generation: 1, record: bled }] });
  const words = () => JSON.stringify(renderer!.toJSON());
  await open(deleting, false);
  expect(mock.stack).toHaveLength(2);
  expect(words()).toContain("This entry isn’t here any more.");
  expect(words()).not.toContain("Opening your");
  await act(async () => renderer!.unmount());
  // Its family's rows are being brought back: it stays, and says nothing's gone.
  await open(() => ({ changes: { cursor: {}, access: {}, resync: ["family"] } }), false);
  expect(mock.stack).toHaveLength(2);
  expect(words()).not.toContain("This entry isn’t here any more.");
  await act(async () => renderer!.unmount());
  await open(deleting, true);
  expect(mock.stack.map((route) => route.pathname)).toEqual(["/(tabs)/(today)"]);
});
it("sends Doctor questions to the one-page summary, for the selected baby", async () => {
  mock.params = { filter: "question" };
  await mount(<Journal />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  await press("Doctor summary");
  expect(mock.stack.at(-1)!.pathname).toBe("/doctor-summary");
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType).map(n => n.props.record.kind)).toEqual(["question"]);
});
it("rejects a late detail tap after private recovery replaces the checklist", async () => {
  const list = { ...row("week", "journal"), kind: "routine", data: { routine_type: "checklist", items: [{ id: "week:a", label: "Papers", done: false }] } };
  const copy = { ...list, id: "copy" };
  mock.baby.records = [list];
  mock.baby.state.records = [list];
  mock.baby.commit = async (write: (state: any) => any) => { mock.baby.state = write({ ...mock.baby.state, records: [copy] }); };
  mock.params = { id: list.id };
  await mount(<RecordDetail />);
  await act(async () => renderer!.root.findAll(n => n.props.label === "Papers" && typeof n.props.onPress === "function")[0].props.onPress());
  expect(mock.toasts.at(-1)![0]).toContain("This list changed");
  expect(mock.baby.state.outbox).toEqual([]);
});

describe("an entry's own words and failures", () => {
  it("says a failed change in a toast, with nothing new above what she tapped (UI-07, #1009)", async () => {
    const list = { ...row("bag", "journal"), kind: "routine" as const, data: { routine_type: "checklist" as const, items: [{ id: "a", label: "Diapers", done: false }] } };
    mock.baby = { ...mock.baby, records: [list], state: { ...mock.baby.state, records: [list] }, commit: async () => { throw Error("This phone is full. Free up some space and try again."); } };
    mock.params = { id: "bag" };
    await mount(<RecordDetail />);
    const before = renderer!.root.findAllByType(Notice).length;
    await act(async () => renderer!.root.findAll((n) => n.props.label === "Diapers" && typeof n.props.onPress === "function")[0]!.props.onPress());
    expect(mock.toasts.at(-1)![0]).toBe("This phone is full. Free up some space and try again.");
    expect(renderer!.root.findAllByType(Notice)).toHaveLength(before);
  });
  it("calls a category's post that isn't on this phone yet a saved post (#1029)", async () => {
    const category = { ...row("Tips", "journal"), kind: "collection" as const, data: { record_ids: ["not-here"] } };
    mock.baby = { ...mock.baby, records: [category], state: { ...mock.baby.state, records: [category] } };
    mock.params = { id: "Tips" };
    await mount(<RecordDetail />);
    expect(renderer!.root.findAll((n) => n.props.icon === "bookmark-outline" && typeof n.props.onPress === "function").map((n) => n.props.title)).toEqual(["Saved post"]);
  });
  it("names a doctor's instruction and an entry's photos in plain words (#909)", async () => {
    const told = { ...row("Doctor said", "journal"), data: { provenance: "clinician_instruction" as const, attachment_ids: ["photo-1"] } };
    mock.baby = { ...mock.baby, records: [told], state: { ...mock.baby.state, records: [told] } };
    mock.params = { id: "Doctor said" };
    await mount(<RecordDetail />);
    const words = JSON.stringify(renderer!.toJSON());
    expect(words).toContain("From your doctor\u00a0· marked by you. Keep the original context and date with this note.");
    expect(words).toContain("Photos & files");
    expect(words).not.toMatch(/Clinician instruction|Private attachments/);
  });
});
describe("an entry that goes away while it's open", () => {
  const titled = () => renderer!.root.findAll((n) => typeof n.props.title === "string").map((n) => n.props.title);
  const said = () => renderer!.root.findAll((n) => typeof n.props.children === "string").map((n) => n.props.children).join(" | ");
  it("says so, instead of opening it forever, when the other parent makes it private", async () => {
    mock.params = { id: "Saved source" };
    await mount(<RecordDetail />);
    mock.baby.api.record = vi.fn(async () => { throw new ApiError("Item unavailable", 404); });
    mock.baby.records = mock.baby.records.filter((r: { id: string }) => r.id !== "Saved source");
    await act(async () => renderer!.update(<RecordDetail />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(mock.baby.api.record).toHaveBeenCalledWith("Saved source");
    expect(titled()).toContain("Entry unavailable");
    expect(titled()).not.toContain("Opening your entry");
    expect(said()).toMatch(/isn’t here any more/);
    expect(said()).not.toMatch(/local copy/);
  });
  it("stays unavailable when Try again gets the same answer", async () => {
    mock.params = { id: "Gone" };
    mock.baby.api.record = vi.fn(async () => { throw new ApiError("Item unavailable", 404); });
    await mount(<RecordDetail />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    await press("Try again");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(mock.baby.api.record).toHaveBeenCalledTimes(2);
    expect(titled()).toContain("Entry unavailable");
    expect(said()).toMatch(/isn’t here any more/);
  });
});
it.each(["personal", "family"])("Ask says which Nora a %s conversation is for", async (which) => {
  const b = mock.baby.state.bootstrap;
  mock.baby.state = { ...mock.baby.state, bootstrap: { ...b, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 1, access_version: 1 }],
    children: [{ id: "personal", name: "Nora", space_id: "p" }, { id: "family", name: "Nora", space_id: "f" }] } };
  mock.ask = { context: { scope: "all", record_id: null, child_id: which } };
  await mount(<AskEntry />);
  const said = renderer!.root.findAllByType("Text" as React.ElementType).map((n) => [n.props.children].flat().join("")).join(" | ");
  expect(said).toContain(which === "personal" ? "Nora\u00a0· Just me" : "Nora\u00a0· Family");
});
describe("signing out from the recovery screen", () => {
  it("says what it would clear before it does, and the screen stays if she says no", async () => {
    const { AccountGate } = await import("../components/account-gate");
    const { Alert } = await import("react-native");
    mock.baby.ready = false; mock.baby.error = "Private device data needs recovery. It has not been overwritten."; mock.baby.signOut = vi.fn(async () => undefined);
    await mount(<AccountGate>inside</AccountGate>);
    await press("Sign out");
    expect(mock.baby.signOut).not.toHaveBeenCalled();
    const [title, message, buttons] = vi.mocked(Alert.alert).mock.calls.at(-1)! as [string, string, { text: string; onPress?: () => void }[]];
    expect(`${title} ${message}`).toMatch(/haven’t sent/);
    expect(`${title} ${message}`).toMatch(/Update/);
    await act(async () => buttons.find((one) => one.text === "Sign out and clear")!.onPress!());
    expect(mock.baby.signOut).toHaveBeenCalledOnce();
  });
  it("warns when a failed load cannot establish that there is nothing to lose", async () => {
    const { AccountGate } = await import("../components/account-gate");
    mock.baby.ready = false; mock.baby.error = "Could not connect."; mock.baby.signOut = vi.fn(async () => undefined);
    await mount(<AccountGate>inside</AccountGate>);
    await press("Sign out");
    expect(mock.baby.signOut).not.toHaveBeenCalled();
    const { Alert } = await import("react-native");
    expect(vi.mocked(Alert.alert).mock.calls.at(-1)![0]).toBe("Sign out and clear this phone?");
  });
});
describe("a caregiver and Ask", () => {
  const caregiver = () => { mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, spaces: [{ id: "own", kind: "personal", role: "owner" }, { id: "fam", kind: "family", role: "caregiver" }] } }; };
  const said = () => renderer!.root.findAll((n) => typeof n.props.children === "string" || typeof n.props.title === "string" || typeof n.props.accessibilityLabel === "string").map((n) => [n.props.accessibilityLabel, n.props.title ?? n.props.children].filter((words) => typeof words === "string").join(" | ")).join(" | ");
  it("isn't offered Ask on an entry", async () => {
    caregiver();
    mock.params = { id: "Saved source" };
    await mount(<RecordDetail />);
    expect(said()).not.toContain("Ask about this");
    expect(said()).toContain("Edit");
  });
  it("gets a plain explanation if a link lands on it, without opening a chat", async () => {
    caregiver();
    let asked = 0;
    mock.ask = { get question() { asked += 1; return ""; } };
    mock.params = { record_id: "Saved source" };
    await mount(<AskEntry />);
    expect(said()).toMatch(/caregiver/i);
    expect(said()).toMatch(/kept/i);
    expect(said()).not.toContain("Ask about this");
    expect(asked).toBe(0);
    expect(renderer!.root.findAllByType("TextInput" as React.ElementType)).toHaveLength(0);
  });
  it("gets Ask back with no change for a parent", async () => {
    mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, spaces: [{ id: "own", kind: "personal", role: "owner" }, { id: "fam", kind: "family", role: "parent" }] } };
    mock.params = { record_id: "Saved source" };
    await mount(<AskEntry />);
    expect(said()).toContain("Ask about this");
  });
});
describe("Birth day step details and Ask", () => {
  const said = () => renderer!.root.findAll((n) => typeof n.props.children === "string" || typeof n.props.title === "string" || typeof n.props.accessibilityLabel === "string").map((n) => [n.props.accessibilityLabel, n.props.title ?? n.props.children].filter((words) => typeof words === "string").join(" | ")).join(" | ");
  const addStep = (id: string, title: string, data: Record<string, unknown>, body = "") => {
    mock.baby.records.push({
      id, kind: "journal", title, body, child_id: null, occurred_at: "2026-10-01T12:00:00Z", revision: 1, data,
    });
  };
  it.each([
    ["left-home-step", "Left for the hospital", { birth_step: "left_home" }, ""],
    ["checked-in-step", "Checked in", { birth_step: "checked_in" }, ""],
    ["labor-step", "Labor started", { birth_step: "labor" }, ""],
    ["check-step", "Check", { birth_step: "check", check: { dilation_cm: 3, effacement_pct: 60 } }, "Exam note"],
    ["admitted-step", "Admitted", { birth_step: "admitted" }, ""],
    ["sent-home-step", "Sent home", { birth_step: "sent_home", sent_home: { instructions: "Rest and hydrate" } }, ""],
    ["water-step", "Water broke", { birth_step: "other", water: { amount: "gush", color: "clear" } }, ""],
  ])("hides Ask on %s detail even for a parent with standing AI consent", async (id, title, data, body) => {
    mock.baby.state = {
      ...mock.baby.state,
      bootstrap: {
        ...mock.baby.state.bootstrap,
        profile: { ...mock.baby.state.bootstrap.profile, ai_consent: true },
        spaces: [{ id: "own", kind: "personal", role: "owner", access_version: 1 }, { id: "fam", kind: "family", role: "parent", access_version: 1 }],
      },
    };
    addStep(id, title, data, body);
    mock.params = { id };
    await mount(<RecordDetail />);
    expect(said()).not.toContain("Ask about this");
    expect(said()).toContain("Edit");
  });
  it("keeps Ask available on ordinary journal entries and preserves Back navigation", async () => {
    mock.baby.state = {
      ...mock.baby.state,
      bootstrap: {
        ...mock.baby.state.bootstrap,
        profile: { ...mock.baby.state.bootstrap.profile, ai_consent: true },
        spaces: [{ id: "own", kind: "personal", role: "owner", access_version: 1 }, { id: "fam", kind: "family", role: "parent", access_version: 1 }],
      },
    };
    mock.params = { id: "Journal observation" };
    mock.stack = [{ pathname: "/journal" }, { pathname: "/record/[id]", params: mock.params }];
    await mount(<RecordDetail />);
    expect(said()).toContain("Ask about this");
    await press("Ask about this");
    expect(mock.stack.at(-1)).toEqual({ pathname: "/ask-entry", params: { record_id: "Journal observation" } });
    await act(async () => renderer!.update(<AskEntry />));
    await press("Go back");
    expect(mock.stack.at(-1)).toEqual({ pathname: "/record/[id]", params: { id: "Journal observation" } });
  });
  it("recovers cleanly when a birth step entry is unavailable and Retry reloads it without showing Ask", async () => {
    const missingId = "birth-step-missing";
    mock.baby.state = {
      ...mock.baby.state,
      bootstrap: {
        ...mock.baby.state.bootstrap,
        profile: { ...mock.baby.state.bootstrap.profile, ai_consent: true },
        spaces: [{ id: "own", kind: "personal", role: "owner", access_version: 1 }, { id: "fam", kind: "family", role: "parent", access_version: 1 }],
      },
    };
    function LiveDetail() {
      const [, refresh] = React.useReducer((n: number) => n + 1, 0);
      mock.baby.commit = async (fn: (s: any) => any) => {
        mock.baby.state = fn(mock.baby.state);
        mock.baby.records = mock.baby.state.records;
        refresh();
      };
      return <RecordDetail />;
    }
    mock.baby.api.record = vi.fn(async () => {
      throw new Error("Offline");
    });
    mock.params = { id: missingId };
    await mount(<LiveDetail />);
    expect(said()).toContain("Entry unavailable");
    expect(said()).toContain("Try again");
    expect(said()).not.toContain("Ask about this");
    mock.baby.api.record = vi.fn(async () => ({
      id: missingId, kind: "journal", title: "Check", body: "Rested", child_id: null,
      occurred_at: "2026-10-01T12:00:00Z", revision: 1, data: { birth_step: "check", check: { dilation_cm: 2 } },
    }));
    await press("Try again");
    expect(mock.baby.api.record).toHaveBeenCalledWith(missingId);
    expect(said()).not.toContain("Entry unavailable");
    expect(said().split(" | ")).toContain("Check");
    expect(said()).toContain("Rested");
    expect(said()).toContain("Edit");
    expect(said()).not.toContain("Ask about this");
  });
});
it("pushes focused Ask from a saved entry and its real Back control returns to that entry", async () => {
  mock.params = { id: "Saved source" };
  mock.stack = [{ pathname: "/(tabs)/library" }, { pathname: "/record/[id]", params: mock.params }];
  await mount(<RecordDetail />);
  await press("Ask about this");
  expect(mock.stack.at(-1)).toEqual({ pathname: "/ask-entry", params: { record_id: "Saved source" } });
  await act(async () => renderer!.update(<AskEntry />));
  expect(renderer!.root.findAllByType("Text" as React.ElementType).some(n => n.props.children === "Ask about this")).toBe(true);
  await press("Go back");
  expect(mock.stack.at(-1)).toEqual({ pathname: "/record/[id]", params: { id: "Saved source" } });
});

describe("an entry's ⋯ menu", () => {
  const sheet = () => renderer!.root.findAllByType("Modal" as React.ElementType)[0]!;
  const choices = () => sheet().findAllByType("AnimatedPressable" as React.ElementType).map((n) => n.props.accessibilityLabel).filter((l) => l !== "Close menu" && l !== "Cancel");
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); });
  const more = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).filter((n) => n.props.accessibilityLabel === "More actions");
  it("holds a saved post's actions at the top right, organizing first, and nothing waits at the bottom", async () => {
    const post = mock.baby.records.find((r: any) => r.id === "Saved source");
    post.data = { url: "https://www.tiktok.com/@nurse/video/1" };
    mock.params = { id: "Saved source" };
    await mount(<RecordDetail />);
    expect(sheet().props.visible).toBe(false);
    await press("More actions");
    expect(sheet().props.visible).toBe(true);
    // Edit and Delete aren't here: Edit is its own button, and Delete is in the editor (#1054).
    expect(choices()).toEqual(["Add to a category", "Share link"]);
    const below = renderer!.root.findAll((n) => typeof n.props.title === "string").map((n) => n.props.title);
    expect(below).not.toContain("Edit this entry");
    expect(below).not.toContain("Delete this entry");
  });
  it("names a saved post by its own title, and says Saved post when it has none", async () => {
    mock.params = { id: "Saved source" };
    await mount(<RecordDetail />);
    await press("More actions");
    const heading = sheet().findAllByType("Text" as React.ElementType).find((n) => n.props.accessibilityRole === "header")!;
    expect(heading.props.children).toBe("Observation Saved source");
    const bare = optimisticRecord({ id: "bare", kind: "source", title: "Saved source", body: "", child_id: null, data: {}, occurred_at: "2026-10-30T00:00:00Z" });
    expect(recordMenuTitle(bare, "Saved post")).toBe("Saved post");
    expect(recordMenuTitle(row("Journal observation", "journal"), "Journal entry")).toBe("Journal entry");
  });
  it("offers only Edit, with nothing more, on a journal entry or a care log", async () => {
    for (const id of ["Journal observation", "Bottle observation"]) {
      mock.params = { id };
      await mount(<RecordDetail />);
      expect(more()).toEqual([]);
      await act(async () => renderer!.unmount()); renderer = undefined;
    }
  });
  it("never offers to share a saved link that isn't a web address, or organize a partial offline copy", async () => {
    const post = mock.baby.records.find((r: any) => r.id === "Saved source");
    post.data = { url: "javascript:alert(1)" }; post.cache_partial = true; mock.baby.api.record = vi.fn(async () => post);
    mock.params = { id: "Saved source" };
    await mount(<RecordDetail />);
    expect(more()).toEqual([]);
  });
  it("opens the editor straight from Edit, with no menu between (#1054)", async () => {
    mock.params = { id: "Journal observation" };
    mock.stack = [{ pathname: "/record/[id]", params: mock.params }];
    await mount(<RecordDetail />);
    await press("Edit");
    expect(sheet().props.visible).toBe(false);
    expect(mock.stack.at(-1)).toEqual({ pathname: "/edit", params: { id: "Journal observation", kind: "journal" } });
  });
  it("has Ask in the header between Help and Edit, over nothing on the page", async () => {
    mock.params = { id: "Journal observation" };
    await mount(<RecordDetail />);
    const labels = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).map((n) => n.props.accessibilityLabel);
    expect(labels.filter((label) => ["Help", "Ask about this", "Edit"].includes(label))).toEqual(["Help", "Ask about this", "Edit"]);
    expect(getDockedFooterHeight()).toBe(0);
  });
});
describe("Ask opened on an entry", () => {
  const radios = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).filter((n) => n.props.accessibilityRole === "radio");
  const home = { scope: "all", record_id: "Saved source", child_id: null };
  it("switches between this post and everything in one tap, and says which", async () => {
    const switchFocus = vi.fn();
    mock.ask = { context: home, focusContext: home, onFocus: true, switchFocus };
    await mount(<AskEntry />);
    expect(radios().map((n) => [n.props.accessibilityLabel, n.props.accessibilityState.selected])).toEqual([["This post", true], ["Everything", false]]);
    await press("Everything");
    expect(switchFocus).toHaveBeenCalledWith("all");
    await act(async () => renderer!.unmount());
    mock.ask = { context: { scope: "all", record_id: null, child_id: null }, focusContext: home, onFocus: false, switchFocus };
    await mount(<AskEntry />);
    expect(radios().map((n) => n.props.accessibilityState.selected)).toEqual([false, true]);
    const said = renderer!.root.findAllByType("Text" as React.ElementType).map((t) => [t.props.children].flat().join("")).join(" | ");
    expect(said).toContain("Asking about everything");
    await press("This post");
    expect(switchFocus).toHaveBeenLastCalledWith("entry");
  });
  it("keeps the switch compact at the largest text, and names the post the same way everywhere", async () => {
    mock.fontScale = 3.1;
    mock.ask = { context: home, focusContext: home, onFocus: true };
    await mount(<AskEntry />);
    const labels = radios().map((n) => n.findAllByType("Text" as React.ElementType)[0]);
    expect(labels.map((t) => t.props.maxFontSizeMultiplier)).toEqual([1.5, 1.5]);
    await act(async () => renderer!.unmount());
    mock.fontScale = 1;
    await mount(<AskEntry />);
    const input = renderer!.root.findAllByType("TextInput" as React.ElementType)[0];
    expect(input.props.placeholder).toBe("Ask about this post…");
    expect(input.props.accessibilityLabel).toBe("Ask about this post");
    const said = renderer!.root.findAllByType("Text" as React.ElementType).map((t) => [t.props.children].flat().join("")).join(" | ");
    expect(said).toContain("Ask about this post.");
  });
  it("starts with questions about the post itself, sent on a tap", async () => {
    mock.ask = { context: home, focusContext: home, onFocus: true, setQuestion: vi.fn(), ask: vi.fn(async () => undefined) };
    await mount(<AskEntry />);
    await press("Ask: Summarize this post.");
    expect(mock.ask.ask).toHaveBeenCalledWith("Summarize this post.");
    expect(mock.ask.setQuestion).not.toHaveBeenCalled();
  });
});

it("keeps compact Journal filters horizontal and writing-only", async () => {
  mock.params = { filter: "all" };
  await mount(<Journal />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType).map(n => n.props.record.kind)).toEqual(["journal", "question"]);
  expect(renderer!.root.findAllByType("ScrollView" as React.ElementType).some(n => n.props.horizontal)).toBe(true);
});
it("opens Journal as a pushed screen with Back and Write, and old filtered links keep working", async () => {
  mock.stack = [{ pathname: "/(tabs)/(today)" }, { pathname: "/journal", params: { filter: "question", at: "1" } }];
  mock.params = { filter: "question", at: "1" };
  await mount(<Journal />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  expect(renderer!.root.findByType(Screen).props.back).toBe(true);
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType).map(n => n.props.record.kind)).toEqual(["question"]);
  await press("Write");
  expect(mock.stack.at(-1)).toEqual({ pathname: "/edit", params: { kind: "question" } });
});
it("opens Care logs as its own pushed page (D5), with Back, Help and its search in sight", async () => {
  mock.stack = [{ pathname: "/(tabs)" }, { pathname: "/care-logs", params: { filter: "care" } }];
  mock.params = { filter: "care" };
  await mount(<CareLogs />);
  expect(renderer!.root.findByType(Screen).props.title).toBe("Care logs");
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType).map(n => n.props.record.kind)).toEqual(["feeding"]);
  expect(renderer!.root.findByType("TextInput" as React.ElementType).props.placeholder).toBe("Search care logs");
  expect(renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).some(n => n.props.accessibilityLabel === "Help")).toBe(true);
  await press("Go back");
  expect(mock.stack.at(-1)).toEqual({ pathname: "/(tabs)" });
});
it.each([[undefined, "care"], ["diaper", "diaper"]])("sends an old Care history link (filter=%s) to Care logs", async (filter, lands) => {
  mock.params = filter ? { filter } : {};
  await mount(<CareHistory />);
  expect(renderer!.root.findByType("Redirect" as React.ElementType).props.href).toEqual({ pathname: "/care-logs", params: { filter: lands } });
});
it.each(["care", "feeding", "contraction"])("sends Journal's old Care logs link (filter=%s) to Care logs", async (filter) => {
  mock.params = { filter };
  await mount(<Journal />);
  expect(renderer!.root.findByType("Redirect" as React.ElementType).props.href).toEqual({ pathname: "/care-logs", params: { filter } });
});
it("keeps Journal to her writing: no care chips, no Tracker footnote, and switching never moves what's above the chips (D5, UI-07)", async () => {
  mock.params = { filter: "journal" };
  await mount(<Journal />);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  const chips = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).map(n => n.props.accessibilityLabel);
  expect(chips()).toEqual(expect.arrayContaining(["Timeline", "All writing", "Notes", "Doctor questions"]));
  for (const gone of ["Care logs", "Feeds", "Journal"]) expect(chips()).not.toContain(gone);
  expect(renderer!.root.findAll(n => typeof n.props.children === "string").some(n => n.props.children.includes("are in Tracker"))).toBe(false);
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType).map(n => n.props.record.kind)).toEqual(["journal"]);
  for (const label of ["Doctor questions", "Timeline", "All writing", "Notes"])
    await expectNothingAboveMoves(renderer!, chip(label), async () => { await press(label); await new Promise((resolve) => setTimeout(resolve, 10)); });
});
it("switches Care logs' chips without moving anything above them (UI-07)", async () => {
  mock.params = { filter: "care" };
  await mount(<CareLogs />);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  for (const label of ["Feeds", "Diapers", "Sleep", "Contractions", "All care"])
    await expectNothingAboveMoves(renderer!, chip(label), async () => { await press(label); await new Promise((resolve) => setTimeout(resolve, 10)); });
});

it("keeps Saved's sync line room tight under search, so organizing never moves the card under it (UI-07)", async () => {
  await mount(<Library />);
  const status = renderer!.root.findAll(n => String(n.type) === "SyncStatus");
  expect(status.map(n => n.props.reserve)).toEqual([true]);
  // The page's 26pt gap less this, and a direct child of the page, where the whole line can be tapped.
  expect(status[0].props.snug).toBe("gap");
  const page = status[0].parent!.parent!;
  expect(page.props.style).toMatchObject({ gap: 26, paddingTop: 16 });
  expect(page.findAll(n => n.props.accessibilityLabel === "Search Saved").length).toBeGreaterThan(0);
});
it("leads Saved's header with one Help, beside Select and the account, and fits at the largest text", async () => {
  await mount(<Library />);
  const labels = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).map(n => n.props.accessibilityLabel);
  expect(labels().filter(l => l === "Help")).toHaveLength(1);
  expect(labels()).toContain("Select");
  await act(async () => renderer!.unmount());
  mock.fontScale = 2;
  await mount(<Library />);
  // At the largest text Select is an icon, so the collapsed bar keeps room for the title on an SE.
  expect(renderer!.root.findAll(n => n.props.children === "Select")).toHaveLength(0);
  expect(labels()).toContain("Select");
  expect(labels().filter(l => l === "Help")).toHaveLength(1);
  mock.fontScale = 1;
});
it("draws Saved's own picture over an empty page and over a search that finds nothing", async () => {
  const drawn = () => renderer!.root.findAll(n => String(n.type) === "Image" && String(n.props.source).includes("saved-light")).length;
  await mount(<Library />);
  expect(drawn()).toBe(0);
  const search = renderer!.root.findAllByType("TextInput" as React.ElementType).find(n => n.props.placeholder === "Search Saved")!;
  mock.history = { rows: [] };
  await act(async () => search.props.onChangeText("zzz"));
  expect(renderer!.root.findAll(n => n.props.children === "No matching posts").length).toBeGreaterThan(0);
  expect(drawn()).toBe(1);
  await act(async () => renderer!.unmount());
  await mount(<Library />);
  expect(renderer!.root.findAll(n => n.props.children === "No matching posts")).toEqual([]);
  expect(drawn()).toBe(1);
});
it("keeps the same rows when selecting posts for categories, and leaves an untitled source's title alone", async () => {
  const record = mock.baby.records.find((entry: any) => entry.kind === "source");
  record.title = "Saved source";
  record.body = "Pack spare diapers before leaving home. A second sentence stays in the original.";
  await mount(<Library />);
  // Select keeps the same rows, each a saved row at its own size that takes a tick (saved-post-row.test.tsx), so the list keeps its shape (UI-07, #1009).
  const rows = () => renderer!.root.findAllByType("RecordRow" as React.ElementType).map(node => node.props.record.id);
  const before = rows();
  expect(before).toEqual([record.id]);
  await press("Select");
  expect(rows()).toEqual(before);
  // Not swapped for compact Choice rows.
  expect(renderer!.root.findAll(node => node.props.accessibilityRole === "checkbox")).toEqual([]);
  expect(record.title).toBe("Saved source");
});

it("shows completed sleep start, end and duration with rounded numeric text", async () => {
  const sleep = { ...row("Nap", "sleep"), occurred_at: "2026-10-30T00:00:00Z", data: { end_at: "2026-10-30T01:30:00Z" } };
  mock.baby.records.push(sleep); mock.params = { id: "Nap" };
  await mount(<RecordDetail />);
  expect(renderer!.root.findByType(Screen).props.numericSubtitle).toBe(true);
  const text = renderer!.root.findAllByType("Text" as React.ElementType);
  const duration = text.find(t => t.props.children === "1\u00A0h 30\u00A0min")!;
  expect(duration.props.style.fontVariant).toEqual(["tabular-nums"]);
  expect(text.some(t => JSON.stringify(t.props.children).includes("Started"))).toBe(true);
  expect(text.some(t => JSON.stringify(t.props.children).includes("Ended"))).toBe(true);
});
it.each([false, true])("keeps Ask following messages or pending response (busy=%s), with readable large input", async busy => {
  mock.fontScale = 1.5;
  mock.ask = { busy, messages: busy ? [] : [{ role: "user", content: "Find my packing list" }], showHistory: false,
    history: [{ id: "conversation", title: "Packing notes", updated_at: "2026-10-30T01:30:00Z" }] };
  await mount(<AskEntry />);
  expect(renderer!.root.findByType(Screen).props.followEnd).toBe(true);
  expect(renderer!.root.findByType("TextInput" as React.ElementType).props.placeholder).toBe("Question");
  if (!busy) expect(renderer!.root.findAllByType("Text" as React.ElementType).find(t => t.props.children === "Find my packing list")!.props.style.lineHeight).toBe(21.99);
});
it("keeps the focused entry notice at the top while its context is resolving", async () => {
  mock.params = { record_id: "source" };
  mock.ask = { busy: true, resolving: true };
  await mount(<AskEntry />);
  expect(renderer!.root.findByType(Screen).props.followEnd).toBe(false);
  expect(renderer!.root.findAllByType("Text" as React.ElementType).some(t =>
    t.props.children === "Questions use this saved entry and its own child profile, including general entries.")).toBe(true);
});
it("has no general scope chips on Ask, and keeps New chat beside History in every state", async () => {
  const startNew = vi.fn();
  for (const ask of [{}, { messages: [{ role: "user", content: "Earlier" }] }, { showHistory: true }, { context: { scope: "all", record_id: "entry", child_id: null } }]) {
    mock.ask = { startNew, ...ask };
    await mount(<AskEntry />);
    const targets = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
    expect(targets.filter(n => n.props.accessibilityRole === "radio")).toEqual([]);
    expect(targets.some(n => n.props.accessibilityLabel === "New chat")).toBe(true);
    expect(targets.some(n => n.props.accessibilityLabel === ("showHistory" in ask ? "Done" : "History"))).toBe(true);
    act(() => renderer!.unmount());
  }
  mock.ask = { startNew };
  await mount(<AskEntry />);
  await press("New chat");
  expect(startNew).toHaveBeenCalledOnce();
});
it("offers Undo when New chat clears a question, and says nothing when there was none", async () => {
  let still = true;
  const putBack = vi.fn(), startNew = vi.fn((): { valid: () => boolean; putBack: () => void } | undefined => ({ valid: () => still, putBack }));
  mock.ask = { startNew };
  await mount(<AskEntry />);
  await press("New chat");
  const [message, action] = mock.toasts.at(-1)!;
  expect([message, action.label]).toEqual(["Question cleared", "Undo"]);
  action.onPress();
  expect(putBack).toHaveBeenCalledOnce();
  startNew.mockReturnValue(undefined);
  await press("New chat");
  expect(mock.toasts).toHaveLength(1);
  // Opened again with something to put back, it goes once it has nowhere to put it.
  startNew.mockReturnValue({ valid: () => still, putBack });
  await press("New chat");
  mock.hidden = [];
  still = false;
  await act(async () => renderer!.update(<AskEntry />));
  expect(mock.hidden).toContain("Question cleared");
});
it("reaches Help from Ask's header, in one tap", async () => {
  await mount(<AskEntry />);
  await press("Help");
  expect(mock.stack.at(-1)).toBe("/help");
});
it("shows Help once on the Ask tab, where the shared tab header already leads with it", async () => {
  await mount(<AskTab />);
  const helps = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).filter(n => n.props.accessibilityLabel === "Help");
  expect(helps).toHaveLength(1);
  await press("Help");
  expect(mock.stack.at(-1)).toBe("/help");
});
it("keeps New chat from interrupting an answer on its way", async () => {
  mock.ask = { busy: true, startNew: vi.fn() };
  await mount(<AskEntry />);
  expect(renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).find(n => n.props.accessibilityLabel === "New chat")!.props.disabled).toBe(true);
});
it("still asks about one entry from a focused screen", async () => {
  mock.ask = { context: { scope: "all", record_id: "entry", child_id: null }, focusedTitle: "Packing video" };
  await mount(<AskEntry />);
  const text = () => renderer!.root.findAllByType("Text" as React.ElementType).map(t => t.props.children);
  expect(text()).toContain("Ask about this");
  expect(text()).toContain("Packing video");
});
it("shows the reminder about sources under the first answer only, and remembers it", async () => {
  const notice = /are different sources/;
  const shown = () => renderer!.root.findAllByType("Text" as React.ElementType).some(t => notice.test(String([t.props.children].flat().join(" "))));
  const commit = vi.fn(async (change: (state: any) => any) => { mock.baby.state = change(mock.baby.state); });
  mock.baby = { ...mock.baby, commit };
  const answer = [{ role: "user", content: "Q" }, { role: "assistant", content: "A", citations: [] }];
  mock.ask = { messages: [{ role: "user", content: "Q" }] };
  await mount(<AskEntry />);
  expect(shown()).toBe(false);
  mock.ask = { messages: answer };
  await act(async () => renderer!.update(<AskEntry />));
  expect(shown()).toBe(true);
  expect(commit).toHaveBeenCalledOnce();
  expect(mock.baby.state.askNoticeSeen).toBe(true);
  // New chat, then another answer: not again.
  mock.ask = { messages: [] };
  await act(async () => renderer!.update(<AskEntry />));
  expect(shown()).toBe(false);
  mock.ask = { messages: answer };
  await act(async () => renderer!.update(<AskEntry />));
  expect(shown()).toBe(false);
  expect(commit).toHaveBeenCalledOnce();
});
it("says when an older conversation from History searches only part of the app", async () => {
  mock.ask = { context: { scope: "care", record_id: null, child_id: null }, messages: [{ role: "user", content: "Q" }] };
  await mount(<AskEntry />);
  expect(renderer!.root.findAllByType("Text" as React.ElementType).some(t => t.props.children === "Care logs only")).toBe(true);
});

it("shows a retained scope beside the child, so a follow-up never quietly leaves out Journal and Saved", async () => {
  mock.baby.state.bootstrap.children = [{ id: "isla", name: "Isla" }];
  mock.ask = { context: { scope: "care", record_id: null, child_id: "isla" }, messages: [{ role: "user", content: "Q" }] };
  await mount(<AskEntry />);
  const text = () => renderer!.root.findAllByType("Text" as React.ElementType).map((t) => t.props.children).join("|");
  expect(text()).toContain("For Isla\u00a0· Care logs only");
  mock.ask = { context: { scope: "all", record_id: "entry", child_id: "isla" } };
  await act(async () => renderer!.update(<AskEntry />));
  expect(text()).toContain("For Isla");
  expect(text()).not.toContain("For Isla ·");
});
it("opens history separately from a long conversation and returns without losing its draft", async () => {
  const openHistory = vi.fn();
  mock.ask = { question: "Keep this draft", messages: [{ role: "user", content: "Earlier question" }], showHistory: true, openHistory,
    history: [{ id: "conversation", title: "Packing notes", updated_at: "2026-10-30T01:30:00Z" }] };
  await mount(<AskEntry />);
  expect(renderer!.root.findByType(Screen).props.followEnd).toBe(false);
  const text = () => renderer!.root.findAllByType("Text" as React.ElementType);
  expect(text().some(t => t.props.children === "Earlier question")).toBe(false);
  expect(text().find(t => t.props.children === new Date("2026-10-30T01:30:00Z").toLocaleDateString())?.props.style.fontVariant).toEqual(["tabular-nums"]);
  expect(renderer!.root.findByType("TextInput" as React.ElementType).props.value).toBe("Keep this draft");
  await press("Done"); expect(openHistory).toHaveBeenCalledOnce();
  mock.ask.showHistory = false;
  await act(async () => renderer!.update(<AskEntry />));
  expect(text().some(t => t.props.children === "Earlier question")).toBe(true);
  expect(renderer!.root.findByType("TextInput" as React.ElementType).props.value).toBe("Keep this draft");
});
it("groups conversation history and saved references while keeping their navigation", async () => {
  const load = vi.fn();
  mock.ask = { showHistory: true, load, history: [
    { id: "one", title: "First conversation" }, { id: "two", title: "Second conversation" },
  ] };
  await mount(<AskEntry />);
  expect(renderer!.root.findAllByType(Grouped)).toHaveLength(1);
  await press("Second conversation");
  expect(load).toHaveBeenCalledWith("two");
  mock.ask = { showHistory: false, messages: [{ role: "assistant", content: "Here are your sources.", citations: [
    { id: "first", title: "A saved tip", excerpt: "Details", kind: "source" },
    { id: "second", title: "Another saved tip", excerpt: "More details", kind: "source" },
  ] }] };
  await act(async () => renderer!.update(<AskEntry />));
  // The entries fold to one row with how many; a tap opens the same list under it.
  expect(renderer!.root.findAllByType(Grouped)).toHaveLength(1);
  expect(renderer!.root.findAll(n => n.props.title === "2. Another saved tip")).toHaveLength(0);
  await press("From your entries, 2");
  expect(renderer!.root.findAllByType(Grouped)).toHaveLength(2);
  await press("2. Another saved tip");
  expect(mock.stack.at(-1)).toEqual({ pathname: "/record/[id]", params: { id: "second" } });
});
const cited = { role: "assistant", content: "Here are your sources.", citations: [{ id: "first", title: "A saved tip", excerpt: "Details", kind: "source" }] };
const following = () => renderer!.root.findByType(Screen).props.followEnd;
const entryRows = () => renderer!.root.findAll(n => n.props.title === "1. A saved tip" && n.type === Row);
const showAsk = async (ask: Record<string, unknown>) => { mock.ask = ask; await act(async () => renderer!.update(<AskEntry />)); };
it("opening an answer's entries holds the chat still until the chat changes, and only that answer in that chat", async () => {
  const chatA = { conversation: "chat-a", messages: [{ role: "user", content: "Q" }, cited] };
  mock.ask = chatA;
  await mount(<AskEntry />);
  expect(following()).toBe(true);
  // She opens it, and closes it: the chat stays where she is reading, rather than jumping to its end.
  await press("From your entries, 1");
  expect(entryRows()).toHaveLength(1);
  expect(following()).toBe(false);
  await press("From your entries, 1");
  expect(following()).toBe(false);
  await press("From your entries, 1");
  // A new question and answer: it follows the end again, and the list she opened stays open.
  const longer = { ...chatA, messages: [...chatA.messages, { role: "user", content: "Q2" }, { role: "assistant", content: "A2", citations: [] }] };
  await showAsk(longer);
  expect(following()).toBe(true);
  expect(entryRows()).toHaveLength(1);
  // History and back: nothing held.
  await press("From your entries, 1");
  await showAsk({ ...longer, showHistory: true });
  await showAsk(longer);
  expect(following()).toBe(true);
  // Another conversation in the same context starts shut and follows its end; so does coming back to the first.
  await press("From your entries, 1");
  await showAsk({ ...longer, conversation: "chat-b" });
  expect(entryRows()).toHaveLength(0);
  expect(following()).toBe(true);
  await press("From your entries, 1");
  await showAsk(longer);
  expect(entryRows()).toHaveLength(0);
  expect(following()).toBe(true);
});
it("a question asked, failed, retried, failed again or stopped after she opened entries is followed to the end", async () => {
  const chat = { conversation: "chat-a", messages: [{ role: "user", content: "Q" }, cited] };
  const working = { ...chat, busy: true, turn: { text: "Q2", state: "working", started: Date.now() } };
  const failed = { ...chat, busy: false, error: "Not answered yet.", turn: { text: "Q2", state: "failed", started: Date.now() } };
  mock.ask = chat;
  await mount(<AskEntry />);
  // Opened once: each step after it follows the end, with no tap in between to hold it again.
  await press("From your entries, 1");
  expect(following()).toBe(false);
  for (const [step, next] of [["asked", working], ["failed", failed], ["retried", working], ["failed again", failed], ["stopped", chat]] as const) {
    await showAsk(next);
    expect(following(), step).toBe(true);
  }
  // Each on its own: the turn slowing, Ask working with no question (opening a conversation), an error with no turn.
  for (const [step, from, to] of [["slow", working, { ...working, turn: { ...working.turn, state: "slow" } }],
    ["busy", chat, { ...chat, busy: true }], ["error", chat, { ...chat, error: "Could not save this question draft. Try again." }]] as const) {
    await showAsk(from);
    await press("From your entries, 1");
    expect(following(), step).toBe(false);
    await showAsk(to);
    expect(following(), step).toBe(true);
  }
});
it("lays the folded entries row out on a 320pt phone: beside its count, then full width from 2x", async () => {
  mock.width = 320;
  mock.ask = { messages: [{ role: "assistant", content: "A", citations: [{ id: "first", title: "A saved tip", excerpt: "", kind: "source" }] }] };
  const title = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).find(n => n.props.accessibilityLabel === "From your entries, 1")!
    .findAll(n => (n.type as unknown) === "View" && (n.props.style?.flexBasis === "100%" || n.props.style?.flex === 1))[0].props.style;
  for (const [fontScale, style] of [[1, { flex: 1, minWidth: 0 }], [1.45, { flex: 1, minWidth: 0 }], [2, { flexBasis: "100%" }], [3.1, { flexBasis: "100%" }]] as const) {
    mock.fontScale = fontScale;
    await act(async () => renderer?.unmount());
    renderer = undefined;
    await mount(<AskEntry />);
    expect(title(), String(fontScale)).toEqual(style);
    // Its longest word fits the room it has there, so it's never set smaller (320 less the gutters, count and chevron).
    const room = 320 - 64 - (fontScale >= 2 ? 0 : 53 + 17 * 0.6 * fontScale);
    expect("entries".length * 17 * 0.6 * fontScale).toBeLessThanOrEqual(room);
  }
});
it("reserves the measured Ask composer, lifts toasts above it, adjusts for keyboard, and removes both subscriptions", async () => {
  await mount(<AskEntry />);
  const footer = () => renderer!.root.findAllByType("View" as React.ElementType).find(v => v.props.onLayout)!;
  expect(Object.keys(mock.keyboard)).toEqual(["keyboardWillShow", "keyboardWillHide"]);
  await act(async () => footer().props.onLayout({ nativeEvent: { layout: { height: 150 } } }));
  const reserved = () => renderer!.root.findAllByType("ScrollView" as React.ElementType).find(s => !s.props.horizontal)!.props.contentContainerStyle.paddingBottom;
  // The automatic content inset already covers the 34pt safe area the footer pads, so only the rest is reserved.
  expect(reserved()).toBe(150 - 34);
  expect(footer().props.style.paddingBottom).toBe(34);
  expect(getDockedFooterHeight()).toBe(150);
  await act(async () => mock.keyboard.keyboardWillShow());
  expect(footer().props.style.paddingBottom).toBe(10);
  expect(reserved()).toBe(150);
  // Above the keyboard the composer is out of the toast's way.
  expect(getDockedFooterHeight()).toBe(0);
  await act(async () => mock.keyboard.keyboardWillHide());
  expect(footer().props.style.paddingBottom).toBe(34);
  await act(async () => renderer!.unmount()); renderer = undefined;
  expect(getDockedFooterHeight()).toBe(0);
  expect(mock.removed).toEqual(["keyboardWillShow", "keyboardWillHide"]);
});

it("keeps a full saved-source title readable in the entry content", async () => {
  const record = mock.baby.records.find((r: any) => r.kind === "source");
  record.title = "A simple hospital bag checklist";
  mock.params = { id: record.id };
  await mount(<RecordDetail />);
  // The bar is bare: the post's own title is the page heading.
  expect(renderer!.root.findByType(Screen).props.title).toBe("");
  expect(renderer!.root.findAllByType("Text" as React.ElementType).some(t => t.props.children === record.title)).toBe(true);
});

it.each([false, true])("refreshes the scoped timeline from page zero after sync, preserving loaded entries (care=%s)", async careHistory => {
  mock.params = { filter: careHistory ? "care" : "question" };
  mock.baby.state.bootstrap.children = [{ id: "baby", name: "Ana" }];
  mock.baby.state.selectedChild = "baby";
  const kind = careHistory ? "feeding" : "question";
  const old = { ...row("Old matching entry", kind), child_id: "baby" };
  const older = { ...old, id: "older", title: "Older matching entry" };
  const fresh = { ...old, id: "fresh", title: "New matching entry" };
  let synced = false;
  mock.baby.records = [old, older];
  mock.baby.state.records = [old, older];
  mock.baby.commit = async (change: any) => { mock.baby.state = change(mock.baby.state); };
  const records = vi.fn(async ({ offset }: any) => ({
    items: offset ? [older] : synced ? [fresh] : [old], total: synced ? 3 : 2, has_more: !offset,
  }));
  mock.baby.api.records = records;
  mock.baby.sync = vi.fn(async () => {
    synced = true;
    mock.baby.state = { ...mock.baby.state, records: [fresh, ...mock.baby.state.records] };
  });
  await mount(careHistory ? <CareLogs /> : <JournalContent />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  const search = renderer!.root.findByType("TextInput" as React.ElementType);
  await act(async () => search.props.onChangeText("matching"));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
  await press("Load more matches");
  const visible = () => renderer!.root.findAllByType("RecordRow" as React.ElementType).map(n => n.props.record.id);
  expect(visible()).toEqual(expect.arrayContaining([old.id, older.id]));
  await act(async () => { await renderer!.root.findByType(Screen).props.onRefresh(); });
  expect(mock.baby.sync).toHaveBeenCalledOnce();
  expect(records.mock.calls.at(-1)![0]).toMatchObject({ offset: 0, child_id: "baby", q: "matching", kinds: careHistory ? expect.arrayContaining(["feeding", "sleep", "diaper", "pumping", "medicine", "temperature", "growth", "custom", "kick_session", "contraction"]) : ["question"] });
  expect(visible()).toEqual(expect.arrayContaining([fresh.id, old.id, older.id]));
  expect(renderer!.root.findByType("TextInput" as React.ElementType).props.value).toBe("matching");
});

const tip = (id: string, data: Record<string, unknown>) => ({ ...optimisticRecord({ id, kind: "source", title: id, body: "", child_id: null,
  occurred_at: "2026-10-30T00:00:00Z", data: { status: "ready", ...data } }), revision: 3 });
const labor = { name: "Labor prep", collection_id: "labor", confidence: 0.9, status: "pending" };
it("keeps Accept all where it was in Select, resting, so the list under it doesn't jump (UI-07, #1009)", async () => {
  const records = [tip("Pregnancy tea at 37 weeks", { suggested_category: labor }), tip("Hospital bag list", { suggested_category: { ...labor, name: "Hospital bag", collection_id: null } })];
  mock.baby = { ...mock.baby, records, state: { ...mock.baby.state, records } };
  await mount(<Library />);
  await press("Needs a category");
  const accept = () => renderer!.root.findAll(n => typeof n.type === "string" && n.props.accessibilityLabel === "Accept all 2 suggestions")[0];
  expect(accept().props.disabled).toBeFalsy();
  await press("Select");
  expect(accept()).toBeDefined();
  expect(accept().props.disabled).toBe(true);
  await press("Cancel");
  expect(accept().props.disabled).toBeFalsy();
});
it("accepts one suggested category, all of them, or says not this from Needs a category", async () => {
  const records = [tip("Pregnancy tea at 37 weeks", { suggested_category: labor }), tip("Hospital bag list", { suggested_category: { ...labor, name: "Hospital bag", collection_id: null } }),
    tip("Untitled reel", {})];
  const decide = vi.fn(async (items: { record_id: string }[], _g: number, action = "accept") => ({
    results: items.map(({ record_id }) => ({ record_id, status: action === "accept" ? "accepted" : "dismissed", collection_id: "labor" })), records: [], collections: [] }));
  mock.baby = { ...mock.baby, records, state: { ...mock.baby.state, records }, api: { ...mock.baby.api, decideSuggestions: decide, record: async () => records[0] } };
  await mount(<Library />);
  const text = () => renderer!.root.findAllByType("Text" as React.ElementType).map(n => [n.props.children].flat().join(""));
  // Saved opens on All saved; suggestions wait under Needs a category.
  expect(text()).not.toContain("Suggested: Labor prep");
  await press("Needs a category");
  expect(text()).toContain("Suggested: Labor prep");
  expect(text()).toContain("Suggested: Hospital bag (new)");
  await press("Add “Pregnancy tea at 37 weeks” to Labor prep");
  expect(decide).toHaveBeenLastCalledWith([{ record_id: "Pregnancy tea at 37 weeks", revision: 3 }], 1);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  await press("Accept all 2 suggestions");
  expect(decide).toHaveBeenLastCalledWith([{ record_id: "Pregnancy tea at 37 weeks", revision: 3 }, { record_id: "Hospital bag list", revision: 3 }], 1);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  await press("Not Hospital bag for “Hospital bag list”");
  expect(decide).toHaveBeenLastCalledWith([{ record_id: "Hospital bag list", revision: 3 }], 1, "dismiss");
  await press("All saved");
  expect(text()).not.toContain("Suggested: Labor prep");
});
const sourceView = () => mock.views.filter(view => view.kind === "source").at(-1);
it("filters Saved to what's useful now or coming up once a due date exists, including from Today's See all", async () => {
  const due = new Date(Date.now() + 39 * 86400000), iso = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
  const records = [tip("Pregnancy tea", { relevance: { stage: "pregnancy", pregnancy_week_min: 37 } }), tip("Bag", { relevance: { pregnancy_week_min: 35 } })];
  mock.baby = { ...mock.baby, records, state: { ...mock.baby.state, records, bootstrap: { ...mock.baby.state.bootstrap, children: [{ id: "kid", name: "Baby girl", due_date: iso, revision: 1 }] } } };
  await mount(<Library />);
  await press("For now");
  expect(sourceView()).toMatchObject({ uncategorized: false, timing: { mode: "now", childId: "kid", context: { stage: "pregnancy", value: 34 } } });
  await press("Coming up");
  expect(sourceView().timing.mode).toBe("upcoming");
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType).map(n => n.props.record.id)).toEqual(["Bag", "Pregnancy tea"]);
  await act(async () => renderer!.unmount()); renderer = undefined;
  mock.params = { view: "now", at: "1" };
  await mount(<Library />);
  expect(sourceView().timing.mode).toBe("now");
  mock.baby.state.bootstrap.children = [];
  await act(async () => renderer!.update(<Library />));
  expect(renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).some(n => n.props.accessibilityLabel === "For now")).toBe(false);
});
it("shows a saved tip's stated timing with its quote and saves a simple edit through the outbox", async () => {
  const record = tip("Pregnancy tea", { relevance: { stage: "pregnancy", pregnancy_week_min: 37, quote: "When you get to 37 weeks", origin: "source" } });
  const queue = vi.fn(async () => {});
  mock.baby = { ...mock.baby, records: [record], state: { ...mock.baby.state, records: [record] }, queue };
  mock.params = { id: "Pregnancy tea" };
  await mount(<RecordDetail />);
  // Timing lives shut under More about this post.
  await expand("When this shows up on Today. From 37 weeks");
  await press("From 37 weeks. “When you get to 37 weeks”");
  const from = renderer!.root.findAllByType("TextInput" as React.ElementType).find(n => n.props.accessibilityLabel === "From week")!;
  await act(async () => from.props.onChangeText("36"));
  await press("Save timing");
  expect(queue).toHaveBeenCalledWith(expect.objectContaining({ type: "save", record: expect.objectContaining({ data: expect.objectContaining({
    relevance: expect.objectContaining({ stage: "pregnancy", pregnancy_week_min: 36, quote: null }) }) }) }));
  await press("From 37 weeks. “When you get to 37 weeks”");
  await press("Any time");
  await press("Save timing");
  expect(queue).toHaveBeenLastCalledWith(expect.objectContaining({ record: expect.objectContaining({ data: expect.objectContaining({ relevance: null }) }) }));
});
const checked = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType)
  .filter(n => n.props.accessibilityRole === "radio" && n.props.accessibilityState?.checked).map(n => n.props.accessibilityLabel);
it("shows a cleared timing marker exactly like no timing, and 'Set by you' only beside a stated range", async () => {
  const cleared = tip("Pregnancy tea", { relevance: { origin: "user", stage: null, pregnancy_week_min: null, pregnancy_week_max: null, quote: null } });
  mock.baby = { ...mock.baby, records: [cleared], state: { ...mock.baby.state, records: [cleared] } };
  mock.params = { id: "Pregnancy tea" };
  await mount(<RecordDetail />);
  await expand("When this shows up on Today. Not set");
  const labels = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).map(n => String(n.props.accessibilityLabel));
  expect(labels()).toContain("Add when this is useful. A pregnancy week or baby age");
  expect(labels().some(label => label.includes("Set by you"))).toBe(false);
  const set = { ...cleared, data: { ...cleared.data, relevance: { origin: "user" as const, pregnancy_week_min: 36 } } };
  mock.baby = { ...mock.baby, records: [set], state: { ...mock.baby.state, records: [set] } };
  await act(async () => renderer!.update(<RecordDetail />));
  expect(labels()).toContain("From 36 weeks. Set by you");
});
it("shows All saved as category sections and Not sorted yet; a heading opens its chip, and search goes back to one list", async () => {
  const folder = { ...optimisticRecord({ id: "bag", kind: "collection", title: "Hospital bag", body: "", child_id: null,
    occurred_at: "2026-10-30T00:00:00Z", data: { record_ids: ["Bag"] } }), revision: 1 };
  const records = [tip("Bag", { summary: "Pack light. Really." }), tip("Loose", { suggested_category: labor }), folder];
  mock.baby = { ...mock.baby, records, state: { ...mock.baby.state, records } };
  await mount(<Library />);
  const text = () => renderer!.root.findAllByType("Text" as React.ElementType).map((t) => [t.props.children].flat().join("")).join("|");
  const headings = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).map(n => String(n.props.accessibilityLabel))
    .filter(label => label.includes(" post"));
  expect(headings()).toEqual(["Hospital bag, 1 post. See all", "Not sorted yet, 1 post. Sort"]);
  expect(text()).toContain("Pack light.");
  expect(text()).toContain("Suggested: Labor prep");
  await press("Hospital bag, 1 post. See all");
  expect(checked()).toEqual(["Hospital bag"]);
  expect(sourceView()).toMatchObject({ collectionId: "bag" });
  await press("All saved");
  const search = renderer!.root.findAllByType("TextInput" as React.ElementType).find(n => n.props.placeholder === "Search Saved")!;
  await act(async () => search.props.onChangeText("bag"));
  expect(headings()).toEqual([]);
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType).length).toBeGreaterThan(0);
});
it("orders Saved's chips All saved, For now, Coming up, Needs a category, then her topics, and opens a topic in one tap", async () => {
  const due = new Date(Date.now() + 39 * 86400000), iso = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
  const folder = (id: string, title: string) => ({ ...optimisticRecord({ id, kind: "collection", title, body: "", child_id: null,
    occurred_at: "2026-10-30T00:00:00Z", data: { record_ids: [] } }), revision: 1 });
  const records = [tip("Bag", {}), folder("bag", "Hospital bag"), folder("sleep", "Sleep")];
  mock.baby = { ...mock.baby, records, state: { ...mock.baby.state, records, bootstrap: { ...mock.baby.state.bootstrap,
    children: [{ id: "kid", name: "Isla", due_date: iso, revision: 1 }] } } };
  await mount(<Library />);
  const radios = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).filter(n => n.props.accessibilityRole === "radio");
  expect(radios().map(n => n.props.accessibilityLabel)).toEqual(["All saved", "For now", "Coming up", "Needs a category", "Hospital bag", "Sleep", "Categories"]);
  expect(checked()).toEqual(["All saved"]);
  await press("Sleep");
  expect(checked()).toEqual(["Sleep"]);
  expect(sourceView()).toMatchObject({ collectionId: "sleep", uncategorized: false });
  await press("Categories");
  expect(checked()).toEqual(["Categories"]);
  await press("Hospital bag. 0 saved items");
  expect(checked()).toEqual(["Hospital bag"]);
});
it("in Select, ticks only the shelves' rows: For now rests unticked and out of VoiceOver's way, and See all keeps her ticks (#1051 review)", async () => {
  const due = new Date(Date.now() + 39 * 86400000), iso = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
  const folder = { ...optimisticRecord({ id: "bag", kind: "collection", title: "Hospital bag", body: "", child_id: null,
    occurred_at: "2026-10-30T00:00:00Z", data: { record_ids: ["Bag"] } }), revision: 1 };
  const records = [tip("Bag", {}), folder];
  mock.baby = { ...mock.baby, records, state: { ...mock.baby.state, records, bootstrap: { ...mock.baby.state.bootstrap,
    children: [{ id: "kid", name: "Isla", due_date: iso, revision: 1 }] } } };
  // At this size For now draws saved rows too, the ones that could have picked up a tick.
  mock.fontScale = 2;
  await mount(<Library />);
  await press("Select");
  const resting = renderer!.root.findAll((n) => String(n.type) === "View" && n.props.accessibilityElementsHidden === true && n.props.importantForAccessibility === "no-hide-descendants");
  expect(resting).toHaveLength(1);
  const shelfRows = resting[0].findAll((n) => n.props.accessibilityRole === "button" && String(n.props.accessibilityLabel).startsWith("Bag"));
  expect(shelfRows.length).toBeGreaterThan(0);
  expect(resting[0].findAll((n) => n.props.accessibilityRole === "checkbox")).toEqual([]);
  const ticks = () => renderer!.root.findAll((n) => typeof n.type === "string" && n.props.accessibilityRole === "checkbox");
  expect(ticks().length).toBeGreaterThan(0);
  await act(async () => ticks()[0].props.onPress());
  // A section heading's See all does nothing while she selects, so her tick stays.
  const sections = renderer!.root.findAll((n) => typeof n.props.onOpenCategory === "function")[0];
  await act(async () => { sections.props.onOpenCategory("bag"); sections.props.onSeeUnsorted(); });
  expect(ticks()[0].props.accessibilityState).toMatchObject({ checked: true });
  expect(renderer!.root.findAll((n) => n.props.accessibilityLabel === "Cancel").length).toBeGreaterThan(0);
});
it("falls back to All saved when For now has no current week, such as a due date past 44 weeks", async () => {
  const records = [tip("Pregnancy tea", { relevance: { stage: "pregnancy" } })];
  mock.baby = { ...mock.baby, records, state: { ...mock.baby.state, records, bootstrap: { ...mock.baby.state.bootstrap,
    children: [{ id: "kid", name: "Isla", due_date: "2025-12-01", revision: 1 }] } } };
  mock.params = { view: "now", at: "1" };
  await mount(<Library />);
  expect(checked()).toEqual(["All saved"]);
  expect(sourceView()).toMatchObject({ uncategorized: false, timing: undefined });
  expect(renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).some(n => n.props.accessibilityLabel === "For now")).toBe(false);
});
it("uses the ongoing pregnancy for Saved timing beside an older sibling", async () => {
  const records = [tip("Pregnancy tea", { relevance: { stage: "pregnancy" } })];
  mock.baby = { ...mock.baby, records, state: { ...mock.baby.state, records, bootstrap: { ...mock.baby.state.bootstrap,
    children: [{ id: "ana", name: "Ana", birth_date: "2024-04-01", revision: 1 }, { id: "isla", name: "Isla", due_date: "2099-12-10", revision: 1 }] } } };
  mock.params = { view: "now", at: "1" };
  await mount(<Library />);
  expect(sourceView()).toMatchObject({ timing: { mode: "now", childId: "isla", context: { stage: "pregnancy", value: 0 } } });
});
it("says a child's age, not a baby's, when For now is empty for a school-age child", async () => {
  mock.baby = { ...mock.baby, records: [], state: { ...mock.baby.state, records: [], bootstrap: { ...mock.baby.state.bootstrap,
    children: [{ id: "juniper", name: "Juniper", birth_date: "2019-03-04", revision: 1 }] } } };
  mock.params = { view: "now", at: "1" };
  await mount(<Library />);
  const words = renderer!.root.findAllByType("Text" as React.ElementType).map((n) => [n.props.children].flat().join("")).join(" ");
  expect(words).toContain("Saved tips that mention a pregnancy week or a child’s age show up here.");
  expect(words).not.toContain("baby age");
});
describe("Related, on saved writing", () => {
  const headings = () => renderer!.root.findAll((n) => n.props.kind === "heading").map((n) => [n.props.children].flat().join(""));
  const open = async (id: string) => { mock.params = { id }; await mount(<RecordDetail />); };
  it("shows on a journal entry and a doctor question", async () => {
    await open("Journal observation");
    expect(headings()).toContain("Related");
    await act(async () => renderer!.unmount());
    await open("Doctor question");
    expect(headings()).toContain("Related");
    await press(profileToday(new Date(), "Pacific/Guam").getFullYear() === 2026 ? "On October 30" : "On October 30, 2026");  // A past year is named.
    expect(mock.stack.at(-1)).toMatchObject({ pathname: "/day", params: { day: "2026-10-30" } });
  });
  it("stays off care logs, saved posts and checklists, which need their own actions first", async () => {
    for (const id of ["Bottle observation", "Saved source"]) {
      await open(id);
      expect(headings()).not.toContain("Related");
      await act(async () => renderer!.unmount());
    }
    const list = { ...row("list", "journal"), kind: "routine" as const, data: { routine_type: "checklist" as const, items: [] } };
    mock.baby.records = [list]; mock.baby.state.records = [list];
    await open("list");
    expect(headings()).not.toContain("Related");
  });
});
it("switches Journal's filter each time Today opens it, even to the same filter", async () => {
  mock.params = { filter: "question", at: "1" };
  await mount(<Journal />);
  expect(checked()).toEqual(["Doctor questions"]);
  await press("Notes");
  expect(checked()).toEqual(["Notes"]);
  mock.params = { filter: "question", at: "2" };
  await act(async () => renderer!.update(<Journal />));
  expect(checked()).toEqual(["Doctor questions"]);
});
describe("finding Journal again", () => {
  const entry = (kind: "journal" | "question") => { mock.params = { id: kind === "journal" ? "Journal observation" : "Doctor question" }; return mount(<RecordDetail />); };
  it("opens one on top from an entry with none under it, on the kind she was reading, and Back returns", async () => {
    mock.stack = [{ pathname: "/(tabs)/(today)" }, { pathname: "/record/[id]" }];
    await entry("journal");
    await press("Your journal");
    expect(mock.stack).toHaveLength(3);
    expect(mock.stack.at(-1)).toEqual({ pathname: "/journal", params: { filter: "journal", at: expect.any(String) } });
    await act(async () => renderer!.unmount());
    mock.stack = [{ pathname: "/(tabs)/(today)" }, { pathname: "/record/[id]" }];
    await entry("question");
    await press("Your journal");
    expect(mock.stack.at(-1)!.params.filter).toBe("question");
  });
  it("goes back to the Journal she came through, so its search and filter stay as she left them", async () => {
    mock.stack = [{ pathname: "/(tabs)/(today)" }, { pathname: "/journal", params: { filter: "question", at: "1" } }, { pathname: "/record/[id]" }];
    await entry("journal");
    await press("Your journal");
    expect(mock.stack.map((route) => route.pathname)).toEqual(["/(tabs)/(today)", "/journal"]);
    expect(mock.stack.at(-1)!.params.filter).toBe("question");
  });
  it("only offers it on what lives in Journal", async () => {
    mock.params = { id: "Saved source" };
    await mount(<RecordDetail />);
    expect(renderer!.root.findAll((n) => n.props.accessibilityLabel?.startsWith?.("Your journal"))).toHaveLength(0);
  });
  it("gives Saved a quiet way there, and keeps diary entries out of its list", async () => {
    await mount(<Library />);
    expect(mock.views.every((view) => view.kind !== "journal")).toBe(true);
    await press("Your journal");
    expect(mock.stack.at(-1)).toEqual({ pathname: "/journal", params: { filter: "all", at: expect.any(String) } });
    // Choosing posts leaves room for nothing else.
    await press("Select");
    expect(renderer!.root.findAll((n) => n.props.accessibilityLabel?.startsWith?.("Your journal"))).toHaveLength(0);
  });
});
it("hides suggestions on posts with a queued save, drops (new) for a same-name category, and ignores a double tap", async () => {
  const records = [tip("Pregnancy tea", { suggested_category: labor }), tip("Bag list", { suggested_category: { ...labor, name: "hospital bag", collection_id: null } }),
    tip("Colostrum", { suggested_category: { ...labor, name: "Breastfeeding", collection_id: null } }),
    { ...optimisticRecord({ id: "bag-folder", kind: "collection", title: "Hospital Bag", body: "", child_id: null, occurred_at: "2026-10-30T00:00:00Z", data: { record_ids: [] } }), revision: 2 }];
  let finish!: () => void;
  const decide = vi.fn((items: { record_id: string }[]) => new Promise((done) => { finish = () => done({
    results: items.map(({ record_id }) => ({ record_id, status: "accepted", collection_id: "labor" })), records: [], collections: [] }); }));
  const outbox = [{ type: "save", id: "m1", generation: 1, files: [], record: records[0] }];
  mock.baby = { ...mock.baby, records, state: { ...mock.baby.state, records, outbox }, api: { ...mock.baby.api, decideSuggestions: decide, record: async () => records[1] } };
  await mount(<Library />);
  await press("Needs a category");
  const labels = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).map(n => String(n.props.accessibilityLabel));
  expect(labels().some(label => label.includes("“Pregnancy tea”"))).toBe(false);
  expect(labels()).toContain("Add “Bag list” to hospital bag");
  expect(labels()).toContain("Add “Colostrum” to Breastfeeding (new category)");
  const button = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).find(n => n.props.accessibilityLabel === "Accept all 2 suggestions")!;
  await act(async () => { button.props.onPress(); button.props.onPress(); });
  expect(decide).toHaveBeenCalledTimes(1);
  expect(decide.mock.calls[0][0].map((item: { record_id: string }) => item.record_id)).toEqual(["Bag list", "Colostrum"]);
  await act(async () => { finish(); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(mock.toasts.at(-1)[0]).toBe("Filed 2 posts into 2 categories.");
});
describe("the rest of Saved, under its shelves", () => {
  const post = (id: string, day: number) => ({ ...row(id, "source"), occurred_at: `2026-10-${String(day).padStart(2, "0")}T00:00:00Z` }),
    folder = { ...row("Hospital bag", "source"), kind: "collection", data: { record_ids: ["a", "b", "c", "d", "older"] } };
  const newest = [post("a", 20), post("b", 19), post("c", 18), post("d", 17)];
  const posts = () => renderer!.root.findAllByType("RecordRow" as React.ElementType).map((n) => n.props.record.id);
  const words = () => renderer!.root.findAllByType("Text" as React.ElementType).map((n) => [n.props.children].flat().join(""));
  const offers = (title: string) => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).some((n) => n.props.accessibilityLabel === title);
  const hold = (records: any[]) => { mock.baby = { ...mock.baby, records, state: { ...mock.baby.state, records } }; };
  /** The phone crashes on words outside a Text, which these mocks don't. */
  const bareWords = () => renderer!.root.findAll((n) => typeof n.type === "string" && !["Text", "TextInput"].includes(n.type) && n.children.some((child) => typeof child === "string" && !!child.trim()));
  it("shows each post once, and moves no shelf when older ones load", async () => {
    hold([...newest, folder]);
    mock.history = { rows: newest, more: true };
    await mount(<Library />);
    expect(bareWords()).toEqual([]);
    expect(posts()).toEqual([]);
    await press("Show more posts");
    expect(words()).toContain("More posts");
    expect(posts()).toEqual(["d"]);
    expect(offers("Show more posts")).toBe(false);
    // An older post that isn't filed anywhere would start a new shelf; it joins the list instead.
    const loose = post("loose", 2), shelves = () => words().slice(0, words().indexOf("More posts")), before = shelves();
    hold([...newest, folder, loose]);
    mock.history = { rows: [...newest, loose], more: false };
    await act(async () => renderer!.update(<Library />));
    expect(shelves()).toEqual(before);
    expect(posts()).toEqual(["d", "loose"]);
    expect(bareWords()).toEqual([]);
    // One saved since, here or on another phone, still goes to the top, with its suggestion.
    const fresh = { ...post("fresh", 25), data: { suggested_category: labor } } as any;
    hold([fresh, ...newest, folder, loose]);
    mock.history = { rows: [fresh, ...newest, loose], more: false };
    await act(async () => renderer!.update(<Library />));
    expect(shelves().join(" ")).toContain("Not sorted yet");
    expect(offers("Add “fresh” to Labor prep")).toBe(true);
    expect(posts()).toEqual(["d", "loose"]);
  });
  it("lists every post that synced while it was open, and keeps one dated with the last page's end off the shelves", async () => {
    hold([...newest, folder]);
    mock.history = { rows: newest, more: true };
    await mount(<Library />);
    await press("Show more posts");
    // Background sync reaches the phone's own copy, not the page that's open. The shelf has room for three.
    const synced = [24, 23, 22, 21].map((day) => post(`synced-${day}`, day));
    hold([...synced, ...newest, folder, post("tie", 17)]);
    await act(async () => renderer!.update(<Library />));
    expect(posts()).toEqual(["synced-21", "d"]);
    mock.history = { rows: [...newest, post("tie", 17)], more: false };
    await act(async () => renderer!.update(<Library />));
    expect(posts()).toEqual(["synced-21", "d", "tie"]);
  });
  it("puts an older post on its shelf once it's filed", async () => {
    const old = post("old", 2), shelf = { ...folder, id: "first-weeks", title: "First weeks", data: { record_ids: ["old"] } };
    hold([...newest, folder]);
    mock.history = { rows: newest, more: true };
    await mount(<Library />);
    await press("Show more posts");
    hold([...newest, folder, old]);
    mock.history = { rows: [...newest, old], more: false };
    await act(async () => renderer!.update(<Library />));
    expect(posts()).toEqual(["d", "old"]);
    await press("Select");
    await press("Choose category · 0 selected");
    mock.baby.commit = async () => hold([...newest, folder, old, shelf]);
    await act(async () => mock.picker.onSaved(shelf, ["old"]));
    await act(async () => renderer!.update(<Library />));
    expect(words().join(" ")).toContain("First weeks");
    expect(posts()).toEqual(["d"]);
  });
  it("closes again after a search", async () => {
    hold([...newest, folder]);
    mock.history = { rows: newest };
    await mount(<Library />);
    await press("Show more posts");
    const search = () => renderer!.root.findAllByType("TextInput" as React.ElementType)[0];
    await act(async () => search().props.onChangeText("bag"));
    await act(async () => search().props.onChangeText(""));
    expect(offers("Show more posts")).toBe(true);
    expect(posts()).toEqual([]);
  });
  it("loads them at once when everything here is already on a shelf, and starts over for another child", async () => {
    hold([newest[0], folder]);
    const loadMore = vi.fn(async () => {});
    mock.history = { rows: [newest[0]], more: true, loadMore };
    await mount(<Library />);
    await press("Show more posts");
    expect(loadMore).toHaveBeenCalledOnce();
    expect(words()).not.toContain("More posts");
    expect(offers("Load more posts")).toBe(true);
    mock.baby = { ...mock.baby, state: { ...mock.baby.state, selectedChild: "sister" } };
    await act(async () => renderer!.update(<Library />));
    expect(offers("Load more posts")).toBe(false);
  });
  it.each([{ loading: true }, { error: "You’re offline." }])("offers nothing when there's nothing to show yet (%o)", async (state) => {
    hold([newest[0], folder]);
    mock.history = { rows: [newest[0]], more: true, ...state };
    await mount(<Library />);
    expect(offers("Show more posts")).toBe(false);
  });
});
it("offers another category when the suggested one can't be updated, and says plainly when offline", async () => {
  const records = [tip("Pregnancy tea", { suggested_category: labor })];
  const { ApiError } = await import("./api");
  const decide = vi.fn(async () => { throw new ApiError("Some details need review.", 422); });
  mock.baby = { ...mock.baby, records, state: { ...mock.baby.state, records }, api: { ...mock.baby.api, decideSuggestions: decide } };
  await mount(<Library />);
  await press("Needs a category");
  await press("Add “Pregnancy tea” to Labor prep");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const notices = () => renderer!.root.findAllByType("Text" as React.ElementType).map(n => [n.props.children].flat().join(""));
  expect(notices()).toContain("This category can’t be updated. Choose another category.");
  await press("Choose another category");
  expect(mock.picker.sourceIds).toEqual(["Pregnancy tea"]);
  decide.mockImplementation(async () => { throw new ApiError("Could not connect.", 0); });
  await act(async () => mock.picker.onClose());
  await press("Add “Pregnancy tea” to Labor prep");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(notices()).toContain("You’re offline. Try again when you’re connected.");
  expect(labels422()).not.toContain("Choose another category");
  function labels422() { return renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).map(n => String(n.props.accessibilityLabel)); }
});


it("keeps Ask history named and the composer scalable at accessibility sizes", async () => {
  mock.fontScale = 3.1;
  await mount(<AskEntry />);
  const input = renderer!.root.findByType("TextInput" as React.ElementType);
  expect(input.props.maxFontSizeMultiplier).toBe(0);
  expect(input.props.style.fontSize).toBe(17);
  expect(renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).some(n => n.props.accessibilityLabel === "History")).toBe(true);
  mock.fontScale = 1;
  await act(async () => renderer!.update(<AskEntry />));
  expect(renderer!.root.findByType("TextInput" as React.ElementType)).not.toBe(input);
});

it("shows a custom entry's own title beside its numbers, and doesn't repeat a medicine's name", async () => {
  const bath = optimisticRecord({ id: "bath", kind: "custom", title: "First bath with Dad", body: "", child_id: null, occurred_at: "2026-11-04T02:00:00Z", data: { label: "Bath", value: 2, unit: "min" } as never });
  mock.baby.records = [bath]; mock.baby.state = { ...mock.baby.state, records: [bath] }; mock.params = { id: bath.id };
  await mount(<RecordDetail />);
  expect(JSON.stringify(renderer!.toJSON())).toContain("First bath with Dad");
  await act(async () => renderer!.unmount());
  const dose = optimisticRecord({ id: "dose", kind: "medicine", title: "Vitamin D", body: "", child_id: null, occurred_at: "2026-11-04T02:00:00Z", data: { name: "Vitamin D" } as never });
  mock.baby.records = [dose]; mock.baby.state = { ...mock.baby.state, records: [dose] }; mock.params = { id: dose.id };
  await mount(<RecordDetail />);
  expect((JSON.stringify(renderer!.toJSON()).match(/Vitamin D/g) ?? []).length).toBe(1);
});

it("shows contraction start, end and duration on detail, and lets an open contraction be stopped with Undo", async () => {
  const ended = optimisticRecord({ id: "c-done", kind: "contraction", title: "Contraction", body: "", child_id: null, occurred_at: "2026-11-04T02:00:00Z", data: { end_at: "2026-11-04T02:00:55Z" } });
  mock.baby.records = [ended]; mock.baby.state = { ...mock.baby.state, records: [ended] }; mock.params = { id: ended.id };
  await mount(<RecordDetail />);
  const texts = () => renderer!.root.findAll((n) => n.props?.numeric === true).map((n) => [n.props.children].flat().join("")).join(" | ");
  expect(texts()).toContain("Started ");
  expect(texts()).toContain("Ended ");
  expect(texts()).toContain("55 sec");
  await act(async () => renderer!.unmount());

  const open = optimisticRecord({ id: "c-open", kind: "contraction", title: "Contraction", body: "", child_id: null, occurred_at: new Date().toISOString(), data: {} });
  const queued: any[] = [];
  mock.baby.queue = vi.fn(async (m: any) => { queued.push(m); });
  mock.baby.records = [open]; mock.baby.state = { ...mock.baby.state, records: [open] }; mock.params = { id: open.id };
  await mount(<RecordDetail />);
  await press("Stop this contraction now");
  expect(queued).toHaveLength(1);
  expect(queued[0]).toMatchObject({ type: "session_action", record_id: "c-open", action: { action: "finish" } });
  expect(mock.toasts.at(-1)![0]).toBe("Stopped");
  await act(async () => { await mock.toasts.at(-1)![1].onPress(); });
  expect(queued[1]).toMatchObject({ type: "session_action", record_id: "c-open", action: { action: "undo", target: queued[0].action.id } });
  await act(async () => renderer!.unmount());

  const stale = optimisticRecord({ id: "c-stale", kind: "contraction", title: "Contraction", body: "", child_id: null, occurred_at: "2026-11-04T02:00:00Z", data: {} });
  mock.baby.records = [stale]; mock.baby.state = { ...mock.baby.state, records: [stale] }; mock.params = { id: stale.id };
  await mount(<RecordDetail />);
  const staleTexts = renderer!.root.findAllByType("Text" as React.ElementType).map((n) => [n.props.children].flat().join(""));
  expect(staleTexts).toContain("No end time");
  expect(staleTexts).toContain("No end time was recorded for this contraction.");
});

it("switches contraction detail to No end time when the 30-minute limit expires and ignores a stale stop", async () => {
  vi.useFakeTimers();
  try {
    const startedAt = new Date("2026-11-05T02:00:00.000Z");
    vi.setSystemTime(new Date(startedAt.getTime() + 29 * 60_000));
    const open = optimisticRecord({ id: "c-expiring", kind: "contraction", title: "Contraction", body: "", child_id: null, occurred_at: startedAt.toISOString(), data: {} });
    const queued: any[] = [];
    mock.baby.queue = vi.fn(async (m: any) => { queued.push(m); });
    mock.baby.records = [open]; mock.baby.state = { ...mock.baby.state, records: [open] }; mock.params = { id: open.id };
    await mount(<RecordDetail />);
    const stopButton = renderer!.root.findAll((n) => n.props?.accessibilityLabel === "Stop this contraction now")[0];
    expect(stopButton).toBeDefined();
    const stalePress = stopButton.props.onPress as () => Promise<void>;
    await act(async () => { vi.advanceTimersByTime(60_000); });
    const texts = renderer!.root.findAllByType("Text" as React.ElementType).map((n) => [n.props.children].flat().join(""));
    expect(texts).toContain("No end time");
    expect(texts).toContain("No end time was recorded for this contraction.");
    expect(renderer!.root.findAll((n) => n.props?.accessibilityLabel === "Stop this contraction now")).toHaveLength(0);
    await act(async () => { await stalePress(); });
    expect(queued).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it("filters care logs by Feeds, Diapers, Sleep and Contractions", async () => {
  mock.params = { filter: "care" };
  const diaper = optimisticRecord({ id: "d1", kind: "diaper", title: "Diaper", body: "", child_id: null, occurred_at: "2026-10-30T01:00:00Z", data: { type: "wet" } });
  const sleep = optimisticRecord({ id: "s1", kind: "sleep", title: "Sleep", body: "", child_id: null, occurred_at: "2026-10-30T02:00:00Z", data: { end_at: "2026-10-30T03:00:00Z" } });
  const contraction = optimisticRecord({ id: "c1", kind: "contraction", title: "Contraction", body: "", child_id: null, occurred_at: "2026-10-30T04:00:00Z", data: { end_at: "2026-10-30T04:00:50Z" } });
  const records = [contraction, sleep, diaper, row("Bottle observation", "feeding")];
  mock.baby.records = records;
  mock.baby.state = { ...mock.baby.state, records };
  mock.baby.api.records = async ({ kinds }: any) => ({ items: records.filter((r) => kinds.includes(r.kind)), total: records.length, has_more: false });
  await mount(<CareLogs />);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType).map((n) => n.props.record.kind)).toEqual(["contraction", "sleep", "diaper", "feeding"]);
  await press("Diapers");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType).map((n) => n.props.record.kind)).toEqual(["diaper"]);
  await press("Contractions");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType).map((n) => n.props.record.kind)).toEqual(["contraction"]);
  await press("All care");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType)).toHaveLength(4);
  await act(async () => renderer!.unmount());

  // Empty state and reset when no contractions are logged
  const noContractions = [sleep, diaper];
  mock.baby.records = noContractions;
  mock.baby.state = { ...mock.baby.state, records: noContractions };
  mock.baby.api.records = async ({ kinds }: any) => ({ items: noContractions.filter((r) => kinds.includes(r.kind)), total: noContractions.length, has_more: false });
  await mount(<CareLogs />);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  await press("Contractions");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType)).toHaveLength(0);
  expect(renderer!.root.findAllByType("Text" as React.ElementType).map((n) => [n.props.children].flat().join(""))).toContain("No contractions logged yet");
  await press("Show all care");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  expect(renderer!.root.findAllByType("RecordRow" as React.ElementType)).toHaveLength(2);
});

it.each(["available", "gone"])("drops an unavailable child from Care logs requests and links with %s selected", async selected => {
  mock.params = { child: "gone" };
  mock.stack = [{ pathname: "/care-logs", params: mock.params }];
  mock.baby.state.bootstrap.children = [{ id: "available", name: "Ana" }];
  mock.baby.state.selectedChild = selected;
  const records = mock.baby.api.records = vi.fn(async () => ({ items: [], has_more: false }));
  await mount(<CareLogs />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  expect(records).not.toHaveBeenCalled();
  expect(JSON.stringify(renderer!.toJSON())).toContain("profile is no longer available");
  await press("Open Care logs");
  expect(mock.stack.at(-1)?.pathname).toBe("/care-logs");
  expect(mock.stack.at(-1)?.params?.child).toBeUndefined();
});

it("lists care logs newest first across pages, and opens the doctor summary and visits for the baby shown", async () => {
  const feed = (id: string, occurred_at: string) => ({ ...optimisticRecord({ id, kind: "feeding", title: id, body: "", child_id: "baby", data: {}, occurred_at }) });
  const newest = feed("newest", "2026-10-30T05:00:00Z"), middle = feed("middle", "2026-10-29T05:00:00Z"), oldest = feed("oldest", "2026-10-20T05:00:00Z");
  mock.params = { filter: "care", child: "baby" };
  mock.stack = [{ pathname: "/(tabs)" }, { pathname: "/care-logs", params: { filter: "care" } }];
  mock.baby.records = [];
  mock.baby.state = { ...mock.baby.state, records: [], outbox: [], selectedChild: "other", bootstrap: { ...mock.baby.state.bootstrap, children: [{ id: "baby", name: "Ana" }, { id: "other", name: "Kai" }] } };
  mock.baby.commit = async (change: any) => { mock.baby.state = change(mock.baby.state); mock.baby.records = mock.baby.state.records; };
  const records = vi.fn(async ({ offset }: any) => offset ? { items: [oldest], total: 3, has_more: false } : { items: [newest, middle], total: 3, has_more: true });
  mock.baby.api.records = records;
  await mount(<CareLogs />);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  const visible = () => renderer!.root.findAllByType("RecordRow" as React.ElementType).map((n) => n.props.record.id);
  expect(mock.baby.state.selectedChild).toBe("other");
  expect(visible()).toEqual(["newest", "middle"]);
  await press("Load older logs");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  expect(visible()).toEqual(["newest", "middle", "oldest"]);
  expect(records.mock.calls.at(-1)![0]).toMatchObject({ child_id: "baby", offset: 2 });
  await press("Doctor summary");
  expect(mock.stack.at(-1)).toEqual({ pathname: "/doctor-summary", params: { child: "baby" } });
  await press("Well visits & shots");
  expect(mock.stack.at(-1)).toEqual({ pathname: "/well-visits", params: { child: "baby" } });
});

it("#977: a diaper's photo button counts one still waiting to upload, and a concern's page goes by what it is", async () => {
  const diaper = { ...row("poo", "feeding"), kind: "diaper" as const, title: "Diaper", body: "", child_id: null, data: { type: "dirty" as const } };
  const queued = { id: "m", generation: 1, type: "save", record: diaper, files: [{ id: "f", uri: "file:///f", name: "f.jpg", mime_type: "image/jpeg" }] };
  const button = (title: string) => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).find((n) => n.props.accessibilityLabel === title);
  mock.baby.records = [diaper];
  mock.baby.state = { ...mock.baby.state, records: [diaper], outbox: [] };
  mock.params = { id: "poo" };
  await mount(<RecordDetail />);
  expect(button("Add a photo")).toBeDefined();
  await act(async () => renderer!.unmount());
  mock.baby.state = { ...mock.baby.state, outbox: [queued] };
  await mount(<RecordDetail />);
  expect(button("Add or remove photos")).toBeDefined();
  await act(async () => renderer!.unmount());
  const concern = { ...row("yellow", "journal"), title: "Journal entry", body: "", data: { concern: true, attachment_ids: ["p"] } };
  mock.baby.records = [concern];
  mock.baby.state = { ...mock.baby.state, records: [concern], outbox: [] };
  mock.params = { id: "yellow" };
  await mount(<RecordDetail />);
  expect(JSON.stringify(renderer!.toJSON())).toContain("Something I’m worried about");
  expect(JSON.stringify(renderer!.toJSON())).not.toContain("Journal entry");
});
it("#977 round 1: never offers a caregiver a diaper photo, and a parent still gets the button", async () => {
  const diaper = { ...row("poo", "feeding"), kind: "diaper" as const, title: "Diaper", body: "", child_id: null, space_id: "fam", data: { type: "dirty" as const } };
  const button = (title: string) => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).find((n) => n.props.accessibilityLabel === title);
  for (const [role, offered] of [["caregiver", false], ["parent", true]] as const) {
    mock.baby.records = [diaper];
    mock.baby.state = { ...mock.baby.state, records: [diaper], outbox: [], bootstrap: { ...mock.baby.state.bootstrap, personal_space_id: "me",
      spaces: [{ id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role, generation: 1 }] } };
    mock.params = { id: "poo" };
    await mount(<RecordDetail />);
    expect(!!button("Add a photo"), role).toBe(offered);
    await act(async () => renderer!.unmount());
    renderer = undefined;
  }
});
it("#977 round 2: names a concern's unfinished draft by its baby, so two babies' drafts don't look the same", async () => {
  const concern = (child: string) => ({ id: `d-${child}`, kind: "journal" as const, title: "", body: "Looks yellow", child_id: child, occurred_at: "2026-10-30T00:00:00Z", data: { concern: true }, files: [] });
  mock.baby.state = { ...mock.baby.state, drafts: { "new:concern:a": concern("a"), "new:concern:b": concern("b"), "new:journal": { ...concern("a"), id: "j", data: {}, body: "A thought" } },
    bootstrap: { ...mock.baby.state.bootstrap, children: [{ id: "a", name: "Ana", revision: 1 }, { id: "b", name: "Bea", revision: 1 }] } };
  await mount(<Journal />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  const drafts = renderer!.root.findAll((n) => String(n.type) === "Row" || String(n.type) === "AnimatedPressable").map((n) => n.props.title ?? n.props.accessibilityLabel).filter(Boolean);
  expect(drafts.some((t: string) => t.startsWith("Something I’m worried about · Ana"))).toBe(true);
  expect(drafts.some((t: string) => t.startsWith("Something I’m worried about · Bea"))).toBe(true);
  expect(drafts.some((t: string) => t.startsWith("A thought"))).toBe(true);
});

it("keeps the word Help in every tab's header at the largest text, beside another action too (#909)", async () => {
  mock.fontScale = 3.1;
  const word = () => renderer!.root.findAll(n => String(n.type) === "Text" && n.props.children === "Help");
  const helps = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).filter(n => n.props.accessibilityLabel === "Help");
  // Today's header has only Help and the account circle, so a grandparent at the largest text still reads "Help".
  await mount(<TabActions />);
  expect(word().length).toBeGreaterThan(0);
  expect(helps()).toHaveLength(1);
  await act(async () => renderer!.unmount());
  // Beside another action (Saved's Select, Tracker's search) it's still the word: the bar's title shortens first.
  await mount(<TabActions action={<React.Fragment />} />);
  expect(word().length).toBeGreaterThan(0);
  expect(helps()).toHaveLength(1);
  await act(async () => renderer!.unmount());
  // A pushed care page's header (an entry's ⋯ and pencil, Tracker's search) keeps the word too; the others fold to circles.
  await mount(<CareActions action={<><HeaderIconButton icon="ellipsis-horizontal" label="More actions" onPress={() => {}} /><HeaderIconButton icon="pencil-outline" label="Edit" onPress={() => {}} /></>} />);
  expect(word()).toHaveLength(1);
  expect(helps()).toHaveLength(1);
  // Help's word grows to 1.4× at most, so a 72pt pill, a 44pt ⋯ and a 44pt pencil fit an SE's bar beside Back.
  expect(word()[0].props.maxFontSizeMultiplier).toBe(1.4);
  mock.fontScale = 1;
});

it.each([
  ["Pacific/Honolulu", "Pacific/Kiritimati", "2027-03-09T22:00:00Z"],
  ["Pacific/Kiritimati", "Pacific/Honolulu", "2027-03-10T22:00:00Z"],
])("opens the shot on the clinic date from %s", async (profile, timezone, occurred_at) => {
  const records = [
    { ...row("checkup", "journal"), kind: "event", child_id: "baby", occurred_at, data: { completed_test: true, timezone } },
    { ...row("shot", "journal"), kind: "custom", child_id: "baby", occurred_at, data: { label: "Shot", event_id: "checkup" } },
  ];
  mock.baby.records = records;
  mock.baby.state = { ...mock.baby.state, records, bootstrap: { ...mock.baby.state.bootstrap, profile: { timezone: profile } } };
  mock.params = { id: "shot" };
  await mount(<RecordDetail />);
  expect(renderer!.root.findAll(n => n.props.subtitle === "March 10, 2027").length).toBeGreaterThan(0);
});

describe("the chosen child across Journal and older links (#1206)", () => {
  const ana = { id: "ana", name: "Ana", space_id: "fam", birth_date: "2026-11-01" }, kai = { id: "kai", name: "Kai", space_id: "fam", birth_date: "2024-03-01" };
  const text = () => renderer!.root.findAllByType("Text" as React.ElementType).map((n) => [n.props.children].flat().join("")).join(" | ");
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  function siblings(selected: string | null, children: any[] = [ana, kai]) {
    mock.baby.state = { ...mock.baby.state, selectedChild: selected, bootstrap: { ...mock.baby.state.bootstrap, children } };
    return mock.baby.api.records = vi.fn(async (_filters: Record<string, unknown>) => ({ items: [], total: 0, has_more: false }));
  }

  it.each([[{ child: "ana" }, { filter: "care", child: "ana" }], [{ filter: "sleep", child: "kai" }, { filter: "sleep", child: "kai" }]])(
    "an old Care history link (%o) keeps its child on Care logs", async (params, lands) => {
      mock.params = params;
      await mount(<CareHistory />);
      expect(renderer!.root.findByType("Redirect" as React.ElementType).props.href).toEqual({ pathname: "/care-logs", params: lands });
    });

  it("asks whose report to prepare from Everything in Care logs even with a baby selected on Today", async () => {
    siblings("ana");
    mock.params = { child: "kai" };
    mock.stack = [{ pathname: "/care-logs", params: mock.params }];
    await mount(<CareLogs />);
    await act(async () => mock.childFilter.onChoose(""));
    await act(async () => renderer!.update(<CareLogs />));
    await press("Doctor summary");
    expect(mock.stack.at(-1)).toEqual({ pathname: "/doctor-summary", params: { choose: "1" } });
    expect(mock.baby.state.selectedChild).toBe("ana");
  });

  it("an old Journal care link keeps its child too", async () => {
    mock.params = { filter: "feeding", child: "ana" };
    await mount(<Journal />);
    expect(renderer!.root.findByType("Redirect" as React.ElementType).props.href).toEqual({ pathname: "/care-logs", params: { filter: "feeding", child: "ana" } });
  });

  it("opens on the child's home's child, says whose it is, and writes for that child without changing Today's", async () => {
    const records = siblings("kai");
    mock.params = { filter: "question", child: "ana" };
    mock.stack = [{ pathname: "/child", params: { id: "ana" } }, { pathname: "/journal", params: mock.params }];
    await mount(<Journal />);
    await settle();
    expect(records.mock.calls.at(-1)![0]).toMatchObject({ child_id: "ana", include_general: true });
    expect(text()).toContain("Entries for Ana, and those for no baby in particular.");
    await press("Doctor summary");
    expect(mock.stack.at(-1)).toEqual({ pathname: "/doctor-summary", params: { child: "ana" } });
    mock.stack.pop(); mock.params = { filter: "question", child: "ana" };
    await press("Write");
    // It starts a new question for Ana, and never names a baby a kept draft would move to.
    expect(mock.stack.at(-1)).toEqual({ pathname: "/edit", params: { kind: "question", startFor: "ana" } });
    expect(mock.baby.state.selectedChild).toBe("kai");
  });

  it("reopens a kept draft for the baby it was started for, and names that baby on its row", async () => {
    siblings("kai");
    mock.baby.state.drafts = { "new:note": { id: "d", kind: "journal", title: "", body: "Rolled over", child_id: "kai", data: {}, occurred_at: "2026-12-01T00:00:00Z", files: [] } };
    mock.params = { filter: "journal", child: "ana" };
    await mount(<Journal />);
    await settle();
    const draftRow = renderer!.root.findAll((n) => n.props.title === "Rolled over" && n.props.detail)[0];
    expect(draftRow.props.detail).toBe("Kai · Unfinished draft");
    await act(async () => renderer!.unmount());
    // One for nobody, and one for a baby no longer on this account, say so rather than borrowing this page's baby.
    mock.baby.state.drafts = { "new:note": { ...mock.baby.state.drafts["new:note"], child_id: null }, "new:question": { id: "q", kind: "question", title: "", body: "Rash?", child_id: "gone", data: {}, occurred_at: "2026-12-01T00:00:00Z", files: [] } };
    await mount(<Journal />);
    await settle();
    expect(renderer!.root.findAll((n) => n.props.title === "Rolled over" && n.props.detail)[0].props.detail).toBe("For me · Unfinished draft");
    expect(renderer!.root.findAll((n) => n.props.title === "Rash?" && n.props.detail)[0].props.detail).toBe("Profile no longer available · Unfinished draft");
    await press("Write");
    // Only `startFor`, which Edit uses for a new entry alone: Kai's draft never moves to Ana.
    expect(mock.stack.at(-1)).toEqual({ pathname: "/edit", params: { kind: "journal", mode: "note", startFor: "ana" } });
  });

  it("says it's every baby's with none chosen, and writes with no child guessed", async () => {
    siblings(null);
    mock.params = { filter: "journal" };
    await mount(<Journal />);
    await settle();
    expect(text()).toContain("Every baby’s entries, and those for no baby in particular.");
    await press("Write");
    expect(mock.stack.at(-1)).toEqual({ pathname: "/edit", params: { kind: "journal", mode: "note", startFor: "all" } });
  });

  it("tells two babies with the same name apart by their dates", async () => {
    siblings(null, [{ ...ana, name: "Bo" }, { ...kai, name: "Bo" }]);
    mock.params = { filter: "journal", child: "kai" };
    await mount(<Journal />);
    await settle();
    expect(text()).toContain("Entries for Bo\u00a0· Born 2024-03-01, and those for no baby in particular.");
  });

  it.each(["kai", null])("a missing or no-longer-shared child reads nothing and offers Journal (selected %s)", async (selected) => {
    const records = siblings(selected, [kai]);
    mock.params = { filter: "all", child: "ana" };
    mock.stack = [{ pathname: "/journal", params: mock.params }];
    await mount(<Journal />);
    await settle();
    expect(records).not.toHaveBeenCalled();
    expect(text()).toContain("profile is no longer available");
    expect(text()).not.toContain("Write");
    await press("Open Journal");
    expect(mock.stack.at(-1)).toEqual({ pathname: "/journal", params: { filter: "all" } });
  });

  const journalRender = () => act(async () => renderer!.update(<Journal />));
  it("passes the global Everything filter to Write without defaulting to a sibling", async () => {
    siblings(null);
    mock.params = { filter: "question" };
    await mount(<Journal />);
    await settle();
    await press("Write");
    expect(mock.stack.at(-1)).toEqual({ pathname: "/edit", params: { kind: "question", startFor: "all" } });
  });

  it("from Today on Kai, a Journal opened on Ana links Ana's questions to Ana's visit, and follows a switch, to Everything too", async () => {
    siblings("kai");
    mock.params = { filter: "question", child: "ana" };
    mock.stack = [{ pathname: "/journal", params: mock.params }];
    await mount(<Journal />);
    await settle();
    expect(renderer!.root.findByType("LinkQuestions" as React.ElementType).props.child).toBe("ana");
    // Everything stays offered on a page opened for one baby, and its chips show this page's choice, not Today's.
    expect(mock.childFilter).toMatchObject({ chosen: "ana" });
    await act(async () => mock.childFilter.onChoose("kai"));
    await journalRender(); await settle();
    expect(renderer!.root.findByType("LinkQuestions" as React.ElementType).props.child).toBe("kai");
    await act(async () => mock.childFilter.onChoose(""));
    expect(mock.params.child).toBe("all");
    await journalRender(); await settle();
    expect(mock.childFilter).toMatchObject({ chosen: null });
    expect(renderer!.root.findByType("LinkQuestions" as React.ElementType).props.child).toBeNull();
    expect(text()).toContain("Every baby’s entries, and those for no baby in particular.");
    await press("Doctor summary");
    expect(mock.stack.at(-1)).toEqual({ pathname: "/doctor-summary", params: { choose: "1" } });
    mock.stack.pop(); mock.params = { filter: "question", child: "all" };
    await press("Write");
    // Everything says so to Write, which then starts for no baby rather than Kai, Today's.
    expect(mock.stack.at(-1)).toEqual({ pathname: "/edit", params: { kind: "question", startFor: "all" } });
    expect(mock.baby.state.selectedChild).toBe("kai");
  });

  it("keeps the child, filter and search on reload, with what she typed never in the route (UX-05)", async () => {
    siblings("kai");
    mock.params = { filter: "all", child: "ana" };
    mock.stack = [{ pathname: "/journal", params: mock.params }];
    await mount(<Journal />);
    await settle();
    await act(async () => renderer!.root.findAll((n) => n.props.label === "Show" && typeof n.props.onChange === "function")[0].props.onChange("question"));
    await act(async () => renderer!.root.findAll((n) => n.props.placeholder === "Search notes and questions" && typeof n.props.onChange === "function")[0].props.onChange("rash on arm"));
    expect(mock.params).toEqual({ filter: "question", child: "ana" });
    expect(JSON.stringify(mock.stack)).not.toContain("rash");
    await act(async () => renderer!.unmount());
    await mount(<Journal />);
    await settle();
    expect(renderer!.root.findAll((n) => n.props.label === "Show" && n.props.value)[0].props.value).toBe("question");
    expect(renderer!.root.findAll((n) => n.props.placeholder === "Search notes and questions" && n.props.value !== undefined)[0].props.value).toBe("rash on arm");
    // Another baby's page doesn't inherit it.
    await act(async () => renderer!.unmount());
    mock.params = { filter: "question", child: "kai" };
    await mount(<Journal />);
    await settle();
    expect(renderer!.root.findAll((n) => n.props.placeholder === "Search notes and questions" && n.props.value !== undefined)[0].props.value).toBe("");
  });

  describe("what she typed in search stays with its own baby, access and session (#1206)", () => {
    const fam = (access_version = 1) => [{ id: "fam", kind: "family", role: "parent", generation: 1, access_version }];
    const field = () => renderer!.root.findAll((n) => n.props.placeholder === "Search notes and questions" && n.props.value !== undefined)[0].props.value;
    const type = (text: string) => act(async () => renderer!.root.findAll((n) => n.props.placeholder === "Search notes and questions" && typeof n.props.onChange === "function")[0].props.onChange(text));
    /** What every render since `from` drew and read with: the field and the history, transition renders included. */
    const since = (from: { searched: number; histories: number }) => [...mock.searched.slice(from.searched), ...mock.histories.slice(from.histories)];
    const mark = () => ({ searched: mock.searched.length, histories: mock.histories.length });
    function family(selected: string | null, children: any[] = [ana, kai], access = 1) {
      const records = siblings(selected, children);
      mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, spaces: fam(access) };
      return records;
    }
    const sent = (records: any) => records.mock.calls.map((call: any[]) => call[0].q).filter(Boolean);

    it("a switch of Today's baby, with no baby in the route, reads the next one's with none of the last one's words, from its first render", async () => {
      const records = family("ana");
      mock.params = { filter: "journal" };
      await mount(<Journal />);
      await settle();
      await type("rash on arm");
      await settle();
      const before = mark(), asked = sent(records).length;
      mock.baby.state = { ...mock.baby.state, selectedChild: "kai" };
      await journalRender(); await settle();
      expect(since(before).length).toBeGreaterThan(0);
      expect(since(before).every((text) => text === "")).toBe(true);
      expect(sent(records).slice(asked)).toEqual([]);
      // Back to Ana is the same scope, and finds it.
      mock.baby.state = { ...mock.baby.state, selectedChild: "ana" };
      await journalRender(); await settle();
      expect(field()).toBe("rash on arm");
    });

    it("ignores a selection outside the roster and starts fresh on a new session for the same account", async () => {
      const records = family("gone");
      mock.params = { filter: "journal" };
      await mount(<Journal />);
      await settle();
      expect(records.mock.calls.at(-1)![0].child_id).toBeNull();
      expect(mock.childFilter.chosen).toBeNull();
      await type("first tooth");
      expect(field()).toBe("first tooth");
      const before = mark();
      mock.baby.api = { ...mock.baby.api };
      await journalRender(); await settle();
      expect(since(before).every((text) => text === "")).toBe(true);
      expect(field()).toBe("");
    });

    it("Everything chosen on the page is a scope of its own, apart from each baby's", async () => {
      family("kai");
      mock.params = { filter: "journal", child: "all" };
      await mount(<Journal />);
      await settle();
      await type("first tooth");
      const before = mark();
      await act(async () => mock.childFilter.onChoose("ana"));
      await journalRender(); await settle();
      expect(since(before).every((text) => text === "")).toBe(true);
      await act(async () => mock.childFilter.onChoose(""));
      await journalRender(); await settle();
      expect(field()).toBe("first tooth");
    });

    it("losing a baby drops what was typed for them, even with Journal closed, and rejoining with the same access finds nothing", async () => {
      family("ana");
      mock.params = { filter: "journal" };
      await mount(<Journal />);
      await settle();
      await type("rash on arm");
      await act(async () => renderer!.unmount());
      // The family's gone from this phone: the provider prunes as its bootstrap changes, open page or not.
      family("kai", [kai]);
      pruneSearches(mock.baby.api, mock.baby.owner, mock.baby.state.bootstrap);
      family("ana", [ana, kai]);
      pruneSearches(mock.baby.api, mock.baby.owner, mock.baby.state.bootstrap);
      const before = mark();
      await mount(<Journal />);
      await settle();
      expect(since(before).every((text) => text === "")).toBe(true);
    });

    it("an open Journal whose baby's access changes reads with nothing typed, and never gets it back", async () => {
      family("ana");
      mock.params = { filter: "journal" };
      await mount(<Journal />);
      await settle();
      await type("rash on arm");
      const before = mark();
      family("kai", [kai]);
      await journalRender(); await settle();
      family("ana", [ana, kai], 2);
      await journalRender(); await settle();
      // Rejoined at the same access version too: the page pruned it as the baby went.
      family("ana", [ana, kai], 1);
      await journalRender(); await settle();
      expect(since(before).every((text) => text === "")).toBe(true);
    });

    it("signing out, then in again as the same account, finds nothing typed before", async () => {
      family("ana");
      mock.params = { filter: "journal", child: "ana" };
      await mount(<Journal />);
      await settle();
      await type("rash on arm");
      await act(async () => renderer!.unmount());
      clearSearches();
      // The next session has its own client, so even without the sign-out's clearing nothing carries over.
      mock.baby.api = { ...mock.baby.api };
      const before = mark();
      await mount(<Journal />);
      await settle();
      expect(since(before).every((text) => text === "")).toBe(true);
      // Within one session, reopening still finds it (UX-05).
      await type("fever");
      await act(async () => renderer!.unmount());
      await mount(<Journal />);
      await settle();
      expect(field()).toBe("fever");
    });

    it("never puts what she typed in the route or a log", async () => {
      const log = vi.spyOn(console, "log"), warn = vi.spyOn(console, "warn");
      family("ana");
      mock.params = { filter: "journal" };
      mock.stack = [{ pathname: "/journal", params: mock.params }];
      await mount(<Journal />);
      await settle();
      await type("rash on arm");
      await act(async () => mock.childFilter.onChoose?.("kai"));
      expect(JSON.stringify([mock.params, mock.stack, log.mock.calls, warn.mock.calls])).not.toContain("rash");
    });
  });

  it("names a concern draft's baby apart from a same-named sibling, or says the profile has gone", async () => {
    siblings("kai", [{ ...ana, name: "Bo" }, { ...kai, name: "Bo" }]);
    const concern = (child: string) => ({ id: "c" + child, kind: "journal", title: "", body: "Cough", child_id: child, data: { concern: true }, occurred_at: "2026-12-01T00:00:00Z", files: [] });
    mock.baby.state.drafts = { "new:concern:kai": concern("kai"), "new:concern:gone": concern("gone") };
    mock.params = { filter: "journal" };
    await mount(<Journal />);
    await settle();
    const titles = renderer!.root.findAll((n) => typeof n.props.title === "string" && n.props.title.startsWith("Something I’m worried about") && n.props.detail).map((n) => n.props.title);
    expect(titles).toContain("Something I’m worried about · Bo · Born 2024-03-01");
    expect(titles).toContain("Something I’m worried about · Profile no longer available");
  });

  it("Care logs opened for one baby offers every baby's too, and says whose they are", async () => {
    const records = siblings("kai");
    mock.params = { filter: "care", child: "ana" };
    mock.stack = [{ pathname: "/care-logs", params: mock.params }];
    await mount(<CareLogs />);
    await settle();
    expect(text()).toContain("Care logs for Ana.");
    await act(async () => mock.childFilter.onChoose(""));
    await act(async () => renderer!.update(<CareLogs />)); await settle();
    expect(text()).toContain("Every baby’s care logs.");
    expect(records.mock.calls.at(-1)![0]).not.toHaveProperty("child_id", "kai");
    expect(mock.baby.state.selectedChild).toBe("kai");
  });
});

it("docks a form's Save below the page instead of over its end, still lifting toasts above it and following the keyboard", async () => {
  const save = <Notice>Save</Notice>;
  await mount(<Screen title="Form" back footerBelow footer={save}><Notice>Field</Notice></Screen>);
  const footer = () => renderer!.root.findAllByType("View" as React.ElementType).find(v => v.props.onLayout)!;
  await act(async () => footer().props.onLayout({ nativeEvent: { layout: { height: 90 } } }));
  // In the flow after the scroll view: nothing on the page can sit under it, so the page reserves no room for it.
  expect(footer().props.style.position).toBeUndefined();
  expect(footer().props.style.bottom).toBeUndefined();
  const scroll = renderer!.root.findAllByType("ScrollView" as React.ElementType).find(s => !s.props.horizontal)!;
  expect(scroll.props.contentContainerStyle.paddingBottom).toBe(0);
  expect(footer().props.style.paddingBottom).toBe(34);
  expect(getDockedFooterHeight()).toBe(90);
  await act(async () => mock.keyboard.keyboardWillShow());
  expect(footer().props.style.paddingBottom).toBe(10);
  expect(getDockedFooterHeight()).toBe(0);
  await act(async () => mock.keyboard.keyboardWillHide());
  expect(getDockedFooterHeight()).toBe(90);
  await act(async () => renderer!.unmount()); renderer = undefined;
  expect(getDockedFooterHeight()).toBe(0);
});

it.each(["feeding", "spit_up"] as const)("keeps Add a photo in place on a %s when spit-ups load", async kind => {
  const entry: BabyRecord = {
    ...row("entry", "feeding"), kind, child_id: "baby", occurred_at: "2026-11-02T02:00:00Z", body: "After burping",
    data: kind === "feeding" ? { method: "bottle", amount: 90, unit: "ml" } : { type: "vomit", size: "half" },
  };
  const events: BabyRecord[] = [1, 2].map(hour => ({ ...entry, id: `other-${hour}`, kind: "spit_up",
    occurred_at: `2026-11-02T0${2 + hour}:00:00Z`, data: { type: "vomit", size: "half", feed_id: entry.id } }));
  let answer!: (result: unknown) => void;
  mock.baby.api.records = vi.fn(() => new Promise(resolve => { answer = resolve; }));
  mock.baby.state = { ...mock.baby.state, records: [entry], bootstrap: { ...mock.baby.state.bootstrap, children: [{ id: "baby", name: "Juniper", birth_date: "2026-10-05" }] } };
  mock.baby.records = [entry];
  mock.baby.commit = async (change: any) => { mock.baby.state = change(mock.baby.state); mock.baby.records = mock.baby.state.records; };
  mock.params = { id: entry.id };
  await mount(<RecordDetail />);
  await expectNothingAboveMoves(renderer!, root => root.findAllByType("AnimatedPressable" as React.ElementType).find(n => n.props.accessibilityLabel === "Add a photo"), () => {
    answer({ items: events, total: 2, has_more: false });
  });
  expect(renderer!.root.findAllByType("Text" as React.ElementType).map(n => n.props.children)).toContain(kind === "feeding" ? "Vomited about half" : "Call your pediatrician now");
});

it.each([false, true])("shows and retries a feed detail spit-up read failure (cached row: %s)", async cached => {
  const feed: BabyRecord = { ...row("feed", "feeding"), child_id: "baby", data: { method: "bottle", amount: 90, unit: "ml" } };
  const event: BabyRecord = { ...feed, id: "spit-up", kind: "spit_up", occurred_at: "2026-10-30T00:10:00Z",
    data: { type: "vomit", size: "half", feed_id: feed.id } };
  const records = cached ? [feed, event] : [feed];
  mock.baby.state = { ...mock.baby.state, records, bootstrap: { ...mock.baby.state.bootstrap, children: [{ id: "baby", name: "Juniper", birth_date: "2026-10-05" }] } };
  mock.baby.records = records;
  mock.baby.commit = async (change: any) => { mock.baby.state = change(mock.baby.state); mock.baby.records = mock.baby.state.records; };
  let failRead!: (error: Error) => void;
  mock.baby.api.records = vi.fn()
    .mockImplementationOnce(() => new Promise((_, reject) => { failRead = reject; }))
    .mockResolvedValue({ items: [event], total: 1, has_more: false });
  mock.params = { id: feed.id };
  await mount(<RecordDetail />);
  const words = () => renderer!.root.findAllByType("Text" as React.ElementType).map(n => n.props.children);
  await expectNothingAboveMoves(renderer!, chip("Spit up after this"), () => failRead(Error("Spit-up history is temporarily unavailable.")));
  expect(words()).toContain("Spit-up history is temporarily unavailable.");
  expect(words().includes("Vomited about half")).toBe(cached);
  await press("Try loading spit-ups again");
  expect(words()).not.toContain("Spit-up history is temporarily unavailable.");
  expect(words()).toContain("Vomited about half");
});

it("names an empty Spit-ups filter", async () => {
  mock.params = { filter: "spit_up" };
  mock.baby.records = [];
  mock.baby.state = { ...mock.baby.state, records: [] };
  mock.baby.api.records = async () => ({ items: [], total: 0, has_more: false });
  await mount(<CareLogs />);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  expect(renderer!.root.findAllByType("Text" as React.ElementType).map(n => n.props.children)).toContain("No spit-ups logged yet");
});
