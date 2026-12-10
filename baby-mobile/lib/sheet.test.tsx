import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({ insets: { top: 59, bottom: 34, left: 0, right: 0 }, announce: vi.fn() }));
vi.mock("react-native", () => ({ AccessibilityInfo: { announceForAccessibility: scope.announce }, KeyboardAvoidingView: "KeyboardAvoidingView", Modal: "Modal", Platform: { OS: "ios" }, Pressable: "Pressable", ScrollView: "ScrollView", View: "View" }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => scope.insets }));
vi.mock("../components/ui", () => ({ Copy: "Copy", Notice: "Notice", radii: { hero: 28 }, sectionHeadingLimit: 2.2, useColors: () => ({ scrim: "scrim", background: "paper" }) }));
const { Sheet, SheetProblem } = await import("../components/sheet");

let renderer: ReactTestRenderer | undefined;
const one = (type: string) => renderer!.root.findAll((n) => String(n.type) === type)[0]!;
const sheet = () => renderer!.root.findAll((n) => String(n.type) === "View" && n.props.accessibilityViewIsModal)[0]!;
const mount = (props: { busy?: boolean; onClose: () => void }) => act(async () => { renderer = create(<Sheet visible title="Record a shot" {...props}><SheetProblem>Add the shot’s name.</SheetProblem></Sheet>); });
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); scope.insets = { top: 59, bottom: 34, left: 0, right: 0 }; scope.announce.mockClear(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("closes on VoiceOver's escape, a tap above it and the system back, and on none of them while it's saving", async () => {
  const close = vi.fn();
  await mount({ onClose: close });
  sheet().props.onAccessibilityEscape();
  one("Pressable").props.onPress();
  one("Modal").props.onRequestClose();
  expect(close).toHaveBeenCalledTimes(3);
  close.mockClear();
  await act(async () => renderer!.update(<Sheet visible busy title="Record a shot" onClose={close} />));
  sheet().props.onAccessibilityEscape();
  one("Pressable").props.onPress();
  one("Modal").props.onRequestClose();
  expect(close).not.toHaveBeenCalled();
});

it("keeps the tap-above area from VoiceOver, which stays in the sheet", async () => {
  await mount({ onClose: vi.fn() });
  expect(one("Pressable").props).toMatchObject({ accessible: false, importantForAccessibility: "no", accessibilityElementsHidden: true });
  expect(sheet().props.accessibilityViewIsModal).toBe(true);
});

it("keeps clear of the notch, the Dynamic Island and the sides in landscape", async () => {
  scope.insets = { top: 59, bottom: 21, left: 47, right: 47 };
  await mount({ onClose: vi.fn() });
  expect(one("KeyboardAvoidingView").props.style).toMatchObject({ paddingTop: 59, paddingLeft: 47, paddingRight: 47 });
});

it("reads a problem out when it appears, and draws nothing without one", async () => {
  await mount({ onClose: vi.fn() });
  const live = renderer!.root.findAll((n) => String(n.type) === "View" && n.props.accessibilityLiveRegion === "polite");
  expect(live).toHaveLength(1);
  expect(live[0].findByType("Notice" as React.ElementType).props).toMatchObject({ error: true, children: "Add the shot’s name." });
  await act(async () => renderer!.update(<SheetProblem>{""}</SheetProblem>));
  expect(renderer!.toJSON()).toBeNull();
});

it("announces a problem to VoiceOver when it appears or changes, once each, and stays quiet without one", async () => {
  await mount({ onClose: vi.fn() });
  expect(scope.announce).toHaveBeenCalledExactlyOnceWith("Add the shot’s name.");
  await act(async () => renderer!.update(<Sheet visible title="Record a shot" onClose={vi.fn()}><SheetProblem>Add the shot’s name.</SheetProblem></Sheet>));
  expect(scope.announce).toHaveBeenCalledTimes(1);
  await act(async () => renderer!.update(<Sheet visible title="Record a shot" onClose={vi.fn()}><SheetProblem>That didn’t save. Try again.</SheetProblem></Sheet>));
  expect(scope.announce).toHaveBeenLastCalledWith("That didn’t save. Try again.");
  scope.announce.mockClear();
  await act(async () => renderer!.update(<SheetProblem>{""}</SheetProblem>));
  expect(scope.announce).not.toHaveBeenCalled();
});
