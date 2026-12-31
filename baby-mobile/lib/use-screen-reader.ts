import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";

/** One listener for the whole app, however many rows ask: null until the system answers. */
let reader: boolean | null = null, stop: (() => void) | undefined;
const asking = new Set<() => void>();
const heard = (on: boolean) => {
  if (reader === on) return;
  reader = on;
  asking.forEach((redraw) => redraw());
};
function subscribe(redraw: () => void) {
  asking.add(redraw);
  if (!stop) {
    let live = true;
    // A change heard while the first answer is on its way is newer than it.
    let changed = false;
    const events = AccessibilityInfo.addEventListener?.("screenReaderChanged", (on) => { changed = true; heard(on); });
    void AccessibilityInfo.isScreenReaderEnabled?.().then((on) => { if (live && !changed) heard(on); }).catch(() => undefined);
    stop = () => { live = false; events?.remove(); };
  }
  return () => {
    asking.delete(redraw);
    if (asking.size) return;
    stop?.();
    stop = undefined;
    // Nobody's listening now, so what it was may not be so by the next time someone asks.
    reader = null;
  };
}
/** Whether VoiceOver or TalkBack is on, kept current while mounted. Off until the system says so. */
export const useScreenReader = () => useSyncExternalStore(subscribe, () => reader) === true;
