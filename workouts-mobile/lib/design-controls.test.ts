vi.mock("@/components/workout-art", () => ({ WorkoutArt: "WorkoutArt" }));
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { light } from "../constants/theme";
const f = vi.hoisted(() => ({ reduced: false, fontScale: 1, timing: vi.fn() }));
vi.mock("react-native", () => {
  class Value { value: number; constructor(v: number) { this.value = v; } setValue(v: number) { this.value = v; } }
  return { View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", ActivityIndicator: "Spinner", TextInput: "Input", InputAccessoryView: "Accessory", Keyboard: {},
    Platform: { OS: "ios" }, useWindowDimensions: () => ({ width: 390, height: 844, fontScale: f.fontScale }), Easing: { bezier: () => "ease-out" },
    Animated: { Value, createAnimatedComponent: (c: unknown) => c, timing: (...args: unknown[]) => { f.timing(...args); return { start() {} }; } } };
});
vi.mock("../components/design/foundation", () => ({ useGroupedPage: () => false, Copy: "Copy", useColors: () => light, useSurface: () => "surface", useReducedMotion: () => f.reduced, haptics: { tick() {} } }));
vi.mock("../components/account-identity", () => ({ useAccountIdentity: () => ({}) }));
vi.mock("@expo/vector-icons/Ionicons", () => ({ default: "Icon" }));
vi.mock("expo-router", () => ({ router: {} }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Defs: "Defs", LinearGradient: "LinearGradient", Rect: "Rect", Stop: "Stop" }));
vi.mock("expo-glass-effect", () => ({ GlassView: "GlassView" }));
vi.mock("@/components/ui", () => ({ Copy: "Copy", Button: "Button", MediaCard: "MediaCard", useColors: () => light, useReducedMotion: () => false }));
import { LibraryCard } from "../components/library-card";
import { DiscoverGridCard } from "../components/discover-grid-card";
import { DiscoverCardView } from "../components/discover-card";
import type { DiscoverCard } from "./discover";
import { AccountButton, Button, ButtonRow, Choice, HeaderButton, Segmented, Field, Chip, SearchField } from "../components/design/controls";
let view: ReactTestRenderer | undefined;
beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; f.reduced = false; f.fontScale = 1; f.timing.mockClear(); });
afterEach(() => { act(() => view?.unmount()); });
it.each([undefined, null, { execution: { mode: "emom" as const, interval_seconds: 60, intervals: 20, rotation: null }, exercises: [] }])(
  "Discover grid chip and list metadata use format %s with the duration fallback", format => {
    const card: DiscoverCard = { id: "d", title: "Legs", kind: "session", estimated_minutes: 35, format,
      equipment_required: [], equipment_optional: [], block_count: 1, exercise_count: 2, source_url: null,
      source_platform: null, source_creator: null, thumbnail_url: null, published_at: null,
      contributor: { contributor_id: "c", display_name: "Kai" }, is_owner: false, saved_workout_id: null };
    const expected = format ? "EMOM 20" : "35 min";
    act(() => { view = create(createElement(DiscoverGridCard, { card, onPress() {} })); });
    expect(view!.root.findByType("WorkoutArt" as never).props.meta).toBe(expected);
    expect(view!.root.findByType("WorkoutArt" as never).props.blocks).toEqual(format ? [format] : undefined);
    expect(view!.root.findByType("Pressable" as never).props.accessibilityLabel).toContain(expected);
    act(() => { view!.update(createElement(DiscoverCardView, { card, onPress() {} })); });
    const media = view!.root.findByType("MediaCard" as never);
    expect(media.props.meta).toBe(`${expected} · 2 exercises · Shared by Kai`);
    expect(media.props.accessibilityLabel).toContain(expected);
  });
