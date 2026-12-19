import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { abandonable, briskForMs, briskPullMs, changePuller, idlePullMs, maxPullBackoffMs, pullDelay, pullsFor, type ChangePullDeps } from "./change-pull";

const space = { id: "family", kind: "family", role: "parent", generation: 1, access_version: 1 } as never;
let active: boolean, busy: boolean, ready: boolean, pull: ReturnType<typeof vi.fn<(signal: AbortSignal) => Promise<unknown>>>, settled: ReturnType<typeof vi.fn<() => void>>;
function make(overrides: Partial<ChangePullDeps> = {}) {
  return changePuller({ now: Date.now, active: () => active, busy: () => busy, ready: () => ready, pull, settled, ...overrides });
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-19T08:00:00Z") });
  active = true; busy = false; ready = true;
  pull = vi.fn<(signal: AbortSignal) => Promise<unknown>>(async () => undefined);
  settled = vi.fn<() => void>();
});
afterEach(() => { vi.useRealTimers(); });

describe("pace", () => {
  it("is every 3 seconds for 2 minutes after something happens, then every 10", () => {
    const now = Date.now();
    expect(pullDelay(now + briskForMs, now)).toBe(briskPullMs);
    expect(pullDelay(now + briskForMs, now + briskForMs)).toBe(idlePullMs);
    expect(pullDelay(0, now)).toBe(idlePullMs);
  });
  it("pulls briskly after a nudge, slows once two minutes pass quietly, and speeds up again on the next one", async () => {
    const start = Date.now(), at: number[] = [];
    pull.mockImplementation(async () => { at.push(Date.now() - start); });
    const pulls = make();
    pulls.brisk();
    await wait(briskForMs + idlePullMs * 3);
    const gaps = at.slice(1).map((time, index) => time - at[index]);
    // Brisk through the two minutes, then every 10 seconds.
    expect(at[0]).toBe(briskPullMs);
    expect(gaps.filter((gap) => gap === briskPullMs)).toHaveLength(briskForMs / briskPullMs - 1);
    expect(gaps.slice(briskForMs / briskPullMs - 1)).toEqual([idlePullMs, idlePullMs, idlePullMs]);
    // Another phone's change, say: brisk again from now, not after the 10 seconds already waiting.
    const quiet = at.length;
    await wait(2_000);
    pulls.brisk();
    await wait(briskPullMs);
    expect(pull).toHaveBeenCalledTimes(quiet + 1);
    pulls.close();
  });
  it("doesn't put off a pull already due when taps keep coming", async () => {
    const pulls = make();
    pulls.brisk();
    await wait(2_000);
    pulls.brisk();
    await wait(1_000);
    expect(pull).toHaveBeenCalledTimes(1);
    pulls.close();
  });
  it("keeps the brisk pace when the nudge comes while a pull is out", async () => {
    let finish!: () => void;
    pull.mockImplementationOnce(() => new Promise<void>((done) => { finish = done; }));
    const pulls = make();
    pulls.brisk();
    await wait(briskForMs - 1_000);
    expect(pulls.pulling()).toBe(true);
    pulls.brisk();
    await wait(5_000);
    finish();
    await wait(briskPullMs);
    expect(pull).toHaveBeenCalledTimes(2);
    pulls.close();
  });
});

describe("the background", () => {
  it("stops pulling there, and starts again on coming back", async () => {
    const pulls = make();
    pulls.brisk();
    await wait(briskPullMs);
    expect(pull).toHaveBeenCalledTimes(1);
    active = false;
    pulls.stop();
    expect(pulls.scheduled()).toBe(false);
    await wait(idlePullMs * 10);
    expect(pull).toHaveBeenCalledTimes(1);
    active = true;
    pulls.brisk();
    await wait(briskPullMs);
    expect(pull).toHaveBeenCalledTimes(2);
    pulls.close();
  });
  it("doesn't schedule another once the app has left, even without a stop", async () => {
    const pulls = make();
    pulls.brisk();
    active = false;
    await wait(briskPullMs);
    expect(pull).not.toHaveBeenCalled();
    expect(pulls.scheduled()).toBe(false);
  });
  it("never pulls again once the account has closed", async () => {
    const pulls = make();
    pulls.brisk();
    pulls.close();
    pulls.brisk();
    await wait(idlePullMs * 3);
    expect(pull).not.toHaveBeenCalled();
  });
});

