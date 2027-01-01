import { createContext, useContext } from "react";
import { router } from "expo-router";

/** True inside a sheet over the page (a log form, a visit's part). */
export const OverPage = createContext(false);

/** Help as its page, or from a sheet as its own sheet on top, so the form under it keeps what was typed. */
export function useOpenHelp() {
  const over = useContext(OverPage);
  return () => router.push(over ? "/help-sheet" : "/help");
}
