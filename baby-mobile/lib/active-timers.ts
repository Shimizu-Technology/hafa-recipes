import { AppState } from "react-native";

/**
 * Runs `start` only while the app is in front: at once if it is, again each time it comes back, and the stop it returns as
 * soon as it leaves (inactive included). React Native keeps its timers in the background, and an overdue one fires into
 * JavaScript on every background wake: a Lock Screen tap, a finished upload, a Live Activity update. Build 97 crashed in
 * one, locked. Returns the cleanup for an effect.
 */
export function whileActive(start: () => (() => void) | void): () => void {
  let stop: (() => void) | void, closed = false;
  const halt = () => { const was = stop; stop = undefined; was?.(); };
  // A start can close it from inside (a catch-up tick that finds it's done): what it just began stops at once.
  const begin = () => { halt(); const next = start(); if (closed) next?.(); else stop = next; };
  const app = AppState.addEventListener("change", (status) => { if (status === "active") begin(); else halt(); });
  if (AppState.currentState === "active") begin();
  return () => { closed = true; halt(); app.remove(); };
}

/** `setInterval`, only while the app is in front. `catchUp` ticks once on coming back, for what moved on while it was away. */
export function activeInterval(tick: () => void, ms: number, catchUp = false): () => void {
  // Only a start already in front, as it's set up, has nothing to catch up on. One launched in the background does.
  let initial = true;
  const stop = whileActive(() => {
    if (catchUp && !initial) tick();
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  });
  initial = false;
  return stop;
}

/** `setTimeout` for the moment `at` (ms since the epoch), only while the app is in front. Missed while away, it fires on coming back. */
export function activeTimeoutAt(fire: () => void, at: number): () => void {
  let fired = false, done = () => {};
  done = whileActive(() => {
    if (fired) return;
    // Once fired it listens no more.
    const timer = setTimeout(() => { fired = true; done(); fire(); }, Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  });
  return done;
}
