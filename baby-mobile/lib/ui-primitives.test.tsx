import React from "react";
import { wordsLimit } from "./text-limit";
import { OverPage } from "../components/over-page";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  platform: "ios", back: vi.fn(), replace: vi.fn(), canGoBack: false,
  options: [] as any[],
  fontScale: 1, width: 375, reduced: false, keyboard: false, scheme: "light", listener: null as null | ((value: boolean) => void),
  timings: [] as { toValue: number; duration: number; useNativeDriver: boolean }[],
  /** How many times an animated value was told to stop. */
  stops: 0,
  /** What each animation runs when it ends, in order, for a test to finish it. */
  ends: [] as (((result: { finished: boolean }) => void) | undefined)[],
  baby: { online: true, unreachable: false, syncing: false, error: "", state: { outbox: [] as any[], feedNotices: undefined as string[] | undefined } }, push: vi.fn(),
  scrollToTop: [] as { current: { scrollToTop: () => void } }[],
  appState: [] as ((state: string) => void)[],
}));
/** iOS header actions arrive as one custom item; render it like headerRight. */
const headerElement = (options: any) => options?.headerRight?.() ?? options?.unstable_headerRightItems?.()[0]?.element ?? null;
vi.mock("react-native", () => ({
  View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", TextInput: "TextInput",
  ActivityIndicator: "ActivityIndicator", InputAccessoryView: "InputAccessoryView", KeyboardAvoidingView: "KeyboardAvoidingView",
  // The responder's own handlers stand in for its touch props, so a test can drive a swipe.
  PanResponder: { create: (config: any) => ({ panHandlers: { panConfig: config } }) },
  Platform: { get OS() { return mock.platform; } }, Keyboard: { dismiss: vi.fn(), isVisible: () => mock.keyboard },
  useColorScheme: () => mock.scheme, useWindowDimensions: () => ({ fontScale: mock.fontScale, width: mock.width }),
  AccessibilityInfo: { isReduceMotionEnabled: async () => mock.reduced, isScreenReaderEnabled: async () => false,
    addEventListener: (_: string, callback: (value: boolean) => void) => { mock.listener = callback; return { remove() {} }; } },
  AppState: { currentState: "active", addEventListener: (_: string, callback: (state: string) => void) => { mock.appState.push(callback); return { remove() { mock.appState = mock.appState.filter((one) => one !== callback); } }; } },
  Easing: { bezier: vi.fn(), cubic: vi.fn(), out: (value: unknown) => value, in: (value: unknown) => value },
  Animated: {
    View: "AnimatedView",
    Value: class { value: number; constructor(v: number) { this.value = v; } setValue(v: number) { this.value = v; } stopAnimation() { mock.stops++; } interpolate() { return 0; } },
    createAnimatedComponent: () => "AnimatedPressable",
    timing: (_: unknown, config: any) => { mock.timings.push(config); return { start(end?: (result: { finished: boolean }) => void) { mock.ends.push(end); } }; },
    parallel: () => ({ start() {} }),
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView", useSafeAreaInsets: () => ({ top: 62, bottom: 34, left: 0, right: 0 }) }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Icon", MaterialCommunityIcons: "CareIcon" }));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("expo-router", () => ({ router: { push: mock.push, navigate: mock.push, back: mock.back, replace: mock.replace, canGoBack: () => mock.canGoBack }, useSegments: () => ["(tabs)", "index"], useScrollToTop: (ref: any) => { mock.scrollToTop.push(ref); }, Stack: Object.assign(({ screenOptions }: any) => React.createElement("Stack", null, headerElement(screenOptions)), { Screen: ({ options }: any) => { mock.options.push(options); return headerElement(options); } }), Tabs: Object.assign(({ children }: any) => React.createElement("Tabs", null, children), { Screen: () => null }) }));
vi.mock("../components/brand-mark", () => ({ BrandMark: "BrandMark" }));
vi.mock("@/lib/input-purpose", () => ({ inputTraits: () => ({}) }));
vi.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true, NavigationContext: React.createContext(undefined) }));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/care-glance", () => import("./care-glance"));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/components/ui", () => import("../components/ui"));

import { View } from "react-native";
import { HeaderAction } from "../components/ui";
import { CareGlance, useMinuteClock } from "../components/care-glance";
import { useCoversToasts } from "./bottom-overlay";
import { optimisticRecord } from "./models";
import { HeaderSearch } from "../components/header-search";
import { MedicalSource } from "../components/medical-source";
import * as uiForIcon from "../components/ui";
import { AccountButton, AskButton, CareActions, HeaderIconButton, HeaderPill, HelpButton, SearchButton, TabActions, TabStack, askWordFits, headerActions, initials } from "../components/tab-stack";
import { Choice, Copy, OnSurface, PressTarget, Row, Chips, chipScroll, ToastProvider, Button, palettes, useClosingToast, useToast, Screen, useColors, NativeHeaderContext, TabScreenContext, FilterChips, Card, Field, KeyboardSave, Section, sectionHeadingLimit, space, swipesAway } from "../components/ui";
import { SyncStatus } from "../components/sync-status";
import { heldReleased } from "./held-release";
import { BannerShown } from "./offline-account";
let renderer: ReactTestRenderer | undefined;
async function mount(element: React.ReactElement) {
  await act(async () => { renderer = create(element); });
}
beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.push.mockClear(); mock.back.mockClear(); mock.replace.mockClear(); mock.canGoBack = false; mock.options = []; mock.scrollToTop = [];
  mock.fontScale = 1; mock.width = 375; mock.reduced = false; mock.keyboard = false; mock.scheme = "light"; mock.timings = [];
  mock.baby = { online: true, unreachable: false, syncing: false, error: "", state: { outbox: [], feedNotices: undefined } };
});
afterEach(async () => { if (renderer) await act(async () => renderer!.unmount()); renderer = undefined; vi.unstubAllGlobals(); });
it("uses short native press feedback and honours a live Reduce Motion change", async () => {
  await mount(<PressTarget accessibilityLabel="Feed" />);
  const control = renderer!.root.findByType("AnimatedPressable" as React.ElementType);
  await act(async () => control.props.onPressIn({}));
  expect(mock.timings).toContainEqual(expect.objectContaining({ toValue: 0.98, duration: 120, useNativeDriver: true }));
  mock.timings = [];
  await act(async () => control.props.onPressOut({}));
  expect(mock.timings.every(t => t.duration === 180)).toBe(true);
  await act(async () => mock.listener!(true));
  mock.timings = [];
  await act(async () => control.props.onPressIn({}));
  expect(mock.timings.map(t => t.toValue)).toEqual([1, 0.88]);
});
it("remeasures visible text after a live scale change without clipping line heights, and stops a page's title before its words break", async () => {
  await mount(<Copy kind="title">A longer entry heading</Copy>);
  const original = renderer!.root.findByType("Text" as React.ElementType);
  expect(original.props.style).toMatchObject({ lineHeight: 37.99, fontFamily: "Newsreader_500Medium" });
  mock.fontScale = 3.1;
  await act(async () => renderer!.update(<Copy kind="title">A longer entry heading</Copy>));
  const large = renderer!.root.findByType("Text" as React.ElementType);
  expect(large).not.toBe(original);
  expect(large.props.style.lineHeight).toBe(37.99);
  expect(large.props.maxFontSizeMultiplier).toBe(1.6);
});
it("keeps a long word whole in a row's title at the largest text size, rather than clipping it", async () => {
  mock.fontScale = 3.1;
  await mount(<Row title="Contraction timer" detail="Start, stop, and the last hour" icon="pulse-outline" onPress={() => {}} />);
  const texts = renderer!.root.findAll((n) => String(n.type) === "Text");
  expect(texts.find((n) => [n.props.children].flat().includes("Contraction timer"))!.props.maxFontSizeMultiplier).toBe(wordsLimit(17, 375));
  // What's under it is smaller, so it can grow more.
  expect(texts.find((n) => [n.props.children].flat().includes("Start, stop, and the last hour"))!.props.maxFontSizeMultiplier).toBe(wordsLimit(14, 375));
  await act(async () => renderer!.unmount());
  mock.fontScale = 1.4;
  await mount(<Row title="Contraction timer" icon="pulse-outline" onPress={() => {}} />);
  expect(renderer!.root.findAll((n) => String(n.type) === "Text").find((n) => [n.props.children].flat().includes("Contraction timer"))!.props.maxFontSizeMultiplier).toBe(wordsLimit(17, 375));
  mock.fontScale = 1;
});
it("gives a row's words the full width at the largest text, so 'calendar' isn't cut mid-word", async () => {
  mock.fontScale = 3.1;
  await mount(<Row title="Add to the calendar" detail="An appointment" icon="book-outline" onPress={() => {}} />);
  const pressable = renderer!.root.findByType("AnimatedPressable" as React.ElementType);
  const views = pressable.findAllByType("View" as React.ElementType);
  const words = views.find(v => v.props.style?.gap === 2)!, kids = pressable.findAll(n => n.parent === words.parent && String(n.type) === "View");
  expect(words.props.style).toMatchObject({ flexBasis: "100%", paddingTop: 0 });
  // Icon and chevron share the line above, so the words take the whole row.
  expect(kids.at(-1)).toBe(words);
  mock.fontScale = 1.9;
  await act(async () => renderer!.update(<Row title="Add to the calendar" icon="book-outline" onPress={() => {}} />));
  expect(renderer!.root.findByType("AnimatedPressable" as React.ElementType).findAllByType("View" as React.ElementType).find(v => v.props.style?.gap === 2)!.props.style.flex).toBe(1);
});
it.each([1, 3.1])("renders read-only rows as text and keeps their accessories at text size %s", async (scale) => {
  mock.fontScale = scale;
  await mount(<>
    <Row title="Due date" detail="Jan 20" />
    <Row title="Feeding" trailing={<TestTile id="trailing" />} />
    <Row title="Park day" thumb={<TestTile id="photo" />} />
    <Row title="Beach day" thumb={null} />
  </>);
  const root = renderer!.root;
  const row = (label: string) => root.findByProps({ accessibilityRole: "text", accessibilityLabel: label });
  const spacer = (label: string) => row(label).findAll(n => n.props.style?.width === 44);
  expect(row("Due date. Jan 20").props.accessible).toBe(true);
  expect(root.findAllByType("AnimatedPressable" as React.ElementType)).toHaveLength(0);
  expect(root.findAll(n => String(n.type) === "Icon" && n.props.name === "chevron-forward")).toHaveLength(0);
  expect(row("Feeding").findAll(n => n.props.testID === "trailing")).toHaveLength(1);
  expect(root.findAll(n => n.props?.testID === "photo")).toHaveLength(1);
  expect(spacer("Park day")).toHaveLength(1);
  expect(spacer("Beach day")).toHaveLength(1);
});
it.each([1, 1.6, 3.1])("puts a row's photo level with its leading tile at text size %s, in place of the chevron (#989, UI-07)", async (scale) => {
  mock.fontScale = scale;
  const tile = <TestTile id="lead" />, photo = <TestTile id="photo" />;
  await mount(<Row title="Park day" detail="1 photo" leading={tile} thumb={photo} onPress={() => {}} />);
  const holder = (id: string) => renderer!.root.findAll((n) => n.props.testID === id)[0].parent!.parent!;
  expect(typeof holder("lead").props.style.marginTop).toBe("number");
  const entryButton = renderer!.root.findByType("AnimatedPressable" as React.ElementType);
  expect(entryButton.findAll(node => node.props.testID === "photo")).toHaveLength(0);
  expect(holder("photo").props.style.marginTop).toBe(holder("lead").props.style.marginTop);
  expect(renderer!.root.findAll((n) => String(n.type) === "Icon" && n.props.name === "chevron-forward")).toHaveLength(0);
  await act(async () => renderer!.update(<Row title="Park day" detail="1 photo" leading={tile} thumb={null} onPress={() => {}} />));
  const chevron = renderer!.root.findAll((n) => String(n.type) === "Icon" && n.props.name === "chevron-forward");
  expect(chevron).toHaveLength(1);
  // The same width as the photo, so the words wrap the same with or without one.
  if (scale < 2) expect(renderer!.root.findAll((n) => n.props.style?.width === 44 && n.findAll((m) => m === chevron[0]).length > 0).length).toBeGreaterThan(0);
  mock.fontScale = 1;
});
it("stops a heading growing past where a long word would split, in a Section or on its own", async () => {
  mock.fontScale = 3.1;
  await mount(<Section title="Social/Emotional Milestones"><Copy kind="heading">An entry's own title</Copy></Section>);
  const [section, own] = renderer!.root.findAllByType("Text" as React.ElementType);
  expect(section.props.maxFontSizeMultiplier).toBe(sectionHeadingLimit);
  expect(section.props.style.fontSize * sectionHeadingLimit).toBeLessThanOrEqual(53);
  expect(own.props.maxFontSizeMultiplier).toBe(sectionHeadingLimit);
});
it("puts a panel's Save on the bar above the keyboard, for every field in it, and only there", async () => {
  const save = vi.fn(), { Keyboard } = await import("react-native");
  await mount(<KeyboardSave.Provider value={{ label: "Save growth", onPress: save }}>
    <Field label="Weight" value="" onChange={() => {}} />
    <Field numeric label="Length" value="" onChange={() => {}} />
  </KeyboardSave.Provider>);
  const inputs = renderer!.root.findAllByType("TextInput" as React.ElementType);
  expect(inputs.every(i => !!i.props.inputAccessoryViewID)).toBe(true);
  const bars = renderer!.root.findAllByType("InputAccessoryView" as React.ElementType);
  expect(bars.map(bar => bar.props.nativeID)).toEqual(inputs.map(i => i.props.inputAccessoryViewID));
  const button = bars[0].findAll(n => String(n.type) === "AnimatedPressable" && n.props.accessibilityLabel === "Save growth")[0];
  expect(Object.assign({}, ...[button.props.style].flat()).minHeight).toBeGreaterThanOrEqual(44);
  await act(async () => button.props.onPress());
  // What it says if something's wrong sits in the panel, so the keyboard has to be out of its way.
  expect(Keyboard.dismiss).toHaveBeenCalled();
  expect(save).toHaveBeenCalledOnce();
  await act(async () => renderer!.unmount());
  await mount(<Field label="Weight" value="" onChange={() => {}} />);
  expect(renderer!.root.findByType("TextInput" as React.ElementType).props.inputAccessoryViewID).toBeUndefined();
  expect(renderer!.root.findAllByType("InputAccessoryView" as React.ElementType)).toHaveLength(0);
});
it("makes a field clear to use: its word focuses it, focus shows, and the caret stays in the brand colour", async () => {
  const focus = vi.fn();
  await act(async () => { renderer = create(<Field label="Name" value="" capitalize="words" onChange={() => {}} />, { createNodeMock: () => ({ focus }) }); });
  const input = () => renderer!.root.findByType("TextInput" as React.ElementType).props;
  expect(input()).toMatchObject({ autoCapitalize: "words", returnKeyType: "done", placeholderTextColor: expect.any(String) });
  expect(input().selectionColor).toBeDefined();
  const before = input().style;
  await act(async () => input().onFocus());
  expect(input().style.borderColor).not.toBe(before.borderColor);
  // Only its colour changes, so focusing moves nothing.
  expect(input().style.padding).toBe(before.padding);
  expect(input().style.borderWidth).toBe(before.borderWidth);
  expect(input().selectionColor).toBe(uiForIcon.palettes.light.accentText);
  await act(async () => input().onBlur());
  expect(input().selectionColor).toBe(uiForIcon.palettes.light.muted);
  const word = renderer!.root.findAll(n => String(n.type) === "Pressable" && n.props.accessible === false)[0];
  await act(async () => word.props.onPress());
  expect(focus).toHaveBeenCalled();
  // VoiceOver reads the label once, on the box.
  expect(word.props.accessibilityElementsHidden).toBe(true);
});
it("doesn't cut long multiline text in silence, and keeps limits a caller asked for", async () => {
  await mount(<Field label="Note" multiline value={"😀".repeat(60000)} onChange={() => {}} />);
  expect(renderer!.root.findByType("TextInput" as React.ElementType).props.maxLength).toBeUndefined();
  expect(renderer!.root.findAll(n => String(n.type) === "Text" && String(n.props.children).includes("too long"))).toHaveLength(0);
  await act(async () => renderer!.unmount());
  await mount(<Field label="Note" multiline value={"a".repeat(100001)} onChange={() => {}} />);
  expect(renderer!.root.findAll(n => String(n.type) === "Text" && String(n.props.children).includes("1 character too long"))).toHaveLength(1);
  await act(async () => renderer!.unmount());
  await mount(<Field label="Note" multiline maxLength={4000} value="" onChange={() => {}} />);
  expect(renderer!.root.findByType("TextInput" as React.ElementType).props.maxLength).toBe(4000);
});
it("shows a disabled field as disabled, and keeps single-line search clearable", async () => {
  await mount(<Field label="Email" value="a@b.c" disabled clearable onChange={() => {}} />);
  const input = renderer!.root.findByType("TextInput" as React.ElementType).props;
  expect(input).toMatchObject({ editable: false, clearButtonMode: "while-editing", accessibilityState: { disabled: true } });
  expect(renderer!.root.findAll(n => String(n.type) === "View" && n.props.style?.opacity === 0.6)).toHaveLength(1);
});
it("keeps full row labels and wrapping choices reachable at large text", async () => {
  mock.fontScale = 3.1;
  await mount(<><Row title="A long entry for this child's care" detail="A full description" onPress={() => {}} />
    <Chips value="a" label="Kind" options={[{ label: "Doctor questions", value: "a" }]} onChange={() => {}} /></>);
  const text = renderer!.root.findAllByType("Text" as React.ElementType);
  expect(text.every(t => t.props.maxFontSizeMultiplier > 2)).toBe(true);
  expect(text.every(t => !t.props.numberOfLines)).toBe(true);
  const choice = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).find(c => c.props.accessibilityRole === "radio")!;
  expect(choice.props.accessibilityState).toEqual({ selected: true, checked: true });
});
it("gives each line of a fixed-line detail its own line, so a wrapped first line can't hide the second", async () => {
  mock.fontScale = 3.1;
  await mount(<Row title="Diapers" detail={"10 pee · 4 poo\nLeon logged the last one"} detailLines={2} onPress={() => {}} />);
  const lines = renderer!.root.findAllByType("Text" as React.ElementType).filter((t) => ["10 pee\u00a0· 4 poo", "Leon logged the last one"].includes([t.props.children].flat().join("")));
  expect(lines).toHaveLength(2);
  expect(lines.every((t) => t.props.numberOfLines === 1)).toBe(true);
  mock.fontScale = 1;
});
it("reserves detail space before longer calendar status text arrives (UI-07)", async () => {
  const render = (detail: string) => <Row title="Next visit" detail={detail} reservedDetailLines={3} />;
  const spacer = () => renderer!.root.findByProps({ importantForAccessibility: "no-hide-descendants" });
  await mount(render("No visit booked"));
  const space = spacer().findByType("Text" as React.ElementType).props.children;
  expect(space.split("\n")).toHaveLength(3);
  const message = "Couldn't check visits just now. Pull down to try again.";
  await act(async () => renderer!.update(render(message)));
  expect(spacer().findByType("Text" as React.ElementType).props.children).toBe(space);
  const detail = renderer!.root.findAllByType("Text" as React.ElementType).find(node => node.props.children === message)!;
  expect(detail.props.numberOfLines).toBe(3);
  expect(detail.parent!.parent!.props.style.position).toBe("absolute");
});
it.each([1, 1.9])("keeps long row text and first-line alignment at font scale %s", async fontScale => {
  mock.fontScale = fontScale;
  await mount(<Row title="A long journal title about the first weeks and the support we will need"
    detail="A longer date and description that needs room to wrap" icon="book-outline" onPress={() => {}} />);
  const text = renderer!.root.findAllByType("Text" as React.ElementType);
  expect(text).toHaveLength(2);
  // Two-line clamp at default size keeps lists scannable; accessibility sizes show everything.
  expect(text.every(t => t.props.numberOfLines === (fontScale >= 1.3 ? undefined : 2))).toBe(true);
  const pressable = renderer!.root.findByType("AnimatedPressable" as React.ElementType);
  const style = Object.assign({}, ...pressable.props.style);
  expect(style).toMatchObject({ minHeight: 68, paddingHorizontal: 16, paddingVertical: 14, alignItems: "flex-start" });
  const views = pressable.findAllByType("View" as React.ElementType);
  const textContainer = views.find(v => v.props.style?.gap === 2 && v.props.style?.minWidth === 0)!;
  const iconContainer = views.find(v => v.props.style?.width === 44)!;
  expect(textContainer.props.style.paddingTop + 11.5 * fontScale).toBeCloseTo(iconContainer.props.style.marginTop + 22);
});
it("stays calm when Håfa can't be reached, and still flags a real problem", async () => {
  mock.baby.state.outbox = [{ id: "queued" }]; mock.baby.error = "Check your connection and try again."; mock.baby.unreachable = true;
  await mount(<SyncStatus />);
  expect(renderer!.root.findByType("AnimatedPressable" as React.ElementType).props.accessibilityLabel).toContain("Saved on this phone · offline");
  mock.baby.state.outbox = [];
  await act(async () => renderer!.update(<SyncStatus />));
  expect(renderer!.root.findByType("AnimatedPressable" as React.ElementType).props.accessibilityLabel).toContain("Offline · showing what’s on this phone");
  mock.baby.unreachable = false; mock.baby.error = "Sign in again to continue.";
  await act(async () => renderer!.update(<SyncStatus />));
  expect(renderer!.root.findByType("AnimatedPressable" as React.ElementType).props.accessibilityLabel).toContain("needs attention");
  mock.baby.error = "";
});
it("shows a notice as something to dismiss, not somewhere to go", async () => {
  mock.baby.state.feedNotices = ["No longer in this family."];
  await mount(<SyncStatus />);
  const icons = renderer!.root.findAll((node) => String(node.type) === "Icon").map((node) => node.props.name);
  expect(icons).toContain("close");
  expect(icons).not.toContain("chevron-forward");
  expect(renderer!.root.findByType("AnimatedPressable" as React.ElementType).props.accessibilityHint).toBe("Dismisses this");
  mock.baby.state.feedNotices = undefined;
});
it("keeps normal sync quiet but expands rejected changes for action", async () => {
  mock.baby.state.outbox = [{ id: "queued" }]; mock.baby.syncing = true;
  await mount(<SyncStatus />);
  expect(renderer!.root.findByType("Text" as React.ElementType).props.numberOfLines).toBe(1);
  expect(renderer!.root.findByType("AnimatedPressable" as React.ElementType).props.accessibilityLabel).toContain("syncing");
  mock.baby.state.outbox[0].error = "Upload failed";
  await act(async () => renderer!.update(<SyncStatus />));
  expect(renderer!.root.findByType("AnimatedPressable" as React.ElementType).props.accessibilityLabel).toContain("needs attention");
  mock.baby.state.outbox[0].localOnly = true;
  await act(async () => renderer!.update(<SyncStatus />));
  expect(renderer!.root.findByType("Text" as React.ElementType).props.numberOfLines).toBe(1);
});

