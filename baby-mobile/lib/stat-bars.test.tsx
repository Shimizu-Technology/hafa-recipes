import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ fontScale: 1 }));
import type { Bar } from "../components/stat-bars";

vi.mock("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", useWindowDimensions: () => ({ fontScale: m.fontScale }), useColorScheme: () => "dark" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path" }));
vi.mock("../components/ui", () => ({ fonts: {}, useColors: () => ({ text: "#F3E9E2", muted: "#B5A39A", outline: "rgba(243,233,226,0.22)", accentTint: "#3A2A23" }) }));
import { StatBars } from "../components/stat-bars";

const bar = (key: string, count: number): Bar => ({ key, labels: [key, ""], values: [count], cap: String(count), spoken: key, partial: false });
const bars = [bar("night", 0), bar("morning", 2), bar("evening", 1)];
const scrollToEnd = vi.fn(), onOpen = vi.fn();
let screen: ReactTestRenderer | undefined;
async function mount(props: Partial<React.ComponentProps<typeof StatBars>> = {}) {
  await act(async () => { screen = create(<StatBars bars={bars} colors={["#E0A894"]} onOpen={onOpen} {...props} />, { createNodeMock: () => ({ scrollToEnd }) }); });
  // Content arrives: the only time the chart may move itself.
  await act(async () => screen!.root.find(n => String(n.type) === "ScrollView").props.onContentSizeChange(300, 100));
}
const presses = () => screen!.root.findAll(n => String(n.type) === "Pressable");
const cue = () => screen!.root.findAll(n => String(n.type) === "View" && n.props.pointerEvents === "none");
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); scrollToEnd.mockClear(); onOpen.mockClear(); });
afterEach(async () => { await act(async () => screen?.unmount()); screen = undefined; vi.unstubAllGlobals(); m.fontScale = 1; });

it("keeps Stats' bars as they were when nothing can be selected", async () => {
  await mount();
  expect(presses().map(p => [p.props.accessibilityHint, p.props.accessibilityState])).toEqual([
    ["Opens this day", undefined], ["Opens this day", undefined], ["Opens this day", undefined]]);
  expect(cue()).toHaveLength(0);
  expect(scrollToEnd).toHaveBeenCalledWith({ animated: false });
});

it("marks the selected bar for VoiceOver and the eye, even at 0, and starts from the left", async () => {
  await mount({ hint: "Shows this time’s logs below", selectedHint: "Hides this time’s logs", selected: "night", fromStart: true });
  expect(presses().map(p => [p.props.accessibilityHint, p.props.accessibilityState.selected])).toEqual([
    ["Hides this time’s logs", true], ["Shows this time’s logs below", false], ["Shows this time’s logs below", false]]);
  // A tinted, outlined column behind the 0-count bar, from the theme.
  expect(cue()).toHaveLength(1);
  expect(cue()[0].props.style).toMatchObject({ left: 2, backgroundColor: "#3A2A23", borderColor: "rgba(243,233,226,0.22)", borderWidth: 1 });
  expect(scrollToEnd).not.toHaveBeenCalled();
  await act(async () => presses()[0].props.onPress());
  expect(onOpen).toHaveBeenCalledWith("night");
});

it("draws no cue when the selection is cleared", async () => {
  await mount({ hint: "Shows this time’s logs below", selectedHint: "Hides this time’s logs", selected: "", fromStart: true });
  expect(cue()).toHaveLength(0);
  expect(presses().every(p => p.props.accessibilityHint === "Shows this time’s logs below" && p.props.accessibilityState.selected === false)).toBe(true);
});

const fortnight = Array.from({ length: 14 }, (_, i) => ({ key: `d${i}`, labels: ["Mon", `Dec ${i + 1}`] as [string, string], values: [i], cap: String(i), spoken: "x", partial: false }));
async function slot(fontScale: number, width: number) {
  m.fontScale = fontScale;
  await act(async () => { screen = create(<StatBars bars={fortnight} colors={["#000"]} onOpen={() => undefined} top={40} />); });
  await act(async () => screen!.root.findAll(n => typeof n.props.onLayout === "function")[0].props.onLayout({ nativeEvent: { layout: { width } } }));
  return screen!.root.findAll(n => n.props.accessibilityHint === "Opens this day")[0].props.style({ pressed: false }).width as number;
}

it("fills a scrolling chart with whole days, so no label is cut at its edge at any text size", async () => {
  for (const [fontScale, shown] of [[1, 7], [1.5, 5], [2, 3], [3, 3]]) {
    const width = await slot(fontScale, 335);
    expect(width * shown).toBeCloseTo(335);
    expect(width).toBeGreaterThanOrEqual(44 * Math.min(fontScale, 2));
    await act(async () => screen!.unmount());
  }
});
it("scales its bars to a shared top", async () => {
  await slot(1, 335);
  const heights = screen!.root.findAll(n => String(n.type) === "Path").map(n => n.props.d as string);
  // The tallest day, 13, reaches about a third of the plot when the shared top is 40.
  expect(heights).toHaveLength(13);
  // The path climbs to its 4pt rounded top and back down to the baseline.
  const [top, bottom] = heights[12].match(/V([\d.]+)/g)!.map(v => Number(v.slice(1)));
  expect(bottom - top + 4).toBeCloseTo(88 * 13 / 40);
});
