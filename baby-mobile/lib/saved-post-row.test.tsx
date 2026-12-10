import React from "react";
import { act, create } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
const scale = vi.hoisted(() => ({ font: 1 }));
vi.mock("react-native", () => ({ Pressable: "Pressable", View: "View", Text: "Text", useWindowDimensions: () => ({ fontScale: scale.font }) }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("@/lib/source-title", () => import("./source-title"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("../components/ui", () => ({ Copy: "Copy", Icon: "Icon", PressTarget: "Pressable", fonts: { displayItalic: "italic" }, radii: { thumb: 14 }, typeScale: {},
  useColors: () => ({ tile: "#eee", border: "#ddd", placeholder: "blush", placeholderInk: "clay" }) }));
import { router } from "expo-router";
import { SavedPostRow, SavedSelection } from "../components/saved-post-row";
import { optimisticRecord } from "./models";
const row = optimisticRecord({ id: "post", kind: "source", title: "Packing a diaper bag", body: "", child_id: null,
  occurred_at: "2026-10-30T00:00:00Z", data: { status: "ready", platform: "instagram", creator: "Example parent" } });
afterEach(() => vi.unstubAllGlobals());
const monogram = (renderer: ReturnType<typeof create>) => renderer.root.findAll(n => String(n.type) === "Text").map(n => n.props.children);
it("shows a blush cover with the italic title, the platform and known creator without a redundant ready line", async () => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(<SavedPostRow record={row} pending={false} />); });
  expect(monogram(renderer)).toEqual(["Packing a diaper bag"]);
  const copy = renderer.root.findAll(n => String(n.type) === "Copy");
  expect(copy.some(n => JSON.stringify(n.props.children).includes("Example parent"))).toBe(true);
  expect(copy.some(n => n.props.children === "Ready to read")).toBe(false);
  await act(async () => { renderer.update(<SavedPostRow record={{ ...row, data: { ...row.data, thumbnail_url: "https://example.com/thumbnail.jpg" } }} pending />); });
  expect(renderer.root.findAll(n => String(n.type) === "Image")).toHaveLength(1);
  // The cover stays under the photo while it loads, and takes over if it fails.
  expect(monogram(renderer)).toEqual(["Packing a diaper bag"]);
  await act(async () => renderer.root.findByType("Image" as React.ElementType).props.onError());
  expect(renderer.root.findAll(n => String(n.type) === "Image")).toHaveLength(0);
  expect(monogram(renderer)).toEqual(["Packing a diaper bag"]);
  expect(renderer.root.findAll(n => String(n.type) === "Copy").some(n => n.props.children === "Saved on this device")).toBe(true);
  await act(async () => renderer.unmount());
});


it.each([
  ["failed", "Couldn’t organize · Review", "error"],
  ["queued", "Waiting to organize…", "muted"],
  ["processing", "Organizing…", "muted"],
  ["incomplete", "Couldn’t read everything · Open to retry", "muted"],
  ["cancelled", "Organizing stopped", "muted"],
])("keeps %s visible as the row's single status line and opens its saved original", async (status, label, tone) => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(<SavedPostRow record={{ ...row, data: { ...row.data, status } }} pending={false} />); });
  const copy = renderer.root.findAll(n => String(n.type) === "Copy");
  expect(copy).toHaveLength(2);
  expect(copy[1].props).toMatchObject({ children: label, kind: "small", tone, lines: 1 });
  const target = renderer.root.findByType("Pressable" as React.ElementType);
  expect(target.props.accessibilityLabel).toContain("Example parent");
  await act(async () => target.props.onPress());
  expect(router.push).toHaveBeenLastCalledWith({ pathname: "/record/[id]", params: { id: "post" } });
  await act(async () => renderer.unmount());
});

it("stacks the thumbnail above the text at accessibility sizes so long titles don't break mid-word", async () => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let renderer!: ReturnType<typeof create>;
  const style = () => renderer.root.findByType("Pressable" as React.ElementType).props.style({ pressed: false });
  await act(async () => { renderer = create(<SavedPostRow record={row} pending={false} />); });
  expect(style()).toMatchObject({ flexDirection: "row", alignItems: "flex-start", paddingHorizontal: 16, paddingVertical: 14 });
  scale.font = 3.1;
  await act(async () => { renderer.update(<SavedPostRow record={{ ...row }} pending={false} />); });
  expect(style()).toMatchObject({ flexDirection: "column", alignItems: "flex-start" });
  scale.font = 1;
  await act(async () => renderer.unmount());
});

