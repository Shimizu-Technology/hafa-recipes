import React from "react";
import TestRenderer, { act, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { withPendingBirths } from "./outbox";
import { expectNothingAboveMoves } from "./expect-ui07";

const scope = vi.hoisted(() => ({
  careError: "",
  reads: [] as { kinds?: string[]; child?: string | null }[],
  medicine: [] as unknown[],
  medicineError: "",
  spitUpError: "",
  spitUpLoading: false,
  refreshed: [] as string[],
  retryOptions: [] as unknown[],
  account: null as unknown,
  care: [] as unknown[],
  tint: "#59453B",
  alerts: [] as { title: string; buttons: { text: string; onPress?: () => void }[] }[],
  toast: vi.fn(),
  push: vi.fn(),
  fontScale: 1,
  albumRow: false,
  doctor: [] as BabyRecord[],
  haptic: vi.fn(async () => undefined),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }));
vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: scope.fontScale, height: 667 }), Platform: { OS: "ios" }, View: "View", Pressable: "Pressable", Text: "Text",
  AccessibilityInfo: { isScreenReaderEnabled: async () => false, announceForAccessibility() {} },
  Animated: { View: "AnimatedView", Value: class { setValue() {} stopAnimation() {} }, timing: () => ({ start() {} }) },
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  TextInput: "TextInput", ScrollView: "ScrollView",
  Alert: { alert: (title: string, _message: string, buttons = []) => scope.alerts.push({ title, buttons }) },
}));
vi.mock("expo-router", async () => {
  const React = await import("react");
  return { Stack: { Screen: "StackScreen" }, router: { push: scope.push, navigate: scope.push },
    useFocusEffect: (callback: () => (() => void) | undefined) => React.useEffect(() => callback(), [callback]) };
});
vi.mock("expo-haptics", () => ({ selectionAsync: scope.haptic, NotificationFeedbackType: { Success: "success" } }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `fixture-${++id}` }; });
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/care-glance", () => import("./care-glance"));
vi.mock("@/lib/today-routines", () => import("./today-routines"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/feed-timer", () => import("./feed-timer"));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/today-care", () => ({
  useTodayCare: (options: { kinds?: string[]; child?: string | null } = {}) => {
    scope.reads.push(options);
    const which = options.kinds?.[0] ?? "care";
    const all = which === "medicine" ? scope.medicine : which === "spit_up" ? [] : which === "temperature" ? scope.doctor : scope.care;
    const error = which === "medicine" ? scope.medicineError : which === "spit_up" ? scope.spitUpError : scope.careError;
    return { rows: all.slice(0, 3), all, loading: which === "spit_up" && scope.spitUpLoading, error, answer: null,
      refresh: vi.fn(async (options?: { keepError?: boolean }) => { scope.refreshed.push(which); scope.retryOptions.push(options); }) };
  },
}));
const ui = await vi.hoisted(async () => {
  const { createElement } = await import("react");
  return {
    PressTarget: "Pressable", Button: "Button", Card: "Card", Copy: "Copy", Empty: "Empty", Icon: "Icon", Loading: "Loading", Notice: "Notice",
    typeScale: { headline: {} }, radii: { tile: 22 }, Grouped: "Grouped", Row: "Row", Section: "Section", useColors: () => ({ text: "#000", hero: "#fff", action: scope.tint }), useToast: () => scope.toast,
    fonts: { regular: "r", semibold: "s", bold: "b" }, easeOut: () => 0, tap: () => void scope.haptic(),
    // The docked footer holds the quick log, so render it inside the screen.
    Screen: ({ children, footer, ...props }: Record<string, unknown>) => createElement("Screen", { ...props, docked: !!footer }, children as never, createElement("Footer", null, footer as never)),
  };
});
vi.mock("@/components/tab-stack", () => ({ SearchButton: "SearchButton", TabActions: "TabActions", headerActions: () => ({}) }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("@/components/record-row", () => ({ RecordRow: "RecordRow", kindIcon: { feeding: "f", sleep: "s", diaper: "d" } }));
vi.mock("@/components/child-filter", () => ({ ChildFilter: "ChildFilter", everyBaby: "all" }));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus", SyncMark: "SyncMark" }));
vi.mock("../components/record-menu", () => ({ DeleteQuestions: "DeleteQuestions" }));
vi.mock("@/components/waiting-shares", () => ({ WaitingShares: "WaitingShares" }));
vi.mock("@/components/due-reminders", () => ({ DueReminders: "DueReminders" }));
vi.mock("@/components/news-ask", () => ({ NewsAsk: "NewsAsk" }));
vi.mock("@/components/notify-prompt", () => ({ NotifyPrompt: "NotifyPrompt" }));
vi.mock("@/components/stage-options", () => ({ BabySetupCard: "BabySetupCard" }));
vi.mock("@/components/care-glance", () => ({ CareGlance: "CareGlance", useMinuteClock: () => new Date() }));
vi.mock("@/components/while-you-slept", () => ({ WhileYouSlept: "WhileYouSlept" }));
vi.mock("@/components/medicine-today", () => ({ MedicineToday: "MedicineToday" }));
vi.mock("@/components/feed-timer", () => import("../components/feed-timer"));
vi.mock("@/components/quick-log", () => import("../components/quick-log"));
vi.mock("@/components/tracker-suggestion", () => ({ TrackerSuggestion: "TrackerSuggestion" }));
vi.mock("@/components/more-logs", () => import("../components/more-logs"));
vi.mock("@/lib/more-logs", () => import("./more-logs"));
vi.mock("@/lib/trackers", () => import("./trackers"));
vi.mock("@/lib/running-feed", () => import("./running-feed"));
vi.mock("@/lib/feed-reducer", () => import("./feed-reducer"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/care-summary", () => import("./care-summary"));
vi.mock("@/lib/use-care-summary", () => ({ useCareSummary: () => ({}) }));
vi.mock("@/lib/api", () => ({ sendsCareDetails: false }));
vi.mock("../components/date-field", () => ({ DateField: "DateField" }));
vi.mock("../components/motion", () => ({ useReducedMotion: () => false }));
vi.mock("../components/this-week", () => ({ ThisWeek: "ThisWeek", BirthWelcome: "BirthWelcome" }));
vi.mock("@/components/age-card", () => ({ AgeCard: "AgeCard" }));
// As the real strip: there only for a baby she chose photos for ("baby" here), so switching babies brings it or takes it.
vi.mock("../components/today-photos", async () => {
  const { createElement } = await import("react");
  // `albumRow`: none chosen, so the strip is her album's "Photos & papers" row.
  return { useTodayPhotoStrip: (childId?: string) => ({ strip: childId === "baby" ? createElement("TodayPhotoStrip", { albumRow: scope.albumRow }) : null, albumRow: childId === "baby" && scope.albumRow }) };
});
vi.mock("@/components/tips", () => ({ PregnancyHero: "PregnancyHero", TipSection: "TipSection", WeekDetails: "WeekDetails" }));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/components/event-row", () => ({ NextEvent: "NextEvent" }));
vi.mock("@/lib/use-timing-tips", () => ({ useTimingTips: () => ({ rows: [], total: 0 }) }));
import Today from "../app/(tabs)/(today)/index";

const start = new Date("2026-10-20T03:00:00.000Z");
let renderer: ReactTestRenderer | undefined;
function setup() {
  const account = {
    records: [] as BabyRecord[],
    state: { ...emptyState(), bootstrap: { generation: 2, active: true, ai_available: false,
      children: [{ id: "baby", name: "Mia", revision: 1 }],
      profile: { display_name: "Kami Shimizu", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState,
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { account.state = change(account.state); }),
    queue: vi.fn(async (m: Mutation) => { account.state = { ...account.state, outbox: [...account.state.outbox, m] }; }),
    sync: vi.fn(async () => undefined),
  };
  scope.account = account;
  return account;
}
const find = (type: string, match: (props: Record<string, unknown>) => boolean) =>
  renderer!.root.findAll((node) => String(node.type) === type && match(node.props));
async function render() {
  await act(async () => {
    if (renderer) renderer.update(React.createElement(Today));
    else renderer = TestRenderer.create(React.createElement(Today));
  });
}
/** A timer started on an older build: no record behind it yet. */
function legacyTimer(account: ReturnType<typeof setup>, side: "left" | "right" = "right") {
  account.state = { ...account.state, feedTimer: { child_id: "baby", generation: 2, started_at: start.toISOString(), segments: [{ side, started_at: start.toISOString() }] } };
}
async function tapFeedTile(label = "Breastfeed") {
  const tile = find("Pressable", (p) => p.accessibilityLabel === label)[0];
  expect(tile, label).toBeDefined();
  await act(async () => (tile.props.onPress as () => void)());
  await render();
}
async function press(title: string) {
  const button = find("Button", (p) => (p.accessibilityLabel ?? p.title) === title)[0];
  expect(button, title).toBeDefined();
  await act(async () => { (button.props.onPress as () => void)(); });
  await render();
}
const elapsed = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const clock = () => find("Text", () => true).map((node) => node.props.children).find((text) => /^\d/.test(String(text)));

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  vi.clearAllMocks();
  scope.alerts = []; scope.care = []; scope.doctor = []; scope.fontScale = 1; scope.albumRow = false; scope.reads = []; scope.medicine = []; scope.medicineError = ""; scope.refreshed = [];
  scope.spitUpError = ""; scope.spitUpLoading = false;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated")) throw Error(String(args[0]));
  });
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.restoreAllMocks(); });

it("marks Pause itself busy during a slow write and keeps the time of the tap", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].birth_date = "2026-10-01";
  legacyTimer(account);
  await render();
  await elapsed(60_000);
  let release!: () => void;
  account.commit.mockImplementationOnce(async change => {
    await new Promise<void>(resolve => { release = resolve; });
    account.state = change(account.state);
  });
  await press("Pause");
  expect(find("Button", p => p.title === "Pausing…")[0].props.busy).toBe(true);
  expect(find("Button", p => p.title === "Stop")[0].props.busy).toBeFalsy();
  await elapsed(6000);
  await act(async () => release());
  await render();
  expect(clock()).toBe("01:00");
});

it("finishes a timer from an older build the old way: timed, switched, saved once with Undo, then gone", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].birth_date = "2026-10-01";
  legacyTimer(account);
  await render();
  expect(find("Pressable", (p) => p.accessibilityLabel === "Feeding")).toHaveLength(1);

  await elapsed(5 * 60_000);
  expect(clock()).toBe("05:00");
  expect(find("View", (p) => p.accessible === true)[0].props.accessibilityLabel).toBe("Feeding Mia. Right side, 5 minutes");
  expect(find("Button", p => p.title === "Switch")[0].props.accessibilityLabel).toBe("Switch to left");
  await press("Switch to left");
  await elapsed(2 * 60_000);
  await press("Pause");
  await elapsed(30 * 60_000);
  await press("Resume");
  await elapsed(60_000);
  await press("Stop");

  expect(account.state.feedTimer).toBeUndefined();
  expect(account.state.outbox).toHaveLength(1);
  const saved = account.state.outbox[0] as Extract<Mutation, { type: "save" }>;
  expect(saved.record).toMatchObject({ kind: "feeding", child_id: "baby", occurred_at: start.toISOString(),
    data: { method: "breast", side: "both", duration_minutes: 8 } });
  const [message, action] = scope.toast.mock.calls[scope.toast.mock.calls.length - 1];
  expect(message).toBe("Breastfeeding · Both sides · 8\u00A0min · logged");
  expect(find("Button", (p) => p.title === "Stop")).toHaveLength(0);

  await act(async () => action.onPress());
  expect(account.state.outbox.map((m) => m.type)).toEqual(["save", "delete"]);
  expect(account.state.feedTimer).toBeUndefined();
});

