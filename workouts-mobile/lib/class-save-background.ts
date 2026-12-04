import { AppState } from "react-native";
import { nativeWatchBridge } from "./watch-native";

export async function beginClassSaveBackground(controller: AbortController) {
  const bridge = await nativeWatchBridge();
  if (!bridge?.beginClassSave || AppState.currentState !== "active") return () => {};
  let id: string | null = null;
  const expired = new Set<string>();
  const subscription = bridge.addListener("onClassSaveExpired", ({ id: ended }) => {
    if (id === ended) controller.abort();
    else if (id === null) expired.add(ended);
  });
  try {
    id = await bridge.beginClassSave();
    if (id !== null && expired.has(id)) controller.abort();
    const timeout = setTimeout(() => controller.abort(), 25_000);
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timeout);
      subscription.remove();
      if (id !== null) void bridge.endClassSave(id).catch(() => undefined);
    };
    if (controller.signal.aborted) end();
    else controller.signal.addEventListener("abort", end, { once: true });
    return () => { controller.signal.removeEventListener("abort", end); end(); };
  } catch {
    subscription.remove();
    return () => {};
  }
}
