import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));
vi.mock("../components/today-photos", () => ({ TodayPhotoStrip: "TodayPhotoStrip", useTodayPhotoStrip: () => ({ strip: null, albumRow: false }) }));
import { emptyState, type Child, type DeviceState, type Mutation } from "./models";
import { expectNothingAboveMoves } from "./expect-ui07";
import { pendingRecords } from "./outbox";

const scope = vi.hoisted(() => ({ params: {} as Record<string, string | string[]>, account: null as any, toast: vi.fn(), push: vi.fn(), back: vi.fn(), replace: vi.fn(), scrollTo: vi.fn(),
  arrive: [] as (() => void)[], focus: new Set<() => void>(), keyboard: false, hidden: [] as (() => void)[], dismiss: vi.fn(), focused: null as unknown,
  alerts: [] as { title: string; buttons: { text: string; onPress?: () => void }[] }[], prevent: false, platform: { OS: "ios" },
  removals: [] as ((event: { defaultPrevented: boolean }) => void)[], navigation: null as any, onPrevent: null as null | ((options: { data: { action: unknown } }) => void), dispatch: vi.fn() }));
vi.mock("react-native", () => ({
  View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", Platform: scope.platform, Linking: { openURL: async () => undefined },
  TextInput: Object.assign(() => null, { State: { currentlyFocusedInput: () => scope.focused } }),
  Keyboard: { isVisible: () => scope.keyboard, dismiss: scope.dismiss,
    addListener: (event: string, listener: () => void) => { if (event === "keyboardDidHide") scope.hidden.push(listener); return { remove() { scope.hidden = scope.hidden.filter((one) => one !== listener); } }; } },
  useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  Alert: { alert: (title: string, _message: string, buttons = []) => scope.alerts.push({ title, buttons }) },
  AccessibilityInfo: { isScreenReaderEnabled: async () => false, announceForAccessibility() {} },
  Animated: { View: "AnimatedView", Value: class { setValue() {} stopAnimation() {} }, timing: () => ({ start() {} }) },
}));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { push: scope.push, navigate: scope.push, back: scope.back, replace: scope.replace, canGoBack: () => true },
  useLocalSearchParams: () => scope.params,
  // The page's focus callbacks, run when a sheet over it closes.
  useFocusEffect: (effect: () => void) => { scope.focus.add(effect); },
  useNavigation: () => scope.navigation }));