it("distinguishes exclusive radio choices from independent checkboxes", () => {
  act(() => { view = create(createElement(Choice, { label: "Ready", role: "radio", selected: true, onPress() {} })); });
  expect(view!.root.findByType("Pressable" as never).props).toMatchObject({ accessibilityRole: "radio", accessibilityState: { checked: true } });
  act(() => { view!.update(createElement(Choice, { label: "Consent", selected: false, onPress() {} })); });
  expect(view!.root.findByType("Pressable" as never).props.accessibilityRole).toBe("checkbox");
});
it("gives Choice opacity feedback without movement under Reduce Motion", () => {
  f.reduced = true;
  act(() => { view = create(createElement(Choice, { label: "Ready", selected: false, onPress() {} })); });
  const press = view!.root.findByType("Pressable" as never);
  press.props.onPressIn();
  expect(press.props.style.opacity.value).toBe(0.8);
  expect(press.props.style.transform[0].scale.value).toBe(1);
  press.props.onPressOut(); expect(press.props.style.opacity.value).toBe(1);
});
it("makes each segment responsive to press with its radio checked state", () => {
  act(() => { view = create(createElement(Segmented, { label: "Unit", value: "kg", options: [{ value: "kg", label: "kg" }, { value: "lb", label: "lb" }], onChange() {} })); });
  const items = view!.root.findAllByType("Pressable" as never);
  expect(items.map(item => item.props.accessibilityState.checked)).toEqual([true, false]);
  items[1].props.onPressIn(); expect(f.timing).toHaveBeenCalled();
});
it("keeps each segment label on one line, shrinking it instead of breaking a word", () => {
  act(() => { view = create(createElement(Segmented, { label: "Show", value: "all", options: [{ value: "all", label: "All" }, { value: "collections", label: "Collections" }], onChange() {} })); });
  const labels = view!.root.findAllByType("Copy" as never).filter(item => item.props.children === "Collections");
  expect(labels).toHaveLength(1);
  expect(labels[0].props.fit).toBe(true);
});
it("sizes every segment label to the widest one so the selected segment never outgrows its neighbours", () => {
  act(() => { view = create(createElement(Segmented, { label: "Show", value: "all", options: [
    { value: "all", label: "All" }, { value: "programs", label: "Programs" }, { value: "collections", label: "Collections" }], onChange() {} })); });
  const sizes = () => view!.root.findAllByType("Copy" as never).map(item => item.props.style?.fontSize);
  expect(sizes()).toEqual([undefined, undefined, undefined]); // unmeasured: full size, `fit` as the fallback
  const track = view!.root.findByProps({ accessibilityRole: "radiogroup" });
  act(() => track.props.onLayout({ nativeEvent: { layout: { width: 300 } } }));
  const measurers = view!.root.findAllByType("Text" as never);
  expect(measurers).toHaveLength(3);
  expect(measurers[0].props.style).toMatchObject({ fontFamily: "BarlowCondensed_700Bold", textTransform: "uppercase", letterSpacing: 0.25 });
  const natural = [24, 70, 150];
  act(() => measurers.forEach((node, i) => node.props.onLayout({ nativeEvent: { layout: { width: natural[i] } } })));
  const [all, programs, collections] = sizes();
  expect(all).toBe(programs);
  expect(programs).toBe(collections);
  expect(collections).toBeLessThan(15);
  expect(collections).toBeGreaterThan(7.5);
});
it("keeps full-size labels when the widest one fits, and re-measures when the text size changes", () => {
  const options = [{ value: "all", label: "All" }, { value: "programs", label: "Programs" }];
  act(() => { view = create(createElement(Segmented, { label: "Show", value: "all", options, onChange() {} })); });
  act(() => view!.root.findByProps({ accessibilityRole: "radiogroup" }).props.onLayout({ nativeEvent: { layout: { width: 300 } } }));
  act(() => view!.root.findAllByType("Text" as never).forEach((node, i) => node.props.onLayout({ nativeEvent: { layout: { width: [24, 70][i] } } })));
  expect(view!.root.findAllByType("Copy" as never).map(item => item.props.style?.fontSize)).toEqual([undefined, undefined]);
  f.fontScale = 3;
  act(() => view!.update(createElement(Segmented, { label: "Show", value: "all", options, onChange() {} })));
  // Old widths are discarded until the labels are measured at the new size.
  expect(view!.root.findAllByType("Copy" as never).map(item => item.props.style?.fontSize)).toEqual([undefined, undefined]);
  act(() => view!.root.findAllByType("Text" as never).forEach((node, i) => node.props.onLayout({ nativeEvent: { layout: { width: [72, 210][i] } } })));
  const sizes = view!.root.findAllByType("Copy" as never).map(item => item.props.style?.fontSize);
  expect(sizes[0]).toBe(sizes[1]);
  expect(sizes[0]).toBeLessThan(15);
});
it("keeps disabled button text readable and explains a material blocker", () => {
  act(() => { view = create(createElement(Button, { title: "Log set", disabled: true, disabledReason: "Resume to log this set.", onPress() {} })); });
  const press = view!.root.findByType("Pressable" as never);
  expect(press.props.style.opacity.value).toBe(1);
  expect(press.props.accessibilityHint).toBe("Resume to log this set.");
  expect(view!.root.findAllByType("Copy" as never).map(item => item.props.children)).toContain("Resume to log this set.");
  // Muted reads as disabled and still clears 4.5:1 on the sunken fill.
  expect(view!.root.findAllByType("Copy" as never)[0].props.color).toBe(light.muted);
});