it("discards a timer only after confirming, and keeps one timer at a time", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].birth_date = "2026-10-01";
  legacyTimer(account);
  await render();
  await tapFeedTile("Feeding");
  expect(scope.toast).toHaveBeenCalledWith(expect.stringContaining("timer is running"));

  await press("Cancel timer");
  expect(account.state.feedTimer).toBeDefined();
  const confirm = scope.alerts.find((alert) => alert.title === "Discard this feeding timer?")!;
  await act(async () => confirm.buttons.find((b) => b.text === "Keep timing")?.onPress?.());
  expect(account.state.feedTimer).toBeDefined();
  await act(async () => confirm.buttons.find((b) => b.text === "Discard")!.onPress!());
  await render();
  expect(account.state.feedTimer).toBeUndefined();
  expect(account.state.outbox).toEqual([]);
  expect(find("Button", (p) => p.title === "Stop")).toHaveLength(0);
});

it("restores a persisted timer after restart and hides one from an older space", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].birth_date = "2026-10-01";
  account.state = { ...account.state, feedTimer: { child_id: "baby", generation: 2, started_at: start.toISOString(),
    segments: [{ side: "left", started_at: start.toISOString(), ended_at: new Date(start.getTime() + 4 * 60_000).toISOString() }],
    paused_at: new Date(start.getTime() + 4 * 60_000).toISOString() } };
  vi.setSystemTime(start.getTime() + 60 * 60_000);
  await render();
  expect(clock()).toBe("04:00");
  expect(find("Button", (p) => p.title === "Resume")).toHaveLength(1);

  account.state = { ...account.state, bootstrap: { ...account.state.bootstrap!, generation: 3 } };
  await render();
  expect(find("Button", (p) => p.title === "Stop")).toHaveLength(0);
  expect(find("Pressable", (p) => p.accessibilityLabel === "Breastfeed")).toHaveLength(1);
});

it("keeps the sync line's room at the end of the date, so a quick log's \"syncing\" never moves the page and no empty line sits under it (UI-07, Leon Dec 9)", async () => {
  setup();
  await render();
  // On the date's own row, beside it.
  const mark = find("SyncMark", () => true);
  expect(mark).toHaveLength(1);
  expect(mark[0].parent!.props.style).toMatchObject({ flexDirection: "row" });
  expect(mark[0].parent!.findAll((n) => String(n.type) === "Copy")).toHaveLength(1);
  // What needs her keeps its own row, with no room held for it.
  expect(find("SyncStatus", () => true).map((n) => [n.props.only, n.props.reserve])).toEqual([["alerts", undefined]]);
});
for (const stage of ["born", "expecting"] as const) it(`keeps the baby switch above the photos, so switching babies never moves it (${stage}, UI-07)`, async () => {
  const account = setup(), dates = stage === "born" ? { birth_date: "2026-08-20" } : { due_date: "2027-01-20" };
  account.state.bootstrap!.children = [{ id: "baby", name: "Mia", revision: 1, ...dates }, { id: "leo", name: "Leo", revision: 1, ...dates }] as never;
  account.state = { ...account.state, selectedChild: "leo" };
  await render();
  expect(find("TodayPhotoStrip", () => true)).toHaveLength(0);
  await expectNothingAboveMoves(renderer!, () => find("ChildFilter", () => true)[0], async () => {
    account.state = { ...account.state, selectedChild: "baby" };
    await render();
  });
  expect(find("TodayPhotoStrip", () => true)).toHaveLength(1);
});
it("renders the initial empty care state without raw text in the screen layout", async () => {
  setup();
  await render();
  const children = React.Children.toArray(find("Screen", () => true)[0].props.children);
  expect(children.filter(child => typeof child === "string")).toEqual([]);
});