it("greys chips while a save is on its way, and says so to VoiceOver (#1054)", async () => {
  await mount(<Chips label="Where" disabled value="a" options={[{ label: "For you", value: "a" }, { label: "For baby", value: "b" }]} onChange={() => {}} />);
  const chips = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  expect(chips.map((chip) => [chip.props.disabled, chip.props.accessibilityState.disabled, Object.assign({}, ...chip.props.style).opacity])).toEqual([[true, true, expect.objectContaining({ value: 0.5 })], [true, true, expect.objectContaining({ value: 0.5 })]]);
});
it.each(["light", "dark"])("uses a clearly selected cocoa chip with readable contrast and radio state in %s", async scheme => {
  mock.scheme = scheme;
  await mount(<Chips label="Show" value="question" options={[{ label: "Doctor questions", value: "question" }]} onChange={() => {}} />);
  const chip = renderer!.root.findByType("AnimatedPressable" as React.ElementType);
  const style = Object.assign({}, ...chip.props.style);
  const text = renderer!.root.findByType("Text" as React.ElementType).props.style;
  expect(style.backgroundColor).toBe(scheme === "light" ? "#5A4740" : "#EBD7CA");
  expect(chip.props.accessibilityState).toEqual({ checked: true, selected: true });
  function luminance(hex: string) {
    const rgb = hex.slice(1).match(/../g)!.map(v => parseInt(v, 16) / 255)
      .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  }
  const a = luminance(text.color), b = luminance(style.backgroundColor);
  expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThan(4.5);
});

it.each([false, true])("keeps long choices wrapping or horizontally intrinsic (scroll=%s, M4)", async scroll => {
  mock.fontScale = 3.1;
  const labels = ["Doctor questions and observations to bring to our next appointment",
    "A long saved-source topic with multilingual text 日本語 and a full untruncated label"];
  await mount(<Chips scroll={scroll} label="Show" value="0"
    options={labels.map((label, i) => ({ label, value: String(i) }))} onChange={() => {}} />);
  const options = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  for (const option of options) {
    const style = Object.assign({}, ...option.props.style);
    expect(style.flexShrink).toBe(scroll ? 0 : 1);
    expect(style.maxWidth).toBe(scroll ? undefined : "100%");
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
  }
  const texts = renderer!.root.findAllByType("Text" as React.ElementType);
  expect(texts.map(t => t.props.children)).toEqual(labels);
  expect(texts.every(t => !t.props.numberOfLines && t.props.maxFontSizeMultiplier === wordsLimit(15, 375, 36))).toBe(true);
  const scrollers = renderer!.root.findAllByType("ScrollView" as React.ElementType);
  expect(renderer!.root.findByType("View" as React.ElementType).props.style.flexWrap).toBe(scroll ? "nowrap" : "wrap");
  expect(scrollers).toHaveLength(scroll ? 1 : 0);
  if (scroll) expect(scrollers[0].props.horizontal).toBe(true);
});
it("takes a page's own button out of the bar when it has none any more, and leaves the bar alone on a page that never had one", async () => {
  const options = () => renderer!.root.findAll((n) => n.props.options?.headerShown === true)[0].props.options,
    shown = () => options().unstable_headerRightItems?.();
  const page = (action?: React.ReactNode) => <NativeHeaderContext.Provider value><Screen title="Lists" back action={action}><Copy>Words</Copy></Screen></NativeHeaderContext.Provider>;
  await mount(page());
  expect(options()).not.toHaveProperty("unstable_headerRightItems");
  await act(async () => renderer!.update(page(<Copy>Create</Copy>)));
  expect(shown()).toMatchObject([{ type: "custom", hidesSharedBackground: true }]);
  // Options are merged into the ones before, so leaving it out would keep the old button.
  await act(async () => renderer!.update(page(undefined)));
  expect(shown()).toEqual([]);
});
it("opens a sideways chip row with the chosen chip in view, and glides only to one chosen later", async () => {
  const scrollTo = vi.fn(), layout = (x: number, width: number) => ({ nativeEvent: { layout: { x, y: 0, width, height: 44 } } });
  const row = (value: string) => <Chips scroll label="Baby" value={value} onChange={() => {}}
    options={[{ label: "Everything", value: "" }, { label: "Maria Guadalupe", value: "a" }, { label: "Bo", value: "b" }]} />;
  await act(async () => { renderer = create(row("a"), { createNodeMock: () => ({ scrollTo }) }); });
  const chips = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  // At the largest text the chosen name starts at 200pt and runs 260pt, half past a 320pt row.
  await act(async () => { chips.forEach((chip, i) => chip.props.onLayout(layout([0, 200, 468][i], [190, 260, 36][i]))); });
  expect(scrollTo).not.toHaveBeenCalled();
  await act(async () => renderer!.root.findByType("ScrollView" as React.ElementType).props.onLayout(layout(0, 320)));
  // At once on arrival, not animated, with 48pt of the row after it.
  expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ x: 188, animated: false });
  await act(async () => renderer!.root.findByType("ScrollView" as React.ElementType).props.onScroll({ nativeEvent: { contentOffset: { x: 188 } } }));
  // One already in view stays still; one off the leading edge glides back.
  await act(async () => renderer!.update(row("b")));
  expect(scrollTo).toHaveBeenCalledTimes(1);
  await act(async () => renderer!.update(row("")));
  expect(scrollTo).toHaveBeenLastCalledWith({ x: 0, animated: true });
});
describe("sideways chip rows", () => {
  const layout = (x: number, width: number) => ({ nativeEvent: { layout: { x, y: 0, width, height: 44 } } });
  const scroller = () => renderer!.root.findByType("ScrollView" as React.ElementType);
  const chips = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  const babies = [{ label: "Everything", value: "" }, { label: "Maria Guadalupe", value: "a" }, { label: "Bo", value: "b" }];
  function Row({ value, scroll = true, options = babies }: { value: string; scroll?: boolean; options?: typeof babies }) {
    return <Chips scroll={scroll} label="Baby" value={value} onChange={() => {}} options={options} />;
  }
  async function open(element: React.ReactElement, scrollTo: ReturnType<typeof vi.fn>) {
    await act(async () => { renderer = create(element, { createNodeMock: () => ({ scrollTo }) }); });
  }
  async function lay(frames: [number, number][], width = 320) {
    await act(async () => { chips().forEach((chip, i) => chip.props.onLayout(layout(...frames[i]))); });
    await act(async () => scroller().props.onLayout(layout(0, width)));
  }

  it("lines up the start of a chip too wide for the room after it, never clipping its first letters", () => {
    const view = { x: 0, width: 320 };
    // Wider than the row less 48pt: its end plus 48pt would pass its start, so it lines up its start.
    expect(chipScroll({ x: 200, width: 300 }, view, 0, 0)).toBe(200);
    // Wider than the row itself: still its start, never past it.
    expect(chipScroll({ x: 200, width: 400 }, view, 0, 0)).toBe(200);
    // A wide first chip already starts at the row's start, so the row stays still.
    expect(chipScroll({ x: 0, width: 300 }, view, 0, 0)).toBeNull();
    expect(chipScroll({ x: 0, width: 400 }, view, 0, 0)).toBeNull();
    // Already scrolled to its start: still.
    expect(chipScroll({ x: 200, width: 400 }, { x: 200, width: 320 }, 0, 0)).toBeNull();
    // Filter chips: the start sits 16pt in, as the row's own padding keeps it.
    expect(chipScroll({ x: 200, width: 400 }, view, 16, 32)).toBe(200);
    // A chip that fits keeps 48pt of the row after it, and one off the leading edge 48pt before it.
    expect(chipScroll({ x: 300, width: 100 }, view, 0, 0)).toBe(128);
    expect(chipScroll({ x: 100, width: 40 }, { x: 200, width: 320 }, 0, 0)).toBe(52);
  });
  it("leaves a chosen first chip wider than the row where it starts", async () => {
    const scrollTo = vi.fn();
    await open(<Row value="" />, scrollTo);
    await lay([[0, 400], [408, 260], [676, 36]]);
    expect(scrollTo).not.toHaveBeenCalled();
  });
  it("glides to a chosen chip past the trailing edge, at once with Reduce Motion", async () => {
    const scrollTo = vi.fn();
    await open(<Row value="" />, scrollTo);
    await lay([[0, 110], [118, 260], [386, 36]]);
    expect(scrollTo).not.toHaveBeenCalled();
    await act(async () => renderer!.update(<Row value="b" />));
    // Bo ends at 422pt: 48pt past it on a 320pt row.
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ x: 150, animated: true });
    await act(async () => scroller().props.onScroll({ nativeEvent: { contentOffset: { x: 150 } } }));
    mock.reduced = true;
    await act(async () => renderer!.update(<Row value="" />));
    expect(scrollTo).toHaveBeenLastCalledWith({ x: 0, animated: false });
  });
  it("shows a baby added and chosen at once when her chip lays out", async () => {
    const scrollTo = vi.fn();
    await open(<Row value="" />, scrollTo);
    await lay([[0, 110], [118, 260], [386, 36]]);
    const added = [...babies, { label: "Ana", value: "c" }];
    // The choice arrives before the chip has laid out, so there's nowhere to go yet.
    await act(async () => renderer!.update(<Row value="c" options={added} />));
    expect(scrollTo).not.toHaveBeenCalled();
    await act(async () => chips()[3].props.onLayout(layout(430, 44)));
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ x: 202, animated: true });
    // Shown once; a later layout of the same chip leaves the row where she put it.
    await act(async () => chips()[3].props.onLayout(layout(430, 44)));
    expect(scrollTo).toHaveBeenCalledOnce();
  });
  it("starts over when the row wraps and turns sideways again", async () => {
    const scrollTo = vi.fn();
    await open(<Row value="a" />, scrollTo);
    await lay([[0, 190], [200, 260], [468, 36]]);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ x: 188, animated: false });
    await act(async () => scroller().props.onScroll({ nativeEvent: { contentOffset: { x: 188 } } }));
    await act(async () => renderer!.update(<Row value="a" scroll={false} />));
    await act(async () => renderer!.update(<Row value="a" />));
    // The new row opens on the chosen chip at once again, from its own start rather than the old row's offset.
    await lay([[0, 190], [200, 260], [468, 36]]);
    expect(scrollTo).toHaveBeenCalledTimes(2);
    expect(scrollTo).toHaveBeenLastCalledWith({ x: 188, animated: false });
  });
});

