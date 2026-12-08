import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));
import { emptyState, type Child, type DeviceState, type Mutation } from "./models";
import { pendingRecords } from "./outbox";

const scope = vi.hoisted(() => ({ params: {} as Record<string, string>, account: null as any, toast: vi.fn(), push: vi.fn(), back: vi.fn(), replace: vi.fn(), scrollTo: vi.fn(),
  arrive: [] as (() => void)[] }));
vi.mock("react-native", () => ({
  View: "View", Text: "Text", Pressable: "Pressable", TextInput: "TextInput", ScrollView: "ScrollView", Platform: { OS: "ios" }, Linking: { openURL: async () => undefined },
  useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) }, Alert: { alert() {} },
  AccessibilityInfo: { isScreenReaderEnabled: async () => false, announceForAccessibility() {} },
  Animated: { View: "AnimatedView", Value: class { setValue() {} stopAnimation() {} }, timing: () => ({ start() {} }) },
}));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { push: scope.push, navigate: scope.push, back: scope.back, replace: scope.replace, canGoBack: () => true },
  useLocalSearchParams: () => scope.params, useFocusEffect: () => undefined,
  useNavigation: () => ({ addListener: (event: string, listener: () => void) => { if (event === "transitionEnd") scope.arrive.push(listener); return () => undefined; } }) }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: () => ({ all: pendingRecords(scope.account.state), rows: [], loading: false, error: "", answer: null, refresh: vi.fn(async () => undefined) }) }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/care-glance", () => import("./care-glance"));