it("keeps a 1pt border enabled and disabled, so disabling a button never changes its height (UI-07)", () => {
  const border = (disabled: boolean) => {
    act(() => { view = create(createElement(Button, { title: "Undo", variant: "secondary", disabled, onPress() {} })); });
    const style = view!.root.findByType("Pressable" as never).props.style;
    return style.borderWidth;
  };
  expect(border(false)).toBe(1);
  expect(border(true)).toBe(1);
});

it("keeps a fitted label on one line at a large text size, so a longer label never makes the button taller (UI-07)", () => {
  f.fontScale = 3;
  const render = (title: string, fit: boolean) => {
    act(() => { view = create(createElement(Button, { title, fit, disabled: true, onPress() {} })); });
    const label = view!.root.findAllByType("Copy" as never)[0].props;
    return { fit: label.fit, minHeight: view!.root.findByType("Pressable" as never).props.style.minHeight };
  };
  const running = render("Log set", true);
  const paused = render("Paused · resume to log", true);
  expect(paused).toEqual(running);
  expect(paused.fit).toBe(true);
  expect(render("Paused · resume to log", false).fit).toBe(false);
});

it("keeps coral for workout starts (play icon) and ink for setup calls to action", () => {
  const bg = (props: object) => {
    act(() => { view = create(createElement(Button, { onPress() {}, ...props } as never)); });
    const style = view!.root.findByType("Pressable" as never).props.style;
    return (Array.isArray(style) ? Object.assign({}, ...style.flat()) : style).backgroundColor;
  };
  expect(bg({ title: "Start workout", icon: "play" })).toBe(light.accent);
  expect(bg({ title: "Resume", icon: "play" })).toBe(light.accent);
  expect(bg({ title: "Start saving workouts" })).not.toBe(light.accent);
});