describe("the busy guard", () => {
  it("doesn't start while a pass is running, and tries again on the next tick", async () => {
    const pulls = make();
    busy = true;
    pulls.brisk();
    await wait(briskPullMs);
    expect(pull).not.toHaveBeenCalled();
    expect(pulls.scheduled()).toBe(true);
    busy = false;
    await wait(briskPullMs);
    expect(pull).toHaveBeenCalledTimes(1);
    pulls.close();
  });
  it("never has two pulls out at once, and says it's pulling so a pass waits for it", async () => {
    let out = 0, most = 0;
    const finishes: (() => void)[] = [];
    pull.mockImplementation(() => { out++; most = Math.max(most, out); return new Promise<void>((done) => finishes.push(() => { out--; done(); })); });
    const pulls = make();
    pulls.brisk();
    await wait(briskPullMs);
    expect(pulls.pulling()).toBe(true);
    // Nudges and ticks while it's out start nothing more.
    pulls.brisk();
    await wait(briskPullMs * 5);
    expect(pull).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
    finishes.shift()!();
    await wait(0);
    expect(pulls.pulling()).toBe(false);
    // The pass asked for meanwhile runs now.
    expect(settled).toHaveBeenCalledTimes(1);
    await wait(briskPullMs);
    expect(pull).toHaveBeenCalledTimes(2);
    expect(most).toBe(1);
    finishes.shift()!();
    pulls.close();
  });
  it("carries on after a pull that failed, after a longer wait", async () => {
    pull.mockRejectedValueOnce(Error("offline"));
    const pulls = make();
    pulls.brisk();
    await wait(briskPullMs);
    expect(settled).toHaveBeenCalledTimes(1);
    await wait(briskPullMs);
    expect(pull).toHaveBeenCalledTimes(1);
    await wait(briskPullMs);
    expect(pull).toHaveBeenCalledTimes(2);
    pulls.close();
  });
});

describe("backing off", () => {
  it("doubles the wait for each failure in a row, up to a minute", () => {
    const now = Date.now(), brisk = now + briskForMs;
    expect([1, 2, 3, 4, 5, 6].map((failures) => pullDelay(brisk, now, failures))).toEqual([6_000, 12_000, 24_000, 48_000, 60_000, 60_000]);
    expect([1, 2, 3, 30].map((failures) => pullDelay(0, now, failures))).toEqual([20_000, 40_000, 60_000, maxPullBackoffMs]);
  });
  it("waits longer after each failed pull, and goes back to its pace once one succeeds", async () => {
    const start = Date.now(), at: number[] = [];
    pull.mockImplementation(async () => { at.push(Date.now() - start); throw Error("503"); });
    const pulls = make();
    pulls.brisk();
    await wait(briskPullMs + 6_000 + 12_000 + 24_000 + 48_000);
    expect(at).toEqual([3_000, 9_000, 21_000, 45_000, 93_000]);
    expect(pulls.failures()).toBe(5);
    // An outage that outlasts the brisk two minutes: a pull a minute, never more often.
    await wait(maxPullBackoffMs * 3);
    expect(at.slice(5)).toEqual([153_000, 213_000, 273_000]);
    // Back up: the next pull succeeds and the pace is the ordinary one again.
    pull.mockImplementation(async () => { at.push(Date.now() - start); });
    const before = at.length;
    await wait(maxPullBackoffMs);
    expect(at).toHaveLength(before + 1);
    expect(pulls.failures()).toBe(0);
    await wait(idlePullMs);
    expect(at).toHaveLength(before + 2);
    pulls.close();
  });
  it("starts over on a nudge: coming back to the app, or something queued here", async () => {
    pull.mockRejectedValue(Error("timeout"));
    const pulls = make();
    pulls.brisk();
    await wait(briskPullMs + 6_000 + 12_000);
    expect(pull).toHaveBeenCalledTimes(3);
    expect(pulls.failures()).toBe(3);
    pulls.brisk();
    expect(pulls.failures()).toBe(0);
    await wait(briskPullMs);
    expect(pull).toHaveBeenCalledTimes(4);
    pulls.close();
  });
});