/** Help on top of the sheet, and what waits for it to close. */
const covered = { by: "", back: [] as (() => void)[] };
// One navigation object for the sheet's route, as the real one is.
scope.navigation = { dispatch: scope.dispatch, goBack: scope.back, canGoBack: () => true, isFocused: () => !covered.by, addListener: (event: string, listener: any) => {
  const list = event === "transitionEnd" ? scope.arrive : event === "beforeRemove" ? scope.removals : event === "focus" ? covered.back : [];
  list.push(listener);
  return () => { const at = list.indexOf(listener); if (at >= 0) list.splice(at, 1); };
} };
vi.mock("expo-router/react-navigation", () => ({ usePreventRemove: (prevent: boolean, callback: typeof scope.onPrevent) => { scope.prevent = prevent; scope.onPrevent = callback; } }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));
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
vi.mock("@/lib/use-care-summary", () => ({ useCareSummary: () => ({}), useOtherDays: () => undefined, useDeleted: () => new Set() }));
vi.mock("@/lib/care-days", () => import("./care-days"));
vi.mock("@/lib/ask-sources", () => import("./ask-sources"));
vi.mock("@/lib/events", () => import("./events"));
vi.mock("@/lib/use-events", () => ({ useEvents: () => ({ items: [], byDay: new Map(), failed: false, complete: true }) }));
vi.mock("@/lib/use-care-stats", () => ({ useCareStats: () => ({ loading: false, refresh: vi.fn() }) }));
vi.mock("@/lib/use-timing-tips", () => ({ useTimingTips: () => ({ rows: [], total: 0 }) }));
vi.mock("@/lib/api", () => ({ sendsCareDetails: true }));
const ui = await vi.hoisted(async () => {
  const React = await import("react");
  return {
    undoSettle: 0, KeyboardSave: { Provider: "KeyboardSave" }, KeyboardDone: "KeyboardDone", PressTarget: "Pressable", Icon: "Icon", Button: "Button", Card: "Card", Copy: "Copy", Empty: "Empty",
    Grouped: "Grouped", Row: "Row", QuietRow: "QuietRow", Notice: "Notice", OnSurface: "OnSurface", Field: "Field", Chips: "Chips", // Help is drawn beside Close, so what the bar was given stays plain data.
    TopBar: ({ help, ...rest }: { help?: React.ReactNode }) => React.createElement("TopBar", rest, help),
    space: { xs: 4, sm: 8, md: 12, gutter: 16, header: 16, card: 22, section: 26 }, easeOut: () => 0, fonts: {}, radii: {}, typeScale: { footnote: {}, caption: {}, headline: {} },
    useColors: () => ({}), useClosingToast: () => scope.toast, useToast: () => scope.toast, tap: () => undefined, Segmented: "Segmented", sectionHeadingLimit: 2.2,
    // A page that asks to be scrolled gets a scroller that remembers it.
    Screen: ({ children, scrollRef, footer }: { children: React.ReactNode; scrollRef?: { current: unknown }; footer?: React.ReactNode }) => {
      if (scrollRef) scrollRef.current = { scrollTo: scope.scrollTo };
      return React.createElement("Screen", null, children, footer ? React.createElement("Dock", null, footer) : null);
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
for (const [path, names] of Object.entries({ "@/components/child-filter": ["ChildFilter"], "@/components/sync-status": ["SyncStatus", "SyncMark"], "../components/record-menu": ["DeleteQuestions"],
  "@/components/waiting-shares": ["WaitingShares"], "@/components/due-reminders": ["DueReminders"], "@/components/news-ask": ["NewsAsk"], "@/components/notify-prompt": ["NotifyPrompt"],
  "@/components/stage-options": ["BabySetupCard"], "@/components/while-you-slept": ["WhileYouSlept"], "@/components/medicine-today": ["MedicineToday"],
  "@/components/tracker-suggestion": ["TrackerSuggestion"], "../components/this-week": ["ThisWeek", "BirthWelcome"], "@/components/event-row": ["NextEvent", "ComingUp", "EventRow", "UpcomingChildVisit"],
  "@/components/tips": ["PregnancyHero", "TipSection", "WeekDetails"], "@/components/age-card": ["AgeCard"], "../components/date-field": ["DateField"],
  "@/components/tracker-month": ["TrackerMonth"], "@/components/calendar-day": ["CalendarDay"], "@/components/tracker-stats": ["TrackerStats"] }))
  vi.doMock(path, () => Object.fromEntries(names.map((name) => [name, name])));
const tabStack = vi.hoisted(() => ({ HelpButton: "HelpButton", SearchButton: "SearchButton", HeaderPill: "HeaderPill", HeaderIconButton: "HeaderIconButton", CareActions: "CareActions", TabActions: "TabActions", headerActions: () => ({}) }));
vi.mock("@/components/tab-stack", () => tabStack);
vi.mock("../components/tab-stack", () => tabStack);
vi.mock("@/components/tracker-day", () => ({ OrderToggle: "OrderToggle", TimelineRow: "TimelineRow", WeekStrip: "WeekStrip", dayTitle: () => "Today" }));
vi.mock("../components/row-menu", () => ({ TrackerLogRow: "TimelineRow" }));
vi.mock("../components/motion", () => ({ useReducedMotion: () => false }));
vi.mock("../components/feed-timer", () => ({ useSecondClock: () => new Date(), LegacyTimer: "LegacyTimer" }));
const { default: Today } = await import("../app/(tabs)/(today)/index");
const { default: LogSheet } = await import("../app/log/[tracker]");
const { default: Tracker } = await import("../app/(tabs)/tracker/index");
const { default: Add } = await import("../app/add");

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
let Page: () => React.ReactElement = Today;
const tree = (sheet: boolean) => <><Page />{sheet && <LogSheet />}</>;
const show = async (sheet: boolean) => {
  await act(async () => { if (renderer) renderer.update(tree(sheet)); else renderer = create(tree(sheet)); });
  if (!sheet) await act(async () => scope.focus.forEach((focused) => focused()));
};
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
  Page = Today; scope.params = {}; scope.focus.clear(); scope.keyboard = false; scope.hidden = []; scope.focused = null; scope.alerts = []; scope.prevent = false; scope.onPrevent = null; scope.platform.OS = "ios"; scope.removals.length = 0; covered.by = ""; covered.back.length = 0; scope.arrive.length = 0;
  for (const spy of [scope.toast, scope.push, scope.back, scope.replace, scope.scrollTo, scope.dismiss, scope.dispatch]) spy.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([["Today", Today, "NextEvent"], ["Tracker", Tracker, "UpcomingChildVisit"]] as const)(
  "keeps the older child's visit section on %s below Care logs so a long appointment can wrap in place",
  async (_name, screen, section) => {
    const child: Child = { id: "juniper", name: "Juniper", birth_date: "2020-11-01", revision: 1 };
    setup([child]);
    Page = screen;
    await show(false);
    const controls = renderer!.root.findAll((node) => typeof node.type === "string");
    const careLogs = controls.findIndex((node) => node.props.title === "Care logs");
    const visit = controls.findIndex((node) => String(node.type) === section);
    expect(careLogs).toBeGreaterThanOrEqual(0);
    expect(visit).toBeGreaterThan(careLogs);
  },
);

it("keeps Today's baby switcher to one row that scrolls sideways, so it never wraps on an SE (#970)", async () => {
  // Under Everything, Today follows the pregnancy, as the API does; picking the baby shows the baby's Today.
  const b = setup([expecting, newborn]);
  await show(false);
  expect(all("ChildFilter").map((n) => n.props.scroll)).toEqual([true]);
  // The date beside the sync mark stops at twice its size, so it never breaks mid-word at the largest text (#909 walk).
  expect(all("Copy").find((n) => /\bDec\b/.test(String(n.props.children)))!.props.limit).toBe(2);
  b.state = { ...b.state, selectedChild: "baby" };
  await show(false);
  expect(all("ChildFilter").map((n) => n.props.scroll)).toEqual([true]);
});
it("opens Stats in Tracker from Today's \"Today: …\" line, the numbers behind it (#11)", async () => {
  setup([newborn]);
  await show(false);
  const line = all("Pressable").find((n) => String(n.props.accessibilityLabel ?? "").startsWith("Today: "))!;
  expect(line.props).toMatchObject({ accessibilityRole: "button", accessibilityHint: "Opens Stats in Tracker" });
  await act(async () => line.props.onPress());
  expect(scope.push).toHaveBeenCalledWith({ pathname: "/tracker", params: { view: "stats", at: String(now.getTime()) } });
});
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
    await type("Weight (lb)", "152");
    await save("Save my weight");
    expect(scope.back).toHaveBeenCalledOnce();
    await show(false);
    expect(page()).toBe(before);
    expect(scope.scrollTo).not.toHaveBeenCalled();
  });

  it("opens the times under Save in the sheet, so Save stays where her thumb is going (#1009)", async () => {
    setup([expecting]);
    await show(false);
    await open("Blood pressure");
    const saveButton = () => all("Button").find((n) => n.props.accessibilityLabel === "Save blood pressure");
    const chip = () => all("Pressable").find((n) => String(n.props.accessibilityLabel).startsWith("Change time"))!;
    await expectNothingAboveMoves(renderer!, saveButton, () => chip().props.onPress(), { scrollTo: scope.scrollTo });
    const shown = renderer!.root.findAll((n) => typeof n.type === "string" && (n === saveButton() || n.props.accessibilityLabel === "5 min ago"));
    expect(shown.map((n) => n.props.accessibilityLabel)).toEqual(["Save blood pressure", "5 min ago"]);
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

  it("opens one sheet from a double tap on a tile, and opens again once she's back on the page", async () => {
    setup([expecting]);
    await show(false);
    await press("My weight");
    await press("My weight");
    await press("Blood pressure");
    expect(scope.push).toHaveBeenCalledOnce();
    await show(false);
    await press("Blood pressure");
    expect(scope.push).toHaveBeenCalledTimes(2);
  });

  it("from 37 weeks, offers the birth day under Baby's here?, with the latest step she logged (Kami, Dec 9)", async () => {
    const birthDay = () => all("Row").find((n) => n.props.title === "Birth day");
    setup([expecting]);
    await show(false);
    expect(birthDay()).toBeUndefined();
    const b = setup([{ ...expecting, due_date: "2026-12-20" }]);
    b.state = { ...b.state, records: [{ id: "left", kind: "journal", title: "Left for the hospital", body: "", child_id: "due", occurred_at: "2026-12-06T01:30:00Z",
      data: { birth_step: "left_home" }, revision: 1, created_at: "", updated_at: "" }] };
    await show(false);
    expect(birthDay()!.props.detail).toBe("Left for the hospital · 11:30 AM");
    const text = page();
    expect(text.indexOf("Baby’s here?")).toBeLessThan(text.indexOf("Birth day"));
    await act(async () => birthDay()!.props.onPress());
    expect(scope.push).toHaveBeenCalledWith({ pathname: "/birth-day", params: { child: "due" } });
  });
  it("still opens kicks and contractions on their own screens", async () => {
    setup([expecting]);
    await show(false);
    await press("Kick counter");
    expect(scope.push).toHaveBeenCalledWith("/kicks");
  });
});

/** The page down to a tile, which is everything that could move it. */
const above = (label: string) => { const json = page(); return json.slice(0, json.indexOf(`"accessibilityLabel":"${label}"`)); };
const undo = async () => { await act(async () => scope.toast.mock.calls.at(-1)![1].onPress()); await show(false); };

describe("Tracker's Day view, with each form in a sheet (UI-07)", () => {
  beforeEach(() => { Page = Tracker; });
  const toDay = async () => { await act(async () => all("Segmented")[0].props.onChange("day")); };

  it("while expecting, Log now opens, switches, saves and closes in the sheet: nothing above the tiles changes, and nothing scrolls", async () => {
    const b = setup([expecting]);
    await show(false);
    await toDay();
    const before = page(), upTo = above("My weight");
    expect(upTo).toContain("Log now");

    await open("My vitamins & medicine");
    expect(scope.params).toEqual({ tracker: "vitamins", child: "due" });
    expect(page()).toBe(before);
    await show(false);
    await open("Blood pressure");
    expect(page()).toBe(before);
    expect(texts()).toContain("After delivery, ACOG says:");

    await show(false);
    await open("My weight");
    await type("Weight (lb)", "152");
    await save("Save my weight");
    expect(scope.back).toHaveBeenCalledOnce();
    expect(scope.toast.mock.calls.at(-1)![0]).toBe("Saved: 152.0 lb");
    await show(false);
    // What she logged joins the day's list, under the tiles.
    expect(above("My weight")).toBe(upTo);
    expect(all("TimelineRow")).toHaveLength(1);
    await undo();
    expect(pendingRecords(b.state)).toHaveLength(0);
    expect(page()).toBe(before);
    expect(scope.scrollTo).not.toHaveBeenCalled();
  });

  it("logs another day's form on that day, asking when", async () => {
    const b = setup([expecting]);
    await show(false);
    await toDay();
    await act(async () => all("WeekStrip")[0].props.onPick("2026-12-04"));
    await open("How I’m feeling");
    expect(scope.params).toEqual({ tracker: "feeling", child: "due", day: "2026-12-04" });
    await press("Good");
    expect(b.state.outbox).toHaveLength(0);
    expect(texts()).toContain("Choose a time first.");
  });

  it("for a baby who's here, More to log opens in the sheet, and the docked tiles never step aside or move", async () => {
    setup([{ ...newborn, details: { tracking: { medicine: true } } }]);
    await show(false);
    /** The docked tiles, with their size and look: none may hide, shrink or change while a form is open. */
    const dock = () => all("Dock")[0].findAll((n) => String(n.type) === "Pressable").map((n) => [n.props.accessibilityLabel, JSON.stringify(n.props.style)]);
    const before = page(), docked = dock(), dayTop = above("Day after");
    expect(docked.map(([label]) => label)).toEqual(["Breastfeed", "Bottle", "Diaper", "Sleep"]);
    expect(before).toContain("More to log");

    await open("Medicine");
    expect(scope.params).toEqual({ tracker: "medicine", child: "baby" });
    expect(page()).toBe(before);
    expect(dock()).toEqual(docked);
    await type("Name", "Tylenol");
    await save("Save medicine");
    await show(false);
    // The new log leads the day, over More to log (#1164): the day's own controls and the docked tiles hold still.
    expect(above("Day after")).toBe(dayTop);
    expect(page().indexOf('"type":"TimelineRow"')).toBeLessThan(page().indexOf("More to log"));
    expect(dock()).toEqual(docked);
    expect(scope.toast.mock.calls.at(-1)![0]).toBe("Saved: Tylenol");
    await undo();
    expect(page()).toBe(before);
    expect(scope.scrollTo).not.toHaveBeenCalled();
  });

  it("keeps the newborn dock's own tiles working in place: Diaper opens its panel there, and a tap saves", async () => {
    const b = setup([newborn]);
    await show(false);
    await press("Diaper");
    expect(scope.push).not.toHaveBeenCalled();
    await press("Pee");
    expect(b.state.outbox.filter((m: Mutation) => m.type === "save").map((m: any) => m.record.kind)).toEqual(["diaper"]);
  });
});

describe("Add's form tiles", () => {
  it("open the same sheet in Add's place, and its save offers Undo", async () => {
    const b = setup([newborn]);
    Page = Add;
    await show(false);
    await press("Growth");
    expect(scope.replace).toHaveBeenCalledWith({ pathname: "/log/[tracker]", params: { tracker: "growth", child: "baby" } });
    expect(all("Field")).toHaveLength(0);
    // Add has gone; the sheet is what she sees.
    await act(async () => renderer!.unmount());
    scope.params = scope.replace.mock.calls[0][0].params;
    await act(async () => { renderer = create(<LogSheet />); });
    await type("Pounds", "9");
    await save("Save growth");
    expect(scope.back).toHaveBeenCalledOnce();
    const [message, action] = scope.toast.mock.calls.at(-1)!;
    expect(message).toMatch(/^Saved: /);
    await act(async () => action.onPress());
    expect(pendingRecords(b.state)).toHaveLength(0);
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

  it("has Help at the top, and Open Help opens over the form, so what she typed is still there", async () => {
    setup([newborn]);
    await sheet("temperature", newborn);
    expect(all("TopBar")[0].findAll((n) => String(n.type) === "HelpButton")).toHaveLength(1);
    await type("Temperature", "99.1");
    await act(async () => all("Button").find((n) => n.props.title === "Open Help")!.props.onPress());
    expect(scope.push).toHaveBeenCalledExactlyOnceWith("/help-sheet");
    expect(scope.back).not.toHaveBeenCalled();
    expect(all("Field").find((n) => n.props.label === "Temperature")!.props.value).toBe("99.1");
  });

  it("leaves Help up when a save finishes under it, and closes once it's closed", async () => {
    const b = setup([newborn]);
    await sheet("temperature", newborn);
    await type("Temperature", "99.1");
    covered.by = "help-sheet";
    await save("Save temperature");
    expect(b.state.outbox).toHaveLength(1);
    expect(scope.back).not.toHaveBeenCalled();
    covered.by = "";
    await act(async () => { [...covered.back].forEach((heard) => heard()); });
    expect(scope.back).toHaveBeenCalledOnce();
  });

  it("still says to call after Help is opened from a fever reading and closed", async () => {
    setup([newborn]);
    const blurs: (() => void)[] = [];
    await sheet("temperature", newborn);
    await type("Temperature", "100.4");
    await save("Save temperature");
    expect(texts()).toContain("Call your pediatrician now");
    await act(async () => scope.focus.forEach((focused) => { const blurred = (focused as unknown as () => (() => void) | void)(); if (blurred) blurs.push(blurred); }));
    await act(async () => blurs.forEach((blurred) => blurred()));
    expect(texts()).toContain("Call your pediatrician now");
  });

  it("ignores future growth for both Last and the default measurement units", async () => {
    const b = setup([newborn]);
    const row = { id: "before", kind: "growth" as const, title: "Growth", body: "", child_id: newborn.id,
      occurred_at: "2026-12-05T01:00:00Z", data: { weight: 4, weight_unit: "kg" as const }, revision: 1, created_at: "", updated_at: "" };
    b.state.records = [{ ...row, id: "ahead", occurred_at: "2026-12-22T03:00:00Z", data: { weight: 10, weight_unit: "lb" } }, row];
    await sheet("growth", newborn);
    expect(texts()).not.toContain("Last: Dec 22");
    expect(texts()).toContain("Last:");
    expect(texts()).toContain("Weight in kg");
  });

  it.each([["2021-12-04", "Length", false], ["2021-12-05", "Height", true]])(
    "uses a backdated growth measurement's age on %s", async (day, label, standing) => {
      const juniper = { id: "juniper", name: "Juniper", revision: 1, birth_date: "2019-12-05" };
      setup([newborn, juniper]);
      scope.params = { tracker: "growth", child: juniper.id, day };
      await act(async () => { renderer = create(<LogSheet />); });
      expect(field(`${label} (in)`)).toBeDefined();
      expect(!!field("Head circumference (in)")).toBe(!standing);
    });

  it("ignores a reading dated before birth for both Last and the default measurement units", async () => {
    const b = setup([newborn]);
    // Born Nov 1. A pre-birth entry stays for correction on the growth screen, but never leads a new measurement.
    b.state.records = [{ id: "early", kind: "growth" as const, title: "Growth", body: "", child_id: newborn.id,
      occurred_at: "2026-10-20T01:00:00Z", data: { weight: 3, weight_unit: "kg" as const }, revision: 1, created_at: "", updated_at: "" }];
    await sheet("growth", newborn);
    expect(texts()).not.toContain("Last:");
    expect(texts()).not.toContain("Weight in kg");
  });

  it("offers the growth chart under the growth form from its first draw, for this baby, and only there", async () => {
    setup([newborn]);
    await sheet("growth", newborn);
    const link = () => all("QuietRow").find((n) => n.props.title === "Growth chart");
    expect(link()).toBeDefined();
    await act(async () => link()!.props.onPress());
    // The sheet closes first, then the chart opens on the page.
    expect(scope.back).toHaveBeenCalledOnce();
    expect(scope.push).toHaveBeenCalledWith({ pathname: "/growth", params: { child: "baby" } });
    expect(scope.back.mock.invocationCallOrder[0]).toBeLessThan(scope.push.mock.invocationCallOrder[0]);
    await act(async () => renderer!.unmount());
    // With something typed it asks first, and Keep it stays put.
    scope.back.mockReset(); scope.push.mockReset();
    await sheet("growth", newborn);
    await type("Pounds", "7");
    await act(async () => link()!.props.onPress());
    expect(scope.alerts.at(-1)?.title).toBe("Discard this?");
    expect(scope.push).not.toHaveBeenCalled();
    await act(async () => scope.alerts.at(-1)!.buttons.find((button) => button.text === "Discard")!.onPress!());
    expect(scope.push).toHaveBeenCalledWith({ pathname: "/growth", params: { child: "baby" } });
    // A tap while it's on its way out asks nothing more (#1029).
    const asked = scope.alerts.length;
    await act(async () => link()!.props.onPress());
    expect(scope.alerts).toHaveLength(asked);
    await act(async () => renderer!.unmount());
    await sheet("temperature", newborn);
    expect(link()).toBeUndefined();
  });

  it("decides a fever by the birth date when the save finishes, not when she tapped Save", async () => {
    // August 1 makes Mia 18 weeks old on December 6; corrected to November 1 while the save is pending, she's 5 weeks.
    const b = setup([{ ...newborn, birth_date: "2026-08-01" }]);
    let release!: () => void; const wait = new Promise<void>((resolve) => { release = resolve; });
    b.queue = vi.fn(async (m: Mutation) => { await wait; b.state = { ...b.state, outbox: [...b.state.outbox, m] }; });
    await sheet("temperature", newborn);
    await type("Temperature", "100.4");
    await act(async () => { all("Button").find((n) => n.props.accessibilityLabel === "Save temperature")!.props.onPress(); await Promise.resolve(); });
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [newborn] } };
    await act(async () => renderer!.update(<LogSheet />));
    await act(async () => { release(); await wait; });
    expect(scope.back).not.toHaveBeenCalled();
    expect(texts()).toContain("Call your pediatrician now");
  });

  /** The field's input, as the panel holds it, standing in for the native one. */
  const input = (label: string) => { const focus = vi.fn(); field(label).props.inputRef.current = { focus }; return focus; };
  const arrive = async () => { await act(async () => scope.arrive.forEach((arrived) => arrived())); };

  it("doesn't focus a field, and raise the keyboard, until the sheet has finished presenting", async () => {
    setup([expecting]);
    await sheet("my_weight", expecting);
    const weight = field("Weight (lb)"), focus = input("Weight (lb)");
    expect(weight.props.autoFocus).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    await arrive();
    expect(focus).toHaveBeenCalledOnce();
    // Focused where it is, not remounted, so nothing she's typed or tapped is lost.
    expect(field("Weight (lb)")).toBe(weight);
  });

  it("slides up to full height in one motion, so focus after it arrives has nothing left to raise (Leon, Dec 9)", async () => {
    const { readFileSync } = await import("node:fs"), layout = readFileSync(new URL("../app/_layout.tsx", import.meta.url), "utf8");
    const options = layout.match(/name="log\/\[tracker\]" options=\{\{([^}]*)\}\}/)?.[1] ?? "";
    expect(options).toContain('presentation: "formSheet"');
    // One detent: no half-height stop that the keyboard then jumps up from. The grabber stays, for a swipe down.
    expect(options).toContain("sheetAllowedDetents: [1]");
    expect(options).toContain("sheetGrabberVisible: true");
  });

  it("focuses anyway if the sheet never says it arrived", async () => {
    setup([expecting]);
    await sheet("vitamins", expecting);
    const focus = input("What you took");
    await act(async () => { vi.advanceTimersByTime(1200); });
    expect(focus).toHaveBeenCalledOnce();
  });

  it("leaves her in a field she tapped before the sheet arrived, with what she typed", async () => {
    setup([expecting]);
    await sheet("blood_pressure", expecting);
    const top = input("Top number");
    await type("Bottom number", "76");
    scope.focused = {};
    await arrive();
    expect(top).not.toHaveBeenCalled();
    expect(field("Bottom number").props.value).toBe("76");
  });

  describe("a second tap while it closes", () => {
    it("saves once from Save tapped twice, and Undo takes that one back", async () => {
      const b = setup([expecting]);
      await sheet("vitamins", expecting);
      await type("What you took", "Prenatal");
      await save("Save my vitamins & medicine");
      await save("Save my vitamins & medicine");
      expect(b.state.outbox.filter((m: Mutation) => m.type === "save")).toHaveLength(1);
      expect(scope.toast).toHaveBeenCalledOnce();
      expect(scope.back).toHaveBeenCalledOnce();
      await act(async () => scope.toast.mock.calls[0][1].onPress());
      expect(pendingRecords(b.state)).toHaveLength(0);
    });
    it("saves once from the bar above the keyboard and the form's Save", async () => {
      const b = setup([expecting]);
      await sheet("my_weight", expecting);
      await type("Weight (lb)", "152");
      await act(async () => all("KeyboardSave")[0].props.value.onPress());
      await save("Save my weight");
      expect(b.state.outbox.filter((m: Mutation) => m.type === "save")).toHaveLength(1);
      expect(scope.back).toHaveBeenCalledOnce();
    });
    it("saves one feeling from two taps", async () => {
      const b = setup([expecting]);
      await sheet("feeling", expecting);
      await press("Good");
      await press("Good");
      expect(b.state.outbox.filter((m: Mutation) => m.type === "save")).toHaveLength(1);
      expect(scope.back).toHaveBeenCalledOnce();
    });
    it("goes back once from Close tapped twice", async () => {
      setup([expecting]);
      await sheet("feeling", expecting);
      await act(async () => { all("TopBar")[0].props.onClose(); all("TopBar")[0].props.onClose(); });
      expect(scope.back).toHaveBeenCalledOnce();
    });
  });

  it("lets the keyboard finish going before the sheet goes, so the page underneath never makes room for it", async () => {
    setup([expecting]);
    await sheet("my_weight", expecting);
    await type("Weight (lb)", "152");
    scope.keyboard = true;
    await save("Save my weight");
    expect(scope.dismiss).toHaveBeenCalledOnce();
    expect(scope.back).not.toHaveBeenCalled();
    await act(async () => { scope.keyboard = false; scope.hidden.forEach((hidden) => hidden()); });
    expect(scope.back).toHaveBeenCalledOnce();
  });

  describe("swiping it away", () => {
    const swipe = async () => { await act(async () => scope.onPrevent!({ data: { action: { type: "POP" } } })); };
    it("goes without asking when nothing's typed", async () => {
      setup([expecting]);
      await sheet("vitamins", expecting);
      expect(scope.prevent).toBe(false);
    });
    it("asks before throwing away what she typed, and keeps it if she says so", async () => {
      setup([expecting]);
      await sheet("vitamins", expecting);
      await type("What you took", "Iron");
      expect(scope.prevent).toBe(true);
      await swipe();
      expect(scope.alerts.map((alert) => alert.title)).toEqual(["Discard this?"]);
      expect(scope.alerts[0].buttons.map((button) => button.text)).toEqual(["Keep it", "Discard"]);
      expect(scope.dispatch).not.toHaveBeenCalled();
      await act(async () => scope.alerts[0].buttons[1].onPress!());
      expect(scope.dispatch).toHaveBeenCalledWith({ type: "POP" });
    });
    it("asks from Close too, so a tap there loses nothing she typed", async () => {
      setup([newborn]);
      await sheet("medicine", newborn);
      await type("Name", "Tylenol");
      await act(async () => all("TopBar")[0].props.onClose());
      expect(scope.alerts.map((alert) => alert.title)).toEqual(["Discard this?"]);
      expect(scope.back).not.toHaveBeenCalled();
      await act(async () => scope.alerts[0].buttons[1].onPress!());
      expect(scope.back).toHaveBeenCalledOnce();
    });
    it("doesn't take a second tap on Save, while the sheet goes, for a second dose", async () => {
      const b = setup([newborn]);
      await sheet("medicine", newborn);
      await type("Name", "Tylenol");
      scope.keyboard = true;
      await save("Save medicine");
      await save("Save medicine");
      expect(scope.alerts).toEqual([]);
      expect(b.state.outbox).toHaveLength(1);
    });
    it("asks about a note too", async () => {
      setup([newborn]);
      await sheet("note", newborn);
      await type("What to remember", "Fussy after the bath");
      expect(scope.prevent).toBe(true);
    });
    it("doesn't ask once she's saved it", async () => {
      setup([expecting]);
      await sheet("vitamins", expecting);
      await type("What you took", "Iron");
      await save("Save my vitamins & medicine");
      await swipe();
      expect(scope.alerts).toHaveLength(0);
      expect(scope.dispatch).toHaveBeenCalledWith({ type: "POP" });
    });
  });

  describe("only ever leaving once, and only for itself", () => {
    /** A swipe or a back from elsewhere: kept when the sheet is holding on, or else the sheet goes. */
    const removal = async () => { await act(async () => {
      if (scope.prevent) return scope.onPrevent!({ data: { action: { type: "POP" } } });
      scope.removals.forEach((listener) => listener({ defaultPrevented: false }));
    }); };
    const closeTapped = async () => { await act(async () => all("TopBar")[0].props.onClose()); };

    it("doesn't navigate for a save that finishes after she swiped it away, and still offers Undo", async () => {
      const b = setup([expecting]);
      let release = () => {};
      b.queue = vi.fn((m: Mutation) => new Promise<void>((done) => { release = () => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; done(); }; }));
      await sheet("feeling", expecting);
      await press("Good");
      await removal();
      await act(async () => release());
      expect(scope.back).not.toHaveBeenCalled();
      expect(scope.replace).not.toHaveBeenCalled();
      const [message, action] = scope.toast.mock.calls[0];
      expect(message).toBe("Saved: Good");
      await act(async () => action.onPress());
      expect(pendingRecords(b.state)).toHaveLength(0);
    });

    it("keeps one removal while the keyboard goes: another back waits, and nothing navigates twice", async () => {
      setup([expecting]);
      await sheet("feeling", expecting);
      scope.keyboard = true;
      await closeTapped();
      expect(scope.prevent).toBe(true);
      await removal();
      expect(scope.dispatch).not.toHaveBeenCalled();
      expect(scope.back).not.toHaveBeenCalled();
      await act(async () => { scope.keyboard = false; scope.hidden.forEach((hidden) => hidden()); });
      expect(scope.back).toHaveBeenCalledOnce();
      expect(scope.dispatch).not.toHaveBeenCalled();
    });

    it("doesn't navigate later for a close it began if she's already left another way", async () => {
      setup([expecting]);
      await sheet("feeling", expecting);
      scope.keyboard = true;
      await closeTapped();
      // The system took it anyway, as a parent navigator can.
      await act(async () => scope.removals.forEach((listener) => listener({ defaultPrevented: false })));
      await act(async () => { scope.keyboard = false; scope.hidden.forEach((hidden) => hidden()); });
      expect(scope.back).not.toHaveBeenCalled();
    });

    it("starts over when the same sheet is opened for another form: a close begun for the last one is dropped", async () => {
      const b = setup([expecting]);
      await sheet("vitamins", expecting);
      scope.keyboard = true;
      await closeTapped();
      scope.params = { tracker: "my_weight", child: expecting.id };
      await act(async () => renderer!.update(<LogSheet />));
      await act(async () => { scope.keyboard = false; scope.hidden.forEach((hidden) => hidden()); });
      expect(scope.back).not.toHaveBeenCalled();
      expect(scope.prevent).toBe(false);
      await type("Weight (lb)", "152");
      await save("Save my weight");
      expect(b.state.outbox.filter((m: Mutation) => m.type === "save")).toHaveLength(1);
      expect(scope.back).toHaveBeenCalledOnce();
    });

    it("asks with the browser's confirm on the web, where an alert can't answer", async () => {
      setup([expecting]);
      scope.platform.OS = "web";
      const confirm = vi.fn(() => false);
      vi.stubGlobal("confirm", confirm);
      await sheet("vitamins", expecting);
      await type("What you took", "Iron");
      await removal();
      expect(confirm).toHaveBeenCalledWith("Discard this? What you typed here isn’t saved.");
      expect(scope.alerts).toHaveLength(0);
      expect(scope.dispatch).not.toHaveBeenCalled();
      confirm.mockReturnValue(true);
      await removal();
      expect(scope.dispatch).toHaveBeenCalledWith({ type: "POP" });
    });
  });

  describe("what it was opened with", () => {
    const shown = () => all("Notice").map((n) => [n.props.children].flat().join(""));
    it("says so for a baby who isn't on this account, rather than logging for another", async () => {
      setup([expecting]);
      scope.params = { tracker: "vitamins", child: "gone" };
      await act(async () => { renderer = create(<LogSheet />); });
      expect(shown()[0]).toContain("isn’t on this account now");
      expect(all("Field")).toHaveLength(0);
      await act(async () => all("Button").find((n) => n.props.title === "Close")!.props.onPress());
      expect(scope.back).toHaveBeenCalledOnce();
    });
    it("says so for something that isn't a form", async () => {
      setup([expecting]);
      await sheet("kicks", expecting);
      expect(shown()[0]).toContain("can’t be logged here");
      expect(scope.back).not.toHaveBeenCalled();
    });
    it("won't open a newborn's form for a baby who's due", async () => {
      setup([expecting]);
      await sheet("temperature", expecting);
      expect(shown()[0]).toBe("Temperature isn’t offered for Lani right now. Nothing has changed.");
    });
    it.each([["a day no calendar has", "2026-02-31"], ["tomorrow", "2026-12-07"], ["something that isn't a date", "2026-13-01"]])("won't log on %s, and saves nothing (#1009)", async (_, day) => {
      const b = setup([expecting]);
      scope.params = { tracker: "vitamins", child: "due", day };
      await act(async () => { renderer = create(<LogSheet />); });
      expect(shown()[0]).toBe("That day can’t be logged: it isn’t a real date, or it hasn’t happened yet. Nothing has changed.");
      expect(all("Field")).toHaveLength(0);
      expect(all("Button").map((n) => n.props.title)).toEqual(["Close"]);
      expect(b.state.outbox).toEqual([]);
    });
    it.each([["today", "2026-12-06"], ["an earlier day", "2026-11-30"]])("opens the form for %s", async (_, day) => {
      setup([expecting]);
      scope.params = { tracker: "vitamins", child: "due", day };
      await act(async () => { renderer = create(<LogSheet />); });
      expect(shown()).toEqual([]);
      expect(field("What you took")).toBeDefined();
    });
    it("takes the first of a repeated parameter", async () => {
      setup([expecting]);
      scope.params = { tracker: ["vitamins", "kicks"], child: ["due", "gone"] };
      await act(async () => { renderer = create(<LogSheet />); });
      expect(field("What you took")).toBeDefined();
    });
  });

  it("ends clear of the home indicator", async () => {
    setup([expecting]);
    await sheet("vitamins", expecting);
    expect(all("ScrollView")[0].props.contentContainerStyle.paddingBottom).toBe(26 + 34);
  });
});