const flat = (style: unknown) => (Array.isArray(style) ? Object.assign({}, ...style.flat()) : style) as Record<string, unknown>;
it("gives every filled button the same height, radius and padding, whatever its variant or icon", () => {
  const look = (props: object) => {
    act(() => { view = create(createElement(Button, { title: "Go", onPress() {}, ...props } as never)); });
    const { minHeight, borderRadius, paddingHorizontal, alignSelf } = flat(view!.root.findByType("Pressable" as never).props.style);
    return { minHeight, borderRadius, paddingHorizontal, alignSelf };
  };
  const primary = look({});
  expect(primary).toMatchObject({ minHeight: 50, borderRadius: 12, alignSelf: "stretch" });
  for (const props of [{ variant: "secondary" }, { variant: "destructive" }, { variant: "accent" }, { variant: "ghost" }, { secondary: true, icon: "add" }, { busy: true }])
    expect(look(props)).toEqual(primary);
});
it("only a ghost button with inline is a lighter text button; inline never shrinks a filled button", () => {
  const look = (props: object) => {
    act(() => { view = create(createElement(Button, { title: "Go", onPress() {}, ...props } as never)); });
    const { minHeight, alignSelf } = flat(view!.root.findByType("Pressable" as never).props.style);
    return { minHeight, alignSelf };
  };
  expect(look({ variant: "ghost", inline: true })).toEqual({ minHeight: 44, alignSelf: "flex-start" });
  expect(look({ variant: "secondary", inline: true })).toEqual({ minHeight: 50, alignSelf: "stretch" });
});
describe("ButtonRow", () => {
  const row = (titles: Array<[string, string?]>, width: number) => {
    act(() => { view = create(createElement(ButtonRow, null, ...titles.map(([title, icon]) => createElement(Button, { key: title, title, icon: icon as never, onPress() {} })))); });
    act(() => view!.root.findAllByType("View" as never)[0].props.onLayout({ nativeEvent: { layout: { width } } }));
    const container = view!.root.findAllByType("View" as never)[0];
    // In a row each button sits in a cell that carries the equal-width flex; stacked, the button itself stretches.
    const cells = view!.root.findAllByType("Pressable" as never).map(node => {
      let cell: ReactTestRenderer["root"] | null = node.parent;
      while (cell && (cell.type as unknown) !== "View") cell = cell.parent;
      const style: Record<string, unknown> = { ...flat(node.props.style) };
      return { ...style, flex: cell && cell !== container ? flat(cell.props.style).flex : undefined } as Record<string, unknown>;
    });
    return { direction: flat(container.props.style).flexDirection, cells };
  };
  it("puts short labels side by side in equal-width cells", () => {
    const { direction, cells } = row([["Skip set", "close"], ["Undo", "arrow-undo-outline"]], 326);
    expect(direction).toBe("row");
    expect(cells.map(cell => [cell.flex, cell.minHeight])).toEqual([[1, 50], [1, 50]]);
  });
  it("stacks three labelled buttons on a phone, where each cell would be about 100pt", () => {
    expect(row([["Paste", "clipboard-outline"], ["Screenshots", "images-outline"], ["PDF", "document-attach-outline"]], 326).direction).toBe("column");
  });
  it("stacks at full width when a label would not fit one line", () => {
    const { direction, cells } = row([["Choose screenshots", "images-outline"], ["Take a photo", "camera-outline"]], 326);
    expect(direction).toBe("column");
    expect(cells.every(cell => cell.flex === undefined && cell.alignSelf === "stretch" && cell.minHeight === 50)).toBe(true);
  });
  it("keeps a disabled button's explanation inside its own cell", () => {
    act(() => { view = create(createElement(ButtonRow, null,
      createElement(Button, { key: "a", title: "Save", disabled: true, disabledReason: "Add a title first", onPress() {} }),
      createElement(Button, { key: "b", title: "Undo", variant: "secondary", onPress() {} }))); });
    act(() => view!.root.findAllByType("View" as never)[0].props.onLayout({ nativeEvent: { layout: { width: 326 } } }));
    const container = view!.root.findAllByType("View" as never)[0];
    expect(flat(container.props.style).flexDirection).toBe("row");
    const cells = container.findAllByType("View" as never).filter(node => node !== container);
    expect(cells).toHaveLength(2);
    expect(cells.map(cell => flat(cell.props.style).flex)).toEqual([1, 1]);
    expect(cells[0].findAllByType("Copy" as never).map(node => node.props.children)).toContain("Add a title first");
  });
  it("stacks equal pairs at larger text instead of squeezing the labels", () => {
    expect(row([["Keep it"], ["Remove"]], 326).direction).toBe("row");
    f.fontScale = 2.35;
    expect(row([["Keep it"], ["Remove"]], 326).direction).toBe("column");
  });
});

it("compact search keeps its accessible name without a duplicate visible label", async () => {
  await act(async () => { view = create(createElement(Field, { label: "Search Discover", hideLabel: true, value: "", onChange() {}, placeholder: "Search workouts or creators" })); });
  expect(view!.root.findByType("Input" as never).props.accessibilityLabel).toBe("Search Discover");
  expect(view!.root.findAllByType("Copy" as never)).toHaveLength(0);
});
it("exclusive people filters expose radio semantics and selected state", async () => {
  await act(async () => { view = create(createElement(Chip, { label: "Leon", role: "radio", selected: true, onPress() {} })); });
  const button = view!.root.findByType("Pressable" as never);
  expect(button.props.accessibilityRole).toBe("radio");
  expect(button.props.accessibilityState.checked).toBe(true);
});

