import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));
import { emptyState, type Child, type DeviceState, type Mutation } from "./models";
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
// One navigation object for the sheet's route, as the real one is.
scope.navigation = { dispatch: scope.dispatch, goBack: scope.back, canGoBack: () => true, addListener: (event: string, listener: any) => {
  const list = event === "transitionEnd" ? scope.arrive : event === "beforeRemove" ? scope.removals : [];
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
vi.mock("@/lib/use-care-summary", () => ({ useCareSummary: () => undefined }));
vi.mock("@/lib/use-timing-tips", () => ({ useTimingTips: () => ({ rows: [], total: 0 }) }));
vi.mock("@/lib/api", () => ({ sendsCareDetails: true }));
const ui = await vi.hoisted(async () => {
  const React = await import("react");
  return {
    undoSettle: 0, KeyboardSave: { Provider: "KeyboardSave" }, KeyboardDone: "KeyboardDone", PressTarget: "Pressable", Icon: "Icon", Button: "Button", Card: "Card", Copy: "Copy", Empty: "Empty",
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
  scope.params = {}; scope.focus.clear(); scope.keyboard = false; scope.hidden = []; scope.focused = null; scope.alerts = []; scope.prevent = false; scope.onPrevent = null; scope.platform.OS = "ios"; scope.removals.length = 0; scope.arrive.length = 0;
  for (const spy of [scope.toast, scope.push, scope.back, scope.replace, scope.scrollTo, scope.dismiss, scope.dispatch]) spy.mockReset();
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

  /** The field's input, as the panel holds it, standing in for the native one. */
  const input = (label: string) => { const focus = vi.fn(); field(label).props.inputRef.current = { focus }; return focus; };
  const arrive = async () => { await act(async () => scope.arrive.forEach((arrived) => arrived())); };

  it("doesn't focus a field, and raise the keyboard, until the sheet has finished presenting", async () => {
    setup([expecting]);
    await sheet("my_weight", expecting);
    const weight = field("Weight"), focus = input("Weight");
    expect(weight.props.autoFocus).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    await arrive();
    expect(focus).toHaveBeenCalledOnce();
    // Focused where it is, not remounted, so nothing she's typed or tapped is lost.
    expect(field("Weight")).toBe(weight);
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
      await type("Weight", "152");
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
    await type("Weight", "152");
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
      await type("Weight", "152");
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