it("uses the child name in the header, replaces the hero with a timer, and docks quick logs at large text", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].birth_date = "2026-08-20";
  await render();
  expect(find("StackScreen", () => true)[0].props.options.title).toBe("Mia");
  // Her age shares the date's line, so when she last fed comes right under her name.
  expect(find("Copy", () => true)[0].props.children).toMatch(/^2 months old · \w+, \w+ \d+$/);
  expect(find("CareGlance", () => true)).toHaveLength(1);
  expect(find("Screen", () => true)[0].props.docked).toBe(true);
  scope.fontScale = 3.1; await render();
  expect(find("Screen", () => true)[0].props.docked).toBe(true);
  expect(find("Pressable", p => p.accessibilityLabel === "Breastfeed")).toHaveLength(1);
  scope.fontScale = 1;
  legacyTimer(account); await render();
  expect(find("CareGlance", () => true)).toHaveLength(0);
  expect(find("Button", p => p.title === "Stop")).toHaveLength(1);
});
it("leads with the pregnancy and saved tips while pregnant, then switches to care once the birth date arrives", async () => {
  const account = setup(), child = account.state.bootstrap!.children[0];
  child.due_date = "2026-11-20";
  scope.care = [optimisticRecord({ id: "another-baby-feed", kind: "feeding", child_id: "baby", title: "Feed", body: "", occurred_at: start.toISOString(), data: { method: "breast" } })];
  await render();
  expect(find("StackScreen", () => true)[0].props.options.title).toBe("Mia");
  // This week's saved tips live inside the hero; "Coming up" follows it.
  expect(find("PregnancyHero", () => true)).toHaveLength(1);
  expect(find("WeekDetails", () => true)[0].props.tips).toBeDefined();
  expect(find("TipSection", () => true).map((n) => n.props.title)).toEqual(["Coming up"]);
  expect(find("Pressable", p => p.accessibilityLabel === "Breastfeed")).toHaveLength(0);
  expect(find("CareGlance", () => true)).toHaveLength(0);
  // Add has these now: nothing here says it twice.
  for (const label of ["Save a link", "Doctor question"]) expect(find("Pressable", p => p.accessibilityLabel === label)).toHaveLength(0);
  // Under the tiles, above everything else, so she needn't scroll for it in labour.
  // This week leads with the bag, so the bag's own row is only for when that card is hidden.
  expect(find("Row", () => true).map((n) => n.props.title)).toEqual(["Baby’s here?", "Well visits & shots", "Lists & routines", "Journal", "Photos & papers"]);
  expect(find("ThisWeek", () => true)).toHaveLength(1);
  scope.push.mockClear();
  await act(async () => (find("Row", p => p.title === "Journal")[0].props.onPress as () => void)());
  expect(scope.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/journal", params: expect.objectContaining({ filter: "all" }) }));
  scope.push.mockClear();
  const order = renderer!.root.findAll((n) => ["PregnancyHero", "Row", "WeekDetails"].includes(String(n.type)) || String(n.props.accessibilityLabel) === "My vitamins & medicine").map((n) => String(n.type) === "Row" ? n.props.title : n.props.accessibilityLabel ?? String(n.type));
  expect([...new Set(order)].slice(0, 4)).toEqual(["PregnancyHero", "My vitamins & medicine", "Baby’s here?", "WeekDetails"]);
  await act(async () => (find("Row", p => p.title === "Baby’s here?")[0].props.onPress as () => void)());
  child.birth_date = "2026-11-02"; await render();
  expect(find("PregnancyHero", () => true)).toHaveLength(1);
  child.birth_date = "2026-10-19"; await render();
  expect(find("PregnancyHero", () => true)).toHaveLength(0);
  expect(find("CareGlance", () => true)).toHaveLength(1);
  expect(find("Pressable", p => p.accessibilityLabel === "Breastfeed")).toHaveLength(1);
  expect(find("AgeCard", () => true)).toHaveLength(1);
  expect(find("TipSection", () => true)).toHaveLength(0);
  account.state.bootstrap!.children = []; await render();
  expect(find("StackScreen", () => true)[0].props.options.title).toBe("Today");
  expect(find("BabySetupCard", () => true)[0].props.child).toBeNull();
  expect(find("Row", () => true).map((n) => n.props.title)).toEqual(["Lists & routines", "Journal", "Care logs"]);
});

it("asks a named baby with no date which stage they're in, keeping care only if some is logged", async () => {
  setup();
  await render();
  expect(find("BabySetupCard", () => true)[0].props.child.id).toBe("baby");
  expect(find("CareGlance", () => true)).toHaveLength(0);
  expect(find("Pressable", p => p.accessibilityLabel === "Breastfeed")).toHaveLength(0);
  expect(find("Copy", () => true)[0].props.children).not.toContain("old");
  scope.care = [optimisticRecord({ id: "logged", kind: "feeding", child_id: "baby", title: "Feed", body: "", occurred_at: start.toISOString(), data: { method: "breast", side: "left" } })];
  await render();
  expect(find("BabySetupCard", () => true)).toHaveLength(1);
  expect(find("CareGlance", () => true)).toHaveLength(1);
  expect(find("Pressable", p => p.accessibilityLabel === "Breastfeed")).toHaveLength(1);
});
it("is quiet about loading care only when there's no baby at all", async () => {
  const account = setup();
  scope.careError = "Could not connect.";
  // A named baby with no date and nothing cached: there may well be care to load, and she needs the retry.
  await render();
  expect(find("Notice", () => true)).toHaveLength(1);
  expect(find("Button", (p) => p.title === "Try loading care again")).toHaveLength(1);
  account.state.bootstrap!.children[0].birth_date = "2026-10-01"; await render();
  expect(find("Notice", () => true)).toHaveLength(1);
  account.state.bootstrap!.children = []; await render();
  expect(find("Notice", () => true)).toHaveLength(0);
  expect(find("Button", (p) => p.title === "Try loading care again")).toHaveLength(0);
  scope.careError = "";
});
it("drops the setup card as soon as there's a date", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].birth_date = "2026-10-01"; await render();
  expect(find("BabySetupCard", () => true)).toHaveLength(0);
  account.state.bootstrap!.children[0].birth_date = null; account.state.bootstrap!.children[0].due_date = "2026-12-10"; await render();
  expect(find("BabySetupCard", () => true)).toHaveLength(0);
});
describe("Baby's here?", () => {
  const due = () => {
    const account = setup();
    account.state.bootstrap!.children[0].due_date = "2026-11-20";
    account.state.records = [optimisticRecord({ id: "c", kind: "contraction", child_id: "baby", title: "Contraction", body: "", occurred_at: start.toISOString(), data: {} })];
    // As the provider does on every write.
    account.commit = vi.fn(async (change: (state: DeviceState) => DeviceState) => { account.state = withPendingBirths(change(account.state)); });
    account.queue = vi.fn(async (m: Mutation) => { account.state = withPendingBirths({ ...account.state, outbox: [...account.state.outbox, m] }); });
    return account;
  };
  const here = () => find("Row", (p) => p.title === "Baby’s here?")[0];
  it("opens the one short birth screen for this baby, right under the tiles", async () => {
    const account = due();
    await render();
    expect(here().props.detail).toBe("Add the day and time, tell your family, and start the care logs");
    // Shown whole, never cut at two lines, at the default and the largest text alike.
    expect(here().props.wrapDetail).toBe(true);
    await act(async () => { (here().props.onPress as () => void)(); });
    expect(scope.push).toHaveBeenCalledWith({ pathname: "/birth", params: { id: "baby" } });
    // Nothing is saved until she saves it there.
    expect(account.state.outbox).toEqual([]);
  });
  it("reaches both tools from Today in one tap", async () => {
    due();
    await render();
    for (const [title, route] of [["Contraction timer", "/contractions"], ["Kick counter", "/kicks"]]) {
      (find("Pressable", (p) => p.accessibilityLabel === title)[0].props.onPress as () => void)();
      expect(scope.push).toHaveBeenCalledWith(route);
    }
  });
  it("shows an active contraction row on Today and opens the timer in one tap", async () => {
    const account = due();
    account.records = [optimisticRecord({ id: "c-live", kind: "contraction", child_id: "baby", title: "Contraction", body: "", occurred_at: start.toISOString(), data: {} })];
    await render();
    const liveRow = find("Row", (p) => p.title === "Contraction timing now")[0];
    expect(liveRow).toBeDefined();
    expect(liveRow.props.detail).toContain("Tap to open timer");
    (liveRow.props.onPress as () => void)();
    expect(scope.push).toHaveBeenCalledWith("/contractions");
  });
  it("drops the Today contraction row at the exact 30-minute expiry without waiting for the 30-second clock", async () => {
    const account = due();
    const startedAt = new Date(start.getTime() - (29 * 60 + 50) * 1000);
    account.records = [optimisticRecord({ id: "c-expiring", kind: "contraction", child_id: "baby", title: "Contraction", body: "", occurred_at: startedAt.toISOString(), data: {} })];
    await render();
    expect(find("Row", (p) => p.title === "Contraction timing now")).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(find("Row", (p) => p.title === "Contraction timing now")).toHaveLength(0);
  });
});