it("exposes independent chips as checked controls in native and browser accessibility trees", () => {
  act(() => { view = create(createElement(Chip, { label: "Dumbbell", selected: true, onPress() {} })); });
  const chip = view!.root.findByType("Pressable" as never);
  expect(chip.props.accessibilityRole).toBe("checkbox");
  expect(chip.props.accessibilityState.checked).toBe(true);
  expect(chip.props["aria-checked"]).toBe(true);
  expect(chip.props["aria-pressed"]).toBeUndefined();
});

it("keeps a toggle chip the same width when it is checked (UI-07)", () => {
  const width = (selected: boolean, icon?: string) => {
    act(() => { view = create(createElement(Chip, { label: "Dumbbell", selected, icon: icon as never, onPress() {} })); });
    const chip = view!.root.findByType("Pressable" as never);
    const icons = chip.findAllByType("Icon" as never).length;
    // Label width is the same in both states; compare padding plus the 16pt icon and 6pt gap for each icon shown.
    return chip.props.style[0].paddingHorizontal * 2 + icons * (16 + 6);
  };
  expect(width(true)).toBe(width(false));
  expect(width(true, "barbell-outline")).toBe(width(false, "barbell-outline"));
});

it("photo cards keep one credit line and a separate accessible save action", () => {
  const save = vi.fn(), open = vi.fn(), stopPropagation = vi.fn();
  act(() => { view = create(createElement(LibraryCard, { view: "grid", title: "Morning strength", meta: "20 min", creator: "Kai", origin: "Saved from Instagram", image: "https://example.test/cover.jpg", icon: "barbell-outline", favorite: true, badge: "Check details", onPress: open, save: { saved: false, busy: false, onPress: save } })); });
  const words = view!.root.findAllByType("Copy" as never).map(node => node.props.children);
  expect(words).toEqual(["20 min", "Morning strength", "Kai · Instagram"]);
  const bookmark = view!.root.findAllByType("Pressable" as never).find(node => node.props.accessibilityLabel === "Save Morning strength")!;
  expect(bookmark.props.accessibilityState).toMatchObject({ disabled: false, selected: false });
  act(() => bookmark.props.onPress({ stopPropagation }));
  expect(save).toHaveBeenCalledTimes(1); expect(stopPropagation).toHaveBeenCalledTimes(1); expect(open).not.toHaveBeenCalled();
});

it("keeps creator credits outside the rounded photo mask at normal text and AX5", () => {
  for (const scale of [1, 3.1]) {
    f.fontScale = scale;
    act(() => { view = create(createElement(LibraryCard, { view: "grid", title: "Strength", meta: "20 min", creator: "Kai Rivera", icon: "barbell-outline", favorite: false, onPress() {} })); });
    const card = view!.root.findByType("Pressable" as never);
    expect(card.props.style.overflow).not.toBe("hidden");
    const credit = view!.root.findAllByType("Copy" as never).find(node => node.props.children === "Kai Rivera")!;
    expect(credit).toBeDefined();
    expect(credit.parent!.props.style.overflow).not.toBe("hidden");
    expect(view!.root.findAllByType("View" as never).filter(node => node.props.style?.overflow === "hidden")).toHaveLength(1);
    act(() => view!.unmount());
  }
});
it("places list duration beside the fixed thumbnail so AX5 text can grow", () => {
  f.fontScale = 3.1;
  act(() => { view = create(createElement(LibraryCard, { view: "list", title: "Strength", meta: "120 min", creator: "Kai Rivera", icon: "barbell-outline", favorite: false, onPress() {} })); });
  expect(view!.root.findAllByType("GlassView" as never)).toHaveLength(0);
  const duration = view!.root.findAllByType("Copy" as never).find(node => node.props.children === "120 min")!;
  expect(duration.parent!.props.style).toMatchObject({ flex: 1, minWidth: 0 });
  expect(duration.props.numberOfLines).toBeUndefined();
  expect(view!.root.findByType("Pressable" as never).props.accessibilityLabel).toContain("120 min");
});

