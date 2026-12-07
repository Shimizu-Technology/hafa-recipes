import { AccessibilityInfo, Platform } from "react-native";
import * as Haptics from "expo-haptics";
import * as Notifications from "expo-notifications";
import { matchLockScreen } from "./labor-rule";
import type { Voice } from "./labor";
import { ordered } from "./reminders";

/** How long after the rule is met the Lock Screen notice waits. With the app open it never shows (it's silent in the foreground), and Dismiss cancels it. */
export const lockScreenDelaySeconds = 30;
const noticeId = (childId: string) => `labor-rule:${childId}`;
/** One line per owner, the same one reminders use (so sign-out's clear waits for a notice being scheduled): a Dismiss during the permission check can't be overtaken by the notice it meant to cancel. */
const inOrder = <T>(owner: string, work: () => Promise<T>) => ordered(owner, work);

/** What the alert does to the phone. Kept apart so a screen test can stand in for it. Nothing here throws. */
export const alertEffects = {
  /** A firm haptic, unlike the saved-tap one. */
  buzz: () => { if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined); },
  /**
   * A local notice for when she's put the phone down: fixed words, no name or numbers, in 30 seconds. It never asks for
   * permission (the phone's answer is whatever she gave Reminders). Named by the baby, so one is ever waiting.
   */
  lockScreen: (owner: string, childId: string, voice: Voice = "mine") => inOrder(owner, async () => {
    if (Platform.OS === "web") return;
    try {
      if (!(await Notifications.getPermissionsAsync()).granted) return;
      await Notifications.scheduleNotificationAsync({ identifier: noticeId(childId),
        content: { title: "Håfa Baby", body: matchLockScreen(voice), sound: "default", interruptionLevel: "timeSensitive", data: { laborOwner: owner, child_id: childId } },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: lockScreenDelaySeconds } });
    } catch { /* the banner is still there */ }
  }),
  /** Said aloud by VoiceOver, since a banner that appears under her finger is silent to it. */
  announce: (words: string) => { if (Platform.OS !== "web") void Promise.resolve(AccessibilityInfo.announceForAccessibility(words)).catch(() => undefined); },
  /**
   * Takes away this account's notices for any baby that isn't one she's still expecting (the family was left or removed, the
   * child deleted, the baby born): scheduled and already delivered, whatever the app's own list says.
   */
  reconcile: (owner: string, expecting: readonly string[]) => inOrder(owner, async () => {
    if (Platform.OS === "web") return;
    const keep = new Set(expecting.map(noticeId)), strays = (id: string, data: unknown) => (data as { laborOwner?: string } | undefined)?.laborOwner === owner && !keep.has(id);
    await Promise.allSettled([
      Notifications.getAllScheduledNotificationsAsync().then((all) => Promise.allSettled(all.filter((n) => strays(n.identifier, n.content.data)).map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier)))),
      Notifications.getPresentedNotificationsAsync().then((all) => Promise.allSettled(all.filter((n) => strays(n.request.identifier, n.request.content.data)).map((n) => Notifications.dismissNotificationAsync(n.request.identifier)))),
    ]);
  }),
  clearLockScreen: (owner: string, childId: string) => inOrder(owner, async () => {
    if (Platform.OS === "web") return;
    // Each on its own: one failing (nothing waiting, nothing delivered) mustn't skip the other.
    await Promise.allSettled([Notifications.cancelScheduledNotificationAsync(noticeId(childId)), Notifications.dismissNotificationAsync(noticeId(childId))]);
  }),
};
