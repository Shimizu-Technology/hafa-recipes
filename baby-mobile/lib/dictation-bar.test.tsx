import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({ reduced: false, fontScale: 1, alert: vi.fn(), focus: vi.fn() }));
vi.mock("react-native", () => ({
  AccessibilityInfo: { setAccessibilityFocus: scope.focus }, Alert: { alert: scope.alert },
  Animated: { Value: class { interpolate() { return 0; } }, View: "AnimatedView", loop: () => ({ start() {}, stop() {} }), timing: () => ({}) },
  Easing: { inOut: () => undefined, ease: undefined }, Platform: { OS: "ios" }, Text: "Text", View: "View",
  findNodeHandle: () => 1, useWindowDimensions: () => ({ fontScale: scope.fontScale, width: 375, height: 667 }),
}));
vi.mock("../components/motion", () => ({ useReducedMotion: () => scope.reduced }));
vi.mock("../components/ui", () => ({
  Icon: "Icon", PressTarget: "PressTarget", fonts: { regular: "r", semibold: "s" },
  useColors: () => ({ surface: "surface", outline: "outline", action: "cocoa", onAction: "sand", soft: "soft", accent: "clay", accentText: "deep", muted: "muted", text: "text", error: "error", tile: "tile" }),
}));
import { DictationBar, Levels, MicButton } from "../components/dictation-bar";
import { idleState, type DictationState } from "./dictation";
import type { Dictation } from "./use-dictation";

let renderer: ReactTestRenderer | undefined;
const fake = (state: Partial<DictationState>) => ({
  state: { ...idleState, ...state }, available: true, ceiling: 7200,
  start: vi.fn(async () => undefined), pause: vi.fn(), resume: vi.fn(), finish: vi.fn(), retry: vi.fn(), cancel: vi.fn(), discard: vi.fn(), dismiss: vi.fn(), openSettings: vi.fn(),
}) as unknown as Dictation & Record<string, ReturnType<typeof vi.fn>>;
const take = { requestId: "r", uri: "file:///a.m4a", seconds: 754, finalized: true };
async function show(dictation: Dictation) { await act(async () => { renderer = create(<DictationBar dictation={dictation} />); }); }
const buttons = () => renderer!.root.findAll((n) => (n.type as unknown) === "PressTarget").map((n) => n.props.accessibilityLabel as string);
const press = (label: string) => act(() => { renderer!.root.findAll((n) => (n.type as unknown) === "PressTarget" && n.props.accessibilityLabel === label)[0].props.onPress(); });
const words = () => renderer!.root.findAll((n) => (n.type as unknown) === "Text").map((n) => [n.props.children].flat().join("")).join(" | ");
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); scope.reduced = false; scope.fontScale = 1; scope.alert.mockClear(); });
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

describe("the mic", () => {
  it("is a 46-point button with a plain label, and can be turned off while Ask is busy", async () => {
    const onPress = vi.fn();
    await act(async () => { renderer = create(<MicButton onPress={onPress} disabled />); });
    const mic = renderer!.root.findByType("PressTarget" as never);
    expect(mic.props).toMatchObject({ accessibilityLabel: "Talk instead of typing", disabled: true, accessibilityState: { disabled: true } });
    expect(mic.props.style).toMatchObject({ width: 46, height: 46 });
  });
});