it.each([1, 3.1])("keeps Undo above the native tab bar through a live fontScale change to %s", async fontScale => {
  mock.fontScale = 1;
  function Trigger() {
    const toast = useToast();
    return <Button title="Show toast" onPress={() => toast("Diaper logged", { label: "Undo", onPress() {} })} />;
  }
  await mount(<ToastProvider><Trigger /></ToastProvider>);
  const controls = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  await act(async () => controls().find(n => n.props.accessibilityLabel === "Show toast")!.props.onPress());
  if (fontScale !== 1) {
    mock.fontScale = fontScale;
    await act(async () => renderer!.update(<ToastProvider><Trigger /></ToastProvider>));
  }
  const toast = renderer!.root.findByType("AnimatedView" as React.ElementType);
  expect(toast.props.style.bottom).toBeGreaterThanOrEqual(34 + 80);
  expect(controls().some(n => n.props.accessibilityLabel === "Undo")).toBe(true);
});

it("takes a toast's Undo away at its own expiry, whatever else the toast is doing", async () => {
  vi.useFakeTimers();
  const undo = vi.fn();
  let show: ReturnType<typeof useToast>;
  const Host = () => { show = useToast(); return null; };
  await mount(<ToastProvider><Host /></ToastProvider>);
  await act(async () => { show("Saved: Right", { label: "Undo", onPress: undo, until: Date.now() + 3000 }); await Promise.resolve(); await Promise.resolve(); });
  const offered = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).filter(n => n.props.accessibilityLabel === "Undo");
  expect(offered()).toHaveLength(1);
  await act(async () => { vi.advanceTimersByTime(2900); });
  expect(offered()).toHaveLength(1);
  const late = offered()[0].props.onPress;
  await act(async () => { vi.advanceTimersByTime(200); });
  expect(offered()).toHaveLength(0);
  // A tap already on its way when it went does nothing.
  await act(async () => { late(); });
  expect(undo).not.toHaveBeenCalled();
  vi.useRealTimers();
});
it("offers no Undo at all when its expiry passed before the toast could show", async () => {
  const undo = vi.fn();
  let show: ReturnType<typeof useToast>;
  const Host = () => { show = useToast(); return null; };
  await mount(<ToastProvider><Host /></ToastProvider>);
  await act(async () => { show("Saved: Right", { label: "Undo", onPress: undo, until: Date.now() - 1 }); });
  expect(renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).filter(n => n.props.accessibilityLabel === "Undo")).toHaveLength(0);
});
it("caps the toast's text so a short word beside Undo isn't split at the largest size", async () => {
  mock.fontScale = 3.1;
  function Trigger() {
    const toast = useToast();
    return <Button title="Show toast" onPress={() => toast("Started", { label: "Undo", onPress() {} })} />;
  }
  await mount(<ToastProvider><Trigger /></ToastProvider>);
  await act(async () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).find(n => n.props.accessibilityLabel === "Show toast")!.props.onPress());
  const text = renderer!.root.findAllByType("Text" as React.ElementType).filter(n => ["Started", "Undo"].includes(String(n.props.children)));
  expect(text.map(n => n.props.maxFontSizeMultiplier)).toEqual([2, 2]);
  mock.fontScale = 1;
});

it.each(["", undefined, "A useful subtitle"])("keeps optional subtitle %j inside Text rather than a layout View", async subtitle => {
  await mount(<Screen title="Today" subtitle={subtitle}><Copy>Care comes first</Copy></Screen>);
  const layoutChildren = renderer!.root.findAllByType("View" as React.ElementType)
    .flatMap(view => React.Children.toArray(view.props.children));
  expect(layoutChildren.filter(child => typeof child === "string")).toEqual([]);
  const text = renderer!.root.findAllByType("Text" as React.ElementType).map(node => node.props.children);
  expect(text).toContain("Today");
  if (subtitle) expect(text).toContain(subtitle);
});


it.each(["Today", "Tracker", "Saved", "Ask"])("leaves Add to the tab bar and shows Help and %s's account as initials", async title => {
  mock.baby = { ...mock.baby, state: { ...mock.baby.state, bootstrap: { profile: { display_name: "Kami Shimizu" } } } as any };
  await mount(<TabStack title={title} />);
  expect(mock.options).toEqual([]);
  const controls = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  expect(controls.map(c => c.props.accessibilityLabel)).toEqual(["Help", "Settings and profiles"]);
  // Help is the word, in a pill, at the default text size.
  expect(renderer!.root.findAllByType("Text" as React.ElementType).map(node => node.props.children)).toEqual(["Help", "KS"]);
  await act(async () => controls[0].props.onPress());
  expect(mock.push).toHaveBeenLastCalledWith("/help");
  await act(async () => controls[1].props.onPress());
  expect(mock.push).toHaveBeenLastCalledWith("/settings");
});
it.each([["Kami", "K"], ["  kami  shimizu ", "KS"], ["Mary Jane Watson", "MW"], ["Éowyn", "É"], ["", ""], ["🍼", ""]])("reads initials from %j", (name, expected) => {
  expect(initials(name)).toBe(expected);
});
it("keeps every header control's target at least 44×44 while the circles and pills stay small", async () => {
  mock.baby = { ...mock.baby, state: { ...mock.baby.state, bootstrap: { profile: { display_name: "Kami Shimizu" } } } as any };
  await mount(<View>
    <HeaderIconButton icon="ellipsis-horizontal" label="More" onPress={() => {}} />
    <HeaderPill title="Select" onPress={() => {}} />
    <AccountButton />
  </View>);
  const controls = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  expect(controls.map(c => c.props.accessibilityLabel)).toEqual(["More", "Select", "Settings and profiles"]);
  for (const control of controls) {
    const target = Object.assign({}, ...control.props.style);
    expect(target).toMatchObject({ minWidth: 44, minHeight: 44 });
    const shape = control.findAllByType("View" as React.ElementType)[0].props.style;
    expect(shape.height ?? shape.minHeight).toBeLessThan(44);
  }
});
it("searches everything from a header, on the baby the page shows", async () => {
  await mount(<><SearchButton /><SearchButton child="baby" /></>);
  const both = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  expect(both.map((one) => one.props.accessibilityLabel)).toEqual(["Search everything", "Search everything"]);
  await act(async () => both[0].props.onPress());
  expect(mock.push).toHaveBeenLastCalledWith("/search");
  await act(async () => both[1].props.onPress());
  expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/search", params: { child: "baby" } });
});
it("opens Help over a sheet as its own sheet, so the form under it stays", async () => {
  await mount(<OverPage.Provider value><HelpButton /></OverPage.Provider>);
  await act(async () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType)[0].props.onPress());
  expect(mock.push).toHaveBeenLastCalledWith("/help-sheet");
});

// The word at every size, so a grandparent at the largest text still reads "Help" (#909).
it.each([[1, "pill"], [1.35, "pill"], [1.5, "pill"], [3.1, "pill"]] as const)("shows Help as a %s-scale %s, labelled and 44pt, opening Help", async (fontScale, shape) => {
  mock.fontScale = fontScale;
  await mount(<HelpButton />);
  const [control] = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  expect(control.props).toMatchObject({ accessibilityRole: "button", accessibilityLabel: "Help" });
  expect(Object.assign({}, ...control.props.style)).toMatchObject({ minWidth: 44, minHeight: 44 });
  const words = control.findAllByType("Text" as React.ElementType).map((node) => node.props.children), icons = control.findAllByType("Icon" as React.ElementType);
  if (shape === "pill") {
    expect(words).toEqual(["Help"]);
    expect(icons).toHaveLength(0);
  } else {
    expect(words).toEqual([]);
    expect(icons.map((icon) => icon.props.name)).toEqual(["medkit-outline"]);
  }
  await act(async () => control.props.onPress());
  expect(mock.push).toHaveBeenLastCalledWith("/help");
});
// Ask sits beside Help in an entry's bar: its word where there's room for it and the page's title, else its sparkle.
it.each([
  ["Visit", 1, false, true], ["Visit", 1.235, false, true], ["Visit", 3.1, false, true],
  ["Temperature", 1, false, true], ["", 1, true, true], ["", 1.353, true, true], ["", 3.1, true, true], ["Journal entry", 1, false, false], ["Doctor question", 1, false, false],
] as const)("fits Ask beside Help on a 375-wide phone titled '%s' at %sx text (More actions: %s): %s", async (title, fontScale, menu, word) => {
  mock.fontScale = fontScale;
  expect(askWordFits({ width: 375, fontScale, title, menu })).toBe(word);
  const ask = vi.fn();
  await mount(<AskButton title={title} menu={menu} hint="Opens Ask about this entry" onPress={ask} />);
  const [control] = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  expect(control.props).toMatchObject({ accessibilityRole: "button", accessibilityLabel: "Ask about this", accessibilityHint: "Opens Ask about this entry" });
  expect(Object.assign({}, ...control.props.style)).toMatchObject({ minWidth: 44, minHeight: 44 });
  expect(control.findAllByType("Icon" as React.ElementType).map((icon) => icon.props.name)).toEqual(["sparkles"]);
  expect(control.findAllByType("Text" as React.ElementType).map((node) => node.props.children)).toEqual(word ? ["Ask"] : []);
  await act(async () => control.props.onPress());
  expect(ask).toHaveBeenCalledOnce();
});
it("keeps Ask to its sparkle where a long title or a narrower phone needs the room", () => {
  expect(askWordFits({ width: 375, fontScale: 1, title: "Event" })).toBe(true);
  expect(askWordFits({ width: 375, fontScale: 1, title: "Class or workshop" })).toBe(false);
  expect(askWordFits({ width: 320, fontScale: 1, title: "" })).toBe(true);
  // Every size a 320-wide phone can't show a saved post's four buttons and Back side by side.
  for (const fontScale of [1, 1.235, 1.353, 1.5, 3.1]) expect(askWordFits({ width: 320, fontScale, title: "", menu: true })).toBe(false);
  expect(askWordFits({ width: 320, fontScale: 1.5, title: "Visit" })).toBe(false);
  expect(askWordFits({ width: 320, fontScale: 1, title: "Journal entry" })).toBe(false);
});
it("puts Help before the initials in a tab's header", async () => {
  mock.baby = { ...mock.baby, state: { ...mock.baby.state, bootstrap: { profile: { display_name: "Kami Shimizu" } } } as any };
  await mount(<TabActions />);
  expect(renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).map((c) => c.props.accessibilityLabel)).toEqual(["Help", "Settings and profiles"]);
  expect(renderer!.root.findAllByType("Text" as React.ElementType).map((node) => node.props.children)).toEqual(["Help", "KS"]);
});
it("leads a pushed care page's header with one Help, then the page's own action", async () => {
  await mount(<CareActions action={<HeaderIconButton icon="ellipsis-horizontal" label="More actions" onPress={() => {}} />} />);
  expect(renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).map((c) => c.props.accessibilityLabel)).toEqual(["Help", "More actions"]);
  await mount(<CareActions />);
  expect(renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).map((c) => c.props.accessibilityLabel)).toEqual(["Help"]);
});
it("hides iOS 26's shared glass behind header actions", () => {
  const options = headerActions(React.createElement("View")) as any;
  expect(options.unstable_headerRightItems()).toEqual([{ type: "custom", element: React.createElement("View"), hidesSharedBackground: true }]);
});


