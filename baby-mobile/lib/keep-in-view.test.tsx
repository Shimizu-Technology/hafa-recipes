import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepInViewBy } from "./keep-in-view";

const mock = vi.hoisted(() => ({
  reduced: false, keyboardUp: false, keyboardTop: 400 as number | undefined, keyboardHeight: 260, noMetrics: false,
  noContext: false, fontScale: 1, sizeWatchers: new Set<() => void>(),
  listeners: {} as Record<string, Array<() => void>>,
  scrolls: [] as { y: number; animated?: boolean }[],
  /** Window spans: the scroll view's frame, its content (above the frame by how far it's scrolled), and the note box. */
  frame: { y: 0, height: 400 }, inner: { y: -100, height: 2000 }, box: { y: 300, height: 150 },
  /** While set, measurements arrive only when `answer` is called, as they would a frame or two later. */
  waiting: undefined as (() => void)[] | undefined,
}));
/** Measures what's there now and answers then, or once `answer` is called. */
const measured = (done: (...span: number[]) => void, span: number[]) => {
  if (mock.waiting) mock.waiting.push(() => done(...span));
  else done(...span);
};
vi.mock("react-native", async () => {
  const React = await import("react");
  // ScrollView's own context: every scroll view sets it for its content, and a modal clears it.
  const Context = React.createContext<unknown>(null), vertical = Object.freeze({ horizontal: false });
  const content = { measureInWindow: (done: any) => measured(done, [0, mock.inner.y, 375, mock.inner.height]) };
  class ScrollView extends React.Component<any> {
    // react-native-web's has none.
    static get Context() { return mock.noContext ? undefined : Context; }
    // As Fabric does: past the content's ends it goes only as far as it can (0 at the top), unless told it may.
    scrollTo(to: { y: number; animated?: boolean }) {
      const end = mock.inner.height - mock.frame.height;
      mock.scrolls.push(this.props.scrollToOverflowEnabled ? to : { ...to, y: Math.min(Math.max(to.y, 0), end) });
    }
    getNativeScrollRef() { return { measureInWindow: (done: any) => measured(done, [0, mock.frame.y, 375, mock.frame.height]) }; }
    getInnerViewRef() { return content; }
    componentDidMount() { if (this.props.innerViewRef) this.props.innerViewRef.current = content; }
    render() { return React.createElement(Context.Provider, { value: vertical }, React.createElement("ScrollView", this.props)); }
  }
  // A modal starts its content outside every scroll view.
  const Modal = ({ children }: { children: React.ReactNode }) => React.createElement(Context.Provider, { value: null }, children);
  return {
    View: "View", Text: "Text", Pressable: "Pressable", ScrollView, Modal, TextInput: "TextInput", RefreshControl: "RefreshControl",
    ActivityIndicator: "ActivityIndicator", InputAccessoryView: "InputAccessoryView", KeyboardAvoidingView: "KeyboardAvoidingView",
    Platform: { OS: "ios", select: (o: any) => o.ios ?? o.default },
    Keyboard: {
      dismiss: vi.fn(), isVisible: () => mock.keyboardUp,
      // react-native-web's has no metrics.
      get metrics() {
        return mock.noMetrics ? undefined : () => mock.keyboardUp && mock.keyboardTop !== undefined
          ? { screenY: mock.keyboardTop, height: mock.keyboardHeight, screenX: 0, width: 375 } : undefined;
      },
      addListener: (event: string, fn: () => void) => {
        (mock.listeners[event] ??= []).push(fn);
        return { remove() { mock.listeners[event] = mock.listeners[event].filter((one) => one !== fn); } };
      },
    },
    useColorScheme: () => "light", useWindowDimensions: () => ({ height: 667,
      fontScale: React.useSyncExternalStore((told) => { mock.sizeWatchers.add(told); return () => mock.sizeWatchers.delete(told); }, () => mock.fontScale) }),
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
import { Modal, ScrollView } from "react-native";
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
  it("goes by the page's own end when there's no keyboard to read", () => {
    // Visible down to 400 - 70 - 12 = 318.
    expect(keepInViewBy({ box: { y: 300, height: 150 }, page, top: 0, keyboardTop: undefined, footer: 70, grew: undefined })).toBe(132);
  });
  it("as it grows by more than it's hidden, scrolls only as far as it's hidden", () => {
    // A pasted paragraph: 200 taller, its end 50 past the bar.
    expect(keepInViewBy({ box: { y: 100, height: 268 }, page, top: 64, keyboardTop: 400, footer: 70, grew: 200 })).toBe(50);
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
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    Object.assign(mock, { reduced: false, keyboardUp: false, keyboardTop: 400, keyboardHeight: 260, noMetrics: false, noContext: false,
      fontScale: 1, listeners: {}, scrolls: [], frame: { y: 0, height: 400 }, inner: { y: -100, height: 2000 }, box: { y: 300, height: 150 },
      waiting: undefined });
  });
  afterEach(async () => { if (drawn) await act(async () => drawn!.unmount()); drawn = undefined; vi.unstubAllGlobals(); });
  const draw = async (fields: React.ReactNode, { nativeHeader = false, footerBelow = false, ui = { Button, Screen } } = {}) => {
    await act(async () => {
      drawn = create(<ui.Screen title="Edit diaper" nativeHeader={nativeHeader} footerBelow={footerBelow} footer={<ui.Button title="Save changes" onPress={() => undefined} />}>{fields}</ui.Screen>,
        { createNodeMock: (element) => (element.type as unknown) === "TextInput"
          ? { focus() {}, measureInWindow: (done: any) => done(16, mock.box.y, 343, mock.box.height) } : {} });
    });
    // The docked bar reports its height.
    const bar = drawn!.root.findAll((node) => (node.type as unknown) === "View" && !!node.props.onLayout)[0];
    await act(async () => bar.props.onLayout({ nativeEvent: { layout: { height: 70 } } }));
  };
  /** Answers the measurements asked for so far, latest first or in order. */
  const answer = async (order: "in order" | "latest first" = "in order") => {
    const asked = mock.waiting!.splice(0);
    await act(async () => { for (const done of order === "in order" ? asked : asked.reverse()) done(); });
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

  it("with the bar docked below the page, clears only the keyboard: the bar covers none of it", async () => {
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />, { footerBelow: true });
    await act(async () => box("Notes").props.onFocus());
    await keyboardShows();
    // The page ends at the bar: the box's end goes 62 higher, to 400 - 12, not another bar's height.
    expect(mock.scrolls).toEqual([{ y: 162, animated: true }]);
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

  it("keeps a one-line field clear of a bar docked over the page, as Today's log buttons are over the doctor question", async () => {
    // iOS has it just above the keyboard already, behind the bar.
    mock.box = { y: 340, height: 52 };
    await draw(<Field label="Question" value="" onChange={() => undefined} />);
    await act(async () => box("Question").props.onFocus());
    await keyboardShows();
    // Its end goes 74 higher, to 400 - 70 - 12.
    expect(mock.scrolls).toEqual([{ y: 174, animated: true }]);
  });
  it("leaves a one-line field to iOS with no such bar, and a box in a scroll view of its own (a sheet's) to it", async () => {
    await draw(<>
      <Field label="Label" value="" onChange={() => undefined} />
      <ScrollView><Field label="Sheet notes" multiline value="" onChange={() => undefined} /></ScrollView>
    </>, { footerBelow: true });
    expect(box("Sheet notes").props.onLayout).toBeUndefined();
    await act(async () => box("Label").props.onFocus());
    await act(async () => box("Sheet notes").props.onFocus());
    await keyboardShows();
    expect(mock.scrolls).toEqual([]);
  });

  it("goes a little way down from under a large title, where the page rests above 0", async () => {
    // Resting 116 above its content's start; the box's end is 52 under the bar.
    mock.inner.y = 116;
    mock.box = { y: 300, height: 70 };
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />, { nativeHeader: true });
    mock.keyboardUp = true;
    await act(async () => box("Notes").props.onFocus());
    // Not all the way to 0 (116 down), which would take its start under the bar.
    expect(mock.scrolls).toEqual([{ y: -64, animated: true }]);
  });

  it("goes no further than the content's end", async () => {
    mock.inner.height = 600;
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />, { nativeHeader: true });
    mock.keyboardUp = true;
    await act(async () => box("Notes").props.onFocus());
    // 132 more would be 232; the content ends at 600 - 400.
    expect(mock.scrolls).toEqual([{ y: 200, animated: true }]);
  });

  it("stops when she lets go of the box, or it closes, before it has measured", async () => {
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />);
    mock.keyboardUp = true;
    mock.waiting = [];
    await act(async () => box("Notes").props.onFocus());
    await act(async () => box("Notes").props.onBlur());
    await answer();
    expect(mock.scrolls).toEqual([]);

    // A frame still to come is called off too.
    const frames: Array<() => void> = [];
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames[id - 1] = () => undefined; });
    mock.waiting = undefined;
    await act(async () => box("Notes").props.onFocus());
    expect(frames).toHaveLength(1);
    await act(async () => drawn!.unmount());
    drawn = undefined;
    await act(async () => { for (const run of frames) run(); });
    expect(mock.scrolls).toEqual([]);
  });

  it("as it grows twice before either has measured, goes by the latest, and never back", async () => {
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />);
    await act(async () => box("Notes").props.onFocus());
    await keyboardShows();
    expect(mock.scrolls).toEqual([{ y: 232, animated: true }]);
    mock.waiting = [];
    // A line, then another, each measured where it was.
    Object.assign(mock, { inner: { y: -232, height: 2000 }, box: { y: 168, height: 172 } });
    await act(async () => box("Notes").props.onLayout());
    Object.assign(mock, { inner: { y: -254, height: 2000 }, box: { y: 146, height: 194 } });
    await act(async () => box("Notes").props.onLayout());
    await answer("latest first");
    expect(mock.scrolls.slice(1)).toEqual([{ y: 254 + 22, animated: false }]);
    // The next line is measured from the latest height, 194, not the older 172.
    mock.waiting = undefined;
    Object.assign(mock, { inner: { y: -276, height: 2000 }, box: { y: 150, height: 216 } });
    await act(async () => box("Notes").props.onLayout());
    expect(mock.scrolls.at(-1)).toEqual({ y: 276 + 22, animated: false });
  });

  it("measures again when it grows while the keyboard's scroll is still measuring", async () => {
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />);
    await act(async () => box("Notes").props.onFocus());
    mock.waiting = [];
    await keyboardShows();
    // A pasted line lands first: 22 taller.
    mock.box = { y: 300, height: 172 };
    await act(async () => box("Notes").props.onLayout());
    await answer();
    // Its end, 472, up to 318: as it is now, not as it was.
    expect(mock.scrolls).toEqual([{ y: 100 + 154, animated: true }]);
    // And it follows from there.
    mock.waiting = undefined;
    Object.assign(mock, { inner: { y: -254, height: 2000 }, box: { y: 146, height: 194 } });
    await act(async () => box("Notes").props.onLayout());
    expect(mock.scrolls.at(-1)).toEqual({ y: 254 + 22, animated: false });
  });

  it("waits for the keyboard before following what it grows", async () => {
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />);
    await act(async () => box("Notes").props.onFocus());
    // Laid out again between the tap and the keyboard: nothing to follow yet.
    await act(async () => box("Notes").props.onLayout());
    expect(mock.scrolls).toEqual([]);
    await keyboardShows();
    expect(mock.scrolls).toEqual([{ y: 232, animated: true }]);
  });

  it("goes by the page's end where the keyboard can't be read, or reads as 0", async () => {
    mock.frame = { y: 0, height: 667 };
    mock.box = { y: 500, height: 150 };
    mock.keyboardTop = 0;
    mock.keyboardHeight = 0;
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />);
    mock.keyboardUp = true;
    await act(async () => box("Notes").props.onFocus());
    // Its end, 650, up to 667 - 70 - 12.
    expect(mock.scrolls).toEqual([{ y: 100 + 65, animated: true }]);
    await act(async () => box("Notes").props.onBlur());
    mock.noMetrics = true;
    await act(async () => box("Notes").props.onFocus());
    expect(mock.scrolls).toHaveLength(2);
  });

  it("forgets it was focused when the text size changes, which draws a new box", async () => {
    await draw(<Field label="Notes" multiline value="" onChange={() => undefined} />);
    await act(async () => box("Notes").props.onFocus());
    await keyboardShows();
    expect(mock.scrolls).toHaveLength(1);
    mock.fontScale = 1.35;
    await act(async () => { for (const told of mock.sizeWatchers) told(); });
    mock.scrolls.length = 0;
    await keyboardShows();
    await act(async () => box("Notes").props.onLayout());
    expect(mock.scrolls).toEqual([]);
    // The caret's colour for a box she isn't in.
    expect(box("Notes").props.selectionColor).toBe(box("Notes").props.placeholderTextColor);
  });

  it("leaves a box in a modal, or a sheet, to it", async () => {
    await draw(<Modal><Field label="What to remember" multiline value="" onChange={() => undefined} /></Modal>);
    expect(box("What to remember").props.onLayout).toBeUndefined();
    await act(async () => box("What to remember").props.onFocus());
    await keyboardShows();
    expect(mock.scrolls).toEqual([]);
  });

  it("does nothing where scroll views have no context of their own to tell a sheet's box from the page's", async () => {
    mock.noContext = true;
    vi.resetModules();
    const ui = await import("../components/ui");
    await draw(<ui.Field label="Notes" multiline value="" onChange={() => undefined} />, { ui });
    expect(box("Notes").props.onLayout).toBeUndefined();
    await act(async () => box("Notes").props.onFocus());
    await keyboardShows();
    expect(mock.scrolls).toEqual([]);
  });
});