it("keeps child B's routine out of child A's Today summary when Everything is selected", async () => {
  const account = setup();
  account.state.bootstrap!.children.push({ id: "other-baby", name: "Noah", revision: 1 });
  const routine = (id: string, child_id: string | null) => optimisticRecord({
    id, kind: "routine", title: id, body: "", child_id, occurred_at: start.toISOString(),
    data: { items: [{ id: "pack", label: "Pack bag", done: false }] },
  });
  account.records = [routine("Noah's checklist", "other-baby"), routine("Mia's checklist", "baby"), routine("General checklist", null)];
  await render();
  expect(find("Screen", () => true)[0].props.title).toBe("Mia");
  expect(find("Row", p => p.title === "Mia's checklist")).toHaveLength(1);
  expect(find("Row", p => p.title === "Noah's checklist")).toHaveLength(0);
  account.records = account.records.filter(row => row.child_id !== "baby");
  await render();
  expect(find("Row", p => p.title === "General checklist")).toHaveLength(1);
  account.state.selectedChild = "other-baby";
  await render();
  expect(find("Screen", () => true)[0].props.title).toBe("Noah");
  expect(find("Row", p => p.title === "Noah's checklist")).toHaveLength(1);
});
it("never names the Lists row after the hospital bag, which has its own row", async () => {
  const account = setup();
  const checklist = (id: string, title: string) => optimisticRecord({
    id, kind: "routine", title, body: "", child_id: null, occurred_at: start.toISOString(),
    data: { routine_type: "checklist", items: [{ id: id === "bag" ? "bag:mom:robe" : "pack", label: "Robe", done: false }] },
  });
  account.records = [checklist("bag", "Hospital bag")];
  await render();
  expect(find("Row", p => p.title === "Lists & routines")).toHaveLength(1);
  expect(find("Row", p => p.detail === "Your next checklist · Lists & routines")).toHaveLength(0);
  account.records = [checklist("bag", "Hospital bag"), checklist("nursery", "Nursery")];
  await render();
  expect(find("Row", p => p.title === "Nursery")).toHaveLength(1);
});
it("asks for the birth date instead of a late pregnancy week once the due date is past 44 weeks 6 days", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].due_date = "2026-09-01"; // 329 days on Oct 20 in Guam
  await render();
  expect(find("PregnancyHero", () => true)).toHaveLength(0);
  expect(find("TipSection", () => true)).toHaveLength(0);
  expect(find("CareGlance", () => true)).toHaveLength(0);
  expect(find("Row", p => p.title === "Baby’s here?")).toHaveLength(0);
  expect(find("Copy", p => String(p.children).startsWith("Due Sep 1 · 49 days past due."))).toHaveLength(1);
  await press("Add the birth date");
  // One birth path (#986): the same screen as "Baby's here?".
  expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/birth", params: { id: "baby" } });
});
it("gives a caregiver no \"Add the birth date\" button: it's a parent's to say (#986 review)", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].due_date = "2026-09-01";
  account.state.bootstrap!.personal_space_id = "p";
  account.state.bootstrap!.spaces = [{ id: "p", kind: "personal", role: "parent", generation: 2, access_version: 1 }, { id: "f", kind: "family", role: "caregiver", generation: 2, access_version: 1 }] as never;
  Object.assign(account.state.bootstrap!.children[0], { space_id: "f" });
  await render();
  expect(find("Copy", p => String(p.children).startsWith("Due Sep 1"))).toHaveLength(1);
  expect(find("Button", p => p.title === "Add the birth date")).toHaveLength(0);
});
it("welcomes the baby for a parent only: a caregiver never sees the birth photos and papers card (#1017)", async () => {
  const account = setup();
  Object.assign(account.state.bootstrap!.children[0], { birth_date: "2026-10-18", space_id: "f" });
  account.state.bootstrap!.personal_space_id = "p";
  const spaces = (role: string) => [{ id: "p", kind: "personal", role: "parent", generation: 2, access_version: 1 }, { id: "f", kind: "family", role, generation: 2, access_version: 1 }] as never;
  account.state.bootstrap!.spaces = spaces("parent");
  await render();
  expect(find("BirthWelcome", () => true)).toHaveLength(1);
  account.state = { ...account.state, bootstrap: { ...account.state.bootstrap!, spaces: spaces("caregiver") } };
  await render();
  expect(find("BirthWelcome", () => true)).toHaveLength(0);
});
it("keeps the pregnancy layout with a sibling's running feed timer on top", async () => {
  const account = setup(), state = account.state;
  state.bootstrap!.children = [{ id: "ana", name: "Ana", birth_date: "2025-01-05", revision: 1 }, { id: "baby", name: "Mia", due_date: "2026-11-20", revision: 1 }];
  await render();
  // Nobody selected: Today follows the one ongoing pregnancy, as the API does, not the first child by name.
  expect(find("StackScreen", () => true)[0].props.options.title).toBe("Mia");
  expect(find("PregnancyHero", () => true)[0].props.child.id).toBe("baby");
  account.state = { ...account.state, feedTimer: { child_id: "ana", generation: 2, started_at: start.toISOString(), segments: [{ side: "left", started_at: start.toISOString() }] } };
  await render();
  expect(find("View", p => String(p.accessibilityLabel).startsWith("Feeding Ana."))).toHaveLength(1);
  expect(find("Button", p => p.title === "Stop")).toHaveLength(1);
  expect(find("PregnancyHero", () => true)).toHaveLength(1);
  expect(find("TipSection", () => true).map((n) => n.props.title)).toEqual(["Coming up"]);
  account.state = { ...account.state, selectedChild: "ana" };
  await render();
  expect(find("PregnancyHero", () => true)).toHaveLength(0);
  expect(find("CareGlance", () => true)).toHaveLength(0); // the timer replaces the care hero
  expect(find("Pressable", p => p.accessibilityLabel === "Feeding")).toHaveLength(1);
});

it("names the baby on a panel when there's more than one, and keeps a lone baby's panel plain", async () => {
  const account = setup(), first = account.state.bootstrap!.children[0];
  first.birth_date = "2026-10-20";
  const tile = () => act(async () => { (find("Pressable", (p) => p.accessibilityLabel === "Diaper")[0].props.onPress as () => void)(); }),
    whose = () => find("Text", () => true).map((n) => [n.props.children].flat().join("")).join(" | ");
  await render();
  await tile();
  expect(whose()).not.toContain("For Mia");
  await tile();
  account.state = { ...account.state, bootstrap: { ...account.state.bootstrap!, children: [first, { ...first, id: "two", name: "Noa" }] } };
  await render();
  await tile();
  expect(whose()).toContain("For Mia");
});