describe("a caregiver on the pregnancy (F5)", () => {
  const hers = ["How I’m feeling", "My weight", "Blood pressure", "My vitamins & medicine"];
  const caregiver = () => {
    const b = setup([{ ...expecting, space_id: "fam" }]);
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, personal_space_id: "me",
      spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "caregiver", generation: 1 }] } as DeviceState["bootstrap"] };
    return b;
  };
  it("Today has the pregnancy's kicks and contractions, and none of the pregnant parent's own trackers", async () => {
    caregiver();
    await show(false);
    expect(tile("Kick counter")).toBeDefined();
    for (const label of hers) expect(tile(label), label).toBeUndefined();
  });
  it("Tracker's Day has none of hers either", async () => {
    Page = Tracker;
    caregiver();
    await show(false);
    await act(async () => all("Segmented")[0].props.onChange("day"));
    for (const label of hers) expect(tile(label), label).toBeUndefined();
  });
  it("another day on Tracker, which lists every form not switched off, has none of hers either (review)", async () => {
    Page = Tracker;
    caregiver();
    await show(false);
    await act(async () => all("Segmented")[0].props.onChange("day"));
    await act(async () => all("WeekStrip")[0].props.onPick("2026-12-04"));
    for (const label of hers) expect(tile(label), label).toBeUndefined();
  });
  it("a link straight to one opens nothing to log, and says nothing changed", async () => {
    const b = caregiver();
    scope.params = { tracker: "my_weight", child: "due" };
    await show(true);
    expect(all("TrackerPanel")).toHaveLength(0);
    expect(texts()).toContain("My weight isn’t offered for Lani right now. Nothing has changed.");
    expect(b.state.outbox).toEqual([]);
  });
});
