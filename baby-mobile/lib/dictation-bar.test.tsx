import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const scope = vi.hoisted(() => ({ reduced: false, fontScale: 1, alert: vi.fn(), focus: vi.fn() }));
vi.mock("react-native", () => ({
  AccessibilityInfo: { setAccessibilityFocus: scope.focus, announceForAccessibility: vi.fn(), addEventListener: () => ({ remove: () => undefined }) }, Alert: { alert: scope.alert },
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
import { MeterStore, failureCopy, idleState, type DictationState, type Take } from "./dictation";
import type { Dictation } from "./use-dictation";
import { announce } from "./speech";

let renderer: ReactTestRenderer | undefined;
const fake = (state: Partial<DictationState>, seconds = 0) => {
  const meter = new MeterStore();
  meter.set({ levels: [0.2, 0.8], seconds });
  return {
    state: { ...idleState, ...state }, available: true, meter,
    start: vi.fn(async () => undefined), pause: vi.fn(), resume: vi.fn(), finish: vi.fn(), retry: vi.fn(), cancel: vi.fn(), discard: vi.fn(), dismiss: vi.fn(), openSettings: vi.fn(),
    remove: vi.fn(), discardThis: vi.fn(),
  } as unknown as Dictation & Record<string, ReturnType<typeof vi.fn>> & { meter: MeterStore };
};
/** The bar's Delete is bound to the recording it asked about (lib/use-dictation.ts `discardThis`). */
const deletable = (d: ReturnType<typeof fake>) => { vi.mocked(d.discardThis).mockReturnValue(d.remove as () => void); return d; };
const take: Take = { requestId: "r", name: "part-1.m4a", uri: "file:///part-1.m4a", index: 0, seconds: 754, continues: false };
async function show(dictation: Dictation) { await act(async () => { renderer = create(<DictationBar dictation={dictation} />, { createNodeMock: () => ({}) }); }); }
const buttons = () => renderer!.root.findAll((n) => (n.type as unknown) === "PressTarget").map((n) => n.props.accessibilityLabel as string);
const press = (label: string) => act(() => { renderer!.root.findAll((n) => (n.type as unknown) === "PressTarget" && n.props.accessibilityLabel === label)[0].props.onPress(); });
const words = () => renderer!.root.findAll((n) => (n.type as unknown) === "Text").map((n) => [n.props.children].flat().join("")).join(" | ");
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); scope.reduced = false; scope.fontScale = 1; scope.alert.mockClear(); scope.focus.mockClear(); });
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); vi.useRealTimers(); });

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
    const d = fake({ phase: "recording" }, 3723);
    await show(d);
    expect(words()).toContain("1:02:03");
    expect(buttons()).toEqual(["Cancel recording", "Pause recording", "Send now", "Done, add to my question"]);
    const timer = renderer!.root.findAll((n) => n.props.accessibilityRole === "timer")[0];
    expect(timer.props.accessibilityLabel).toBe("Recording, 1 hour 2 minutes");
    await press("Done, add to my question"); expect(d.finish).toHaveBeenCalledWith(false);
    await press("Send now"); expect(d.finish).toHaveBeenCalledWith(true);
    await press("Pause recording"); expect(d.pause).toHaveBeenCalled();
  });
  it("the clock and bars move inside the bar, and VoiceOver hears the time to the minute", async () => {
    const d = fake({ phase: "recording" }, 61);
    await show(d);
    await act(async () => { d.meter.set({ levels: [0.5], seconds: 75 }); });
    expect(words()).toContain("1:15");
    const timer = renderer!.root.findAll((n) => n.props.accessibilityRole === "timer")[0];
    expect(timer.props.accessibilityLabel).toBe("Recording, 1 minute");
    // Nothing in the bar is a live region while she talks: the clock isn't read out every second.
    expect(renderer!.root.findAll((n) => n.props.accessibilityLiveRegion)).toHaveLength(0);
  });
  it("asks before discarding a long recording, says sent parts can't be called back, and doesn't ask for a few seconds", async () => {
    const short = fake({ phase: "recording" }, 5);
    await show(short);
    await press("Cancel recording");
    expect(short.discard).toHaveBeenCalled();
    expect(scope.alert).not.toHaveBeenCalled();
    act(() => renderer!.unmount());
    const long = deletable(fake({ phase: "recording", takes: [take] }, 600));
    await show(long);
    await press("Cancel recording");
    expect(long.discard).not.toHaveBeenCalled();
    const [title, message, choices] = scope.alert.mock.calls[0];
    expect(title).toBe("Delete this recording?");
    expect(message).toBe("12 minutes 34 seconds of recording will be deleted. Parts already sent to be turned into text can’t be called back.");
    expect(choices.map((choice: { text: string; style: string }) => [choice.text, choice.style])).toEqual([["Keep", "cancel"], ["Delete", "destructive"]]);
    // Keep changes nothing: the recording goes on, nothing is stopped or deleted.
    act(() => choices[0].onPress?.());
    expect(long.remove).not.toHaveBeenCalled();
    for (const call of [long.discard, long.cancel, long.pause, long.finish]) expect(vi.mocked(call)).not.toHaveBeenCalled();
    // Delete goes through the answer bound to this recording when the question was asked, never "whatever is on now".
    act(() => choices[1].onPress());
    expect(long.remove).toHaveBeenCalledTimes(1);
    expect(long.discard).not.toHaveBeenCalled();
  });
  it("Discard of a stopped, failed or paused recording asks the same way from 30 seconds, and is one tap below it", async () => {
    const states: Partial<DictationState>[] = [
      { phase: "stopped", stopReason: "recovered" }, { phase: "failed", failure: "server" }, { phase: "paused", pauseReason: "user" },
    ];
    for (const state of states) {
      for (const seconds of [29, 30]) {
        scope.alert.mockClear();
        const d = deletable(fake({ ...state, takes: [{ ...take, seconds }] }));
        await show(d);
        await press("Discard recording");
        if (seconds < 30) {
          expect(scope.alert).not.toHaveBeenCalled();
          expect(d.discard).toHaveBeenCalledTimes(1);
        } else {
          expect(d.discard).not.toHaveBeenCalled();
          expect(scope.alert.mock.calls[0][0]).toBe("Delete this recording?");
          expect(scope.alert.mock.calls[0][1]).toMatch(/^30 seconds of recording will be deleted\./);
        }
        act(() => renderer!.unmount()); renderer = undefined;
      }
    }
  });
  it("paused for quiet: asks if she's still there and offers Resume", async () => {
    await show(fake({ phase: "paused", pauseReason: "silence" }, 300));
    expect(words()).toContain("Still there?");
    expect(buttons()).toContain("Resume recording");
  });
  it("near the whole recording's ceiling, says the mic will stop by itself and keep everything", async () => {
    await show(fake({ phase: "recording", nearLimit: true, takes: [take] }, 7100));
    expect(words()).toContain("In about 2 minutes it will stop by itself and keep everything.");
  });
  it("paused when the phone lost a stretch: says how long, never that everything is kept", async () => {
    await show(fake({ phase: "paused", pauseReason: "user", notice: "dropped", lostSeconds: 65, takes: [take] }));
    expect(words()).toContain("Paused. About 1 minute 5 seconds of what you said couldn’t be saved on the phone.");
    expect(words()).not.toContain("Everything so far is kept");
  });
  it("stopped after a lost stretch: says how long, and what's kept", async () => {
    await show(fake({ phase: "stopped", stopReason: "error", notice: "dropped", lostSeconds: 200, takes: [take] }));
    expect(words()).toContain("About 3 minutes 20 seconds of what you said couldn’t be saved on the phone.");
  });
  it("a send this build refuses keeps the recording and offers only Discard", async () => {
    await show(fake({ phase: "failed", failure: "refused", takes: [take] }));
    expect(words()).toContain("Your recording is kept here. Update the app to send it.");
    expect(buttons()).toEqual(["Discard recording"]);
  });
  it("while the phone writes the recording out, says so and offers nothing to tap twice", async () => {
    await show(fake({ phase: "closing", takes: [take] }));
    expect(words()).toContain("Saving your recording…");
    expect(buttons()).toEqual([]);
  });
  it("stopped by a call: says what's kept and offers Continue, Use this and Discard", async () => {
    const d = fake({ phase: "stopped", stopReason: "interrupted", takes: [take] });
    await show(d);
    expect(words()).toContain("Stopped for a call, Siri or an alarm. 12:34 kept.");
    expect(buttons()).toEqual(["Discard recording", "Continue recording", "Send now", "Use this recording"]);
    await press("Continue recording"); expect(d.start).toHaveBeenCalled();
  });
  it("stopped by a new microphone says so plainly", async () => {
    await show(fake({ phase: "stopped", stopReason: "route", takes: [take] }));
    expect(words()).toContain("Stopped when the microphone changed. 12:34 kept.");
  });
  it("Continue with microphone access off keeps the recording and leads to Settings", async () => {
    const d = fake({ phase: "stopped", stopReason: "interrupted", notice: "denied", takes: [take] });
    await show(d);
    expect(words()).toContain("Turn it on in Settings");
    await press("Open Settings"); expect(d.openSettings).toHaveBeenCalled();
  });
  it("recovered after the app closed mid-talk: every part's time is kept, and it says the last bit may be missing", async () => {
    await show(fake({ phase: "stopped", stopReason: "recovered", cut: true, takes: [take, { ...take, requestId: "r2", seconds: 180, continues: true }] }));
    expect(words()).toContain("A recording from earlier, kept on this phone. 15:34 kept.");
    expect(words()).toContain("The app closed while you were talking, so the last bit may be missing.");
    expect(buttons()).toEqual(["Discard recording", "Continue recording", "Send now", "Use this recording"]);
  });
  it("i: with a part already known missing, Send now is off and says so, and Done still adds the words to check", async () => {
    const target = (label: string) => renderer!.root.findAll((n) => (n.type as unknown) === "PressTarget" && n.props.accessibilityLabel === label)[0];
    for (const state of [
      { phase: "stopped", stopReason: "recovered", cut: true, takes: [take, { ...take, requestId: "r2", gapAfter: true }] },
      { phase: "recording", takes: [{ ...take, gapAfter: true }] },
      { phase: "paused", takes: [take, { ...take, requestId: "r2", unusable: "unreadable" }] },
    ] as Partial<DictationState>[]) {
      const d = fake(state);
      await show(d);
      expect(target("Send now").props).toMatchObject({ disabled: true, accessibilityState: { disabled: true } });
      const finish = target(state.phase === "stopped" ? "Use this recording" : "Done, add to my question");
      expect(finish.props.disabled).toBeFalsy();
      finish.props.onPress(); expect(d.finish).toHaveBeenCalledWith(false);
      act(() => renderer?.unmount()); renderer = undefined;
    }
    // L5: a stretch lost before any part was kept is a known gap too.
    await show(fake({ phase: "recording", takes: [], lostSeconds: 12 }));
    expect(target("Send now").props).toMatchObject({ disabled: true, accessibilityState: { disabled: true } });
    act(() => renderer?.unmount()); renderer = undefined;
    // Nothing known missing: Send now is on.
    await show(fake({ phase: "stopped", stopReason: "interrupted", takes: [take] }));
    expect(target("Send now").props.disabled).toBeFalsy();
  });
  it("sending shows real progress, then an honest transcribing line that moves, with Stop always reachable", async () => {
    await show(fake({ phase: "sending", takes: [take], sending: { part: 1, parts: 2, stage: "uploading", fraction: 0.3, started: Date.now(), seconds: 754 } }));
    expect(words()).toContain("Sending your recording · 30% Part 1 of 2.");
    // VoiceOver reaches Stop on its own: no parent groups the bar into one element.
    const stop = renderer!.root.findAll((n) => (n.type as unknown) === "PressTarget")[0];
    let parent = stop.parent;
    while (parent) { expect(parent.props.accessible).not.toBe(true); parent = parent.parent; }
    act(() => renderer!.unmount());
    await show(fake({ phase: "sending", takes: [take], sending: { part: 1, parts: 1, stage: "transcribing", fraction: 1, started: Date.now(), seconds: 754 } }));
    expect(words()).toContain("Turning about 13 minutes of speech into text… 0:00");
    expect(buttons()).toEqual(["Stop. Keep the recording"]);
  });
  it("a busy server's wait is said, with the recording kept", async () => {
    await show(fake({ phase: "sending", takes: [take], sending: { part: 1, parts: 1, stage: "waiting", fraction: 0, started: Date.now(), seconds: 754, until: Date.now() + 5000 } }));
    expect(words()).toMatch(/Håfa Baby is busy. Trying again in [45] s… Your recording is kept./);
  });
  it("a failure says the recording is kept and offers Try again; an unreadable one only Discard, which VoiceOver lands on", async () => {
    vi.useFakeTimers();
    const d = fake({ phase: "failed", failure: "network", takes: [take] });
    await show(d);
    expect(words()).toContain("Your recording is kept here");
    await press("Try again"); expect(d.retry).toHaveBeenCalled();
    act(() => renderer!.unmount());
    await show(fake({ phase: "failed", failure: "unreadable", takes: [take] }));
    expect(buttons()).toEqual(["Discard recording"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(scope.focus).toHaveBeenCalled();
  });
  it("moves VoiceOver's focus only once what it's saying is over, never cutting it off", async () => {
    vi.useFakeTimers();
    announce(failureCopy.network);
    await show(fake({ phase: "failed", failure: "network", takes: [take] }));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(scope.focus).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(scope.focus).toHaveBeenCalledOnce();
  });
  it("a stop before anything was kept offers Continue and Discard, nothing to use or send", async () => {
    await show(fake({ phase: "stopped", stopReason: "interrupted", takes: [] }));
    expect(words()).toContain("Nothing was recorded yet.");
    expect(buttons()).toEqual(["Discard recording", "Continue recording"]);
  });
  it("leaving before VoiceOver's focus lands cancels the move", async () => {
    vi.useFakeTimers();
    await show(fake({ phase: "recording" }, 3));
    act(() => renderer!.unmount());
    renderer = undefined;
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(scope.focus).not.toHaveBeenCalled();
  });
  it("denied microphone access leads to Settings", async () => {
    const d = fake({ notice: "denied" });
    await show(d);
    expect(words()).toContain("Turn it on in Settings");
    await press("Open Settings"); expect(d.openSettings).toHaveBeenCalled();
  });
  it.each([["no_speech", "No words came through.", "Record again"], ["consent_failed", "Couldn’t turn on AI just now.", "Try again"], ["start_failed", "The microphone didn’t start.", "Record again"]] as const)(
    "%s gets its own line with %s", async (notice, line, button) => {
      await show(fake({ notice }));
      expect(words()).toContain(line);
      expect(buttons()).toContain(button);
    });
  it("the phone couldn't save any of it: says how much, never \"No words came through\", and offers to record again", async () => {
    await show(fake({ notice: "unsaved", lostSeconds: 40 }));
    expect(words()).toContain("About 40 seconds of what you said couldn’t be saved on the phone, so there’s nothing to add.");
    expect(words()).not.toContain("No words came through");
    expect(buttons()).toContain("Record again");
  });
  it("a notice about the recording before the one offered says so, beside it and with its own length", async () => {
    await show(fake({ phase: "stopped", stopReason: "recovered", takes: [take], notice: "unsaved", earlier: { lostSeconds: 40 } }));
    expect(words()).toContain("Your last recording: About 40 seconds of what you said couldn’t be saved on the phone");
    expect(buttons()).toContain("Use this recording");
    // Held words of the one offered: the notice is there, and "Record again" isn't, as this one is still hers to use.
    await show(fake({ phase: "ready", takes: [take], text: "Hello", notice: "no_speech", earlier: {} }));
    expect(words()).toContain("Your last recording: No words came through.");
    expect(buttons()).toEqual(["Close"]);
  });
  it("a part left out says so, and the notice is the only live region", async () => {
    await show(fake({ notice: "partial" }));
    expect(words()).toContain("Part of your recording couldn’t be read");
    expect(buttons()).toEqual(["Close"]);
    expect(renderer!.root.findAll((n) => n.props.accessibilityLiveRegion === "polite")).toHaveLength(1);
  });
  it("lets the buttons wrap and Done fill the row at large text", async () => {
    scope.fontScale = 2.4;
    await show(fake({ phase: "recording" }, 3));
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