describe("who logged Today's last feed and diaper", () => {
  const shared = (id: string, kind: "feeding" | "diaper", created_by: string | undefined, data: BabyRecord["data"], space_id = "f") =>
    ({ ...optimisticRecord({ id, kind, title: "", body: "", child_id: "baby", occurred_at: new Date(start.getTime() - 5 * 60_000).toISOString(), data }), space_id, ...(created_by ? { created_by } : {}) });
  const born = (family: boolean) => {
    const account = Object.assign(setup(), { owner: "me" });
    Object.assign(account.state.bootstrap!, { personal_space_id: "p", people: { me: "Kami", them: "Leon" },
      ...(family ? { spaces: [{ id: "p", kind: "personal", role: "parent", generation: 2, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }] } : {}) });
    Object.assign(account.state.bootstrap!.children[0], { birth_date: "2026-08-20", space_id: family ? "f" : "p" });
    return account;
  };
  const diaperRow = () => find("Row", (p) => String(p.title).endsWith("today") && String(p.title).includes("diaper"))[0].props;
  it("names the other parent's feed, and who did the last change", async () => {
    born(true);
    const feed = shared("feed", "feeding", "them", { method: "bottle", amount: 3, unit: "oz" });
    scope.care = [feed, shared("change", "diaper", "me", { type: "wet" })];
    await render();
    const glance = find("CareGlance", () => true)[0].props as { whoLogged: (row: BabyRecord) => string };
    expect(glance.whoLogged(feed)).toBe("Leon");
    expect(glance.whoLogged(shared("queued", "feeding", undefined, { method: "breast" }))).toBe("You");
    expect(diaperRow().detail).toBe("1 pee · 0 poo\nYou logged the last one");
  });
  it("keeps the diaper row at two lines from the day's first change, and when the name swaps (UI-07)", async () => {
    born(true);
    await render();
    expect(diaperRow()).toMatchObject({ detail: "0 pee · 0 poo\nNo changes yet", detailLines: 2 });
    scope.care = [shared("first", "diaper", undefined, { type: "wet" })];
    await render();
    expect(diaperRow()).toMatchObject({ detail: "1 pee · 0 poo\nYou logged the last one", detailLines: 2 });
    scope.care = [shared("second", "diaper", "them", { type: "dirty" }), ...scope.care as BabyRecord[]];
    await render();
    expect(diaperRow()).toMatchObject({ detail: "1 pee · 1 poo\nLeon logged the last one", detailLines: 2 });
  });
  it("names nobody in her own space, and keeps the row to one line", async () => {
    born(false);
    const feed = shared("feed", "feeding", "me", { method: "bottle" }, "p");
    scope.care = [feed, shared("change", "diaper", "me", { type: "wet" }, "p")];
    await render();
    expect((find("CareGlance", () => true)[0].props as { whoLogged: (row: BabyRecord) => string }).whoLogged(feed)).toBe("");
    expect(diaperRow()).toMatchObject({ detail: "1 pee · 0 poo", detailLines: undefined });
  });
});