vi.mock("@/lib/today-routines", () => import("./today-routines"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/feed-timer", () => import("./feed-timer"));
vi.mock("@/lib/running-feed", () => import("./running-feed"));
vi.mock("@/lib/feed-reducer", () => import("./feed-reducer"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/care-summary", () => import("./care-summary"));
vi.mock("@/lib/more-logs", () => import("./more-logs"));
vi.mock("@/lib/trackers", () => import("./trackers"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/use-care-summary", () => ({ useCareSummary: () => undefined }));
vi.mock("@/lib/use-timing-tips", () => ({ useTimingTips: () => ({ rows: [], total: 0 }) }));
vi.mock("@/lib/api", () => ({ sendsCareDetails: true }));
const ui = await vi.hoisted(async () => {
  const React = await import("react");
  return {
    undoSettle: 0, KeyboardSave: React.createContext(null), KeyboardDone: "KeyboardDone", PressTarget: "Pressable", Icon: "Icon", Button: "Button", Card: "Card", Copy: "Copy", Empty: "Empty",
    Grouped: "Grouped", Row: "Row", QuietRow: "QuietRow", Notice: "Notice", OnSurface: "OnSurface", Field: "Field", Chips: "Chips", TopBar: "TopBar",
    space: { xs: 4, sm: 8, md: 12, gutter: 16, header: 16, card: 22, section: 26 }, easeOut: () => 0, fonts: {}, radii: {}, typeScale: { footnote: {}, caption: {}, headline: {} },
    useColors: () => ({}), useToast: () => scope.toast, tap: () => undefined,
    // A page that asks to be scrolled gets a scroller that remembers it.
    Screen: ({ children, scrollRef }: { children: React.ReactNode; scrollRef?: { current: unknown } }) => {
      if (scrollRef) scrollRef.current = { scrollTo: scope.scrollTo };
      return React.createElement("Screen", null, children);
    },
  };
});
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("@/components/quick-log", () => import("../components/quick-log"));
vi.mock("@/components/more-logs", () => import("../components/more-logs"));
vi.mock("@/components/tracker-panel", () => import("../components/tracker-panel"));
vi.mock("@/components/feed-timer", () => ({ LegacyTimer: "LegacyTimer" }));
vi.mock("@/components/care-glance", () => ({ CareGlance: "CareGlance", useMinuteClock: () => new Date() }));
vi.mock("@/components/record-row", () => ({ kindIcon: {} }));
for (const [path, names] of Object.entries({ "@/components/child-filter": ["ChildFilter"], "@/components/sync-status": ["SyncStatus"], "../components/record-menu": ["DeleteQuestions"],
  "@/components/waiting-shares": ["WaitingShares"], "@/components/due-reminders": ["DueReminders"], "@/components/news-ask": ["NewsAsk"], "@/components/notify-prompt": ["NotifyPrompt"],
  "@/components/stage-options": ["BabySetupCard"], "@/components/while-you-slept": ["WhileYouSlept"], "@/components/medicine-today": ["MedicineToday"],
  "@/components/tracker-suggestion": ["TrackerSuggestion"], "../components/this-week": ["ThisWeek", "DayOfLife"], "@/components/event-row": ["NextEvent"],
  "@/components/tips": ["BabyAgeCard", "PregnancyHero", "TipSection", "WeekDetails"], "../components/date-field": ["DateField"] }))
  vi.doMock(path, () => Object.fromEntries(names.map((name) => [name, name])));
vi.mock("@/components/visit-sections", () => ({ useVisitDrafts: () => ({ typed: {}, write() {} }) }));
vi.mock("../components/motion", () => ({ useReducedMotion: () => false }));
vi.mock("../components/feed-timer", () => ({ useSecondClock: () => new Date(), LegacyTimer: "LegacyTimer" }));
const { default: Today } = await import("../app/(tabs)/(today)/index");
const { default: LogSheet } = await import("../app/log/[tracker]");

const now = new Date("2026-12-06T02:00:00Z");
const expecting: Child = { id: "due", name: "Lani", revision: 1, due_date: "2027-01-20" };
// Born November 1, so December 6 is day 35: a fever then needs a call.
const newborn: Child = { id: "baby", name: "Mia", revision: 1, birth_date: "2026-11-01" };
let renderer: ReactTestRenderer | undefined;
function setup(children: Child[]) {
  const b = {
    online: true,
    get records() { return pendingRecords(b.state); },
    state: { ...emptyState(), bootstrap: { generation: 2, active: true, ai_available: false, children, profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState,
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); }),
    queue: vi.fn(async (m: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; }),
    sync: vi.fn(async () => undefined),
  };
  scope.account = b;
  return b;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const tile = (label: string) => all("Pressable").find((n) => n.props.accessibilityLabel === label);
const press = async (label: string) => { await act(async () => { await tile(label)!.props.onPress(); }); };
const field = (label: string) => all("Field").find((n) => n.props.label === label)!;
const type = async (label: string, text: string) => { await act(async () => field(label).props.onChange(text)); };
const save = async (label: string) => { await act(async () => { all("Button").find((n) => n.props.accessibilityLabel === label)!.props.onPress(); }); };
const texts = () => JSON.stringify(renderer!.toJSON());
/** The page, and over it the sheet when one's open, as the stack shows them. */
const tree = (sheet: boolean) => <><Today />{sheet && <LogSheet />}</>;
const show = async (sheet: boolean) => { await act(async () => { if (renderer) renderer.update(tree(sheet)); else renderer = create(tree(sheet)); }); };
/** Today as she sees it under any sheet: the first of the two roots. */
const page = () => JSON.stringify((renderer!.toJSON() as unknown as object[])[0] ?? renderer!.toJSON());
/** A tile pushes its sheet, which opens with what it was handed. */
async function open(label: string) {
  scope.push.mockClear();
  await press(label);
  const [to] = scope.push.mock.calls[0];
  expect(to.pathname).toBe("/log/[tracker]");
  scope.params = to.params;
  await show(true);
}

beforeEach(() => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scope.params = {}; scope.arrive = [];
  for (const spy of [scope.toast, scope.push, scope.back, scope.replace, scope.scrollTo]) spy.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Today while expecting, with each form in a sheet (UI-07)", () => {
  it("never moves the page: open, switch, save and close leave everything up to the tiles as it was, and nothing scrolls", async () => {
    setup([expecting]);
    await show(false);
    const before = page();
    expect(tile("My vitamins & medicine")!.props.accessibilityState).toBeUndefined();

    await open("My vitamins & medicine");
    expect(scope.params).toEqual({ tracker: "vitamins", child: "due" });
    expect(page()).toBe(before);
    // The form and its note are in the sheet, not on the page.
    expect(field("What you took")).toBeDefined();
    expect(texts()).toContain("Past entries are records, not instructions.");

    // Switch: she closes this one and taps the next.
    await show(false);
    await open("Blood pressure");
    expect(scope.params.tracker).toBe("blood_pressure");
    expect(page()).toBe(before);
    expect(texts()).toContain("After delivery, ACOG says:");

    await show(false);
    await open("My weight");
    await type("Weight", "152");
    await save("Save my weight");
    expect(scope.back).toHaveBeenCalledOnce();
    await show(false);
    expect(page()).toBe(before);
    expect(scope.scrollTo).not.toHaveBeenCalled();
  });

  it("closes the sheet on Save with Undo in a toast, which takes the entry back", async () => {
    const b = setup([expecting]);
    await show(false);
    await open("My vitamins & medicine");
    await type("What you took", "Prenatal");
    await save("Save my vitamins & medicine");
    expect(b.state.outbox.map((m: Mutation) => m.type)).toEqual(["save"]);
    expect(scope.back).toHaveBeenCalledOnce();
    const [message, action] = scope.toast.mock.calls[0];
    expect(message).toBe("Saved: Prenatal");
    expect(action.label).toBe("Undo");
    await act(async () => action.onPress());
    expect(pendingRecords(b.state)).toHaveLength(0);
    expect(scope.toast).toHaveBeenLastCalledWith("Undone.");
  });

  it("still opens kicks and contractions on their own screens", async () => {
    setup([expecting]);
    await show(false);
    await press("Kick counter");
    expect(scope.push).toHaveBeenCalledWith("/kicks");
  });
});

describe("the log sheet", () => {
  const sheet = async (tracker: string, child: Child) => { scope.params = { tracker, child: child.id }; await act(async () => { renderer = create(<LogSheet />); }); };

  it("stays open after a fever for a baby under 12 weeks, with the call line and Undo, and closes after any other reading", async () => {
    setup([newborn]);
    await sheet("temperature", newborn);
    await type("Temperature", "100.2");
    await save("Save temperature");
    expect(scope.back).toHaveBeenCalledOnce();
    expect(texts()).not.toContain("Call your pediatrician now");
    await act(async () => renderer!.unmount());

    scope.back.mockReset(); scope.toast.mockReset();
    await sheet("temperature", newborn);
    await type("Temperature", "100.4");
    await save("Save temperature");
    expect(scope.back).not.toHaveBeenCalled();
    expect(scope.toast).not.toHaveBeenCalled();
    expect(texts()).toContain("Call your pediatrician now");
    expect(all("Pressable").some((n) => String(n.props.accessibilityLabel).startsWith("Undo"))).toBe(true);
    // The form is done, so it's gone rather than asking for the reading again.
    expect(all("Field").find((n) => n.props.label === "Temperature")).toBeUndefined();
  });

  it("doesn't focus a field, and raise the keyboard, until the sheet has finished presenting", async () => {
    setup([expecting]);
    await sheet("my_weight", expecting);
    expect(field("Weight").props.autoFocus).toBe(false);
    await act(async () => scope.arrive.forEach((arrived) => arrived()));
    expect(field("Weight").props.autoFocus).toBe(true);
  });

  it("focuses anyway if the sheet never says it arrived", async () => {
    setup([expecting]);
    await sheet("vitamins", expecting);
    expect(field("What you took").props.autoFocus).toBe(false);
    await act(async () => { vi.advanceTimersByTime(1200); });
    expect(field("What you took").props.autoFocus).toBe(true);
  });

  it("keeps what she typed when the field takes focus", async () => {
    setup([expecting]);
    await sheet("vitamins", expecting);
    await type("What you took", "Iron");
    await act(async () => scope.arrive.forEach((arrived) => arrived()));
    expect(field("What you took").props.value).toBe("Iron");
  });

  it("closes for anything that isn't a form", async () => {
    setup([expecting]);
    await sheet("kicks", expecting);
    expect(renderer!.toJSON()).toBeNull();
    expect(scope.back).toHaveBeenCalledOnce();
  });
});
