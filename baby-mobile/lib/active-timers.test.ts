import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ state: "active", listeners: new Set<(state: string) => void>() }));
vi.mock("react-native", () => ({ AppState: {
  get currentState() { return app.state; },
  addEventListener: (_: string, listener: (state: string) => void) => { app.listeners.add(listener); return { remove: () => app.listeners.delete(listener) }; },
} }));
import { activeInterval, activeTimeoutAt, whileActive } from "./active-timers";

const go = (state: string) => { app.state = state; for (const listener of [...app.listeners]) listener(state); };
beforeEach(() => { vi.useFakeTimers({ now: new Date("2026-11-04T12:00:00Z") }); app.state = "active"; app.listeners.clear(); });
afterEach(() => { vi.useRealTimers(); });

describe("whileActive", () => {
  it("starts at once in front, stops on leaving (inactive included), and starts again on coming back", () => {
    const stop = vi.fn(), start = vi.fn(() => stop), cleanup = whileActive(start);
    expect(start).toHaveBeenCalledTimes(1);
    go("inactive");
    expect(stop).toHaveBeenCalledTimes(1);
    go("background");
    expect(stop).toHaveBeenCalledTimes(1);
    go("active");
    expect(start).toHaveBeenCalledTimes(2);
    cleanup();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(app.listeners.size).toBe(0);
  });
  it("waits for the app to come to the front when it starts in the background", () => {
    app.state = "background";
    const start = vi.fn();
    whileActive(start);
    expect(start).not.toHaveBeenCalled();
    go("active");
    expect(start).toHaveBeenCalledOnce();
  });
});

describe("activeInterval", () => {
  it("never fires while the app is away, however long it's away", () => {
    const tick = vi.fn();
    activeInterval(tick, 30_000);
    vi.advanceTimersByTime(60_000);
    expect(tick).toHaveBeenCalledTimes(2);
    go("background");
    vi.advanceTimersByTime(3_600_000);
    expect(tick).toHaveBeenCalledTimes(2);
    go("active");
    expect(tick).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(30_000);
    expect(tick).toHaveBeenCalledTimes(3);
  });
  it("catches up once on coming back when asked, and not when it first starts", () => {
    const tick = vi.fn();
    activeInterval(tick, 30_000, true);
    expect(tick).not.toHaveBeenCalled();
    go("background");
    go("active");
    expect(tick).toHaveBeenCalledOnce();
  });
  it("catches up on the first return to the front after a cold launch in the background", () => {
    app.state = "background";
    const tick = vi.fn();
    activeInterval(tick, 30_000, true);
    vi.advanceTimersByTime(3_600_000);
    expect(tick).not.toHaveBeenCalled();
    go("active");
    expect(tick).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(30_000);
    expect(tick).toHaveBeenCalledTimes(2);
  });
  it("leaves nothing running when a catch-up tick is the one that stops it", () => {
    let stop = () => {};
    const tick = vi.fn(() => stop());
    stop = activeInterval(tick, 1_000, true);
    go("background");
    go("active");
    expect(tick).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(10_000);
    expect(tick).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(app.listeners.size).toBe(0);
  });
  it("stops for good on cleanup", () => {
    const tick = vi.fn(), stop = activeInterval(tick, 1_000, true);
    stop();
    go("background");
    go("active");
    vi.advanceTimersByTime(5_000);
    expect(tick).not.toHaveBeenCalled();
  });
});

describe("activeTimeoutAt", () => {
  it("fires at its moment in front, once", () => {
    const fire = vi.fn();
    activeTimeoutAt(fire, Date.now() + 10_000);
    vi.advanceTimersByTime(9_999);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledOnce();
    // Fired, it listens no more.
    expect(app.listeners.size).toBe(0);
    go("background");
    go("active");
    expect(fire).toHaveBeenCalledOnce();
  });
  it("doesn't fire while away, and fires on coming back when its moment has passed", () => {
    const fire = vi.fn();
    activeTimeoutAt(fire, Date.now() + 10_000);
    go("background");
    vi.advanceTimersByTime(60_000);
    expect(fire).not.toHaveBeenCalled();
    go("active");
    vi.advanceTimersByTime(0);
    expect(fire).toHaveBeenCalledOnce();
    expect(app.listeners.size).toBe(0);
  });
  it("still waits out the rest of its time on coming back early", () => {
    const fire = vi.fn();
    activeTimeoutAt(fire, Date.now() + 10_000);
    go("background");
    vi.advanceTimersByTime(4_000);
    go("active");
    vi.advanceTimersByTime(5_999);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledOnce();
  });
});
