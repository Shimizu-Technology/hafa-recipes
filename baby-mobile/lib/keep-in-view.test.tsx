import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepInViewBy } from "./keep-in-view";

const mock = vi.hoisted(() => ({
  reduced: false, keyboardUp: false, keyboardTop: 400 as number | undefined,
  listeners: {} as Record<string, Array<() => void>>,
  scrolls: [] as { y: number; animated?: boolean }[],
  /** Window spans: the scroll view's frame, its content (above the frame by how far it's scrolled), and the note box. */
  frame: { y: 0, height: 400 }, inner: { y: -100 }, box: { y: 300, height: 150 },
}));
vi.mock("react-native", async () => {
  const React = await import("react");
  // ScrollView's own context: every scroll view sets it for its content, and a modal clears it.
  const Context = React.createContext<unknown>(null), vertical = Object.freeze({ horizontal: false });
  class ScrollView extends React.Component<any> {
    static Context = Context;
    scrollTo(to: { y: number; animated?: boolean }) { mock.scrolls.push(to); }
    getNativeScrollRef() { return { measureInWindow: (done: any) => done(0, mock.frame.y, 375, mock.frame.height) }; }
    getInnerViewRef() { return { measureInWindow: (done: any) => done(0, mock.inner.y, 375, 2000) }; }
    render() { return React.createElement(Context.Provider, { value: vertical }, React.createElement("ScrollView", this.props)); }
  }
  return {
    View: "View", Text: "Text", Pressable: "Pressable", ScrollView, TextInput: "TextInput", RefreshControl: "RefreshControl",
    ActivityIndicator: "ActivityIndicator", InputAccessoryView: "InputAccessoryView", KeyboardAvoidingView: "KeyboardAvoidingView",
    Platform: { OS: "ios", select: (o: any) => o.ios ?? o.default },
    Keyboard: {
      dismiss: vi.fn(), isVisible: () => mock.keyboardUp,
      metrics: () => mock.keyboardUp && mock.keyboardTop !== undefined ? { screenY: mock.keyboardTop, height: 0, screenX: 0, width: 375 } : undefined,
      addListener: (event: string, fn: () => void) => {
        (mock.listeners[event] ??= []).push(fn);
        return { remove() { mock.listeners[event] = mock.listeners[event].filter((one) => one !== fn); } };
      },
    },
    useColorScheme: () => "light", useWindowDimensions: () => ({ fontScale: 1, height: 667 }),
    AccessibilityInfo: { isReduceMotionEnabled: async () => mock.reduced, isScreenReaderEnabled: async () => false, addEventListener: () => ({ remove() {} }) },
    Easing: { bezier: vi.fn() },
    Animated: { Value: class { setValue() {} stopAnimation() {} }, createAnimatedComponent: () => "AnimatedPressable", timing: () => ({ start() {} }), parallel: () => ({ start() {} }) },
  };
});
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView", useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Icon", MaterialCommunityIcons: "CareIcon" }));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("expo-router", () => ({ router: {}, useSegments: () => [], useScrollToTop: () => {}, Stack: { Screen: () => null } }));
vi.mock("expo-router/react-navigation", () => ({ NavigationContext: React.createContext(undefined) }));
vi.mock("../components/brand-mark", () => ({ BrandMark: "BrandMark" }));
vi.mock("@/lib/input-purpose", () => ({ inputTraits: () => ({}) }));
import { ScrollView } from "react-native";
import { Button, Field, Screen } from "../components/ui";

describe("keepInViewBy", () => {
  const page = { y: 0, height: 400 };
  it("is 0 when the box already shows above the bar and the keyboard", () => {
    expect(keepInViewBy({ box: { y: 100, height: 150 }, page, top: 0, keyboardTop: 400, footer: 70, grew: undefined })).toBe(0);
  });
  it("brings a box's end above the docked bar, which sits on the keyboard", () => {
    // Visible down to 400 - 70 - 12 = 318.
    expect(keepInViewBy({ box: { y: 300, height: 150 }, page, top: 0, keyboardTop: 400, footer: 70, grew: undefined })).toBe(132);
  });
  it("uses the keyboard's top when the page reaches under it", () => {
    expect(keepInViewBy({ box: { y: 300, height: 150 }, page: { y: 0, height: 667 }, top: 0, keyboardTop: 400, footer: 0, grew: undefined })).toBe(62);
  });
  it("keeps a tall box's start in view when focused", () => {
    expect(keepInViewBy({ box: { y: 200, height: 400 }, page, top: 64, keyboardTop: 400, footer: 70 })).toBe(200 - 64 - 12);
  });
  it("as it grows, scrolls by as much as it grew: its end stays in view, or the line she's on stays put", () => {
    // Typing at the end: the end had been just above the bar, and a line goes on.
    expect(keepInViewBy({ box: { y: 100, height: 240 }, page, top: 64, keyboardTop: 400, footer: 70, grew: 22 })).toBe(22);
    // A line in the middle of a long note whose end is out of sight: only the new line's height.
    expect(keepInViewBy({ box: { y: 80, height: 600 }, page, top: 64, keyboardTop: 400, footer: 70, grew: 22 })).toBe(22);
    // Shorter, or no taller: nothing.
    expect(keepInViewBy({ box: { y: 80, height: 600 }, page, top: 64, keyboardTop: 400, footer: 70, grew: -22 })).toBe(0);
    expect(keepInViewBy({ box: { y: 200, height: 150 }, page, top: 64, keyboardTop: 400, footer: 70, grew: 0 })).toBe(0);
  });
  it("never scrolls back up", () => {
    expect(keepInViewBy({ box: { y: 30, height: 400 }, page, top: 64, keyboardTop: 400, footer: 70, grew: undefined })).toBe(0);
  });
});

