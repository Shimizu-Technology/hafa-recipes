import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ fontScale: 1 }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", useWindowDimensions: () => ({ fontScale: m.fontScale }), useColorScheme: () => "light" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path" }));
vi.mock("../components/ui", () => ({ fonts: {}, useColors: () => ({ muted: "#999", text: "#000", outline: "#ccc" }) }));
import { StatBars } from "../components/stat-bars";

let screen: ReactTestRenderer;
afterEach(async () => { await act(async () => screen?.unmount()); vi.unstubAllGlobals(); m.fontScale = 1; });
const fortnight = Array.from({ length: 14 }, (_, i) => ({ key: `d${i}`, labels: ["Mon", `Dec ${i + 1}`] as [string, string], values: [i], cap: String(i), spoken: "x", partial: false }));
async function slot(fontScale: number, width: number) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  m.fontScale = fontScale;
  await act(async () => { screen = create(<StatBars bars={fortnight} colors={["#000"]} onOpen={() => undefined} top={40} />); });
  await act(async () => screen.root.findAll(n => typeof n.props.onLayout === "function")[0].props.onLayout({ nativeEvent: { layout: { width } } }));
  return screen.root.findAll(n => n.props.accessibilityHint === "Opens this day")[0].props.style({ pressed: false }).width as number;
}

it("fills a scrolling chart with whole days, so no label is cut at its edge at any text size", async () => {
  for (const [fontScale, shown] of [[1, 7], [1.5, 5], [2, 3], [3, 3]]) {
    const width = await slot(fontScale, 335);
    expect(width * shown).toBeCloseTo(335);
    expect(width).toBeGreaterThanOrEqual(44 * Math.min(fontScale, 2));
    await act(async () => screen.unmount());
  }
});
it("scales its bars to a shared top", async () => {
  await slot(1, 335);
  const heights = screen.root.findAll(n => String(n.type) === "Path").map(n => n.props.d as string);
  // The tallest day, 13, reaches about a third of the plot when the shared top is 40.
  expect(heights).toHaveLength(13);
  // The path climbs to its 4pt rounded top and back down to the baseline.
  const [top, bottom] = heights[12].match(/V([\d.]+)/g)!.map(v => Number(v.slice(1)));
  expect(bottom - top + 4).toBeCloseTo(88 * 13 / 40);
});
