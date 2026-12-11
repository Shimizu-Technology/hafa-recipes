import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ tap: vi.fn(), frames: new Map<number, (time: number) => void>(), frameId: 0, clock: 0, measures: [] as (() => void)[] }));
vi.mock("react-native", () => ({ View: "View", Platform: { OS: "ios" } }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 47, right: 0, bottom: 34, left: 0 }) }));
vi.mock("@/components/ui", () => ({ tap: mock.tap, FOOTER_TOP: 10 }));
// The gesture as built: each setting kept, so a test can read it and play the finger through its callbacks.
vi.mock("react-native-gesture-handler", () => {
  const Pan = () => {
    const gesture: any = { set: {} };
    for (const name of ["runOnJS", "enabled", "activeOffsetX", "failOffsetY", "onBegin", "onStart", "onUpdate", "onFinalize"]) gesture[name] = (value: unknown) => { gesture.set[name] = value; return gesture; };
    return gesture;
  };
  return { Gesture: { Pan }, GestureDetector: "GestureDetector", GestureHandlerRootView: "GestureHandlerRootView" };
});
import { SelectDrag } from "../components/select-drag";
import { scrollSlop, slop } from "./drag-select";

// 18 tiles, three across, 130 square on a 390-wide grid: six rows. The grid sits 300 down the page's content (1200 tall),
// under an 844-high window whose footer's content starts at 700 (its own top, 10 above, at 690). The home indicator's
// 34 is room iOS adds under the content, so the page goes as far as 1200 - 844 + 34 = 390.
const ids = Array.from({ length: 18 }, (_, n) => `t${n}`), size = 130, gridInContent = 300, contentHeight = 1200, last = 390;
let renderer: ReactTestRenderer | undefined, picked: string[] = [], offset = { current: 0 }, page: any, on = true, holds: boolean[] = [];
/** Native measuring answers later, as on Fabric: each call waits here until `settle`. */
const later = (answer: () => void) => { mock.measures.push(answer); };
const settle = () => act(() => { while (mock.measures.length) mock.measures.shift()!(); });
const scroller = () => ({ current: page }), cover = { current: { measureInWindow: (done: any) => later(() => done(0, 700, 390, 144)) } } as any;
const draw = () => <SelectDrag on={on} ids={ids} picked={picked} choosable={(id) => id !== "t4"} onPick={(next) => { picked = next; renderer?.update(draw()); }}
  onHold={(holding) => holds.push(holding)} scroller={scroller()} offset={offset} cover={cover}><></></SelectDrag>;
function mount(choosing = true) {
  on = choosing;
  act(() => { renderer = create(draw(), { createNodeMock: () => ({ measureLayout: (_to: unknown, done: any) => later(() => done(0, gridInContent)) }) }); });
  layout(size * 3);
}
const layout = (width: number) => act(() => { renderer!.root.findByType("View" as any).props.onLayout({ nativeEvent: { layout: { width, height: size * 6 } } }); });
const gesture = () => renderer!.root.findByType("GestureDetector" as any).props.gesture;
/** A finger at (x, y) on the grid, with the page scrolled to `scrolled`; RNGH counts its travel from where the drag started. */
const at = (x: number, y: number, from = { x, y }, scrolled = offset.current) =>
  ({ x, y, translationX: x - from.x, translationY: y - from.y, absoluteX: x, absoluteY: gridInContent - scrolled + y });
/**
 * A finger down at the first point, moved a slop sideways (the drag starts there, its travel back at 0, as RNGH resets
 * it when the pan starts), then through the rest. The page's measurements arrive once it has started, unless `wait`.
 */
function slide(points: [number, number][], { scrolled = offset.current, wait = false } = {}) {
  const g = gesture(), [x, y] = points[0], started = { x: x + slop + 2, y };
  act(() => g.set.onBegin(at(x, y, { x, y }, scrolled)));
  act(() => g.set.onStart(at(started.x, started.y, started, scrolled)));
  if (!wait) settle();
  for (const [px, py] of points.slice(1)) act(() => g.set.onUpdate(at(px, py, started, scrolled)));
}
/** `n` frames, `ms` apart: 60 a second unless said. */
const runFrames = (n: number, ms = 1000 / 60) => {
  for (let i = 0; i < n; i++) {
    const due = [...mock.frames.values()];
    mock.frames.clear();
    mock.clock += ms;
    for (const frame of due) act(() => frame(mock.clock));
  }
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (frame: (time: number) => void) => { mock.frames.set(++mock.frameId, frame); return mock.frameId; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { mock.frames.delete(id); });
  mock.tap.mockClear(); mock.frames.clear(); mock.measures = []; mock.clock = 1000; picked = []; offset = { current: 0 }; holds = [];
  // The page fills the window. Its scrollTo is Fabric's: inside the content unless Screen lets it overflow (it does while
  // the album is choosing, and onScrollY is passed), and as Screen's onScrollY would, each scroll says where it went.
  page = { overflow: true, scrollTo: vi.fn(({ y }: { y: number }) => { offset.current = page.overflow ? y : Math.max(0, Math.min(y, contentHeight - 844)); }),
    getInnerViewRef: () => ({ measureInWindow: (done: any) => later(() => done(0, gridInContent - offset.current, 390, contentHeight)) }),
    getNativeScrollRef: () => ({ measureInWindow: (done: any) => later(() => done(0, 0, 390, 844)) }) };
});
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

