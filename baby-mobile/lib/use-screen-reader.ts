import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";

/** One listener for the whole app, however many rows ask. Off until the system answers. */
let reader = false, stop: (() => void) | undefined;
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
    // What it was stays until the next asker hears from the system, so a list swapping all its rows doesn't flicker.
    stop = undefined;
  };
}
const quiet = () => () => undefined;
/** Whether VoiceOver or TalkBack is on, kept current while mounted. With `asks` false it listens to nothing and is off. */
export const useScreenReader = (asks = true) => useSyncExternalStore(asks ? subscribe : quiet, () => asks && reader);