import { FilterButton, ChipRow } from "../components/design/controls";
it("shows a filter count as an accent badge and says it to VoiceOver", () => {
  const onPress = vi.fn();
  act(() => { view = create(createElement(FilterButton, { count: 0, onPress })); });
  // A 44pt target around the 40pt circle (the search row is only 40pt tall, so hitSlop wouldn't reach).
  expect(view!.root.findByType("Pressable" as never).props).toMatchObject({ accessibilityLabel: "Filter", style: { width: 44, height: 44 } });
  expect(view!.root.findByType("Pressable" as never).findAllByType("View" as never)[0].props.style).toMatchObject({ width: 40, height: 40, backgroundColor: light.sunken });
  expect(view!.root.findAllByType("Text" as never)).toHaveLength(0);
  act(() => { view!.update(createElement(FilterButton, { count: 2, onPress })); });
  const button = view!.root.findByType("Pressable" as never);
  expect(button.props.accessibilityLabel).toBe("Filter, 2 on");
  expect(view!.root.findByType("Copy" as never).props.children).toBe(2);
  act(() => button.props.onPress()); expect(onPress).toHaveBeenCalledOnce();
});
it("draws chips with a shape: tonal when off, ink-filled when on, 36pt with a 44pt reach", () => {
  act(() => { view = create(createElement(ChipRow, { label: "Filters" }, createElement(Chip, { label: "Needs info · 2", onPress() {} }),
    createElement(Chip, { label: "Favorites", role: "button", trailingIcon: "close", selected: true, onPress() {} }))); });
  const [off, on] = view!.root.findAllByType("Pressable" as never);
  expect(off.props.style[0]).toMatchObject({ minHeight: 36, backgroundColor: light.sunken, borderRadius: 999 });
  expect(off.props.hitSlop).toBe(4);
  expect(on.props.style[0].backgroundColor).toBe(light.text);
  expect(on.props.accessibilityState).toEqual({ disabled: false });
  expect(view!.root.findByType("ScrollView" as never).props.horizontal).toBe(true);
});

it("header circles keep their 36pt (32pt avatar) look inside a full 44pt touch target", () => {
  // hitSlop can't reach past a 36pt header row, so the pressable itself must be 44pt.
  act(() => { view = create(createElement(HeaderButton, { icon: "share-outline", label: "Share", onPress() {} })); });
  const share = view!.root.findByType("Pressable" as never);
  expect(share.props.style).toMatchObject({ width: 44, height: 44 });
  expect(share.props.hitSlop).toBeUndefined();
  expect(share.findAllByType("View" as never)[0].props.style).toMatchObject({ width: 36, height: 36, borderRadius: 999 });
  act(() => { view!.update(createElement(AccountButton)); });
  const avatar = view!.root.findByType("Pressable" as never);
  expect(avatar.props.style).toMatchObject({ width: 44, height: 44 });
  expect(avatar.findAllByType("View" as never)[0].props.style).toMatchObject({ width: 32, height: 32 });
});

it("chips and segments keep their compact look but reach 44pt, with room in their parents for the reach", () => {
  const reach = (slop: number | { top?: number; bottom?: number }, size: number) =>
    size + (typeof slop === "number" ? 2 * slop : (slop.top ?? 0) + (slop.bottom ?? 0));
  act(() => { view = create(createElement(ChipRow, { label: "Filters" }, createElement(Chip, { label: "Needs info", onPress() {} }))); });
  const chip = view!.root.findByType("Pressable" as never);
  expect(chip.props.style[0].minHeight).toBe(36);
  expect(reach(chip.props.hitSlop, 36)).toBeGreaterThanOrEqual(44);
  expect(view!.root.findByType("ScrollView" as never).props.contentContainerStyle.paddingVertical).toBeGreaterThanOrEqual(chip.props.hitSlop);
  act(() => { view!.update(createElement(ChipRow, { wrap: true, label: "Time" }, createElement(Chip, { label: "Up to 15 min", onPress() {} }))); });
  const wrapped = view!.root.findAllByType("View" as never).find(node => node.props.style?.flexWrap === "wrap")!;
  expect(wrapped.props.style.paddingVertical).toBeGreaterThanOrEqual(view!.root.findByType("Pressable" as never).props.hitSlop);
  act(() => { view!.update(createElement(Segmented, { label: "Show", value: "all", options: [{ value: "all", label: "All" }, { value: "programs", label: "Programs" }], onChange() {} })); });
  const segment = view!.root.findAllByType("Pressable" as never)[0];
  expect(segment.props.style.minHeight).toBe(32);
  expect(reach(segment.props.hitSlop, 32)).toBeGreaterThanOrEqual(44);
  // The track pads 2pt; the outer wrapper holds the rest of the reach.
  const outer = view!.root.findAllByType("View" as never)[0];
  expect(outer.props.style.paddingVertical + 2).toBeGreaterThanOrEqual(segment.props.hitSlop.top);
});