describe("Slide to select in the album (Leon, Dec 11)", () => {
  it("starts only sideways, and up or down decides sooner, so an arcing thumb scrolls; and only in Select", () => {
    mount();
    expect(gesture().set).toMatchObject({ runOnJS: true, enabled: true, activeOffsetX: [-12, 12], failOffsetY: [-6, 6] });
    expect(scrollSlop).toBeLessThan(slop);
    // The app's root holds the gestures (app/_layout.tsx): none here, so on Android the page can't take a started drag.
    expect(renderer!.root.findAllByType("GestureHandlerRootView" as any)).toHaveLength(0);
    act(() => renderer!.unmount());
    mount(false);
    expect(gesture().set.enabled).toBe(false);
    // Even if a finger got through, nothing is picked outside Select, and the page isn't held.
    slide([[65, 65], [195, 65], [325, 195]]);
    expect(picked).toEqual([]);
    expect(mock.tap).not.toHaveBeenCalled();
    expect(holds).toEqual([]);
  });
  it("starts on the tile the finger went down on, not where it was a slop later", () => {
    mount();
    // Down near t0's right edge; the drag starts 14 along, over t1, with RNGH's travel back at 0.
    slide([[125, 65]]);
    expect(picked).toEqual(["t0", "t1"]);
    act(() => gesture().set.onFinalize());
    // Down on a picked t0 lets go, though t1 (not picked) is under the finger when it starts.
    picked = ["t0"];
    act(() => renderer!.update(draw()));
    slide([[125, 65]]);
    expect(picked).toEqual([]);
    act(() => gesture().set.onFinalize());
    // A tap's touch-down is forgotten when it ends: a drag told nothing of its own starts where it is.
    act(() => gesture().set.onBegin(at(65, 65)));
    act(() => gesture().set.onFinalize());
    act(() => gesture().set.onStart(at(325, 65)));
    expect(picked).toEqual(["t2"]);
  });
  it("holds the page still while she drags, and lets it scroll again when she lets go", () => {
    mount();
    slide([[65, 65], [195, 65]]);
    expect(holds).toEqual([true]);
    act(() => gesture().set.onFinalize());
    expect(holds).toEqual([true, false]);
    // Up or down first: the pan fails, nothing starts, and the page is never held.
    act(() => gesture().set.onBegin(at(65, 65)));
    act(() => gesture().set.onFinalize());
    expect(holds).toEqual([true, false]);
  });
  it("picks each tile it passes, row by row, with a light tap each time the count changes, and passes over a paper", () => {
    mount();
    slide([[65, 65], [195, 65], [325, 65]]);
    expect(picked).toEqual(["t0", "t1", "t2"]);
    expect(mock.tap).toHaveBeenCalledTimes(3);
    expect(mock.tap).toHaveBeenCalledWith();
    // Down a row: through t3 and t5; t4 is a paper, so the count doesn't change on it and no tap is felt.
    act(() => gesture().set.onUpdate(at(65, 195)));
    act(() => gesture().set.onUpdate(at(195, 195)));
    expect(picked).toEqual(["t0", "t1", "t2", "t3"]);
    expect(mock.tap).toHaveBeenCalledTimes(4);
    act(() => gesture().set.onUpdate(at(325, 195)));
    expect(picked).toEqual(["t0", "t1", "t2", "t3", "t5"]);
    // Back again, and what it passed is let go.
    act(() => gesture().set.onUpdate(at(195, 65)));
    expect(picked).toEqual(["t0", "t1"]);
    act(() => gesture().set.onFinalize());
    // A finger that went down in the last row's empty end, or off the grid, starts nothing.
    picked = [];
    slide([[65, 820], [65, 65]]);
    expect(picked).toEqual([]);
  });
  it("lets go when it starts on a picked tile, and gives back what she'd picked when she moves back", () => {
    picked = ["t1", "t2", "t9"];
    mount();
    slide([[195, 65], [325, 65], [65, 195]]);
    expect(picked).toEqual(["t9"]);
    act(() => gesture().set.onUpdate(at(195, 65)));
    expect(picked).toEqual(["t2", "t9"]);
  });
  it("keeps what's picked while the grid has no width to find a tile in", () => {
    mount();
    slide([[65, 65], [325, 65]]);
    layout(0);
    act(() => gesture().set.onUpdate(at(65, 195)));
    expect(picked).toEqual(["t0", "t1", "t2"]);
  });
  it("held near the bottom, scrolls the page and keeps picking under the finger; it stops when she lets go", () => {
    mount();
    // Down to row 3 with the finger at the footer's top: deep in the bottom edge.
    slide([[65, 65], [65, 390]]);
    expect(picked).toEqual(ids.slice(0, 10).filter((id) => id !== "t4"));
    runFrames(10);
    expect(page.scrollTo).toHaveBeenCalledWith({ y: expect.any(Number), animated: false });
    expect(offset.current).toBeGreaterThan(100);
    // The grid moved up under the still finger, so the rows it now covers are picked.
    expect(picked).toContain("t12");
    act(() => gesture().set.onFinalize());
    const scrolls = page.scrollTo.mock.calls.length;
    runFrames(5);
    expect(page.scrollTo.mock.calls.length).toBe(scrolls);
  });
  it("starts scrolling when the page's measurements arrive, with her finger already resting at the edge", () => {
    mount();
    // Down in row 3 at the footer's top, held there: nothing moves after it starts, and nothing's measured yet.
    slide([[65, 390]], { wait: true });
    runFrames(3);
    expect(page.scrollTo).not.toHaveBeenCalled();
    settle();
    runFrames(3);
    expect(page.scrollTo).toHaveBeenCalled();
    expect(offset.current).toBeGreaterThan(0);
  });
  it("scrolls from the footer's own top edge, not its content's", () => {
    mount();
    // 630 down the window (330 down the grid): 60 above the footer's top, so in its edge; 70 above its content.
    slide([[65, 65], [65, 330]]);
    runFrames(3);
    expect(page.scrollTo).toHaveBeenCalled();
  });
  it("scrolls as fast at 120 frames a second as at 60", () => {
    const moved = (ms: number) => {
      mount();
      slide([[65, 65], [65, 400]]);
      runFrames(1, ms);
      const from = offset.current;
      runFrames(Math.round(100 / ms), ms);
      const went = offset.current - from;
      act(() => renderer!.unmount());
      renderer = undefined;
      offset.current = 0;
      page.scrollTo.mockClear();
      return went;
    };
    const at60 = moved(1000 / 60), at120 = moved(1000 / 120);
    expect(at60).toBeGreaterThan(0);
    expect(at120).toBeCloseTo(at60, 3);
  });
  it("stops at the end of the page, home indicator's room included, and doesn't scroll once there", () => {
    mount();
    slide([[65, 65], [65, 400]]);
    runFrames(60);
    expect(offset.current).toBe(last);
    for (const [to] of page.scrollTo.mock.calls) expect(to.y).toBeLessThanOrEqual(last);
    const scrolls = page.scrollTo.mock.calls.length;
    runFrames(5);
    expect(page.scrollTo.mock.calls.length).toBe(scrolls);
  });
  it("doesn't scroll in the middle, and never moves a page resting under a large title at the top", () => {
    mount();
    slide([[65, 260], [195, 260]]);
    runFrames(3);
    expect(page.scrollTo).not.toHaveBeenCalled();
    act(() => gesture().set.onFinalize());
    // Resting under a large title, the page is at -96 though nothing has said so: the finger's place gives it away. A
    // hold at the top leaves it there; a scrollTo there at all would be clamped to 0 by Fabric, folding the title.
    page.overflow = false;
    slide([[65, 65], [65, -300]], { scrolled: -96 });
    expect(offset.current).toBe(-96);
    runFrames(5);
    expect(page.scrollTo).not.toHaveBeenCalled();
    expect(offset.current).toBe(-96);
  });
  it("stops scrolling when Select ends mid-scroll, before scrolling again", () => {
    mount();
    slide([[65, 65], [65, 400]]);
    runFrames(2);
    on = false;
    act(() => renderer!.update(draw()));
    const scrolls = page.scrollTo.mock.calls.length;
    runFrames(3);
    expect(page.scrollTo.mock.calls.length).toBe(scrolls);
    expect(holds.at(-1)).toBe(false);
  });
  it("lets the page scroll again at once when Select ends with a finger held mid-grid", () => {
    mount();
    slide([[65, 65], [200, 200]]);
    expect(holds).toEqual([true]);
    on = false;
    act(() => renderer!.update(draw()));
    // No frame is queued mid-grid, and the gesture's own cancel hasn't arrived: Select ending lets go by itself.
    expect(holds).toEqual([true, false]);
  });
  it("leaves no scrolling running when the grid goes away mid-drag", () => {
    mount();
    slide([[65, 65], [65, 400]]);
    runFrames(2);
    const scrolls = page.scrollTo.mock.calls.length;
    act(() => renderer!.unmount());
    renderer = undefined;
    expect(mock.frames.size).toBe(0);
    runFrames(3);
    expect(page.scrollTo.mock.calls.length).toBe(scrolls);
    expect(holds).toEqual([true, false]);
  });
});