describe("a note box on a Screen", () => {
  let drawn: ReactTestRenderer | undefined;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("requestAnimationFrame", (run: (time: number) => void) => { run(0); return 0; });
    Object.assign(mock, { reduced: false, keyboardUp: false, keyboardTop: 400, listeners: {}, scrolls: [],
      frame: { y: 0, height: 400 }, inner: { y: -100 }, box: { y: 300, height: 150 } });
  });
  afterEach(async () => { if (drawn) await act(async () => drawn!.unmount()); drawn = undefined; vi.unstubAllGlobals(); });
  const draw = async (fields: React.ReactNode) => {
    await act(async () => {
      drawn = create(<Screen title="Edit diaper" footer={<Button title="Save changes" onPress={() => undefined} />}>{fields}</Screen>,
        { createNodeMock: (element) => (element.type as unknown) === "TextInput"
          ? { focus() {}, measureInWindow: (done: any) => done(16, mock.box.y, 343, mock.box.height) } : {} });
    });
    // The docked bar reports its height.
    const bar = drawn!.root.findAll((node) => (node.type as unknown) === "View" && !!node.props.onLayout)[0];
    await act(async () => bar.props.onLayout({ nativeEvent: { layout: { height: 70 } } }));
  };
  const box = (label: string) => drawn!.root.find((node) => (node.type as unknown) === "TextInput" && node.props.accessibilityLabel === label);
  const keyboardShows = async () => {
    mock.keyboardUp = true;
    await act(async () => { for (const fn of [...(mock.listeners.keyboardWillShow ?? []), ...(mock.listeners.keyboardDidShow ?? [])]) fn(); });
  };

  it("scrolls into view above the Save bar when the keyboard comes up, and follows as it grows", async () => {
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />);
    await act(async () => box("Notes").props.onFocus());
    expect(mock.scrolls).toEqual([]);
    await keyboardShows();
    // Scrolled 100; the box's end goes 132 higher, to 400 - 70 - 12.
    expect(mock.scrolls).toEqual([{ y: 232, animated: true }]);

    // Typing at its end: it grows a line past the bar, and the page follows by that line.
    mock.inner.y = -232;
    mock.box = { y: 168, height: 172 };
    await act(async () => box("Notes").props.onLayout());
    expect(mock.scrolls.at(-1)).toEqual({ y: 232 + 22, animated: false });
    // A line that wraps without growing the box moves nothing.
    mock.inner.y = -254;
    mock.box = { y: 146, height: 172 };
    await act(async () => box("Notes").props.onLayout());
    expect(mock.scrolls).toHaveLength(2);
  });

  it("scrolls at once when focused with the keyboard already up, without movement under Reduce Motion", async () => {
    mock.reduced = true;
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />);
    mock.keyboardUp = true;
    await act(async () => box("Notes").props.onFocus());
    expect(mock.scrolls).toEqual([{ y: 232, animated: false }]);
  });

  it("leaves the page be until it's focused, and once it's let go", async () => {
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />);
    await act(async () => box("Notes").props.onLayout());
    await keyboardShows();
    await act(async () => { box("Notes").props.onFocus(); });
    await act(async () => { box("Notes").props.onBlur(); });
    mock.scrolls.length = 0;
    await keyboardShows();
    await act(async () => box("Notes").props.onLayout());
    expect(mock.scrolls).toEqual([]);
  });

  it("leaves one-line fields to iOS, and a box in a scroll view of its own (a sheet's) to it", async () => {
    await draw(<>
      <Field label="Label" value="" onChange={() => undefined} />
      <ScrollView><Field label="Sheet notes" multiline value="" onChange={() => undefined} /></ScrollView>
    </>);
    expect(box("Label").props.onLayout).toBeUndefined();
    expect(box("Sheet notes").props.onLayout).toBeUndefined();
    await act(async () => box("Label").props.onFocus());
    await act(async () => box("Sheet notes").props.onFocus());
    await keyboardShows();
    expect(mock.scrolls).toEqual([]);
  });
});
