import { createContext, useContext } from "react";
import { router } from "expo-router";

/** True inside a sheet over the page (a log form, a visit's part), and in Help on top of one. */
export const OverPage = createContext(false);

/**
 * Help as its page, or from a sheet as its own sheet on top, so the form under it keeps what was typed. `navigate`, so a
 * double tap opens it once.
 */
export function useOpenHelp() {
  const over = useContext(OverPage);
  return () => router.navigate(over ? "/help-sheet" : "/help");
}

/**
 * Runs `go` when nothing is on top of this sheet: at once, or when Help over it is closed. Going back from under Help
 * would take Help, with its numbers to call, off the screen. Returns what stops the wait.
 */
export function onceOnTop(navigation: { isFocused: () => boolean; addListener: (event: "focus", heard: () => void) => () => void }, go: () => void) {
  if (navigation.isFocused()) { go(); return () => undefined; }
  const off = navigation.addListener("focus", () => { off(); go(); });
  return off;
}