describe("after a pass", () => {
  it("waits its full delay from the pass's own `/changes`, not straight after it", async () => {
    const pulls = make();
    pulls.brisk();
    await wait(briskPullMs - 500);
    pulls.rested();
    await wait(500);
    expect(pull).not.toHaveBeenCalled();
    await wait(briskPullMs - 500);
    expect(pull).toHaveBeenCalledTimes(1);
    pulls.close();
  });
  it("doesn't start a loop that was stopped", async () => {
    const pulls = make();
    pulls.brisk();
    pulls.stop();
    pulls.rested();
    expect(pulls.scheduled()).toBe(false);
  });
});

describe("families that aren't live", () => {
  it("has nothing to pull before the API lists spaces, for an account that's closed, or before any bootstrap", () => {
    expect(pullsFor({ spaces: [space] })).toBe(true);
    expect(pullsFor({ spaces: [] })).toBe(false);
    expect(pullsFor({})).toBe(false);
    expect(pullsFor({ spaces: [space], active: false })).toBe(false);
    expect(pullsFor(null)).toBe(false);
  });
  it("asks nothing while it isn't ready, but keeps looking so it starts once families go live", async () => {
    ready = false;
    const pulls = make();
    pulls.brisk();
    await wait(briskPullMs * 3);
    expect(pull).not.toHaveBeenCalled();
    ready = true;
    await wait(briskPullMs);
    expect(pull).toHaveBeenCalledTimes(1);
    pulls.close();
  });
});

describe("leaving the front while a pull is out", () => {
  it("lets go of it straight away, so a pass for leaving runs then, and doesn't count it as a failure", async () => {
    let signal!: AbortSignal;
    // A request that never answers: iOS suspending the app before it does.
    pull.mockImplementationOnce((given) => { signal = given; return abandonable(new Promise(() => undefined), given); });
    const pulls = make();
    pulls.brisk();
    await wait(briskPullMs);
    expect(pulls.pulling()).toBe(true);
    active = false;
    pulls.stop();
    expect(signal.aborted).toBe(true);
    await wait(0);
    expect(pulls.pulling()).toBe(false);
    expect(settled).toHaveBeenCalledOnce();
    expect(pulls.failures()).toBe(0);
    expect(pulls.scheduled()).toBe(false);
  });
  it("aborts it when the account closes too", async () => {
    let signal!: AbortSignal;
    pull.mockImplementationOnce((given) => { signal = given; return new Promise(() => undefined); });
    const pulls = make();
    pulls.brisk();
    await wait(briskPullMs);
    pulls.close();
    expect(signal.aborted).toBe(true);
  });
});

describe("abandonable", () => {
  it("answers as the work does while the signal holds", async () => {
    const control = new AbortController();
    await expect(abandonable(Promise.resolve(3), control.signal)).resolves.toBe(3);
    await expect(abandonable(Promise.reject(Error("503")), control.signal)).rejects.toThrow("503");
    await expect(abandonable(Promise.resolve(4))).resolves.toBe(4);
  });
  it("rejects as soon as the signal aborts, or at once if it already has, whatever the work does after", async () => {
    const control = new AbortController();
    let finish!: (value: number) => void;
    const waiting = abandonable(new Promise<number>((done) => { finish = done; }), control.signal);
    control.abort();
    await expect(waiting).rejects.toThrow("left the front");
    finish(5);
    await expect(abandonable(Promise.resolve(6), control.signal)).rejects.toThrow("left the front");
  });
});