it("fades the chip row's right edge only while more chips are off-screen to the right", () => {
  act(() => { view = create(createElement(ChipRow, { label: "Filters" }, createElement(Chip, { label: "Needs info", onPress() {} }))); });
  const scroll = () => view!.root.findByType("ScrollView" as never);
  const faded = () => view!.root.findAllByType("Svg" as never).length > 0;
  act(() => scroll().props.onLayout({ nativeEvent: { layout: { width: 370 } } }));
  act(() => scroll().props.onContentSizeChange(300, 44));
  expect(faded()).toBe(false); // everything fits
  act(() => scroll().props.onContentSizeChange(640, 44));
  expect(faded()).toBe(true); // chips continue past the edge
  act(() => scroll().props.onScroll({ nativeEvent: { contentOffset: { x: 270 } } }));
  expect(faded()).toBe(false); // scrolled to the end: the last chip is fully visible
});

it("remounts a search input when the system text size changes", () => {
  const props = { value: "squat", onChange() {}, placeholder: "Search", label: "Search" };
  act(() => { view = create(createElement(SearchField, props)); });
  const original = view!.root.findByType("Input" as never);
  f.fontScale = 2;
  act(() => view!.update(createElement(SearchField, props)));
  expect(view!.root.findByType("Input" as never)).not.toBe(original);
  expect(view!.root.findByType("Input" as never).props.value).toBe("squat");
});

it("re-measures the search field, filter chips and their scroller on every text-size change", () => {
  const props = { label: "Filters" };
  const chips = () => createElement(ChipRow, props, createElement(Chip, { label: "Needs info", onPress() {} }));
  f.fontScale = 1.3;
  act(() => { view = create(createElement("View" as never, null, createElement(SearchField, { value: "", onChange() {}, placeholder: "Search", label: "Search" }), chips())); });
  const scroller = () => view!.root.findByType("ScrollView" as never);
  const field = () => view!.root.findByType("Input" as never);
  const [firstScroller, firstField] = [scroller(), field()];
  // Two changes in a row, as when Dynamic Type is dragged through several steps.
  for (const scale of [1.6, 3.1]) {
    f.fontScale = scale;
    act(() => view!.update(createElement("View" as never, null, createElement(SearchField, { value: "", onChange() {}, placeholder: "Search", label: "Search" }), chips())));
    expect(scroller()).not.toBe(firstScroller);
    expect(field()).not.toBe(firstField);
  }
  expect(field().props.style.minHeight).toBe(Math.ceil(22 * 3.1) + 14);
});

it("reserves the format cover corner whenever a save or selection badge is shown", () => {
  const props = { view: "grid" as const, title: "Test", meta: "", icon: "barbell-outline" as const, favorite: false, onPress() {} };
  for (const extra of [{}, { selected: false }, { save: { saved: true, busy: false, onPress() {} } }]) {
    act(() => { view = create(createElement(LibraryCard, { ...props, ...extra })); });
    expect(view!.root.findByType("WorkoutArt" as never).props.cornerBadge).toBe(!!("selected" in extra || "save" in extra));
    act(() => view!.unmount());
  }
});
it("centres a manually scaled search text line beside the magnifier at AX3", () => {
  f.fontScale = 3.1;
  act(() => { view = create(createElement(SearchField, { value: "", onChange() {}, placeholder: "Search", label: "Search" })); });
  const input = view!.root.findByType("Input" as never);
  expect(input.props.allowFontScaling).toBe(false);
  expect(input.props.style).toMatchObject({ fontSize: 17 * 3.1, lineHeight: 22 * 3.1, textAlignVertical: "center" });
  expect(input.parent!.props.style.alignItems).toBe("center");
});

it("keeps the full accessible label on a visually shortened footer button", () => {
  act(() => { view = create(createElement(Button, { title: "Done", accessibilityLabel: "Done · minute 1", onPress() {} })); });
  expect(view!.root.findByType("Pressable" as never).props.accessibilityLabel).toBe("Done · minute 1");
});