describe("Today follows the trackers", () => {
  const tiles = () => find("Pressable", () => true).map((node) => node.props.accessibilityLabel);
  const baby = (details: object, birth_date = "2026-10-01") => { const account = setup(); Object.assign(account.state.bootstrap!.children[0], { birth_date, details }); return account; };
  const expecting = (details: object = {}) => { const account = setup(); Object.assign(account.state.bootstrap!.children[0], { due_date: "2026-12-10", details }); return account; };
  it("switches between newborn care and an older sibling's visits, photos and growth", async () => {
    const account = baby({});
    const juniper = { id: "older", name: "Juniper", revision: 1, birth_date: "2019-10-01", details: { feeding: "bottle" as const } };
    account.state.bootstrap!.children.push(juniper);
    await render();
    const newbornTiles = ["Breastfeed", "Bottle", "Diaper", "Sleep"];
    expect(tiles()).toEqual(expect.arrayContaining(newbornTiles));
    expect(find("CareGlance", () => true)).toHaveLength(1);

    account.state = { ...account.state, selectedChild: juniper.id };
    await render();
    const rows = find("Row", () => true);
    expect(rows.slice(0, 3).map(node => node.props.title)).toEqual(["Visits & results", "Photos & papers", "Measurements & growth"]);
    expect(find("NextEvent", () => true)[0].props.visitChild.id).toBe(juniper.id);
    expect(tiles().filter(label => newbornTiles.includes(String(label)))).toEqual([]);
    expect(find("CareGlance", () => true)).toHaveLength(0);
    expect(find("TrackerSuggestion", () => true)).toHaveLength(0);
    await act(async () => rows[0].props.onPress());
    expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/well-visits", params: { child: juniper.id } });
    await act(async () => rows.find(node => node.props.title === "Care logs")!.props.onPress());
    expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/care-logs", params: { filter: "care", child: juniper.id } });

    Object.assign(juniper.details, { tracking: { bottle: true } });
    await render();
    expect(tiles().filter(label => newbornTiles.includes(String(label)))).toEqual(["Bottle"]);
    expect(find("CareGlance", () => true)).toHaveLength(0);
    account.state = { ...account.state, selectedChild: "baby" };
    await render();
    expect(tiles()).toEqual(expect.arrayContaining(newbornTiles));
    expect(find("CareGlance", () => true)).toHaveLength(1);
  });
  it.each(["cold start", "child switch"])("keeps Juniper’s Bottle tile in place as old feeds arrive after %s (UI-07)", async (entry) => {
    const account = baby({});
    const juniper = { id: "older", name: "Juniper", revision: 1, birth_date: "2019-10-01", details: { tracking: { bottle: true } } };
    account.state.bootstrap!.children.push(juniper);
    if (entry === "child switch") await render();
    account.state = { ...account.state, selectedChild: juniper.id };
    await render();

    const bottle = () => find("Pressable", (p) => p.accessibilityLabel === "Bottle")[0];
    const feed = (id: string, at: string) => optimisticRecord({
      id, kind: "feeding", child_id: juniper.id, title: "", body: "", occurred_at: at, data: { method: "bottle" },
    });
    expect(find("CareGlance", () => true)).toHaveLength(0);
    await expectNothingAboveMoves(renderer!, bottle, async () => {
      const oldBottle = feed("old-bottle", "2019-11-01T03:00:00.000Z");
      scope.care = [oldBottle];
      account.state = { ...account.state, records: [oldBottle] };
      account.records = [oldBottle];
      await render();
    });
    expect(find("CareGlance", () => true)).toHaveLength(0);
    expect(find("Screen", () => true)[0].props.docked).toBe(false);

    await expectNothingAboveMoves(renderer!, () => find("Row", (p) => p.title === "Care logs")[0], async () => {
      scope.care = [feed("recent-bottle", "2026-10-19T23:00:00.000Z"), ...scope.care];
      await render();
    });
    expect(find("CareGlance", () => true)[0].props.rows.map((row: BabyRecord) => row.id)).toEqual(["recent-bottle"]);
  });
  it("honors Juniper’s Photos & papers switch and keeps the album in Grouped", async () => {
    const account = baby({});
    const juniper = { id: "older", name: "Juniper", revision: 1, birth_date: "2019-10-01" };
    account.state.bootstrap!.children.push(juniper);
    account.state = { ...account.state, selectedChild: juniper.id, hiddenToday: [`photos:${juniper.id}`] };
    await render();

    const rows = find("Row", () => true);
    expect(rows.slice(0, 2).map((node) => node.props.title)).toEqual(["Visits & results", "Measurements & growth"]);
    const albums = find("Row", (p) => p.title === "Photos & papers");
    expect(albums).toHaveLength(1);
    expect(String(albums[0].parent?.type)).toBe("Grouped");
    await act(async () => albums[0].props.onPress());
    expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/photos", params: { child: juniper.id } });
  });
  it("keeps running feeds and sleeps finishable for an older child with both trackers off", async () => {
    baby({ tracking: { breast: false, sleep: false } }, "2019-10-01");
    const at = start.toISOString();
    scope.care = [
      optimisticRecord({ id: "sleep", kind: "sleep", child_id: "baby", title: "", body: "", occurred_at: at, data: {} }),
      optimisticRecord({ id: "feed", kind: "feeding", child_id: "baby", title: "", body: "", occurred_at: at,
        data: { method: "breast", actions: [{ id: "start", action: "start", side: "left", at }] } }),
    ];
    await render();
    expect(tiles()).toEqual(expect.arrayContaining(["Done", "End"]));
    expect(find("CareGlance", () => true)[0].props.running).toMatchObject({ record: { id: "feed" } });
  });
  it("while expecting, leads with the week, then that stage's trackers as tiles, then the next event", async () => {
    expecting();
    await render();
    const seen = renderer!.root.findAll((n) => ["PregnancyHero", "WeekDetails", "NextEvent", "TipSection"].includes(String(n.type)) || (String(n.type) === "Pressable" && !!n.props.accessibilityLabel))
      .map((n) => n.props.accessibilityLabel ?? String(n.type));
    expect(seen).toEqual(["PregnancyHero", "Kick counter", "Contraction timer", "How I’m feeling", "My weight", "Blood pressure", "My vitamins & medicine", "WeekDetails", "NextEvent", "TipSection"]);
  });
  it("opens Well visits from expecting Today for the selected baby", async () => {
    expecting();
    await render();
    const visits = find("Row", props => props.title === "Well visits & shots");
    expect(visits).toHaveLength(1);
    await act(async () => visits[0].props.onPress());
    expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/well-visits", params: { child: "baby" } });
  });
  it("takes a tracker off expecting Today when it's off, and adds one when it's on", async () => {
    expecting({ tracking: { expecting_my_weight: false, expecting_diaper: true } });
    await render();
    expect(tiles()).not.toContain("My weight");
    expect(tiles()).toContain("Diaper");
    (find("Pressable", (p) => p.accessibilityLabel === "Diaper")[0].props.onPress as () => void)();
    expect(scope.push).toHaveBeenCalledWith({ pathname: "/add", params: { open: "diaper" } });
  });
  it("leaves the calendar to Add once the baby's here, unless something's coming up, and keeps it while expecting", async () => {
    baby({});
    await render();
    expect(find("NextEvent", () => true)[0].props.quiet).toBe(true);
    await act(async () => renderer!.unmount()); renderer = undefined;
    expecting();
    await render();
    expect(find("NextEvent", () => true)[0].props.quiet).toBeFalsy();
  });
  it("keeps the feed card when only diapers are off, and drops Next side when nursing is off", async () => {
    baby({ tracking: { diaper: false } });
    await render();
    expect(find("CareGlance", () => true)[0].props.sides).toBe(true);
    await act(async () => renderer!.unmount()); renderer = undefined;
    baby({ tracking: { breast: false } });
    await render();
    expect(find("CareGlance", () => true)[0].props.sides).toBe(false);
  });
  it("keeps a way to end a sleep already running when Sleep is switched off, and says when two are", async () => {
    baby({ tracking: { sleep: false } });
    const sleep = (id: string) => optimisticRecord({ id, kind: "sleep", child_id: "baby", title: "Sleep", body: "", occurred_at: start.toISOString(), data: {} } as never);
    await render();
    expect(tiles()).not.toContain("Sleep");
    scope.care = [sleep("a")];
    await render();
    expect(tiles()).toContain("Sleeping");
    expect(find("Row", () => true).map((n) => n.props.title)).toContain("Sleeping now");
    scope.care = [sleep("a"), sleep("b")];
    await render();
    expect(find("Row", () => true).map((n) => n.props.title)).toContain("2 sleeps running");
  });
  it("titles the finished-sleep row Sleep and says when the last sleep ended in the family's zone", async () => {
    baby({ name: "Juniper" });
    const ended = new Date(Date.now() - 30 * 60_000), started = new Date(ended.getTime() - 80 * 60_000);
    scope.care = [optimisticRecord({ id: "juniper-nap", kind: "sleep", child_id: "baby", title: "Sleep", body: "",
      occurred_at: started.toISOString(), data: { end_at: ended.toISOString() } } as never)];
    await render();
    const row = find("Row", (p) => p.icon === "s")[0];
    expect(row.props.title).toBe("Sleep");
    expect(String(row.props.detail).replace(/\u00A0|\u202F/g, " ")).toMatch(/^Last sleep ended .+ · 1 h 20 min$/);
  });
  it("is the same docked log as before by default", async () => {
    baby({});
    await render();
    expect(tiles().filter((label) => ["Breastfeed", "Bottle", "Diaper", "Sleep"].includes(label))).toEqual(["Breastfeed", "Bottle", "Diaper", "Sleep"]);
    expect(find("Row", () => true).map((n) => n.props.title)).toContain("0 diapers today");
    expect(find("CareGlance", () => true)).toHaveLength(1);
  });
  it("turning diapers off takes every diaper button and count off Today", async () => {
    baby({ tracking: { diaper: false } });
    await render();
    expect(tiles()).not.toContain("Diaper");
    expect(find("Row", () => true).map((n) => n.props.title)).not.toContain("0 diapers today");
    const line = tiles().find((label) => label?.startsWith("Today:"))!;
    expect(line).toContain("feeds");
    expect(line).not.toContain("pee");
    expect(find("Row", () => true).map((n) => n.props.title)).toContain("Care logs");
  });
  it("how she's feeding sets the tiles, and the first left is the big one", async () => {
    baby({ feeding: "bottle" });
    await render();
    expect(tiles()).not.toContain("Breastfeed");
    expect(tiles()).toContain("Bottle");
  });
  it("drops the feed card once no feed tracker is on, unless a feed is running", async () => {
    baby({ tracking: { breast: false, bottle: false } });
    await render();
    expect(find("CareGlance", () => true)).toHaveLength(0);
    scope.care = [optimisticRecord({ id: "f", kind: "feeding", child_id: "baby", title: "Feed", body: "", occurred_at: start.toISOString(),
      data: { method: "breast", side: "left", actions: [{ id: "a", action: "start", side: "left", at: start.toISOString() }] } } as never)];
    await render();
    expect(find("CareGlance", () => true)).toHaveLength(1);
  });
  it("adds a pinned tracker to the dock, and opens its form in a sheet over Today", async () => {
    baby({ tracking: { pumping: true, milestone: true } });
    await render();
    expect(tiles()).toEqual(expect.arrayContaining(["Breastfeed", "Pumping", "Milestones"]));
    (find("Pressable", (p) => p.accessibilityLabel === "Pumping")[0].props.onPress as () => void)();
    expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/log/[tracker]", params: { tracker: "pumping", child: "baby" } });
    (find("Pressable", (p) => p.accessibilityLabel === "Milestones")[0].props.onPress as () => void)();
    expect(scope.push).toHaveBeenLastCalledWith("/milestones");
    // Its tile says it already, so the row steps back.
    expect(find("Row", () => true).map((n) => n.props.title)).not.toContain("Milestones");
  });
  it("D2: has no Keep a moment row, since the photo strip is Today's one door to a Photo, and the rows close up below it", async () => {
    const account = baby({});
    await render();
    expect(find("TodayPhotoStrip", () => true)).toHaveLength(1);
    const titles = find("Row", () => true).map((n) => n.props.title);
    expect(titles).not.toContain("Keep a moment");
    expect(titles.slice(titles.indexOf("Well visits & shots") - 1, titles.indexOf("Well visits & shots") + 1)).toEqual([expect.stringMatching(/diaper/), "Well visits & shots"]);
    // A Photo saved from the strip lands with nothing new above the rows under it (UI-07).
    await expectNothingAboveMoves(renderer!, () => find("Row", (p) => p.title === "Well visits & shots")[0], async () => {
      account.state = { ...account.state, todayPending: [{ child: "baby", record: "m" }] };
      await render();
    });
  });
  it("D2: a Note she switched on is a tile that opens the Note editor about this baby", async () => {
    baby({ tracking: { note: true } });
    await render();
    (find("Pressable", (p) => p.accessibilityLabel === "Note")[0].props.onPress as () => void)();
    expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "journal", mode: "note", child: "baby" } });
  });
  it("has the suggestion card only once the baby's here", async () => {
    baby({});
    await render();
    expect(find("TrackerSuggestion", () => true)).toHaveLength(1);
    await act(async () => renderer!.unmount()); renderer = undefined;
    expecting();
    await render();
    expect(find("TrackerSuggestion", () => true)).toHaveLength(0);
  });
  it("points to Buttons & cards when she's turned everything off, rather than leave no way back", async () => {
    baby({ tracking: { breast: false, bottle: false, diaper: false, sleep: false, spit_up: false, growth: false, milestone: false } });
    await render();
    const row = find("Row", (p) => p.title === "Buttons & cards")[0];
    expect(row).toBeDefined();
    (row.props.onPress as () => void)();
    expect(scope.push).toHaveBeenCalledWith({ pathname: "/what-shows", params: { child: "baby" } });
  });
  it("offers what she'd log about herself while she's expecting", async () => {
    expecting();
    await render();
    for (const label of ["How I’m feeling", "My weight", "Blood pressure", "My vitamins & medicine"]) expect(tiles()).toContain(label);
    expect(tiles()).not.toContain("Pumping");
  });
  it("leaves the docked log alone once the baby's here: these are off Today by default", async () => {
    baby({});
    await render();
    expect(tiles()).toContain("Breastfeed");
    for (const label of ["Pumping", "Medicine", "Temperature", "How I’m feeling"]) expect(tiles()).not.toContain(label);
    // Growth is on from the birth (#978). It scrolls with the page, so the dock keeps the four she taps most.
    expect(tiles()).toContain("Growth");
  });
  it("docks only the four she taps most, however many trackers are on, so a new one never lifts them (#978, UI-07)", async () => {
    baby({ tracking: { temperature: true, pumping: true } });
    for (const fontScale of [1, 1.3]) {
      scope.fontScale = fontScale;
      await render();
      const docked = find("Footer", () => true)[0].findAll((node) => String(node.type) === "Pressable").map((node) => node.props.accessibilityLabel);
      expect(docked.filter((label: string) => ["Breastfeed", "Bottle", "Diaper", "Sleep"].some((word) => label?.startsWith(word)))).toHaveLength(4);
      for (const label of ["Growth", "Temperature", "Pumping"]) {
        expect(docked.some((one: string) => one?.startsWith(label))).toBe(false);
        expect(tiles().some((one: string) => one?.startsWith(label))).toBe(true);
      }
      await act(async () => renderer!.unmount()); renderer = undefined;
    }
    scope.fontScale = 1;
  });
});