it.each(["light", "dark"])("keeps enabled text at 4.5:1 across all %s surfaces", async scheme => {
  mock.scheme = scheme;
  let palette!: ReturnType<typeof useColors>;
  function Probe() { palette = useColors(); return null; }
  await mount(<Probe />);
  function rgb(value: string): number[] {
    return value.startsWith("#") ? value.slice(1).match(/../g)!.map(v => parseInt(v, 16) / 255)
      : value.match(/[\d.]+/g)!.map(Number).map((v, i) => i < 3 ? v / 255 : v);
  }
  function luminance(channels: number[]) {
    const linear = channels.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
  }
  function contrast(ink: string, ground: string) {
    const bg = rgb(ground), fg = rgb(ink), alpha = fg[3] ?? 1;
    const a = luminance(fg.slice(0, 3).map((v, i) => v * alpha + bg[i] * (1 - alpha))), b = luminance(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }
  // Tab labels need 3:1 on the bar; the selected tab and Add glyph stay at 4.5:1.
  expect(contrast(palette.muted, palette.tabBar)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(palette.action, palette.tabBar)).toBeGreaterThanOrEqual(4.5);
  for (const ink of [palette.text, palette.muted, palette.accentText, palette.error])
    for (const ground of [palette.background, palette.hero, palette.soft, palette.surface, palette.errorBg])
      expect(contrast(ink, ground), `${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
  expect(contrast(palette.onAction, palette.action)).toBeGreaterThanOrEqual(4.5);
  // The tint behind what's suggested, and behind the dock's Breastfeed.
  expect(contrast(palette.accentText, palette.accentTint)).toBeGreaterThanOrEqual(4.5);
});

it("returns a tab root to its resting top, large title included, when its tab is tapped again", async () => {
  const scrollTo = vi.fn();
  const tab = (children: React.ReactNode) => <NativeHeaderContext.Provider value={true}><TabScreenContext.Provider value={true}>
    {children}</TabScreenContext.Provider></NativeHeaderContext.Provider>;
  await act(async () => { renderer = create(tab(<Screen title="Saved"><Copy>Posts</Copy></Screen>), { createNodeMock: () => ({ scrollTo }) }); });
  expect(mock.scrollToTop).toHaveLength(1);
  const scroller = renderer!.root.findByType("ScrollView" as React.ElementType);
  // iOS can only scroll back above 0 with overflow allowed; it rests at minus the header inset.
  expect(scroller.props.scrollToOverflowEnabled).toBe(true);
  act(() => mock.scrollToTop[0].current.scrollToTop());
  expect(scrollTo).not.toHaveBeenCalled();
  const drag = (y: number) => act(() => scroller.props.onScrollBeginDrag({ nativeEvent: { contentOffset: { x: 0, y } } }));
  // Ask opens scrolled to its newest message; a drag that starts mid-content isn't the top.
  drag(640);
  drag(-152);
  drag(-96);
  act(() => mock.scrollToTop[0].current.scrollToTop());
  expect(scrollTo).toHaveBeenLastCalledWith({ y: -152, animated: true });
  // Screens outside the tabs (a pushed record, a sheet) don't listen for tab presses.
  mock.scrollToTop = [];
  await act(async () => renderer!.update(<Screen title="Entry" back><Copy>Entry</Copy></Screen>));
  expect(mock.scrollToTop).toEqual([]);
  expect(renderer!.root.findByType("ScrollView" as React.ElementType).props.scrollToOverflowEnabled).toBe(false);
});
it("lets a pushed page go above 0, where it rests under its large title, and holds it still when asked (the album's slide to select)", async () => {
  const page = (props: Partial<React.ComponentProps<typeof Screen>>) =>
    <NativeHeaderContext.Provider value={true}><Screen title="Photos & papers" back {...props}><Copy>Album</Copy></Screen></NativeHeaderContext.Provider>;
  const scroller = () => renderer!.root.findByType("ScrollView" as React.ElementType).props;
  // A note box moving a little way down from there, too.
  await act(async () => { renderer = create(page({})); });
  expect(scroller()).toMatchObject({ scrollToOverflowEnabled: true, scrollEnabled: true });
  // A page with a bar of its own (a modal) has nothing above 0.
  await act(async () => { renderer!.unmount(); renderer = create(<Screen title="Photos & papers" back><Copy>Album</Copy></Screen>); });
  expect(scroller()).toMatchObject({ scrollToOverflowEnabled: false });
  // Fabric clamps scrollTo to 0 without overflow, which would fold a large title the page rests under.
  await act(async () => renderer!.update(page({ onScrollY: () => {}, scrollEnabled: false })));
  expect(scroller()).toMatchObject({ scrollToOverflowEnabled: true, scrollEnabled: false });
});
it("puts a screen's lead above its title, and never scrolls the page when something new arrives in it (UI-07)", async () => {
  const scrollTo = vi.fn();
  const tab = (leadKey: number, lead = true) => <ToastProvider><NativeHeaderContext.Provider value={true}><TabScreenContext.Provider value={true}>
    <Screen title="Mia" subtitle="Born today" lead={lead && <Copy>Sleeping</Copy>} leadKey={leadKey}><Copy>Sunday, December 6</Copy></Screen>
  </TabScreenContext.Provider></NativeHeaderContext.Provider></ToastProvider>;
  await act(async () => { renderer = create(tab(1), { createNodeMock: () => ({ scrollTo }) }); });
  const words = () => renderer!.root.findAllByType("Text" as React.ElementType).map(t => String(t.props.children));
  // Under the largest text the age and date fill a small phone's first screen: what's running comes before them.
  expect(words().indexOf("Sleeping")).toBeGreaterThanOrEqual(0);
  expect(words().indexOf("Sleeping")).toBeLessThan(words().indexOf("Born today"));
  expect(words().indexOf("Born today")).toBeLessThan(words().indexOf("Sunday, December 6"));
  const scroller = renderer!.root.findByType("ScrollView" as React.ElementType);
  // The lead is the scroll view's own first child, so iOS and Android hold what's under it in place as it grows.
  expect(scroller.props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
  const [leadBox, content] = scroller.children as unknown as ReactTestInstance[];
  expect(leadBox.findAllByType("Text" as React.ElementType).map(t => t.props.children)).toEqual(["Sleeping"]);
  expect(content.findAllByType("Text" as React.ElementType).map(t => t.props.children)).not.toContain("Sleeping");
  const scrolled = (y: number) => act(() => scroller.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y } } }));
  const show = () => renderer!.root.findAll(n => n.props.accessibilityLabel === "Show" && typeof n.props.onPress === "function")[0];
  act(() => scroller.props.onScrollBeginDrag({ nativeEvent: { contentOffset: { x: 0, y: -152 } } }));
  // At the top she sees it arrive: no toast, and the page doesn't move.
  scrolled(-152);
  await act(async () => renderer!.update(tab(2)));
  expect(words()).not.toContain("New at the top of the page.");
  // Scrolled down, a toast says so instead of yanking her up; Show is the only thing that scrolls, and only when she taps it.
  scrolled(480);
  await act(async () => renderer!.update(tab(3)));
  expect(words()).toContain("New at the top of the page.");
  mock.keyboard = true;
  await act(async () => renderer!.update(tab(4)));
  mock.keyboard = false;
  await act(async () => renderer!.update(tab(4, false)));
  expect(scrollTo).not.toHaveBeenCalled();
  // Past the moment a toast ignores taps for, so a tap meant for the page can't land on it.
  const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
  await act(async () => show().props.onPress());
  later.mockRestore();
  expect(scrollTo).toHaveBeenLastCalledWith({ y: -152, animated: true });
});
it("says what's new at the top, by whichever count went up", async () => {
  const tab = (saved: number, warned: number) => <ToastProvider><NativeHeaderContext.Provider value={true}><TabScreenContext.Provider value={true}>
    <Screen title="Mia" lead={<Copy>Sleeping</Copy>} leadKey={saved + warned} leadNews={[{ count: saved, words: "Poo saved." }, { count: warned, words: "White poop needs your baby’s doctor. Call now." }]}><Copy>Sunday, December 6</Copy></Screen>
  </TabScreenContext.Provider></NativeHeaderContext.Provider></ToastProvider>;
  await act(async () => { renderer = create(tab(1, 0), { createNodeMock: () => ({ scrollTo: vi.fn() }) }); });
  const words = () => renderer!.root.findAllByType("Text" as React.ElementType).map(t => String(t.props.children)), scroller = renderer!.root.findByType("ScrollView" as React.ElementType);
  act(() => scroller.props.onScrollBeginDrag({ nativeEvent: { contentOffset: { x: 0, y: -152 } } }));
  act(() => scroller.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 480 } } }));
  await act(async () => renderer!.update(tab(2, 0)));
  expect(words()).toContain("Poo saved.");
  await act(async () => renderer!.update(tab(2, 1)));
  expect(words()).toContain("White poop needs your baby’s doctor. Call now.");
});
it("says nothing when what's new is already said where she tapped", async () => {
  const tab = (warned: number, quiet: boolean) => <ToastProvider><NativeHeaderContext.Provider value={true}><TabScreenContext.Provider value={true}>
    <Screen title="Mia" lead={<Copy>Sleeping</Copy>} leadKey={1 + warned} leadNews={[{ count: 1, words: "Poo saved." }, { count: warned, words: "White poop needs your baby’s doctor. Call now.", quiet }]}><Copy>Sunday, December 6</Copy></Screen>
  </TabScreenContext.Provider></NativeHeaderContext.Provider></ToastProvider>;
  await act(async () => { renderer = create(tab(0, false), { createNodeMock: () => ({ scrollTo: vi.fn() }) }); });
  const words = () => renderer!.root.findAllByType("Text" as React.ElementType).map(t => String(t.props.children)), scroller = renderer!.root.findByType("ScrollView" as React.ElementType);
  act(() => scroller.props.onScrollBeginDrag({ nativeEvent: { contentOffset: { x: 0, y: -152 } } }));
  act(() => scroller.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 480 } } }));
  await act(async () => renderer!.update(tab(1, true)));
  expect(words()).not.toContain("White poop needs your baby’s doctor. Call now.");
  // The other parent's, a moment later, is still said.
  await act(async () => renderer!.update(tab(2, false)));
  expect(words()).toContain("White poop needs your baby’s doctor. Call now.");
});
it("says nothing new is at the top while its tab is hidden, says it once she's back, and Show honours Reduce Motion (#1009)", async () => {
  const scrollTo = vi.fn(), listeners: Record<string, () => void> = {}, nav = { focused: false };
  const navigation = { isFocused: () => nav.focused, addListener: (name: string, run: () => void) => { listeners[name] = run; return () => undefined; } };
  const { NavigationContext } = await import("expo-router/react-navigation");
  const tab = (leadKey: number) => <ToastProvider><NavigationContext.Provider value={navigation as never}><NativeHeaderContext.Provider value={true}><TabScreenContext.Provider value={true}>
    <Screen title="Mia" lead={<Copy>Sleeping</Copy>} leadKey={leadKey}><Copy>Sunday, December 6</Copy></Screen>
  </TabScreenContext.Provider></NativeHeaderContext.Provider></NavigationContext.Provider></ToastProvider>;
  await act(async () => { renderer = create(tab(1), { createNodeMock: () => ({ scrollTo }) }); });
  const words = () => renderer!.root.findAllByType("Text" as React.ElementType).map(t => String(t.props.children));
  const scroller = renderer!.root.findByType("ScrollView" as React.ElementType);
  act(() => scroller.props.onScrollBeginDrag({ nativeEvent: { contentOffset: { x: 0, y: -152 } } }));
  act(() => scroller.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 480 } } }));
  // A partner's feed arrives while she's on another tab: every tab stays mounted, but this one keeps quiet.
  await act(async () => renderer!.update(tab(2)));
  expect(words()).not.toContain("New at the top of the page.");
  nav.focused = true;
  await act(async () => listeners.focus());
  expect(words()).toContain("New at the top of the page.");
  mock.reduced = true;
  const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
  await act(async () => { renderer!.root.findAll(n => n.props.accessibilityLabel === "Show" && typeof n.props.onPress === "function")[0].props.onPress(); });
  later.mockRestore();
  expect(scrollTo).toHaveBeenLastCalledWith({ y: -152, animated: false });
});
it("keeps toasts at the bottom edge while a screen asks for it, and above it again once that screen goes", async () => {
  function Trigger() {
    const toast = useToast();
    return <Button title="Show toast" onPress={() => toast("Started", { label: "Undo", onPress() {} })} />;
  }
  const page = (low: boolean) => <ToastProvider><Screen title="Contractions" back lowToasts={low}><Trigger /></Screen></ToastProvider>;
  await mount(page(true));
  await act(async () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).find(n => n.props.accessibilityLabel === "Show toast")!.props.onPress());
  const bottom = () => renderer!.root.findByType("AnimatedView" as React.ElementType).props.style.bottom;
  // Just above the home indicator, clear of the stats in the middle of a small phone.
  expect(bottom()).toBe(34 + 12);
  await act(async () => renderer!.update(page(false)));
  expect(bottom()).toBe(34 + 88);
});
it("keeps an independent modal title and safe area inside a native tab", async () => {
  await mount(<NativeHeaderContext.Provider value={true}>
    <Screen nativeHeader={false} title="Choose category"><Copy>Selected sources stay selected</Copy></Screen>
  </NativeHeaderContext.Provider>);
  expect(renderer!.root.findAllByType("Text" as React.ElementType).map(t => t.props.children)).toContain("Choose category");
  expect(renderer!.root.findByType("SafeAreaView" as React.ElementType).props.edges).toContain("top");
});

it("leaves the top inset to offline mode's banner, except in a modal, which still covers it", async () => {
  const edges = () => renderer!.root.findByType("SafeAreaView" as React.ElementType).props.edges;
  await mount(<BannerShown.Provider value={true}><Screen title="Today"><Copy>Rows</Copy></Screen></BannerShown.Provider>);
  expect(edges()).toEqual(["left", "right"]);
  await mount(<BannerShown.Provider value={true}><Screen nativeHeader={false} title="Photo"><Copy>Photo</Copy></Screen></BannerShown.Provider>);
  expect(edges()).toContain("top");
  await mount(<Screen title="Today"><Copy>Rows</Copy></Screen>);
  expect(edges()).toContain("top");
});

it("says who logged the last feed when it's given a name, and nothing when it isn't", async () => {
  const now = new Date("2026-10-31T06:00:00Z"),
    feed = optimisticRecord({ id: "feed", kind: "feeding", child_id: "baby", title: "Feed", body: "", occurred_at: "2026-10-31T05:00:00Z", data: { method: "bottle", amount: 3, unit: "oz" } });
  const detail = () => renderer!.root.findAllByType("Text" as React.ElementType).map(t => String(t.props.children)).find(text => text.startsWith("Bottle\u00a0· 3\u00A0oz\u00a0· "));
  await mount(<CareGlance child={{ id: "baby", name: "Isla", revision: 1 }} rows={[feed]} now={now} whoLogged={() => "Leon"} />);
  expect(detail()).toMatch(/\u00a0· Leon$/);
  expect(renderer!.root.findByType("AnimatedPressable" as React.ElementType).props.accessibilityLabel).toMatch(/Leon\.$/);
  await mount(<CareGlance child={{ id: "baby", name: "Isla", revision: 1 }} rows={[feed]} now={now} whoLogged={() => ""} />);
  expect(detail()).not.toMatch(/·\s*$/);
  expect(detail()).not.toContain("Leon");
});

it("keeps the feed number on one line while preserving readable facts and body scaling", async () => {
  const now = new Date("2026-10-31T06:00:00Z"),
    feed = optimisticRecord({ id: "feed", kind: "feeding", child_id: "baby", title: "Feed", body: "", occurred_at: "2026-10-31T00:50:00Z", data: { method: "breast", side: "left", duration_minutes: 15 } });
  await mount(<CareGlance child={{ id: "baby", name: "Isla", revision: 1 }} rows={[feed]} now={now} />);
  const texts = renderer!.root.findAllByType("Text" as React.ElementType), number = texts.find(t => t.props.maxFontSizeMultiplier === 1.4)!;
  expect(number.findAllByType("Text" as React.ElementType).find(t => t.props.children === "\u00A0ago")).toBeDefined();
  expect(number.props.adjustsFontSizeToFit).toBe(true);
  expect(number.props.numberOfLines).toBe(1);
  expect(number.props.style.fontSize).toBe(44);
  const detail = texts.find(t => String(t.props.children).startsWith("Left\u00a0· 15\u00A0min\u00a0· "))!;
  expect(detail.props.maxFontSizeMultiplier).toBe(wordsLimit(14, 375));
  await act(async () => renderer!.root.findByType("AnimatedPressable" as React.ElementType).props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "feed" } });
});

it.each([[1.5, 375], [3.1, 375], [3.1, 402], [3.1, 320]])("sizes the stacked time itself, larger than its label on a line of its own (text %s, %s wide)", async (fontScale, width) => {
  mock.fontScale = fontScale; mock.width = width;
  const now = new Date("2026-10-31T06:00:00Z"), child = { id: "baby", name: "Juniper", revision: 1 };
  const time = async (minutesAgo: number) => {
    const feed = optimisticRecord({ id: "feed", kind: "feeding", child_id: "baby", title: "Feed", body: "", occurred_at: new Date(now.getTime() - minutesAgo * 60_000).toISOString(), data: { method: "bottle", amount: 3, unit: "oz" } });
    await mount(<CareGlance child={child} rows={[feed]} now={now} />);
    const texts = renderer!.root.findAllByType("Text" as React.ElementType), label = texts.find(t => t.props.children === "Last fed")!;
    return { ...texts.find(t => t.props.style?.fontVariant && t.props.style.lineHeight === 70)!.props as Record<string, any>, label: 14 * Math.min(fontScale, label.props.maxFontSizeMultiplier) };
  };
  const sizes = [];
  for (const minutes of [0, 45, 125, 1439, 4320]) {
    const { allowFontScaling, adjustsFontSizeToFit, numberOfLines, style, label } = await time(minutes) as Record<string, any>;
    // iOS's fitting drew "Just now" at 16pt under a 40pt label. The line's height is the same at every size (UI-07).
    expect([allowFontScaling, adjustsFontSizeToFit, numberOfLines]).toEqual([false, undefined, 1]);
    expect(style.fontSize).toBeGreaterThan(label);
    sizes.push(style.fontSize);
  }
  expect(Math.max(...sizes)).toBeLessThanOrEqual(44 * 1.4);
  if (width > 320) expect(sizes[0]).toBeCloseTo(44 * 1.4);
});

it("formats time since last feed in the same exact-to-the-minute duration format", async () => {
  const now = new Date("2026-10-31T06:00:00Z"),
    feedAt = (minutesAgo: number) => optimisticRecord({ id: "feed", kind: "feeding", child_id: "baby", title: "Feed", body: "",
      occurred_at: new Date(now.getTime() - minutesAgo * 60_000).toISOString(), data: { method: "bottle", amount: 3, unit: "oz" } });
  const shownNumber = () => {
    const num = renderer!.root.findAllByType("Text" as React.ElementType).find(t => t.props.maxFontSizeMultiplier === 1.4)!;
    const flatten = (node: any): string => typeof node === "string" ? node : Array.isArray(node) ? node.map(flatten).join("") : node?.children ? flatten(node.children) : "";
    return flatten(num.children);
  };
  await mount(<CareGlance child={{ id: "baby", name: "Juniper", revision: 1 }} rows={[feedAt(75)]} now={now} />);
  expect(shownNumber()).toBe("1\u00A0h 15\u00A0min\u00A0ago");
  await mount(<CareGlance child={{ id: "baby", name: "Juniper", revision: 1 }} rows={[feedAt(45)]} now={now} />);
  expect(shownNumber()).toBe("45\u00A0min\u00A0ago");
  await mount(<CareGlance child={{ id: "baby", name: "Juniper", revision: 1 }} rows={[feedAt(120)]} now={now} />);
  expect(shownNumber()).toBe("2\u00A0h\u00A0ago");
  await mount(<CareGlance child={{ id: "baby", name: "Juniper", revision: 1 }} rows={[feedAt(2880)]} now={now} />);
  expect(shownNumber()).toBe("2\u00A0days\u00A0ago");
});

it("draws its own Soft search field instead of UIKit's grey one, and clears it from the field", async () => {
  const onChange = vi.fn();
  await mount(<NativeHeaderContext.Provider value={true}><HeaderSearch value="" onChange={onChange} placeholder="Search saved posts" /></NativeHeaderContext.Provider>);
  expect(mock.options.some(options => options?.headerSearchBarOptions)).toBe(false);
  const input = () => renderer!.root.findByType("TextInput" as React.ElementType);
  expect(input().props).toMatchObject({ accessibilityLabel: "Search saved posts", returnKeyType: "search", allowFontScaling: false });
  expect(input().props.style).toMatchObject({ fontFamily: "DMSans_400Regular", color: "#5A4740" });
  const field = renderer!.root.findAllByType("View" as React.ElementType)[1].props.style;
  expect(field).toMatchObject({ minHeight: 48, backgroundColor: "#FFFFFF", borderRadius: 16 });
  expect(renderer!.root.findAll(n => n.props.accessibilityLabel === "Clear search")).toHaveLength(0);
  await act(async () => input().props.onChangeText("hospital bag"));
  expect(onChange).toHaveBeenLastCalledWith("hospital bag");
  await act(async () => renderer!.update(<NativeHeaderContext.Provider value={true}><HeaderSearch value="hospital bag" onChange={onChange} placeholder="Search saved posts" /></NativeHeaderContext.Provider>));
  await act(async () => renderer!.root.findByProps({ accessibilityLabel: "Clear search" }).props.onPress());
  expect(onChange).toHaveBeenLastCalledWith("");
  // While typing, Cancel clears and closes the keyboard, like UIKit's search bar.
  expect(renderer!.root.findAll(n => n.props.accessibilityLabel === "Cancel search")).toHaveLength(0);
  await act(async () => input().props.onFocus());
  onChange.mockClear();
  await act(async () => renderer!.root.findAll(n => n.props.accessibilityLabel === "Cancel search")[0].props.onPress());
  expect(onChange).toHaveBeenLastCalledWith("");
  await act(async () => input().props.onBlur());
  expect(renderer!.root.findAll(n => n.props.accessibilityLabel === "Cancel search")).toHaveLength(0);
});

it("keeps a source's longest word whole in a card on an iPhone SE at the largest text (QA build 73 P5)", async () => {
  mock.fontScale = 3.12;
  await mount(<MedicalSource source="MedlinePlus, Am I in labor?" url="https://medlineplus.gov/ency/patientinstructions/000508.htm" />);
  const name = renderer!.root.findByType("Text" as React.ElementType);
  expect(name.props.children).toBe("MedlinePlus, Am I in labor?");
  expect(name.props.maxFontSizeMultiplier).toBe(2);
  // In When to call's card: the SE's width less the gutters, the card's padding and the link icon. "MedlinePlus," at about
  // 0.62em a letter broke at 3.12 × 14pt; at twice the size it fits with room to spare.
  const room = 375 - 2 * 16 - 2 * 22 - 15 - 6, size = name.props.style.fontSize * Math.min(3.12, name.props.maxFontSizeMultiplier);
  expect("MedlinePlus,".length * 0.62 * size).toBeLessThanOrEqual(room);
});

it("exposes the checked and unchecked states of consent boxes on web", async () => {
  mock.platform = "web";
  try {
    await mount(<Choice label="Include visit" selected={false} onPress={() => {}} />);
    const control = () => renderer!.root.findByType("AnimatedPressable" as React.ElementType);
    expect(control().props["aria-checked"]).toBe(false);
    await act(async () => renderer!.update(<Choice label="Include visit" selected onPress={() => {}} />));
    expect(control().props["aria-checked"]).toBe(true);
    expect(control().props.accessibilityState.checked).toBe(true);
  } finally {
    mock.platform = "ios";
  }
});

it("centres a checkbox on its label's first line at the largest text (QA build 73 P6)", async () => {
  mock.fontScale = 3.12;
  await mount(<Choice label="Auntie QA" selected onPress={() => {}} />);
  const box = () => renderer!.root.findAll(n => String(n.type) === "View" && n.findAll(x => String(x.type) === "Icon").length > 0).at(-1)!;
  // As tall as the name's first line at this size, with the box centred in it.
  expect(box().props.style).toMatchObject({ height: 24 * wordsLimit(17, 375), justifyContent: "center" });
  mock.fontScale = 1;
  await act(async () => renderer!.update(<Choice label="Auntie QA" selected onPress={() => {}} />));
  expect(box().props.style.height).toBe(24);
});

it("starts every screen's content the same gap below its header, tab root or pushed (UI-08)", async () => {
  const contentTop = () => renderer!.root.findAll(n => String(n.type) === "View" && n.props.style?.maxWidth === 720 && n.props.style?.gap === space.section)[0].props.style.paddingTop;
  const pages = [
    <NativeHeaderContext.Provider key="tab" value={true}><TabScreenContext.Provider value={true}><Screen title="Today"><Copy>Care</Copy></Screen></TabScreenContext.Provider></NativeHeaderContext.Provider>,
    <NativeHeaderContext.Provider key="back" value={true}><Screen title="Settings" back><Copy>Rows</Copy></Screen></NativeHeaderContext.Provider>,
    <NativeHeaderContext.Provider key="close" value={true}><Screen title="Add" close><Copy>Rows</Copy></Screen></NativeHeaderContext.Provider>,
    <NativeHeaderContext.Provider key="compact" value={true}><Screen title="Contractions" back compactTitle><Copy>Start</Copy></Screen></NativeHeaderContext.Provider>,
    <Screen key="bar" title="Choose category" back nativeHeader={false}><Copy>Sources</Copy></Screen>,
  ];
  const tops: number[] = [];
  for (const page of pages) {
    await mount(page);
    tops.push(contentTop());
    await act(async () => renderer!.unmount());
  }
  renderer = undefined;
  expect(tops).toEqual(pages.map(() => space.header));
  // Clear of the header, and on the page's own scale: the side gutter.
  expect(space.header).toBe(space.gutter);
});

it.each(["back", "close"])("keeps a cold-linked native %s screen escapable without navigation history", async action => {
  await mount(<NativeHeaderContext.Provider value={true}><Screen title="Entry" back={action === "back"} close={action === "close"}><Copy>Saved content</Copy></Screen></NativeHeaderContext.Provider>);
  const control = mock.options.at(-1).headerLeft();
  expect(control.props.title).toBe(action === "back" ? "Back" : "Close");
  await act(async () => control.props.onPress());
  expect(mock.replace).toHaveBeenCalledWith("/(tabs)/(today)");
  mock.canGoBack = true;
  // A double tap is one way out, so it can't take the page underneath too.
  await act(async () => control.props.onPress());
  expect(mock.back).not.toHaveBeenCalled();
  const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
  await act(async () => control.props.onPress());
  expect(mock.back).toHaveBeenCalledOnce();
  later.mockRestore();
});


it.each([1, 3.1])("switches filter chips and exposes the radio selection at scale %s", async fontScale => {
  mock.fontScale = fontScale;
  const changed = vi.fn();
  function Filters() {
    const [value, setValue] = React.useState("all");
    return <FilterChips label="Journal filters" value={value}
      options={[{ label: "Everything", value: "all" }, { label: "Doctor questions", value: "question", icon: "help-circle-outline" }]}
      onChange={next => { changed(next); setValue(next); }} />;
  }
  await mount(<Filters />);
  const choices = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  expect(choices().map(choice => choice.props.accessibilityState)).toEqual([
    { selected: true, checked: true }, { selected: false, checked: false },
  ]);
  await act(async () => choices()[1].props.onPress());
  expect(changed).toHaveBeenCalledExactlyOnceWith("question");
  expect(choices().map(choice => choice.props.accessibilityState)).toEqual([
    { selected: false, checked: false }, { selected: true, checked: true },
  ]);
  // Every chip is a 34pt pill in a 44pt target: white on sand at rest, filled cocoa when selected.
  for (const choice of choices()) expect(choice.props.style[0]).toMatchObject({ minWidth: 44, minHeight: 44 });
  const pills = choices().map(choice => choice.findAllByType("View" as React.ElementType)[0].props.style);
  expect(pills.map(style => [style.minHeight, style.borderRadius, style.backgroundColor])).toEqual([[34, 17, "#FFFFFF"], [34, 17, "#5A4740"]]);
  const labels = choices().map(choice => choice.findAllByType("Text" as React.ElementType)[0].props.style.color);
  expect(labels).toEqual(["#5A4740", "#F8F3EE"]);
  expect(choices()[1].findAllByType("Icon" as React.ElementType)[0].props.name).toBe("help-circle-outline");
  const group = renderer!.root.findAllByType("View" as React.ElementType)
    .find(view => view.props.accessibilityRole === "radiogroup")!;
  expect(group.props.accessibilityLabel).toBe("Journal filters");
  // Large text scrolls in one row instead of stacking chips into a column.
  expect(group.props.style.flexDirection).toBe("row");
  expect(renderer!.root.findAllByType("ScrollView" as React.ElementType).filter(view => view.props.horizontal)).toHaveLength(1);
});

it("keeps a one-letter chip's target 44×44 while its pill stays 34pt", async () => {
  await mount(<FilterChips label="Size" value="s" options={[{ label: "S", value: "s" }, { label: "M", value: "m" }]} onChange={() => {}} />);
  for (const chip of renderer!.root.findAllByType("AnimatedPressable" as React.ElementType)) {
    expect(chip.props.style[0]).toMatchObject({ minWidth: 44, minHeight: 44 });
    expect(chip.findAllByType("View" as React.ElementType)[0].props.style.minHeight).toBe(34);
  }
});

it("keeps fontVariant an array when a mounted number turns back into text", async () => {
  // React Native diffs a removed fontVariant to null, and processFontVariant(null) throws a render error.
  await mount(<Copy numeric>10 weeks old</Copy>);
  const variant = () => renderer!.root.findByType("Text" as React.ElementType).props.style.fontVariant;
  expect(variant()).toEqual(["tabular-nums"]);
  await act(async () => renderer!.update(<Copy>Today</Copy>));
  expect(variant()).toEqual([]);
});


it("remeasures a proportionate header pill after a live text size change", async () => {
  await mount(<HeaderPill title="History" onPress={() => {}} />);
  const original = renderer!.root.findByType("Text" as React.ElementType);
  mock.fontScale = 3.1;
  await act(async () => renderer!.update(<HeaderPill title="History" onPress={() => {}} />));
  const large = renderer!.root.findByType("Text" as React.ElementType);
  expect(large).not.toBe(original);
  expect(large.props.maxFontSizeMultiplier).toBe(1.4);
  expect(large.parent!.props.style.minHeight).toBe(36);
});

it.each(["light", "dark"])("keeps fields and nested cards visible inside a card in %s", async scheme => {
  mock.scheme = scheme;
  const ground = scheme === "light" ? "#F8F3EE" : "#14110F", surface = scheme === "light" ? "#FFFFFF" : "#221B18",
    border = palettes[scheme as "light" | "dark"].fieldBorder;
  await mount(<><Field label="Loose" value="" onChange={() => {}} />
    <Card><Field label="In a card" value="Ari" onChange={() => {}} /><Card><Copy>Nested</Copy></Card></Card></>);
  const inputs = renderer!.root.findAllByType("TextInput" as React.ElementType).map(input => input.props.style);
  expect(inputs[0]).toMatchObject({ backgroundColor: surface, borderWidth: 1.5, borderColor: border });
  // On a white (warm-dark) card a field takes the page ground and keeps its 3:1 border instead of vanishing into it.
  expect(inputs[1]).toMatchObject({ backgroundColor: ground, borderWidth: 1.5, borderColor: border });
  const cards = renderer!.root.findAll(n => String(n.type) === "View" && Array.isArray(n.props.style) && n.props.style[0]?.padding === 22)
    .map(card => card.props.style[0].backgroundColor);
  expect(cards).toEqual([surface, ground]);
});

it("centres the scaled Saved search line with its magnifier, growing with text size up to twice", async () => {
  mock.fontScale = 1.6;
  await mount(<HeaderSearch value="" onChange={() => {}} placeholder="Search saved posts" />);
  const input = () => renderer!.root.findByType("TextInput" as React.ElementType);
  expect(input().props.style).toMatchObject({ fontSize: 17 * 1.6, lineHeight: 22 * 1.6, textAlignVertical: "center" });
  expect(input().props.allowFontScaling).toBe(false);
  expect(input().parent!.props.style.alignItems).toBe("center");
  mock.fontScale = 3.1;
  await act(async () => renderer!.update(<HeaderSearch value="" onChange={() => {}} placeholder="Search saved posts" />));
  expect(input().props.style).toMatchObject({ fontSize: 17 * 2, lineHeight: 22 * 2 });
});

it("keeps what she typed readable beside Cancel on an iPhone SE at the largest text (QA build 73 F2)", async () => {
  mock.fontScale = 3.12;
  await mount(<HeaderSearch value="120/80" onChange={() => {}} placeholder="Search everything" />);
  const input = renderer!.root.findByType("TextInput" as React.ElementType);
  await act(async () => input.props.onFocus());
  const cancel = renderer!.root.findAll(n => n.props.accessibilityLabel === "Cancel search")[0].findByType("Text" as React.ElementType);
  expect(cancel.props.maxFontSizeMultiplier).toBe(1.4);
  // An SE's 343pt row, less Cancel ("Cancel" at 17pt × 1.4, about 0.6em a letter, and its padding), the gap, and the field's
  // glyph, clear button and padding, leaves room for at least seven letters at the field's size (about 0.55em each).
  const fontSize = input.props.style.fontSize, cancelWidth = 6 * 0.6 * 17 * cancel.props.maxFontSizeMultiplier + 16,
    room = 343 - cancelWidth - 4 - (14 + 19 + 8 + 8 + 44 + 4);
  expect(Math.floor(room / (0.55 * fontSize))).toBeGreaterThanOrEqual(7);
});
it.each([15, 2457, 4320])("keeps the ago suffix inside the elapsed-time line (%d minutes)", async minutes => {
  const now = new Date("2026-10-31T06:00:00Z");
  const feed = optimisticRecord({ id: "f", kind: "feeding", child_id: "baby", title: "Feed", body: "", occurred_at: new Date(now.getTime() - minutes * 60000).toISOString(), data: { method: "bottle", amount: 90, unit: "ml" } });
  await mount(<CareGlance child={{ id: "baby", name: "Isla", revision: 1 }} rows={[feed]} now={now} />);
  const line = renderer!.root.findAllByType("Text" as React.ElementType).find(t => t.props.maxFontSizeMultiplier === 1.4)!;
  expect(line.props.numberOfLines).toBe(1);
  expect(line.findAllByType("Text" as React.ElementType).find(t => t.props.children === "\u00A0ago")).toBeDefined();
});

it.each([[1, false], [3.1, true]])("says the next side right after the time in large text, before the rest of the feed (%s)", async (fontScale, sideFirst) => {
  mock.fontScale = fontScale;
  const now = new Date("2026-10-31T06:00:00Z");
  const feed = optimisticRecord({ id: "f", kind: "feeding", child_id: "baby", title: "Feed", body: "", occurred_at: new Date(now.getTime() - 66 * 60000).toISOString(), data: { method: "breast", side: "right", duration_minutes: 23, end_at: new Date(now.getTime() - 43 * 60000).toISOString() } });
  await mount(<CareGlance child={{ id: "baby", name: "Juniper", revision: 1 }} rows={[feed]} now={now} />);
  const words = renderer!.root.findAllByType("Text" as React.ElementType).map(t => String(t.props.children)),
    side = words.indexOf("Next side"), about = words.findIndex(text => text.startsWith("Right\u00a0· "));
  expect(side).toBeGreaterThan(-1); expect(about).toBeGreaterThan(-1);
  expect(words.filter(text => text.startsWith("Right\u00a0· "))).toHaveLength(1);
  // On one row the side is beside the time, and the rest goes under both.
  expect(side < about).toBe(true);
  const card = renderer!.root.findAllByType("View" as React.ElementType).find(v => v.props.style?.flexDirection === (sideFirst ? "column" : "row") && v.props.style?.gap === 12)!;
  expect(card.findAllByType("Text" as React.ElementType).some(t => String(t.props.children).startsWith("Right\u00a0· "))).toBe(sideFirst);
});

it("keeps the card's blocks and gaps in large text as a feed starts, so the log buttons don't move (UI-07)", async () => {
  mock.fontScale = 3.1;
  const now = new Date("2026-10-31T06:00:00Z"), child = { id: "baby", name: "Juniper", revision: 1 };
  const feed = optimisticRecord({ id: "f", kind: "feeding", child_id: "baby", title: "Feed", body: "", occurred_at: new Date(now.getTime() - 66 * 60000).toISOString(), data: { method: "breast", side: "right", duration_minutes: 23, end_at: new Date(now.getTime() - 43 * 60000).toISOString() } });
  const blocks = () => renderer!.root.findAllByType("View" as React.ElementType).find(v => v.props.style?.flexDirection === "column" && v.props.style?.gap === 12)!
    .children.map((one) => (one as { props: { style?: { gap?: number } } }).props.style?.gap);
  await mount(<CareGlance child={child} rows={[feed]} now={now} />);
  const resting = blocks();
  expect(resting).toEqual([2, 2, 2]);
  const started = new Date(now.getTime() - 60000).toISOString();
  await act(async () => renderer!.update(<CareGlance child={child} rows={[feed]} now={now} running={{ record: feed, started_at: started, segments: [{ side: "left", start: started }] } as never} />));
  expect(renderer!.root.findAllByType("Text" as React.ElementType).map(t => t.props.children)).toContain("Feeding now");
  expect(blocks()).toEqual(resting);
});

it("offers a useful feed glance when there is no feed or its time is unavailable", async () => {
  const child = { id: "baby", name: "Isla", revision: 1 }, now = new Date();
  await mount(<CareGlance child={child} rows={[]} now={now} />);
  expect(renderer!.root.findAllByType("Text" as React.ElementType).some(t => t.props.children === "No recent feed")).toBe(true);
  const bad = optimisticRecord({ id: "bad", kind: "feeding", child_id: "baby", title: "Feed", body: "", occurred_at: "invalid", data: { method: "bottle" } });
  await act(async () => renderer!.update(<CareGlance child={child} rows={[bad]} now={now} />));
  expect(renderer!.root.findAllByType("Text" as React.ElementType).some(t => t.props.children === "Time not recorded")).toBe(true);
});
it("connects section navigation to the Screen's real scroll container and content-ready event", async () => {
  const scrollRef = React.createRef<any>(), ready = vi.fn();
  await mount(<Screen title="Settings" scrollRef={scrollRef} onContentReady={ready}><View /></Screen>);
  const scroll = renderer!.root.findByType("ScrollView" as React.ElementType);
  expect(scroll.props.ref).toBe(scrollRef);
  act(() => scroll.props.onContentSizeChange(390, 1600));
  expect(ready).toHaveBeenCalledOnce();
});

it("keeps a header action's words inside the bar's one height at the largest text size", async () => {
  mock.fontScale = 3.1;
  await mount(<HeaderAction title="Close" onPress={() => undefined} />);
  const words = renderer!.root.findByType("Text" as React.ElementType);
  expect(words.props.maxFontSizeMultiplier).toBeGreaterThan(1);
  expect(words.props.maxFontSizeMultiplier).toBeLessThanOrEqual(1.6);
  expect(words.props.numberOfLines).toBe(1);
});

it("20: draws a plain mark for a kind this build has no icon for, rather than crashing", () => {
  const { Icon } = uiForIcon;
  let view: ReactTestRenderer;
  act(() => { view = create(<Icon name={undefined as never} />); });
  const drawn = view!.root.findByType("Icon" as never).props;
  expect(drawn).toMatchObject({ name: "ellipse-outline", accessible: false, importantForAccessibility: "no", accessibilityElementsHidden: true });
});

it("contains multiline button labels at every text scale without changing normal pills or colours", async () => {
  for (const scheme of ["light", "dark"]) for (const scale of [1, 1.5, 3.1]) {
    mock.scheme = scheme; mock.fontScale = scale;
    await mount(<Button title="Call 911 now for your baby" onPress={() => {}} />);
    const control = renderer!.root.findByType("AnimatedPressable" as React.ElementType);
    const style = Object.assign({}, ...control.props.style.flat());
    expect(style).toMatchObject({ minHeight: 50, paddingHorizontal: 20, paddingVertical: 13, borderRadius: 25,
      backgroundColor: scheme === "light" ? "#5A4740" : "#EBD7CA" });
    expect(style.height).toBeUndefined();
    const label = renderer!.root.findByType("Text" as React.ElementType);
    expect(label.props.numberOfLines).toBeUndefined();
    expect(label.props.maxFontSizeMultiplier).toBe(wordsLimit(17, 375, 40));
    expect(label.props.style).toMatchObject({ flexShrink: 1, color: scheme === "light" ? "#F8F3EE" : "#2D2420" });
    await act(async () => renderer!.unmount()); renderer = undefined;
  }
});
it("passes a caller's maxFontSizeMultiplier to the real Button label, and otherwise lets it grow as far as the page's words", async () => {
  mock.scheme = "light"; mock.fontScale = 3.1;
  await mount(<Button title="Start" maxFontSizeMultiplier={1.5} onPress={() => {}} />);
  expect(renderer!.root.findByType("Text" as React.ElementType).props.maxFontSizeMultiplier).toBe(1.5);
  await act(async () => renderer!.unmount()); renderer = undefined;
  await mount(<Button title="Start" onPress={() => {}} />);
  expect(renderer!.root.findByType("Text" as React.ElementType).props.maxFontSizeMultiplier).toBe(wordsLimit(17, 375, 40));
});
it("draws a word too long for its line smaller at the largest text only, in plain words, words partly bold, a button and a checkbox", async () => {
  const limits = async () => {
    await mount(<><Copy>Vaccine recommendations</Copy><Copy>Vaccine {React.createElement("Text", {}, "recommendations")}</Copy><Copy>Shots</Copy>
      <Copy fit>recommendations</Copy><Button icon="add" title="Add a measurement" onPress={() => {}} /><Choice label="Recommendations" selected onPress={() => {}} /></>);
    return renderer!.root.findAllByType("Text" as React.ElementType).map((n) => n.props.maxFontSizeMultiplier).filter((limit) => limit !== undefined);
  };
  const usual = wordsLimit(17, 375), button = wordsLimit(17, 375, 66);
  mock.fontScale = 1;
  expect(await limits()).toEqual([usual, usual, usual, usual, button, usual]);
  await act(async () => renderer!.unmount());
  mock.fontScale = 3.1;
  const [plain, bold, short, fit, add, choice] = await limits();
  expect(plain).toBeLessThan(usual);
  expect(bold).toBe(plain);
  expect([short, fit]).toEqual([usual, usual]);
  expect(add).toBeLessThan(button);
  // The checkbox takes some of the line, and its icon keeps to the middle of the smaller first line.
  expect(choice).toBeLessThan(plain);
  const box = renderer!.root.findAll((n) => String(n.type) === "View" && n.props.style?.justifyContent === "center" && n.props.style?.height > 22).at(-1)!;
  expect(box.props.style.height).toBeCloseTo(24 * choice, 5);
});
it("keeps a one-line button's height when its label turns into a longer word, which is drawn smaller (UI-07)", async () => {
  mock.fontScale = 3.1;
  const label = async (title: string) => {
    await act(async () => renderer?.unmount()); renderer = undefined;
    await mount(<Button icon="play" lines={1} title={title} onPress={() => {}} />);
    const { maxFontSizeMultiplier: limit, style } = renderer!.root.findByType("Text" as React.ElementType).props;
    return { limit, height: style.lineHeight * Math.min(mock.fontScale, limit) };
  };
  const short = await label("Resume"), long = await label("Recommending…");
  expect(long.limit).toBeLessThan(short.limit);
  expect(long.height).toBeCloseTo(short.height, 5);
  expect(short.height).toBeCloseTo(22 * wordsLimit(17, 375, 66), 5);
  // 0 is React Native's for no limit, at any text size.
  for (const fontScale of [1, 3.1]) {
    mock.fontScale = fontScale;
    await act(async () => renderer!.unmount()); renderer = undefined;
    await mount(<Button lines={1} maxFontSizeMultiplier={0} title="Resume" onPress={() => {}} />);
    expect(renderer!.root.findByType("Text" as React.ElementType).props.style.lineHeight).toBeCloseTo(22, 5);
  }
});
it("wraps a long screen title in content while retaining the native navigation title", async () => {
  mock.fontScale = 3.1;
  await mount(<NativeHeaderContext.Provider value><Screen title="About the health information" wrapTitle back><Copy>Health information</Copy></Screen></NativeHeaderContext.Provider>);
  expect(mock.options.at(-1)).toMatchObject({ title: "About the health information", headerLargeTitle: false, headerShown: true });
  const heading = renderer!.root.findAllByType("Text" as React.ElementType).find(n => n.props.children === "About the health information")!;
  expect(heading.props.numberOfLines).toBeUndefined();
  expect(heading.props.maxFontSizeMultiplier).toBe(1.6);
  expect(heading.props.accessibilityRole).toBe("header");
});
it("ignores a tap on a toast's Undo for 350 ms after it shows, so a double tap can't undo what it saved", async () => {
  vi.useFakeTimers();
  const undo = vi.fn();
  let show: ReturnType<typeof useToast>;
  const Host = () => { show = useToast(); return null; };
  await mount(<ToastProvider><Host /></ToastProvider>);
  await act(async () => { show("Diaper deleted.", { label: "Undo", onPress: undo }); await Promise.resolve(); await Promise.resolve(); });
  const offered = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).filter(n => n.props.accessibilityLabel === "Undo");
  await act(async () => { offered()[0].props.onPress(); });
  expect(undo).not.toHaveBeenCalled();
  expect(offered()).toHaveLength(1);
  await act(async () => { vi.advanceTimersByTime(350); });
  await act(async () => { offered()[0].props.onPress(); });
  expect(undo).toHaveBeenCalledOnce();
  vi.useRealTimers();
});
it("takes away an Undo for a held change once leaving the app has sent it, and leaves any other Undo", async () => {
  vi.useFakeTimers();
  let show: ReturnType<typeof useToast>;
  const Host = () => { show = useToast(); return null; };
  const offered = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).filter(n => n.props.accessibilityLabel === "Undo");
  await mount(<ToastProvider><Host /></ToastProvider>);
  await act(async () => { show("Session finished.", { label: "Undo", onPress: vi.fn() }); await Promise.resolve(); });
  await act(async () => { heldReleased(); });
  expect(offered()).toHaveLength(1);
  await act(async () => { show("Diaper deleted.", { label: "Undo", held: true, onPress: vi.fn() }); await Promise.resolve(); });
  expect(offered()).toHaveLength(1);
  await act(async () => { heldReleased(); });
  expect(offered()).toHaveLength(0);
  vi.useRealTimers();
});
describe("A toast asked for under a sheet (Save growth on the keyboard's bar)", () => {
  let show: ReturnType<typeof useToast>, tell: ReturnType<typeof useToast>;
  const Host = () => { show = useClosingToast(); tell = useToast(); return null; }, Sheet = () => { useCoversToasts(); return null; };
  const page = (sheet: boolean) => <ToastProvider><Host />{sheet && <Sheet />}</ToastProvider>;
  const said = () => renderer!.root.findAllByType("Text" as React.ElementType).map(n => String(n.props.children));
  const undos = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType).filter(n => n.props.accessibilityLabel === "Undo");
  const go = async (work: () => unknown) => { await act(async () => { work(); await Promise.resolve(); await Promise.resolve(); }); };
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it("shows once the sheet has gone, for its whole time, with Undo", async () => {
    await mount(page(true));
    await go(() => show("Saved: Growth", { label: "Undo", onPress: vi.fn() }));
    // However long the keyboard and the sheet take to go.
    await go(() => vi.advanceTimersByTime(20_000));
    expect(said()).not.toContain("Saved: Growth");
    await go(() => renderer!.update(page(false)));
    expect(said()).toContain("Saved: Growth");
    await go(() => vi.advanceTimersByTime(7_000));
    expect(undos()).toHaveLength(1);
  });
  it("shows only the last one asked for, and none taken back while it waited", async () => {
    await mount(page(true));
    await go(() => { show("First"); show("Second"); });
    await go(() => renderer!.update(page(false)));
    expect(said()).toContain("Second"); expect(said()).not.toContain("First");
    await go(() => renderer!.update(page(true)));
    await go(() => { show("Third")?.(); });
    await go(() => renderer!.update(page(false)));
    expect(said()).not.toContain("Third");
  });
  it("offers no Undo for a change that was sent while it waited", async () => {
    await mount(page(true));
    await go(() => show("Diaper deleted.", { label: "Undo", held: true, onPress: vi.fn() }));
    await go(() => heldReleased());
    await go(() => renderer!.update(page(false)));
    expect(said()).toContain("Diaper deleted."); expect(undos()).toHaveLength(0);
  });
  it("shows anything else said under one at once, and not again when it goes", async () => {
    await mount(page(true));
    await go(() => tell("That didn’t save."));
    expect(said()).toContain("That didn’t save.");
    mock.timings = [];
    await go(() => renderer!.update(page(false)));
    expect(mock.timings).toEqual([]);
  });
  it("offers no Undo whose time ran out while it waited", async () => {
    await mount(page(true));
    await go(() => show("Saved: Feed", { label: "Undo", until: Date.now() + 8_000, onPress: vi.fn() }));
    await go(() => vi.advanceTimersByTime(9_000));
    await go(() => renderer!.update(page(false)));
    expect(said()).toContain("Saved: Feed"); expect(undos()).toHaveLength(0);
    // A plain message's time, not an Undo's.
    mock.timings = [];
    await go(() => vi.advanceTimersByTime(5_000));
    expect(mock.timings).toEqual([expect.objectContaining({ toValue: 0 })]);
  });
});
describe("A toast with two actions (Photo's Undo and Open album, Dec 10)", () => {
  let show: ReturnType<typeof useToast>;
  const Host = () => { show = useToast(); return null; };
  const box = () => renderer!.root.findByType("AnimatedView" as React.ElementType);
  const pressables = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
  const button = (label: string) => pressables().find(n => n.props.accessibilityLabel === label);
  /** The message's own tap target: the first pressable in the toast. */
  const message = () => box().findAllByType("AnimatedPressable" as React.ElementType)[0];
  /** What sits in the actions row, in order: a label, or "slot" for one that's gone. */
  const labelOf = (child: ReactTestInstance | string) => typeof child === "string" ? child
    : child.findAll(n => n.props.testID === "toast-slot").length ? "slot" : child.findAllByType("AnimatedPressable" as React.ElementType)[0]?.props.accessibilityLabel;
  const row = () => box().findAll(n => String(n.type) === "View" && n.props.style?.justifyContent === "flex-end")[0]?.children.map(labelOf);
  /** The words' own row in a stacked toast, which the × shares. */
  const top = () => box().findAll(n => String(n.type) === "View" && n.props.style?.alignItems === "flex-start")[0];
  async function open(...actions: Parameters<ReturnType<typeof useToast>>) {
    await mount(<ToastProvider><Host /></ToastProvider>);
    await act(async () => { show(...actions); await Promise.resolve(); await Promise.resolve(); });
  }
  afterEach(() => { mock.fontScale = 1; vi.useRealTimers(); });

  it("swipes away down or to the side, far or fast enough, and never up", () => {
    expect(swipesAway({ dx: 0, dy: 33, vx: 0, vy: 0 })).toBe(true);
    expect(swipesAway({ dx: 0, dy: 20, vx: 0, vy: 0.6 })).toBe(true);
    expect(swipesAway({ dx: 0, dy: 20, vx: 0, vy: 0.2 })).toBe(false);
    expect(swipesAway({ dx: 0, dy: -200, vx: 0, vy: -3 })).toBe(false);
    expect(swipesAway({ dx: -73, dy: 10, vx: 0, vy: 0 })).toBe(true);
    expect(swipesAway({ dx: 30, dy: 0, vx: 0.8, vy: 0 })).toBe(true);
    expect(swipesAway({ dx: 30, dy: 0, vx: 0.2, vy: 0 })).toBe(false);
    // Flicked back as she lets go, it stays; a finger that just stops still sends it.
    expect(swipesAway({ dx: 90, dy: 0, vx: -0.5, vy: 0 })).toBe(false);
    expect(swipesAway({ dx: -90, dy: 0, vx: 0.5, vy: 0 })).toBe(false);
    expect(swipesAway({ dx: 90, dy: 0, vx: -0.05, vy: 0 })).toBe(true);
    expect(swipesAway({ dx: 0, dy: 40, vx: 0, vy: -0.5 })).toBe(false);
  });
  it("keeps a one-action toast exactly as it was: one row, the words filling it, the action beside them", async () => {
    await open("Saved", { label: "Undo", onPress() {} });
    expect(box().props.style).toMatchObject({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 56, paddingLeft: 16, paddingRight: 7, backgroundColor: palettes.light.surface, borderColor: palettes.light.outline });
    expect(message().props.style[0]).toEqual({ flex: 1, paddingVertical: 9 });
    // The action is the toast's own child, with no row around it, and the × comes after it.
    expect(box().children.map(labelOf)).toEqual([undefined, "Undo", "Dismiss"]);
    expect(button("Undo")!.props.style[0]).toEqual({ minHeight: 44, minWidth: 64, paddingHorizontal: 14, borderRadius: 14, alignItems: "center", justifyContent: "center", opacity: 1 });
    expect(row()).toBeUndefined();
  });
  it("puts two actions on their own row under the words, so at 2x text on a small phone the words keep the width", async () => {
    mock.fontScale = 2;
    await open("Saved · on Today once it’s synced", { label: "Undo", onPress() {} }, { label: "Open album", onPress() {} });
    expect(box().props.style).toMatchObject({ flexDirection: "column", alignItems: "stretch" });
    // The words share their row with the × alone; the actions keep a row of their own.
    expect(top()?.children.map(labelOf)).toEqual([undefined, "Dismiss"]);
    expect(message().props.style[0]).toEqual({ flex: 1, paddingVertical: 9 });
    expect(row()).toEqual(["Undo", "Open album"]);
  });
  it("puts a × on every toast: named Dismiss for VoiceOver, a 44 pt button in the toast's own colours", async () => {
    for (const actions of [["Saved"], ["Saved", { label: "Undo", onPress() {} }], ["Saved", { label: "Undo", onPress() {} }, { label: "Open album", onPress() {} }]] as Parameters<ReturnType<typeof useToast>>[]) {
      await open(...actions);
      const close = button("Dismiss")!;
      expect(close.props).toMatchObject({ accessibilityRole: "button", accessibilityLabel: "Dismiss" });
      expect(close.props.style[0]).toMatchObject({ width: 44, height: 44, alignItems: "center", justifyContent: "center" });
      expect(close.findByType("Icon" as React.ElementType).props).toMatchObject({ name: "close", color: palettes.light.muted });
      // VoiceOver goes in reading order: the words, then beside them what it offers and the ×. With two, the × is up
      // with the words and the actions are on the row under them.
      const offered = actions.slice(1).map((one) => (one as { label: string }).label);
      expect(pressables().map(n => n.props.accessibilityLabel).filter(Boolean)).toEqual(offered.length > 1 ? ["Dismiss", ...offered] : [...offered, "Dismiss"]);
    }
  });
  it("gives a plain message a × beside it, on one row", async () => {
    await open("Undone.");
    expect(box().props.style).toMatchObject({ flexDirection: "row" });
    expect(box().children.map(labelOf)).toEqual([undefined, "Dismiss"]);
  });
  it("puts one action under the words at large text, with the × staying up with the words, so it never crowds Undo", async () => {
    mock.fontScale = 1.6;
    await open("Saved: Breast · Left", { label: "Undo", onPress() {} });
    expect(box().props.style).toMatchObject({ flexDirection: "column", alignItems: "stretch" });
    expect(top()?.children.map(labelOf)).toEqual([undefined, "Dismiss"]);
    expect(row()).toEqual(["Undo"]);
    // Below that it's one row as before.
    mock.fontScale = 1.4;
    await open("Saved: Breast · Left", { label: "Undo", onPress() {} });
    expect(box().children.map(labelOf)).toEqual([undefined, "Undo", "Dismiss"]);
  });
  it("takes the toast away from its ×, running nothing, and ignores the second tap of a double tap on Save", async () => {
    vi.useFakeTimers();
    const undo = vi.fn();
    await open("Saved: Wet", { label: "Undo", onPress: undo });
    await act(async () => { button("Dismiss")!.props.onPress(); });
    expect(button("Undo")).toBeDefined();
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => { button("Dismiss")!.props.onPress(); });
    expect(renderer!.root.findAllByType("AnimatedView" as React.ElementType)).toHaveLength(0);
    expect(undo).not.toHaveBeenCalled();
    // The × and Undo in the same turn: only the first counts, and the entry stays.
    await act(async () => { show("Saved: Wet", { label: "Undo", onPress: undo }); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(350); });
    const [close, tap] = [button("Dismiss")!, button("Undo")!];
    await act(async () => { close.props.onPress(); tap.props.onPress(); });
    expect(undo).not.toHaveBeenCalled();
  });
  it("keeps the toast that comes after the one dismissed", async () => {
    vi.useFakeTimers();
    await open("Saved: Wet", { label: "Undo", onPress() {} });
    await act(async () => { vi.advanceTimersByTime(350); });
    const close = button("Dismiss")!;
    await act(async () => { show("Undone."); await Promise.resolve(); });
    await act(async () => { close.props.onPress(); });
    expect(renderer!.root.findAllByType("Text" as React.ElementType).map(n => n.props.children)).toContain("Undone.");
  });
  describe("swiping it away", () => {
    const pan = () => box().props.panConfig;
    const gesture = (dx: number, dy: number, vx = 0, vy = 0) => ({ dx, dy, vx, vy });
    /** Her finger lands on whichever toast is showing now, as the responder takes the touch. */
    const grant = () => act(async () => { pan().onPanResponderGrant({}, gesture(0, 0)); });
    afterEach(() => { mock.reduced = false; });
    it("starts on a move down or to either side past the slop, taking the touch from Undo, and never on a move up", async () => {
      await open("Saved: Wet", { label: "Undo", onPress() {} });
      const starts = (dx: number, dy: number) => [pan().onMoveShouldSetPanResponderCapture({}, gesture(dx, dy)), pan().onMoveShouldSetPanResponder({}, gesture(dx, dy))];
      expect(starts(0, 4)).toEqual([false, false]);
      expect(starts(0, 12)).toEqual([true, true]);
      expect(starts(-14, 0)).toEqual([true, true]);
      expect(starts(14, 0)).toEqual([true, true]);
      expect(starts(0, -40)).toEqual([false, false]);
      expect(pan().onPanResponderTerminationRequest()).toBe(false);
    });
    it("follows her finger, then sends it off and takes it away without running Undo", async () => {
      vi.useFakeTimers();
      const undo = vi.fn();
      await open("Saved: Wet", { label: "Undo", onPress: undo });
      await act(async () => { vi.advanceTimersByTime(350); });
      await grant();
      await act(async () => { pan().onPanResponderMove({}, gesture(4, 30)); });
      expect(box().props.style.transform[2].translateY.value).toBe(30);
      expect(box().props.style.transform[1].translateX.value).toBe(0);
      const late = button("Undo")!;
      mock.timings = []; mock.ends = [];
      await act(async () => { pan().onPanResponderRelease({}, gesture(4, 40)); });
      // Down and out, fading as it goes.
      expect(mock.timings).toEqual([expect.objectContaining({ toValue: 120, useNativeDriver: true }), expect.objectContaining({ toValue: 0, duration: 180, useNativeDriver: true })]);
      // A tap already on its way finds nothing to run.
      await act(async () => { late.props.onPress(); });
      expect(undo).not.toHaveBeenCalled();
      await act(async () => { mock.ends.at(-1)!({ finished: true }); });
      expect(renderer!.root.findAllByType("AnimatedView" as React.ElementType)).toHaveLength(0);
      expect(undo).not.toHaveBeenCalled();
    });
    it("goes off the side it was swiped to", async () => {
      await open("Saved: Wet");
      await grant();
      await act(async () => { pan().onPanResponderMove({}, gesture(-50, 6)); });
      expect(box().props.style.transform[1].translateX.value).toBe(-50);
      expect(box().props.style.transform[2].translateY.value).toBe(0);
      mock.timings = [];
      await act(async () => { pan().onPanResponderRelease({}, gesture(-90, 6)); });
      expect(mock.timings[0]).toMatchObject({ toValue: -480 });
    });
    it("settles back where it was from a short swipe, still offering Undo", async () => {
      await open("Saved: Wet", { label: "Undo", onPress() {} });
      await grant();
      mock.timings = []; mock.ends = [];
      await act(async () => { pan().onPanResponderRelease({}, gesture(0, 20)); });
      expect(mock.timings.map((one) => one.toValue)).toEqual([0, 0]);
      await act(async () => { mock.ends.forEach((end) => end?.({ finished: true })); });
      expect(button("Undo")).toBeDefined();
    });
    it("stays put with Reduce Motion, and fades away instead", async () => {
      mock.reduced = true;
      await open("Saved: Wet", { label: "Undo", onPress() {} });
      expect(box().props.style.transform).toEqual([]);
      await grant();
      await act(async () => { pan().onPanResponderMove({}, gesture(0, 40)); });
      mock.timings = []; mock.ends = [];
      await act(async () => { pan().onPanResponderRelease({}, gesture(0, 40)); });
      expect(mock.timings).toEqual([expect.objectContaining({ toValue: 0, duration: 180 })]);
      await act(async () => { mock.ends.at(-1)!({ finished: true }); });
      expect(renderer!.root.findAllByType("AnimatedView" as React.ElementType)).toHaveLength(0);
    });
    it("leaves a toast that arrives mid-swipe where it is, with its own settle (Neon, #1343)", async () => {
      vi.useFakeTimers();
      const first = vi.fn(), second = vi.fn();
      await open("Saved: Wet", { label: "Undo", onPress: first });
      await act(async () => { vi.advanceTimersByTime(350); });
      await grant();
      await act(async () => { pan().onPanResponderMove({}, gesture(0, 30)); });
      // A save lands while her finger is still down.
      await act(async () => { show("Saved: Poo", { label: "Undo", onPress: second }); await Promise.resolve(); await Promise.resolve(); });
      await act(async () => { pan().onPanResponderMove({}, gesture(0, 60)); });
      expect(box().props.style.transform[2].translateY.value).toBe(0);
      mock.timings = []; mock.ends = [];
      await act(async () => { pan().onPanResponderRelease({}, gesture(0, 80, 0, 1)); });
      expect(mock.timings).toEqual([]);
      expect(renderer!.root.findAllByType("Text" as React.ElementType).map(n => n.props.children)).toContain("Saved: Poo");
      // Its Undo still ignores a tap until its own 350 ms have passed, and then works.
      await act(async () => { button("Undo")!.props.onPress(); });
      expect(second).not.toHaveBeenCalled();
      await act(async () => { vi.advanceTimersByTime(350); });
      await act(async () => { button("Undo")!.props.onPress(); });
      expect(second).toHaveBeenCalledOnce();
      expect(first).not.toHaveBeenCalled();
    });
    it("stops the timer's own fade once a swipe sends the toast away", async () => {
      vi.useFakeTimers();
      await open("Saved: Wet", { label: "Undo", onPress() {} });
      await grant();
      await act(async () => { pan().onPanResponderRelease({}, gesture(0, 60)); });
      mock.timings = [];
      // Past the 8 s it would have shown for: no second fade starts on its way out.
      await act(async () => { vi.advanceTimersByTime(9000); });
      expect(mock.timings).toEqual([]);
    });
    it("keeps the toast when a sideways swipe is flicked back as she lets go", async () => {
      await open("Saved: Wet", { label: "Undo", onPress() {} });
      await grant();
      mock.timings = [];
      await act(async () => { pan().onPanResponderRelease({}, gesture(90, 4, -0.8, 0)); });
      expect(mock.timings.map((one) => one.toValue)).toEqual([0, 0]);
      expect(button("Undo")).toBeDefined();
    });
    it("stops its animations when it goes, and when the app takes the toasts away", async () => {
      await open("Saved: Wet", { label: "Undo", onPress() {} });
      mock.stops = 0;
      await act(async () => { show("Saved: Poo"); await Promise.resolve(); });
      expect(mock.stops).toBeGreaterThanOrEqual(3);
      mock.stops = 0;
      await act(async () => renderer!.unmount());
      expect(mock.stops).toBeGreaterThanOrEqual(3);
    });
  });
  it("goes with VoiceOver's escape, from anywhere in it, running nothing", async () => {
    const undo = vi.fn();
    await open("Saved: Wet", { label: "Undo", onPress: undo });
    await act(async () => { box().props.onAccessibilityEscape(); });
    expect(renderer!.root.findAllByType("AnimatedView" as React.ElementType)).toHaveLength(0);
    expect(undo).not.toHaveBeenCalled();
  });
  it("runs each action on its own tap, after the same settle as Undo", async () => {
    vi.useFakeTimers();
    const undo = vi.fn(), album = vi.fn();
    await open("Saved", { label: "Undo", onPress: undo }, { label: "Open album", onPress: album });
    await act(async () => { button("Open album")!.props.onPress(); });
    expect(album).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => { button("Open album")!.props.onPress(); });
    expect(album).toHaveBeenCalledOnce();
    expect(undo).not.toHaveBeenCalled();
    expect(renderer!.root.findAllByType("AnimatedView" as React.ElementType)).toHaveLength(0);
    await act(async () => { show("Saved", { label: "Undo", onPress: undo }, { label: "Open album", onPress: album }); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => { button("Undo")!.props.onPress(); });
    expect(undo).toHaveBeenCalledOnce();
    expect(album).toHaveBeenCalledOnce();
  });
  it("runs one action for a double tap or two fingers in the same turn, and keeps the toast that action shows (Neon, #1046)", async () => {
    vi.useFakeTimers();
    // As the real Undo does: it waits on its write before it says so.
    const album = vi.fn(), undo = vi.fn(async () => { await Promise.resolve(); show("Undone."); });
    await open("Saved", { label: "Undo", onPress: undo }, { label: "Open album", onPress: album });
    await act(async () => { vi.advanceTimersByTime(350); });
    // All three land before React draws again, each holding this toast's own handlers.
    const [first, again, other] = [button("Undo")!, button("Undo")!, button("Open album")!];
    await act(async () => { first.props.onPress(); again.props.onPress(); other.props.onPress(); });
    expect(undo).toHaveBeenCalledOnce();
    expect(album).not.toHaveBeenCalled();
    expect(renderer!.root.findAllByType("Text" as React.ElementType).map(n => n.props.children)).toContain("Undone.");
  });
  it("runs nothing for a tap that lands after the toast was taken away (Neon, #1046)", async () => {
    vi.useFakeTimers();
    const undo = vi.fn();
    await mount(<ToastProvider><Host /></ToastProvider>);
    let dismiss!: () => void;
    await act(async () => { dismiss = show("Diaper deleted.", { label: "Undo", onPress: undo }); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(350); });
    const late = button("Undo")!;
    await act(async () => { dismiss(); late.props.onPress(); });
    expect(undo).not.toHaveBeenCalled();
    // A message tap that closes it is the same: Undo's tap in that turn does nothing.
    await act(async () => { show("Diaper deleted.", { label: "Undo", onPress: undo }); await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(350); });
    const [words, tap] = [message(), button("Undo")!];
    await act(async () => { words.props.onPress(); tap.props.onPress(); });
    expect(undo).not.toHaveBeenCalled();
  });
  it("takes Undo away at its expiry or when leaving sends the held change, leaving Open album where it was", async () => {
    vi.useFakeTimers();
    await open("Saved", { label: "Undo", onPress: vi.fn(), until: Date.now() + 3000 }, { label: "Open album", onPress: vi.fn() });
    await act(async () => { vi.advanceTimersByTime(3100); });
    expect(button("Undo")).toBeUndefined();
    expect(row()).toEqual(["slot", "Open album"]);
    await act(async () => { show("Saved", { label: "Undo", held: true, onPress: vi.fn() }, { label: "Open album", onPress: vi.fn() }); await Promise.resolve(); });
    expect(row()).toEqual(["Undo", "Open album"]);
    await act(async () => { heldReleased(); });
    expect(row()).toEqual(["slot", "Open album"]);
    // The empty slot is hidden from sight and from VoiceOver.
    const slot = box().findAll(n => n.props.testID === "toast-slot")[0];
    expect(slot.props).toMatchObject({ pointerEvents: "none", accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", style: expect.objectContaining({ opacity: 0 }) });
  });
});
function TestTile({ id }: { id: string }) { return <View testID={id} style={{ width: 44, height: 44 }} />; }

it("draws a record's Discard outlined and its Delete outlined in the error colour under its own divider, named, with busy said (#1236)", async () => {
  const actions = (busy = false) => <View>
    <Button title="Save changes" icon="checkmark" onPress={() => {}} />
    <Button variant="discard" icon="arrow-undo-outline" title="Discard changes" onPress={() => {}} />
    <Button variant="delete" icon="trash-outline" title="Delete feed" busy={busy} onPress={() => {}} />
  </View>;
  const pressables = () => renderer!.root.findAllByType("AnimatedPressable" as React.ElementType),
    look = (index: number) => pressables()[index].props.style[0],
    divider = () => renderer!.root.findAll((node) => String(node.type) === "View" && node.props.style?.borderTopWidth === 1);
  for (const scheme of ["light", "dark"] as const) {
    mock.scheme = scheme;
    const c = palettes[scheme];
    await mount(actions());
    expect(look(0)).toMatchObject({ backgroundColor: c.action });
    expect(look(0)).toMatchObject({ borderWidth: 1, borderColor: "transparent" });
    expect(look(1)).toMatchObject({ backgroundColor: "transparent", borderWidth: 1.5, borderColor: c.action, minHeight: 50 });
    expect(look(2)).toMatchObject({ backgroundColor: c.errorBg, borderWidth: 1.5, borderColor: c.error, minHeight: 50 });
    // Only Delete sits apart, under a divider of its own.
    expect(divider()).toHaveLength(1);
    expect(divider()[0].props.style).toMatchObject({ borderColor: c.border, paddingTop: 20 });
    expect(divider()[0].findAllByType("AnimatedPressable" as React.ElementType).map((node) => node.props.accessibilityLabel)).toEqual(["Delete feed"]);
    // Each says what it does in words and an icon, in its own ink.
    expect(pressables()[1].findByType("Icon" as React.ElementType).props).toMatchObject({ name: "arrow-undo-outline", color: c.action });
    expect(pressables()[2].findByType("Icon" as React.ElementType).props).toMatchObject({ name: "trash-outline", color: c.error });
    await act(async () => renderer!.unmount());
    renderer = undefined;
  }
  mock.scheme = "light";
  await mount(actions());
  expect(pressables()[1].props).toMatchObject({ accessibilityRole: "button", accessibilityLabel: "Discard changes", accessibilityState: { disabled: false, busy: false } });
  // Pressed, Discard fills, and lets go again.
  await act(async () => pressables()[1].props.onPressIn({}));
  expect(look(1).backgroundColor).toBe(palettes.light.soft);
  await act(async () => pressables()[1].props.onPressOut({}));
  expect(look(1).backgroundColor).toBe("transparent");
  // Busy, Delete says so to VoiceOver, can't be tapped again, and keeps its size and place.
  const before = look(2);
  await act(async () => renderer!.update(actions(true)));
  expect(pressables()[2].props).toMatchObject({ accessibilityLabel: "Delete feed", accessibilityState: { disabled: true, busy: true }, disabled: true });
  expect(pressables()[2].findByType("ActivityIndicator" as React.ElementType).props.color).toBe(palettes.light.error);
  expect(look(2)).toMatchObject({ minHeight: before.minHeight, paddingVertical: before.paddingVertical, borderWidth: 1.5 });
});

it("the minute clock catches up the moment the app comes back, since its timer doesn't run in the background", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  try {
    vi.setSystemTime(new Date("2026-11-04T10:00:00Z"));
    const seen: Date[] = [];
    function Clock() { seen.push(useMinuteClock()); return null; }
    let clock: ReactTestRenderer | undefined;
    await act(async () => { clock = create(<Clock />); });
    vi.setSystemTime(new Date("2026-11-04T13:00:00Z"));
    await act(async () => mock.appState.forEach((listener) => listener("background")));
    expect(seen.at(-1)!.toISOString()).toBe("2026-11-04T10:00:00.000Z");
    await act(async () => mock.appState.forEach((listener) => listener("active")));
    expect(seen.at(-1)!.toISOString()).toBe("2026-11-04T13:00:00.000Z");
    await act(async () => clock!.unmount());
    expect(mock.appState).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

describe("contrast floors across light and dark themes", () => {
  type Rgb = [number, number, number];
  const parseColor = (color: string): [number, number, number, number] => {
    if (color.startsWith("#")) {
      const hex = color.slice(1);
      return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), 1];
    }
    const match = color.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
    if (!match) throw new Error(`Unsupported color: ${color}`);
    return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
  };
  const composite = (fg: string, bg: Rgb, opacity = 1): Rgb => {
    const [r, g, b, a] = parseColor(fg), alpha = a * opacity;
    return [r * alpha + bg[0] * (1 - alpha), g * alpha + bg[1] * (1 - alpha), b * alpha + bg[2] * (1 - alpha)];
  };
  const luminance = ([r, g, b]: Rgb) => {
    const channel = (v: number) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const contrast = (a: Rgb, b: Rgb) => {
    const l1 = luminance(a), l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const solid = (hex: string): Rgb => parseColor(hex).slice(0, 3) as Rgb;

  it.each(["light", "dark"] as const)("keeps unfocused Field borders at least 3:1 against the page and field in %s", async (scheme) => {
    mock.scheme = scheme;
    const c = palettes[scheme], bg = solid(c.background), surface = solid(c.surface), tile = solid(c.tile);
    await mount(<View>
      <Field label="Weight" numeric value="" onChange={() => {}} />
      <OnSurface><Field label="Length" numeric value="" onChange={() => {}} /></OnSurface>
    </View>);
    const [onPage, onCard] = renderer!.root.findAllByType("TextInput" as React.ElementType);
    for (const [input, parentBg] of [[onPage, bg], [onCard, surface]] as const) {
      const borderColor = input.props.style.borderColor as string, fieldBg = solid(input.props.style.backgroundColor as string);
      expect(borderColor).not.toBe("transparent");
      const drawn = composite(borderColor, fieldBg);
      expect(contrast(drawn, parentBg)).toBeGreaterThanOrEqual(3);
      expect(contrast(drawn, fieldBg)).toBeGreaterThanOrEqual(3);
      expect(contrast(composite(borderColor, tile), tile)).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(["light", "dark"] as const)("keeps disabled Button text at least 4.5:1 without opacity over the label while leaving enabled buttons unchanged in %s", async (scheme) => {
    mock.scheme = scheme;
    const c = palettes[scheme], bg = solid(c.background), surface = solid(c.surface);
    await mount(<View>
      <Button secondary title="Add question" disabled onPress={() => {}} />
      <Button title="Save" disabled onPress={() => {}} />
      <Button variant="ghost" title="Skip" disabled onPress={() => {}} />
      <Button variant="discard" title="Discard" disabled onPress={() => {}} />
      <Button variant="delete" title="Delete" disabled onPress={() => {}} />
      <Button secondary title="Enabled secondary" onPress={() => {}} />
      <Button title="Enabled primary" onPress={() => {}} />
      <Button variant="delete" title="Enabled delete" onPress={() => {}} />
      <Button variant="destructive" title="Enabled leave" onPress={() => {}} />
      <Button variant="destructive" title="Leave" disabled onPress={() => {}} />
    </View>);
    const pressables = renderer!.root.findAllByType("AnimatedPressable" as React.ElementType);
    // Disabled buttons do not dim their text via wrapper opacity, and every label reaches >= 4.5:1.
    for (const node of pressables.slice(0, 5)) {
      const [box, anim] = node.props.style;
      const text = node.findByType("Text" as React.ElementType).props.style;
      expect(anim.opacity.value).toBe(1);
      for (const backdrop of [bg, surface]) {
        const fill = box.backgroundColor === "transparent" ? backdrop : composite(box.backgroundColor, backdrop);
        expect(contrast(composite(text.color, fill), fill)).toBeGreaterThanOrEqual(4.5);
      }
    }
    // Disabled secondary clearly reads as quieter than enabled secondary.
    const [disabledSecondary, , , , , enabledSecondary, enabledPrimary] = pressables;
    expect(disabledSecondary.props.style[0].backgroundColor).not.toBe(enabledSecondary.props.style[0].backgroundColor);
    expect(disabledSecondary.findByType("Text" as React.ElementType).props.style.color)
      .not.toBe(enabledSecondary.findByType("Text" as React.ElementType).props.style.color);
    // A Delete or Leave that can't be pressed yet doesn't look ready.
    const [, , , , off, , , on, leave, leaveOff] = pressables, inkOf = (node: typeof off) => node.findByType("Text" as React.ElementType).props.style.color;
    expect([inkOf(on), on.props.style[0].backgroundColor, inkOf(leave)]).toEqual([c.error, c.errorBg, c.error]);
    expect([inkOf(off), off.props.style[0].backgroundColor, inkOf(leaveOff)]).toEqual([c.muted, c.disabledFill, c.muted]);
    // Enabled buttons keep their exact existing look.
    expect(enabledSecondary.props.style[0].backgroundColor).toBe(c.soft);
    expect(enabledSecondary.findByType("Text" as React.ElementType).props.style.color).toBe(c.text);
    expect(enabledPrimary.props.style[0].backgroundColor).toBe(c.action);
    expect(enabledPrimary.findByType("Text" as React.ElementType).props.style.color).toBe(c.onAction);
  });
});
