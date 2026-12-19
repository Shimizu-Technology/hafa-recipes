/**
 * The light pull: `/changes` alone, between the full 15-second passes, so what another phone logged shows here in seconds.
 * Brisk for a while after anything happens (a change queued here, one arriving from another phone, coming back to the
 * app), slower otherwise. It never runs in the background, and never on top of a pass or another pull. A pull that fails
 * (a deploy, an outage, a timeout) doubles the wait before the next, up to a minute: one API serves every Håfa app.
 */
import type { Bootstrap } from "./models";
import { spacesLive } from "./spaces";

export const briskPullMs = 3_000;
export const idlePullMs = 10_000;
/** How long the brisk pace lasts after the last thing that happened. */
export const briskForMs = 120_000;

/** The longest wait between pulls while they keep failing. */
export const maxPullBackoffMs = 60_000;

/** The wait before the next pull: the pace, doubled for each pull in a row that failed, up to `maxPullBackoffMs`. */
export const pullDelay = (briskUntil: number, now: number, failures = 0) => {
  const pace = now < briskUntil ? briskPullMs : idlePullMs;
  return failures > 0 ? Math.min(pace * 2 ** failures, maxPullBackoffMs) : pace;
};

/** Only an account still open with its families listed has a change feed to ask. Before that, Today's own timer looks. */
export const pullsFor = (boot?: Pick<Bootstrap, "spaces" | "active"> | null) => !!boot && boot.active !== false && spacesLive(boot);

export type ChangePullDeps = {
  now: () => number;
  /** The app is in front. Anything else stops the loop until `brisk` starts it again. */
  active: () => boolean;
  /** A full pass is under way: no pull starts on top of it. The pass in turn waits for `pulling()` (lib/context.tsx). */
  busy: () => boolean;
  /** Signed in, online, a bootstrap held and families live: the pull would have something to ask. */
  ready: () => boolean;
  /**
   * Rejects when the pull failed, so the next one waits longer. `signal` aborts when the app leaves the front: the pull lets
   * go of what it's waiting for then (`abandonable`), so the pass for leaving runs straight away, not after its request.
   */
  pull: (signal: AbortSignal) => Promise<unknown>;
  /** After a pull, once it's no longer `pulling()`: run whatever pass asked to run meanwhile. */
  settled?: () => void;
};

export function changePuller(deps: ChangePullDeps) {
  // `failures`: pulls in a row that failed. Capped well past where the wait stops growing.
  let timer: ReturnType<typeof setTimeout> | undefined, briskUntil = 0, running = false, closed = false, due = 0, failures = 0;
  // The pull that's out, to let go of it on leaving.
  let out: AbortController | undefined;
  function schedule() {
    clearTimeout(timer);
    timer = undefined;
    if (closed || !deps.active()) return;
    const delay = pullDelay(briskUntil, deps.now(), failures);
    due = deps.now() + delay;
    timer = setTimeout(() => void run(), delay);
  }
  async function run() {
    timer = undefined;
    if (closed || !deps.active()) return;
    if (running || deps.busy() || !deps.ready()) return schedule();
    running = true;
    const mine = out = new AbortController();
    try {
      await deps.pull(mine.signal);
      failures = 0;
    } catch {
      // Quiet: the next pull, or the next pass, asks again from the same cursor, after a longer wait. One let go of on
      // leaving didn't fail.
      if (!mine.signal.aborted) failures = Math.min(failures + 1, 16);
    }
    finally {
      if (out === mine) out = undefined;
      running = false;
      deps.settled?.();
      schedule();
    }
  }
  return {
    /** Something happened: pull every few seconds for a while, starting from now, whatever failed before. */
    brisk() {
      const now = deps.now();
      briskUntil = now + briskForMs;
      failures = 0;
      // One already due as soon as a brisk one would be stays: a burst of taps doesn't keep putting the pull off.
      if (!running && !(timer !== undefined && due <= now + briskPullMs)) schedule();
    },
    /** A pass just asked `/changes` itself: the next pull waits its full delay from now, not straight after. */
    rested() {
      if (!running && timer !== undefined) schedule();
    },
    /** Going to the background, or this account closing: nothing more until `brisk`, and a pull that's out lets go. */
    stop() {
      clearTimeout(timer);
      timer = undefined;
      out?.abort();
    },
    /** This account is done here: no pull is ever scheduled again. */
    close() {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
      out?.abort();
    },
    /** A pull is out now. A pass asked for meanwhile waits for it, and `settled` runs it. */
    pulling: () => running,
    /** For tests and diagnostics. */
    scheduled: () => timer !== undefined,
    /** For tests and diagnostics: pulls in a row that failed. */
    failures: () => failures,
  };
}

/** Why `abandonable` let go. */
export const abandoned = () => new Error("The light pull stopped: the app left the front.");

/**
 * `work`, or a rejection as soon as `signal` aborts. The request itself goes on, and whatever it answers is dropped: the
 * pull asks again from the same cursor next time.
 */
export function abandonable<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) {
    work.catch(() => undefined);
    return Promise.reject(abandoned());
  }
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(abandoned());
    signal.addEventListener("abort", stop);
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}
