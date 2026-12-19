import * as Updates from "expo-updates";

type Running = { isEmbeddedLaunch: boolean; updateId: string | null };

/** For support: which JavaScript this phone is running. "Built-in" is the bundle inside the TestFlight build itself. */
export function runningUpdateLabel(running: Running = Updates): string {
  return running.isEmbeddedLaunch || !running.updateId ? "Built-in" : `Update ${running.updateId.slice(0, 8)}`;
}