it("keeps list rows compact at the default size: two-line titles, one-line source", async () => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let renderer!: ReturnType<typeof create>;
  const title = "A long saved tip about preparing for the first weeks with a newborn and finding support";
  const creator = "A very long creator or publication name";
  await act(async () => { renderer = create(<SavedPostRow record={{ ...row, title, data: { ...row.data, creator } }} pending={false} />); });
  const copy = renderer.root.findAll(n => String(n.type) === "Copy");
  expect(copy[0].props.children).toBe(title);
  expect(copy[1].props.children).toContain(creator);
  expect(copy[0].props.lines).toBe(2);
  expect(copy[1].props.lines).toBe(1);
  // The full title and source stay available to VoiceOver.
  expect(renderer.root.findByType("Pressable" as React.ElementType).props.accessibilityLabel).toContain(title);
  await act(async () => renderer.unmount());
});

it("adds the summary's first sentence as a takeaway, and the timing as a pill beside the creator", async () => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let renderer!: ReturnType<typeof create>;
  const record = { ...row, data: { ...row.data, summary: "An L&D nurse packs a small bag. She skips the robe.", relevance: { pregnancy_week_min: 36 } } };
  await act(async () => { renderer = create(<SavedPostRow record={record} pending={false} />); });
  const copy = renderer.root.findAll(n => String(n.type) === "Copy").map(n => n.props.children);
  expect(copy).toEqual(["Packing a diaper bag", "An L&D nurse packs a small bag.", "Example parent"]);
  expect(renderer.root.findAll(n => n.props.label === "From 36 weeks")).toHaveLength(1);
  expect(renderer.root.findByType("Pressable" as React.ElementType).props.accessibilityLabel)
    .toBe("Packing a diaper bag. An L&D nurse packs a small bag. From 36 weeks. Example parent");
  // A status that matters goes beside the pill, which stays, so the row keeps its height (UI-07, #1009).
  const line = () => renderer.root.findAll(n => String(n.type) === "View" && n.props.style?.flexWrap === "wrap");
  await act(async () => renderer.update(<SavedPostRow record={{ ...record, data: { ...record.data, status: "processing" } }} pending={false} />));
  expect(renderer.root.findAll(n => n.props.label === "From 36 weeks")).toHaveLength(1);
  expect(line()).toHaveLength(1);
  expect(renderer.root.findAll(n => String(n.type) === "Copy").at(-1)!.props.children).toBe("Organizing…");
  await act(async () => renderer.update(<SavedPostRow record={record} pending />));
  expect(line()).toHaveLength(1);
  expect(renderer.root.findAll(n => String(n.type) === "Copy").at(-1)!.props.children).toBe("Saved on this device");
  await act(async () => renderer.unmount());
});

it("in Saved's Select, is a checkbox at its own size, ticked on its cover, and opens nothing (UI-07, #1009)", async () => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const toggle = vi.fn();
  vi.mocked(router.push).mockClear();
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(<SavedPostRow record={row} pending={false} />); });
  const target = () => renderer.root.findByType("Pressable" as React.ElementType);
  const { style, accessibilityLabel } = target().props;
  await act(async () => renderer.update(<SavedSelection.Provider value={{ selected: ["post"], toggle }}><SavedPostRow record={row} pending={false} /></SavedSelection.Provider>));
  expect(target().props).toMatchObject({ accessibilityRole: "checkbox", accessibilityState: { checked: true }, accessibilityLabel });
  expect(target().props.style({ pressed: false })).toEqual(style({ pressed: false }));
  expect(renderer.root.findAll(n => n.props.name === "checkmark-circle")).toHaveLength(1);
  await act(async () => target().props.onPress());
  expect(toggle).toHaveBeenCalledWith("post");
  expect(router.push).not.toHaveBeenCalled();
  await act(async () => renderer.unmount());
});
