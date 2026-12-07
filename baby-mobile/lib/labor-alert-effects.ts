import { AccessibilityInfo, Platform } from "react-native";
import * as Haptics from "expo-haptics";
import * as Notifications from "expo-notifications";
import { matchLockScreen } from "./labor-rule";
import type { Voice } from "./labor";
import { ordered } from "./reminders";

/** How long after the rule is met the Lock Screen notice waits. With the app open it never shows (it's silent in the foreground), and Dismiss cancels it. */
export const lockScreenDelaySeconds = 30;
const prefix = (childId: string) => `labor-rule:${childId}:`;
/**
 * `labor-rule:<child>:<alert's moment>:<rule>`. The `at` argument everywhere below is that last part (`alertNotice`): the alert and its rule, so clearing one
 * alert's notice can never cancel the one that replaced it, even for another rule at the same moment. Clearing a baby's notices matches the prefix.
 */
const noticeId = (childId: string, at: string) => `${prefix(childId)}${at}`;
/** One line per owner, the same one reminders use (so sign-out's clear waits for a notice being scheduled): a Dismiss during the permission check can't be overtaken by the notice it meant to cancel. */
const inOrder = <T>(owner: string, work: () => Promise<T>) => ordered(owner, work);
const allDone = (results: readonly PromiseSettledResult<unknown>[]) => results.every((result) => result.status === "fulfilled");
/**
 * Cancels and removes these notices, each on its own: one failing mustn't skip the others. Whether they all went: false if the phone refused
 * any of it, so the caller can try again (a notice left on the Lock Screen after the baby is born, say).
 */
const takeAway = async (waiting: (id: string) => boolean, shown: (id: string) => boolean) => {
  const results = await Promise.allSettled([
    Notifications.getAllScheduledNotificationsAsync().then((all) => Promise.allSettled(all.filter((n) => waiting(n.identifier)).map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier)))).then(allDone),
    Notifications.getPresentedNotificationsAsync().then((all) => Promise.allSettled(all.filter((n) => shown(n.request.identifier)).map((n) => Notifications.dismissNotificationAsync(n.request.identifier)))).then(allDone),
  ]);
  return results.every((result) => result.status === "fulfilled" && result.value);
};

/** What the alert does to the phone. Kept apart so a screen test can stand in for it. Nothing here throws. */
export const alertEffects = {
  /** A firm haptic, unlike the saved-tap one. */
  buzz: () => { if (Platform.OS !== "web") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined); },
  /**
   * A local notice for when she's put the phone down: fixed words, no name or numbers, in 30 seconds. It never asks for
   * permission (the phone's answer is whatever she gave Reminders). Named by the baby and the alert (`at`); any older one
   * for that baby is taken away first, in the same step, so one is ever waiting.
   */
  lockScreen: (owner: string, childId: string, voice: Voice = "mine", at = "") => inOrder(owner, async () => {
    if (Platform.OS === "web") return;
    try {
      if (!(await Notifications.getPermissionsAsync()).granted) return;
      const id = noticeId(childId, at), other = (found: string) => found.startsWith(prefix(childId)) && found !== id;
      await takeAway(other, other);
      await Notifications.scheduleNotificationAsync({ identifier: id,
        content: { title: "Håfa Baby", body: matchLockScreen(voice), sound: "default", interruptionLevel: "timeSensitive", data: { laborOwner: owner, child_id: childId } },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: lockScreenDelaySeconds } });
    } catch { /* the banner is still there */ }
  }),
  /** Said aloud by VoiceOver, since a banner that appears under her finger is silent to it. */
  announce: (words: string) => { if (Platform.OS !== "web") void Promise.resolve(AccessibilityInfo.announceForAccessibility(words)).catch(() => undefined); },
  /**
   * Takes away this account's notices for any baby that isn't one she's still expecting or holds an alert for (the family was
   * left or removed, the child deleted, the baby born): scheduled and already delivered, whatever the app's own list says.
   */
  reconcile: (owner: string, expecting: readonly string[]) => inOrder(owner, async () => {
    if (Platform.OS === "web") return;
    const keep = new Set(expecting), strays = (data: unknown) => (data as { laborOwner?: string; child_id?: string } | undefined)?.laborOwner === owner && !keep.has((data as { child_id?: string }).child_id ?? "");
    await Promise.allSettled([
      Notifications.getAllScheduledNotificationsAsync().then((all) => Promise.allSettled(all.filter((n) => strays(n.content.data)).map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier)))),
      Notifications.getPresentedNotificationsAsync().then((all) => Promise.allSettled(all.filter((n) => strays(n.request.content.data)).map((n) => Notifications.dismissNotificationAsync(n.request.identifier)))),
    ]);
  }),
  /**
   * With `at`, only that alert's notice. Without it, every notice for the baby (when the baby is born, say). Whether it's done: false if the
   * phone refused (with `at`, if it refused both the waiting one and the delivered one; nothing there to take is not a refusal).
   */
  clearLockScreen: (owner: string, childId: string, at?: string): Promise<boolean> => inOrder(owner, async () => {
    if (Platform.OS === "web") return true;
    if (at !== undefined) {
      const id = noticeId(childId, at);
      return (await Promise.allSettled([Notifications.cancelScheduledNotificationAsync(id), Notifications.dismissNotificationAsync(id)])).some((result) => result.status === "fulfilled");
    }
    const mine = (found: string) => found.startsWith(prefix(childId));
    return takeAway(mine, mine);
  }),
};
