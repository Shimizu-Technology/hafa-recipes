import { createContext, useContext } from 'react';

// A separate boolean so tab chrome and lists re-render only when the pill comes or goes, not every tick.
export const CookTimerRunningContext = createContext(false);

/** True while the cook timer pill shows: outside cook mode, with a timer counting, paused or done and not yet put away. */
export function useCookTimerRunning() {
  return useContext(CookTimerRunningContext);
}
