import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ tap: vi.fn(), frames: [] as (() => void)[] }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 47, right: 0, bottom: 34, left: 0 }) }));
vi.mock("@/components/ui", () => ({ tap: mock.tap }));
// The gesture as built: each setting kept, so a test can read it and play the finger through its callbacks.
vi.mock("react-native-gesture-handler", () => {
  const Pan = () => {
    const gesture: any = { set: {} };
    for (const name of ["runOnJS", "enabled", "activeOffsetX", "failOffsetY", "onStart", "onUpdate", "onFinalize"]) gesture[name] = (value: unknown) => { gesture.set[name] = value; return gesture; };
    return gesture;
  };
  return { Gesture: { Pan }, GestureDetector: "GestureDetector", GestureHandlerRootView: "GestureHandlerRootView" };
});
import { SelectDrag } from "../components/select-drag";
import { slop } from "./drag-select";

// 18 tiles, three across, 130 square on a 390-wide grid: six rows. The grid sits 300 down the page's content, under a
// 700-high window whose footer starts at 700.
const ids = Array.from({ length: 18 }, (_, n) => `t${n}`), size = 130, gridInContent = 300;
let renderer: ReactTestRenderer | undefined, picked: string[] = [], offset = { current: 0 }, page: any;
const scroller = () => ({ current: page }), cover = { current: { measureInWindow: (done: any) => done(0, 700, 390, 144) } } as any;
function mount(on = true) {
  const draw = () => <SelectDrag on={on} ids={ids} picked={picked} choosable={(id) => id !== "t4"} onPick={(next) => { picked = next; renderer?.update(draw()); }}
    scroller={scroller()} offset={offset} cover={cover}><></></SelectDrag>;
  act(() => { renderer = create(draw(), { createNodeMock: () => ({ measureLayout: (_to: unknown, done: any) => done(0, gridInContent) }) }); });
  act(() => { renderer!.root.findByType("View" as any).props.onLayout({ nativeEvent: { layout: { width: size * 3, height: size * 6 } } }); });
}
const gesture = () => renderer!.root.findByType("GestureDetector" as any).props.gesture;
/** A finger at (x, y) on the grid, with the page scrolled to `scrolled`, `from` where it went down. */
const at = (x: number, y: number, from = { x, y }, scrolled = offset.current) =>
  ({ x, y, translationX: x - from.x, translationY: y - from.y, absoluteX: x, absoluteY: gridInContent - scrolled + y });
function slide(points: [number, number][], scrolled = offset.current) {
  const from = { x: points[0][0], y: points[0][1] }, g = gesture();
  act(() => g.set.onStart(at(points[0][0] + slop + 2, points[0][1], from, scrolled)));
  for (const [x, y] of points.slice(1)) act(() => g.set.onUpdate(at(x, y, from, scrolled)));
}
const runFrames = (n: number) => { for (let i = 0; i < n; i++) { const frame = mock.frames.shift(); if (frame) act(frame); } };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (frame: () => void) => mock.frames.push(frame));
  vi.stubGlobal("cancelAnimationFrame", () => { mock.frames.length = 0; });
  mock.tap.mockClear(); mock.frames = []; picked = []; offset = { current: 0 };
  // The page fills the window; as Screen's onScrollY would, each scroll says where it went.
  page = { scrollTo: vi.fn(({ y }: { y: number }) => { offset.current = y; }), getInnerViewRef: () => "content",
    getNativeScrollRef: () => ({ measureInWindow: (done: any) => done(0, 0, 390, 844) }) };
});
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

describe("Slide to select in the album (Leon, Dec 11)", () => {
  it("starts only sideways: up or down first fails it, so the page scrolls; and only in Select", () => {
    mount();
    expect(gesture().set).toMatchObject({ runOnJS: true, enabled: true, activeOffsetX: [-slop, slop], failOffsetY: [-slop, slop] });
    act(() => renderer!.unmount());
    mount(false);
    expect(gesture().set.enabled).toBe(false);
    // Even if a finger got through, nothing is picked outside Select.
    slide([[65, 65], [195, 65], [325, 195]]);
    expect(picked).toEqual([]);
    expect(mock.tap).not.toHaveBeenCalled();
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
  it("held near the bottom, scrolls the page and keeps picking under the finger; it stops when she lets go", () => {
    mount();
    // Down to row 3 with the finger 10 above the footer: deep in the bottom edge.
    slide([[65, 65], [65, 390]]);
    expect(picked).toEqual(ids.slice(0, 10).filter((id) => id !== "t4"));
    runFrames(30);
    expect(page.scrollTo).toHaveBeenCalledWith({ y: expect.any(Number), animated: false });
    expect(offset.current).toBeGreaterThan(300);
    // The grid moved up under the still finger, so the rows it now covers are picked.
    expect(picked).toContain("t15");
    act(() => gesture().set.onFinalize());
    const scrolls = page.scrollTo.mock.calls.length;
    runFrames(5);
    expect(page.scrollTo.mock.calls.length).toBe(scrolls);
  });
  it("doesn't scroll in the middle, and finds where a page resting under a large title is before it scrolls up", () => {
    mount();
    slide([[65, 260], [195, 260]]);
    runFrames(3);
    expect(page.scrollTo).not.toHaveBeenCalled();
    act(() => gesture().set.onFinalize());
    // Resting under a large title, the page is at -96 though nothing has said so: the finger's place gives it away, and a
    // hold at the top never pulls it down to 0.
    slide([[65, 65], [65, -300]], -96);
    expect(offset.current).toBe(-96);
    runFrames(3);
    for (const [to] of page.scrollTo.mock.calls) expect(to.y).toBeLessThanOrEqual(-96);
  });
});