describe("the recording bar", () => {
  it("draws nothing while idle", async () => {
    await show(fake({}));
    expect(renderer!.toJSON()).toBeNull();
  });
  it("recording: the timer, Cancel, Pause, Send now and the prominent Done, with Done where Send sits", async () => {
    const d = fake({ phase: "recording", current: 3723, levels: [0.2, 0.8], takes: [{ ...take, finalized: false, seconds: 0 }] });
    await show(d);
    expect(words()).toContain("1:02:03");
    expect(buttons()).toEqual(["Cancel recording", "Pause recording", "Send now", "Done, add to my question"]);
    const timer = renderer!.root.findAll((n) => n.props.accessibilityRole === "timer")[0];
    expect(timer.props.accessibilityLabel).toBe("Recording, 1 hour 2 minutes");
    await press("Done, add to my question"); expect(d.finish).toHaveBeenCalledWith(false);
    await press("Send now"); expect(d.finish).toHaveBeenCalledWith(true);
    await press("Pause recording"); expect(d.pause).toHaveBeenCalled();
  });
  it("asks before discarding a long recording, and not for a few seconds", async () => {
    const short = fake({ phase: "recording", current: 5, takes: [{ ...take, finalized: false }] });
    await show(short);
    await press("Cancel recording");
    expect(short.discard).toHaveBeenCalled();
    expect(scope.alert).not.toHaveBeenCalled();
    act(() => renderer!.unmount());
    const long = fake({ phase: "recording", current: 600, takes: [{ ...take, finalized: false }] });
    await show(long);
    await press("Cancel recording");
    expect(long.discard).not.toHaveBeenCalled();
    expect(scope.alert.mock.calls[0][1]).toBe("10 minutes of recording will be deleted.");
  });
  it("warns only near the ceiling, in words", async () => {
    await show(fake({ phase: "recording", current: 7100, nearCeiling: true, takes: [{ ...take, finalized: false }] }));
    expect(words()).toContain("This part stops at 2 hours. You can carry on in a new part.");
  });
  it("paused for quiet: asks if she's still there and offers Resume", async () => {
    await show(fake({ phase: "paused", pauseReason: "silence", current: 300, takes: [{ ...take, finalized: false }] }));
    expect(words()).toContain("Still there?");
    expect(buttons()).toContain("Resume recording");
  });
  it("stopped by a call: says what's kept and offers Continue, Use this and Discard", async () => {
    const d = fake({ phase: "stopped", stopReason: "interrupted", takes: [take] });
    await show(d);
    expect(words()).toContain("Stopped for a call, Siri or a change of microphone. 12:34 kept.");
    expect(buttons()).toEqual(["Discard recording", "Continue recording", "Send now", "Use this recording"]);
    await press("Continue recording"); expect(d.start).toHaveBeenCalled();
  });
  it("recovered after the app closed mid-talk: every part's time is kept, and it says the last bit may be missing", async () => {
    await show(fake({ phase: "stopped", stopReason: "recovered", cut: true, takes: [take, { ...take, requestId: "r2", seconds: 180, continues: true }] }));
    expect(words()).toContain("A recording from earlier, kept on this phone. 15:34 kept.");
    expect(words()).toContain("The app closed while you were talking, so the last bit may be missing.");
    expect(buttons()).toEqual(["Discard recording", "Continue recording", "Send now", "Use this recording"]);
  });
  it("sending shows real progress, then an honest transcribing line that moves", async () => {
    await show(fake({ phase: "sending", takes: [take], sending: { part: 1, parts: 2, stage: "uploading", sent: 300, total: 1000, started: Date.now(), seconds: 754 } }));
    expect(words()).toContain("Sending your recording · 30% Part 1 of 2.");
    act(() => renderer!.unmount());
    await show(fake({ phase: "sending", takes: [take], sending: { part: 1, parts: 1, stage: "transcribing", sent: 1000, total: 1000, started: Date.now(), seconds: 754 } }));
    expect(words()).toContain("Turning about 13 minutes of speech into text… 0:00");
    expect(buttons()).toEqual(["Stop. Keep the recording"]);
  });
  it("a failure says the recording is kept and offers Try again; an unreadable one only Discard", async () => {
    const d = fake({ phase: "failed", failure: "network", takes: [take] });
    await show(d);
    expect(words()).toContain("Your recording is kept here");
    await press("Try again"); expect(d.retry).toHaveBeenCalled();
    act(() => renderer!.unmount());
    await show(fake({ phase: "failed", failure: "unreadable", takes: [take] }));
    expect(buttons()).toEqual(["Discard recording"]);
  });
  it("denied microphone access leads to Settings", async () => {
    const d = fake({ notice: "denied" });
    await show(d);
    expect(words()).toContain("Turn it on in Settings");
    await press("Open Settings"); expect(d.openSettings).toHaveBeenCalled();
  });
  it("no speech gets its own friendly line with Record again", async () => {
    await show(fake({ notice: "no_speech" }));
    expect(words()).toContain("No words came through.");
    expect(buttons()).toContain("Record again");
  });
  it("lets the buttons wrap and Done fill the row at large text", async () => {
    scope.fontScale = 2.4;
    await show(fake({ phase: "recording", current: 3, takes: [{ ...take, finalized: false }] }));
    const done = renderer!.root.findAll((n) => n.props.accessibilityLabel === "Done, add to my question")[0];
    expect(done.props.style).toMatchObject({ flexGrow: 1, minHeight: 46 });
  });
});

describe("the level meter", () => {
  it("is one calm bar under Reduce Motion", async () => {
    await act(async () => { renderer = create(<Levels levels={[0.5, 0.5, 0.5, 0.5]} paused={false} reduced />); });
    const fill = renderer!.root.findAll((n) => (n.type as unknown) === "View")[1];
    expect(fill.props.style).toMatchObject({ width: "50%" });
  });
});
