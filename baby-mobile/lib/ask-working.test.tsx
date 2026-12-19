import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({ said: [] as string[], spins: 0, reduced: false as boolean | null, copied: [] as string[], copies: true, toasts: [] as string[] }));
vi.mock("react-native", () => {
  class Value { interpolate() { return "0deg"; } }
  return {
    Text: "Text", View: "View", Platform: { OS: "ios" },
    AccessibilityInfo: { announceForAccessibility: (text: string) => { scope.said.push(text); } },
    Animated: { View: "AnimatedView", Value, timing: () => ({}), loop: () => ({ start: () => { scope.spins++; }, stop: () => {} }) },
    Easing: { linear: () => 0 },
    useWindowDimensions: () => ({ fontScale: 1 }),
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async (text: string) => { scope.copied.push(text); return scope.copies; } }));
vi.mock("../components/motion", () => ({ useReducedMotion: () => scope.reduced }));
vi.mock("../components/ui", () => ({
  Copy: "Copy", Icon: "Icon", PressTarget: "PressTarget", fonts: { semibold: "semibold" }, radii: { grouped: 22 },
  useColors: () => ({ surface: "surface", border: "border", accent: "accent", accentTint: "tint", accentText: "clay", outline: "outline", tile: "tile" }),
  useToast: () => (message: string) => scope.toasts.push(message),
}));
import { AnswerActions, AskWorking, askPhases, phaseAt, useAnswerAnnouncement } from "../components/ask-working";
import type { AskTurn } from "./use-ask-session";
import type { ChatMessage } from "./models";

let renderer: ReactTestRenderer | undefined;
const mount = async (element: React.ReactElement) => { await act(async () => { renderer = create(element); }); };
const texts = () => renderer!.root.findAll((n) => (n.type as unknown) === "Copy").map((n) => n.props.children);
const live = () => renderer!.root.find((n) => n.props.accessibilityLiveRegion === "polite");
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-19T10:00:00Z"));
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(scope, { said: [], spins: 0, reduced: false, copied: [], copies: true, toasts: [] });
});
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); vi.useRealTimers(); });

it("names only the chat's own child, and nothing else, in its three generic phases", () => {
  expect(askPhases("Juniper")).toEqual(["Checking your question", "Looking through Juniper’s entries", "Checking the answer"]);
  expect(askPhases(null)).toEqual(["Checking your question", "Looking through your entries", "Checking the answer"]);
  expect([0, 2, 3, 9, 10, 44].map(phaseAt)).toEqual([0, 0, 1, 1, 2, 2]);
});

it("moves through the phases on a timer, keeping every step on the card, and announces each change once", async () => {
  const turn: AskTurn = { text: "How did she sleep?", state: "working", started: Date.now() };
  await mount(<AskWorking turn={turn} child="Juniper" />);
  expect(texts()).toEqual(["Working on it", "0 s", "Checking your question", "Looking through Juniper’s entries", "Checking the answer", "Most answers take 10 to 20 seconds."]);
  expect(live().props.accessibilityLabel).toBe("Working on it. Checking your question.");
  await tick(0);
  expect(scope.said).toEqual(["Working on it. Checking your question."]);
  await tick(3000);
  expect(live().props.accessibilityLabel).toBe("Working on it. Looking through Juniper’s entries.");
  await tick(7000);
  expect(live().props.accessibilityLabel).toBe("Working on it. Checking the answer.");
  await tick(20000);
  // The seconds tick on screen, but VoiceOver hears only the three changes.
  expect(texts()).toContain("30 s");
  expect(scope.said).toEqual(["Working on it. Checking your question.", "Working on it. Looking through Juniper’s entries.", "Working on it. Checking the answer."]);
  expect(scope.said.join(" ")).not.toMatch(/\d+ s/);
});

it("says still working on a slow answer, with the same steps so nothing jumps", async () => {
  const started = Date.now() - 46000;
  await mount(<AskWorking turn={{ text: "Q", state: "slow", started }} />);
  expect(texts()).toEqual(["Still working…", "46 s", "Checking your question", "Looking through your entries", "Checking the answer",
    "Taking longer than usual. Keep Ask open, and the answer will appear here."]);
  await tick(0);
  expect(scope.said).toEqual(["Still working. Your answer will appear here."]);
});

it("keeps the working ring still under Reduce Motion, and until the system says", async () => {
  for (const reduced of [true, null]) {
    scope.reduced = reduced; scope.spins = 0;
    await mount(<AskWorking turn={{ text: "Q", state: "working", started: Date.now() }} />);
    expect(scope.spins).toBe(0);
    act(() => renderer!.unmount());
  }
  scope.reduced = false;
  await mount(<AskWorking turn={{ text: "Q", state: "working", started: Date.now() }} />);
  expect(scope.spins).toBe(1);
});

it("copies the answer she sees, and says so", async () => {
  await mount(<AnswerActions text="Eleven hours [1]" />);
  const copy = renderer!.root.find((n) => n.props.accessibilityLabel === "Copy answer");
  await act(async () => copy.props.onPress());
  expect(scope.copied).toEqual(["Eleven hours [1]"]);
  expect(scope.toasts).toEqual(["Answer copied."]);
  scope.copies = false;
  await act(async () => copy.props.onPress());
  expect(scope.toasts.at(-1)).toBe("Couldn’t copy the answer.");
});

it("announces an answer once when it arrives for her question, and not for a failure", async () => {
  function Probe({ turn, messages }: { turn: AskTurn | null; messages: ChatMessage[] }) { useAnswerAnnouncement(turn, messages); return null; }
  const turn: AskTurn = { text: "Q", state: "working", started: Date.now() };
  await mount(<Probe turn={turn} messages={[]} />);
  await act(async () => renderer!.update(<Probe turn={null} messages={[{ role: "user", content: "Q" }, { role: "assistant", content: "A" }]} />));
  await act(async () => renderer!.update(<Probe turn={null} messages={[{ role: "user", content: "Q" }, { role: "assistant", content: "A" }, { role: "user", content: "x" }]} />));
  expect(scope.said).toEqual(["Answer ready."]);
  await act(async () => renderer!.update(<Probe turn={turn} messages={[]} />));
  await act(async () => renderer!.update(<Probe turn={{ ...turn, state: "failed" }} messages={[]} />));
  expect(scope.said).toEqual(["Answer ready."]);
});