it("reads this baby's medicine on its own, so days of feeds and diapers can't push the last dose off Today", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].birth_date = "2026-10-01";
  // A full care page with no medicine in it, and the medicine read's own answer.
  scope.care = Array.from({ length: 100 }, (_, i) => ({ id: `feed-${i}`, kind: "feeding", child_id: "baby", occurred_at: start.toISOString(), data: { method: "bottle" } }));
  scope.medicine = [{ id: "vitamin-d", kind: "medicine", child_id: "baby", occurred_at: "2026-10-17T21:00:00.000Z", data: { name: "Vitamin D", dose: "1 dropper" } }];
  await render();
  expect(scope.reads.slice(0, 2)).toEqual([{ child: "baby" }, { kinds: ["medicine"], child: "baby" }]);
  expect(find("MedicineToday", (p) => (p.child as { id: string }).id === "baby")[0].props.rows).toBe(scope.medicine);
  const away = find("WhileYouSlept", (p) => p.childId === "baby")[0];
  expect((away.props.rows as unknown[]).length).toBe(101);
  expect(away.props.answers).toEqual([null, null]);
});

it("puts cards that arrive after Today draws under the glance and the tiles, so one showing up never moves them (UI-07)", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].birth_date = "2026-10-01";
  await render();
  const order = renderer!.root.findAll((n) => ["DueReminders", "CareGlance", "Tile", "WhileYouSlept", "NotifyPrompt", "WaitingShares"].includes(String(n.type))
    || (typeof n.type === "string" && /^Today: /.test(String(n.props.accessibilityLabel)))).map((n) => typeof n.props.accessibilityLabel === "string" && /^Today: /.test(n.props.accessibilityLabel) ? "Today line" : String(n.type));
  const late = ["WhileYouSlept", "NotifyPrompt", "WaitingShares"];
  expect(order.filter((one) => late.includes(one))).toEqual(late);
  const first = order.findIndex((one) => late.includes(one));
  expect(order.slice(first).filter((one) => !late.includes(one))).toEqual([]);
  expect(order.slice(0, first)).toEqual(expect.arrayContaining(["DueReminders", "CareGlance"]));
});

it("puts the one age card under the tiles, drawn with the page, and the places after it (#909)", async () => {
  const account = setup();
  // The age card is a stand-in here, so it draws.
  account.state.bootstrap!.children[0].birth_date = "2026-10-15";
  for (const fontScale of [1, 3.1]) {
    scope.fontScale = fontScale;
    await render();
    const order = renderer!.root.findAll((n) => ["AgeCard", "WhileYouSlept"].includes(String(n.type)) || (String(n.type) === "Row" && ["Care logs", "Journal", "Photos & papers"].includes(n.props.title)))
      .map((n) => String(n.type) === "Row" ? n.props.title : String(n.type));
    expect(order, `at ${fontScale}x`).toEqual(["AgeCard", "WhileYouSlept", "Journal", "Care logs", "Photos & papers"]);
  }
  scope.fontScale = 1;
});

for (const stage of ["born", "expecting"] as const) it(`shows "Photos & papers" once: the places leave theirs out while the strip is the album's row (${stage}, #909)`, async () => {
  const account = setup();
  Object.assign(account.state.bootstrap!.children[0], stage === "born" ? { birth_date: "2026-10-15" } : { birth_date: null, due_date: "2027-01-20" });
  const named = () => renderer!.root.findAll((n) => String(n.type) === "Row" && n.props.title === "Photos & papers");
  // Photos chosen: the strip shows them, and the places keep their row into the album.
  await render();
  expect(named()).toHaveLength(1);
  // None chosen: the strip is that row, decided in the same draw, so there's no second one further down.
  scope.albumRow = true;
  await render();
  expect(find("TodayPhotoStrip", () => true).map((n) => n.props.albumRow)).toEqual([true]);
  expect(named()).toHaveLength(0);
});

it("puts when she last fed above the empty way into photos, and under the photos she chose", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].birth_date = "2026-10-15";
  const order = () => renderer!.root.findAll((n) => ["CareGlance", "TodayPhotoStrip"].includes(String(n.type))).map((n) => String(n.type));
  await render();
  expect(order()).toEqual(["TodayPhotoStrip", "CareGlance"]);
  scope.albumRow = true;
  await render();
  expect(order()).toEqual(["CareGlance", "TodayPhotoStrip"]);
});

it("Try loading care again asks for the medicine too, and a medicine read that failed says so", async () => {
  const account = setup();
  account.state.bootstrap!.children[0].birth_date = "2026-10-01";
  scope.medicineError = "Could not connect.";
  await render();
  expect(find("Notice", () => true).map((n) => n.props.children).flat()).toContain("Could not connect.");
  scope.retryOptions = [];
  await press("Try loading care again");
  expect(scope.refreshed.sort()).toEqual(["care", "medicine", "spit_up", "temperature"]);
  // The notice and its busy button stay while the retry runs; a read that works clears its own error.
  expect(scope.retryOptions).toEqual(Array(4).fill({ keepError: true }));
});

it("shows and retries a spit-up read failure even when care and medicine load", async () => {
  const account = setup();
  Object.assign(account.state.bootstrap!.children[0], { name: "Juniper", birth_date: "2026-10-01" });
  await render();
  await expectNothingAboveMoves(renderer!, () => find("Row", p => p.title === "Care logs")[0], async () => {
    scope.spitUpError = "Could not load spit-up history.";
    scope.spitUpLoading = true;
    await render();
  });
  const retry = () => find("Button", p => p.title === "Try loading care again")[0];
  expect(find("Notice", () => true).flatMap(n => n.props.children)).toContain(scope.spitUpError);
  expect(retry().props.busy).toBe(true);
  scope.spitUpLoading = false;
  await render();
  await press("Try loading care again");
  expect(scope.refreshed.sort()).toEqual(["care", "medicine", "spit_up", "temperature"]);
});

it("leads the page with the doctor line, held above what she's reading, and under the log when that's on the page itself", async () => {
  const account = setup(), now = new Date(), born = { id: "baby", name: "Juniper", revision: 1, birth_date: "2026-10-01" };
  account.state.bootstrap!.children = [born] as never;
  await render();
  const page = () => find("Screen", () => true)[0].props;
  expect(page().lead).toBeFalsy();
  const before = page().leadKey as number;
  scope.doctor = [{ ...optimisticRecord({ id: "w", kind: "diaper", title: "Diaper", body: "", child_id: "baby", occurred_at: now.toISOString(), data: { type: "dirty", color: "white" } }) }];
  // The other parent's arrives: it goes in the lead, which never moves what's under it, so nothing on the page does.
  await expectNothingAboveMoves(renderer!, () => find("Row", (p) => p.title === "Care logs")[0], async () => { await render(); });
  expect(page().lead).toBeTruthy();
  expect(page().leadKey).toBe(before + 1);
  // An older child's log is on the page, so the line goes under it, never over the colour she's tapping.
  account.state.bootstrap!.children = [{ ...born, birth_date: "2019-10-01" }] as never;
  await render();
  expect(page().lead).toBeFalsy();
  expect(find("Copy", (p) => String(p.children).startsWith("White poop"))).toHaveLength(1);
});

