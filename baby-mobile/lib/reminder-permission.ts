import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AppState, Platform } from "react-native";
import * as Notifications from "expo-notifications";
import type { ReminderKind } from "./models";
import type { PermissionAnswer } from "./reminder-prefs";
import { requestReminders } from "./reminders";

/** The only reason this app ever asks, said before the phone's own question. */
const reasons: Partial<Record<ReminderKind, string>> = {
  feed_interval: "So Håfa Baby can tell you when it’s been the hours you chose since the last feed, even with the app closed.",
  event: "So Håfa Baby can tell you about what’s on your calendar, even with the app closed.",
  running_timer: "So Håfa Baby can tell you when a feed or sleep timer is still running, even with the app closed.",
  pregnancy_week: "So Håfa Baby can tell you when a new week starts, even with the app closed.",
  visit_prep: "So Håfa Baby can tell you the evening before a visit you’ve saved questions for, even with the app closed.",
  import: "So Håfa Baby can tell you when a post you saved has finished, even with the app closed.",
  family_news: "So your family can tell you the moment labor starts or the baby is here, even with the app closed.",
};

/** A medicine's daily check is this phone's own, not one of the API's kinds. */
export const medicineReason = "So Håfa Baby can remind you about the daily check you chose, even with the app closed. It never suggests a dose or a time.";
/** Settings and Today ask for everything at once. */
export const notifyReason = "So your reminders and family news reach this phone, even with Håfa Baby closed.";

/**
 * What the phone allows now. Never prompts. "ask" means the phone can still put its own question: on iOS, only before
 * it ever has, and iOS lists no Notifications switch in its Settings for the app until then.
 */
export type NotifyStatus = "granted" | "ask" | "denied";
export async function notifyStatus(): Promise<NotifyStatus> {
  if (Platform.OS === "web") return "denied";
  const now = await Notifications.getPermissionsAsync();
  // iOS's provisional and ephemeral answers come back as undetermined, so they're "ask" on purpose: this app never asks
  // for either, and asking again is what turns one into a full answer with a Notifications switch.
  return now.granted ? "granted" : now.canAskAgain ? "ask" : "denied";
}

/** Read now and again whenever the app comes back, say from the phone's Settings. Null until it's known. */
export function useNotifyStatus(on = true) {
  const [status, setStatus] = useState<NotifyStatus | null>(null), live = useRef(on);
  live.current = on;
  const look = useCallback(() => notifyStatus().then((now) => { if (live.current) setStatus(now); }, () => undefined), []);
  useEffect(() => {
    // Forgotten when it's not wanted, so turning back on can't flash what the phone allowed last time.
    if (!on) {
      setStatus(null);
      return;
    }
    void look();
    const app = AppState.addEventListener("change", (now) => { if (now === "active") void look(); });
    return () => app.remove();
  }, [on, look]);
  return [status, look] as const;
}

/** The phone's own question, for a screen that has already said why. */
export async function requestNotify(): Promise<"granted" | "denied"> {
  try {
    await requestReminders();
    return "granted";
  } catch {
    return "denied";
  }
}

/** One question at a time: a second tap, or a second screen asking, waits for the first answer instead of asking again. */
let asking: Promise<PermissionAnswer> | null = null;
export function askToNotify(kind: ReminderKind | "medicine_check" | "all", reason?: string): Promise<PermissionAnswer> {
  asking ??= ask(kind, reason).finally(() => { asking = null; });
  return asking;
}
async function ask(kind: ReminderKind | "medicine_check" | "all", reason?: string): Promise<PermissionAnswer> {
  const now = await notifyStatus();
  if (now !== "ask") return now;
  const go = await new Promise<boolean>((answer) =>
    Alert.alert("Turn on notifications?", reason ?? (kind === "all" ? notifyReason : reasons[kind as ReminderKind]) ?? "So Håfa Baby can remind you, even with the app closed.", [
      { text: "Not now", style: "cancel", onPress: () => answer(false) },
      { text: "Continue", onPress: () => answer(true) },
    ], { cancelable: true, onDismiss: () => answer(false) })
  );
  return go ? requestNotify() : "later";
}
