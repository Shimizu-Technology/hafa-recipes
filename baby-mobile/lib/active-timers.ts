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
  let started = false;
  return whileActive(() => {
    if (catchUp && started) tick();
    started = true;
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  });
}

/** `setTimeout` for the moment `at` (ms since the epoch), only while the app is in front. Missed while away, it fires on coming back. */
export function activeTimeoutAt(fire: () => void, at: number): () => void {
  let fired = false;
  return whileActive(() => {
    if (fired) return;
    const timer = setTimeout(() => { fired = true; fire(); }, Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  });
}