it("keeps what just saved as it is when the doctor line comes or goes in large text", async () => {
  const account = setup(), now = new Date();
  account.state.bootstrap!.children = [{ id: "baby", name: "Juniper", revision: 1, birth_date: "2026-10-01" }] as never;
  scope.care = [optimisticRecord({ id: "sleep", kind: "sleep", child_id: "baby", title: "Sleep", body: "", occurred_at: now.toISOString(), data: {} } as never)];
  scope.fontScale = 2;
  await render();
  // The lead as React draws it: the same place in the tree is the same row, with its note, its open picker and its Undo.
  const lead = () => find("Screen", () => true)[0].props.lead as React.ReactElement<{ children: React.ReactNode[] }>;
  const status = () => lead().props.children[0] as React.ReactElement, before = { lead: lead().type, status: status().type };
  expect(status()).toBeTruthy();
  expect(lead().props.children[1]).toBeFalsy();
  scope.doctor = [optimisticRecord({ id: "w", kind: "diaper", title: "Diaper", body: "", child_id: "baby", occurred_at: now.toISOString(), data: { type: "dirty", color: "white" } })];
  await render();
  expect(lead().props.children[1]).toBeTruthy();
  expect({ lead: lead().type, status: status().type }).toEqual(before);
  scope.fontScale = 1;
});

it("shows the doctor line on a page with no care of its own, for a sibling or a diaper with no baby on it", async () => {
  const account = setup(), now = new Date();
  account.state.bootstrap!.children = [{ id: "baby", name: "Juniper", revision: 1 }] as never;
  scope.doctor = [optimisticRecord({ id: "w", kind: "diaper", title: "Diaper", body: "", child_id: null, occurred_at: now.toISOString(), data: { type: "dirty", color: "white" } })];
  await render();
  expect(find("Copy", (p) => String(p.children).startsWith("White poop"))).toHaveLength(1);
});

it("with two babies and none picked, the care reads follow the baby Today shows", async () => {
  const account = setup();
  account.state.bootstrap!.children = [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-10-01" }, { id: "twin", name: "Lea", revision: 1, birth_date: "2026-10-01" }] as never;
  account.state.selectedChild = null;
  await render();
  const [care, medicine, spitUps, doctor] = scope.reads.slice(-4);
  // Either baby's fever or white diaper is shown, whichever one the page is on.
  expect(doctor).toMatchObject({ kinds: ["temperature", "diaper", "spit_up"], child: null });
  expect(care.child).toBeTruthy();
  expect(medicine).toEqual({ kinds: ["medicine"], child: care.child });
  expect(spitUps).toMatchObject({ kinds: ["spit_up"], child: care.child });
  expect(find("WhileYouSlept", () => true)[0].props.childId).toBe(care.child);
});

describe("the contraction timer leads Today from 37 weeks (#912)", () => {
  // Today is Oct 20 on Guam: due Nov 10 is 37w0d, and Nov 11 is 36w6d.
  const expecting = (due_date: string, details: object = {}) => { const account = setup(); Object.assign(account.state.bootstrap!.children[0], { due_date, details }); return account; };
  const order = () => renderer!.root.findAll((n) => ["SyncStatus", "DueReminders", "NewsAsk", "NotifyPrompt", "WaitingShares", "PregnancyHero"].includes(String(n.type))
    || (String(n.type) === "Row" && /^Contraction/.test(String(n.props.title))) || (String(n.type) === "Pressable" && n.props.accessibilityLabel === "Contraction timer"))
    .map((n) => n.props.title ?? n.props.accessibilityLabel ?? String(n.type));
  // Cards that arrive after the page draws sit under the week and the tiles, so one showing up never moves them (UI-07).
  const cards = ["SyncStatus", "DueReminders", "PregnancyHero", "NewsAsk", "NotifyPrompt", "WaitingShares"];

  it("counts the boundary as the timer screen shows it, 36w 6d and 37w 0d", async () => {
    const { pregnancyProgress, profileToday } = await import("./timing"), { weeksDays } = await import("./contractions"), today = profileToday(start, "Pacific/Guam");
    expect(["2026-11-11", "2026-11-10"].map((due) => weeksDays(pregnancyProgress(due, today)!))).toEqual(["36w 6d", "37w 0d"]);
  });
  it("at 36w6d, leaves Today as it was: the timer is a tile under the week", async () => {
    expecting("2026-11-11");
    await render();
    expect(order()).toEqual([...cards.slice(0, 3), "Contraction timer", ...cards.slice(3)]);
    // The sync line's room is on the date's row; only what needs her goes under it (UI-07).
    expect(find("SyncMark", () => true)).toHaveLength(1);
    const status = find("SyncStatus", () => true);
    expect(status.map((n) => n.props.only)).toEqual(["alerts"]);
    expect(status[0].parent!.props.style).toEqual({ gap: 4 });
    expect(status[0].parent!.findAll((n) => String(n.type) === "Copy")).toHaveLength(1);
    expect(find("Row", (p) => p.title === "Contraction timer")).toEqual([]);
  });
  it("at 37w0d, puts the timer above the one-time cards and the week, once, and opens it in one tap", async () => {
    expecting("2026-11-10");
    await render();
    expect(order()).toEqual(["Contraction timer", ...cards]);
    // The sync line's room is on the date's row above the timer, so no empty line sits between the timer and the photos
    // (Leon, Dec 9) and a log's "syncing" still never moves the tiles (UI-07).
    expect(find("SyncMark", () => true)).toHaveLength(1);
    const status = find("SyncStatus", () => true);
    expect(status.map((n) => n.props.only)).toEqual(["alerts"]);
    expect(status[0].parent!.props.style).toEqual({ gap: 4 });
    expect(status[0].parent!.findAll((n) => String(n.type) === "Row" && n.props.title === "Contraction timer")).toHaveLength(1);
    const row = find("Row", (p) => p.title === "Contraction timer")[0];
    expect(row.props).toMatchObject({ detail: "Start, stop, and this session", icon: "pulse-outline" });
    // Right under the date, above everything that can push it off a small phone's first screen.
    const first = renderer!.root.findAll((n) => ["Copy", "Row"].includes(String(n.type))).slice(0, 2).map((n) => String(n.type));
    expect(first).toEqual(["Copy", "Row"]);
    (row.props.onPress as () => void)();
    expect(scope.push).toHaveBeenCalledWith("/contractions");
    // The rest of the tiles stay where they were.
    expect(find("Pressable", (p) => p.accessibilityLabel === "Kick counter")).toHaveLength(1);
  });
  it("at 37 weeks, a contraction timing now takes the top row, and isn't shown twice", async () => {
    const account = expecting("2026-11-10");
    account.records = [optimisticRecord({ id: "c-live", kind: "contraction", child_id: "baby", title: "Contraction", body: "", occurred_at: start.toISOString(), data: {} })];
    await render();
    expect(order()).toEqual(["Contraction timing now", ...cards]);
  });
  it("leaves the timer off the top when she's switched it off", async () => {
    expecting("2026-11-10", { tracking: { expecting_contractions: false } });
    await render();
    expect(order()).toEqual(cards);
  });
  it("switched off, a contraction timing now isn't promoted either: it keeps its usual place", async () => {
    const account = expecting("2026-11-10", { tracking: { expecting_contractions: false } });
    account.records = [optimisticRecord({ id: "c-live", kind: "contraction", child_id: "baby", title: "Contraction", body: "", occurred_at: start.toISOString(), data: {} })];
    await render();
    expect(order()).toEqual([...cards.slice(0, 2), "Contraction timing now", ...cards.slice(2)]);
  });
  it("once the baby's here, Today has no timer row", async () => {
    const account = setup();
    Object.assign(account.state.bootstrap!.children[0], { due_date: "2026-11-10", birth_date: "2026-10-18" });
    await render();
    expect(find("Row", (p) => /^Contraction/.test(String(p.title)))).toEqual([]);
    expect(find("Pressable", (p) => p.accessibilityLabel === "Contraction timer")).toEqual([]);
  });
});
