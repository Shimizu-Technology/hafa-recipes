import { requireOptionalNativeModule } from "expo-modules-core";
// iOS only. Android, web and builds made before the widget target get nothing, and every call is a safe no-op.
const bridge = requireOptionalNativeModule<{
  areActivitiesEnabled(): boolean;
  reloadWidgets(): void;
}>("HafaBabyCare");
export const nativeCareAvailable = !!bridge;
/** Whether this phone lets the app show Live Activities. False wherever the module is missing. */
export function liveActivitiesEnabled(): boolean {
  try { return bridge?.areActivitiesEnabled() ?? false; } catch { return false; }
}
/** Asks WidgetKit to redraw the care widgets. */
export function reloadCareWidgets(): void {
  try { bridge?.reloadWidgets(); } catch { /* A missed redraw catches up on the widget's own timeline. */ }
}
