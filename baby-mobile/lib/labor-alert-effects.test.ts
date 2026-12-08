import { beforeEach, describe, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({ order: [] as string[], allScheduled: [] as any[], allPresented: [] as any[], cancelFails: false, dismissFails: false, granted: true, asked: 0, scheduled: [] as any[], cancelled: [] as string[], dismissed: [] as string[], haptics: [] as string[], announced: [] as string[], os: "ios" }));
vi.mock("react-native", () => ({ Platform: { get OS() { return native.os; } }, AccessibilityInfo: { announceForAccessibility: (words: string) => { native.announced.push(words); } } }));
vi.mock("expo-haptics", () => ({ NotificationFeedbackType: { Warning: "warning" }, notificationAsync: vi.fn(async (kind: string) => { native.haptics.push(kind); }) }));
vi.mock("expo-notifications", () => ({
  SchedulableTriggerInputTypes: { TIME_INTERVAL: "timeInterval" },
  getPermissionsAsync: vi.fn(async () => ({ granted: native.granted })),
  requestPermissionsAsync: vi.fn(async () => { native.asked++; return { granted: true }; }),
  getAllScheduledNotificationsAsync: vi.fn(async () => native.allScheduled),
  getPresentedNotificationsAsync: vi.fn(async () => native.allPresented),
  scheduleNotificationAsync: vi.fn(async (request: any) => { native.order.push("schedule"); native.scheduled.push(request); native.allScheduled.push({ identifier: request.identifier, content: request.content }); return "x"; }),
  cancelScheduledNotificationAsync: vi.fn(async (id: string) => { native.order.push("cancel"); native.cancelled.push(id); if (native.cancelFails) throw Error("nothing scheduled"); }),
  dismissNotificationAsync: vi.fn(async (id: string) => { native.order.push("dismiss"); native.dismissed.push(id); if (native.dismissFails) throw Error("nothing delivered"); }),
}));
import { alertEffects, lockScreenDelaySeconds } from "./labor-alert-effects";
import { matchLockScreen } from "./labor-rule";

beforeEach(() => { Object.assign(native, { order: [], allScheduled: [], allPresented: [], cancelFails: false, dismissFails: false, granted: true, asked: 0, scheduled: [], cancelled: [], dismissed: [], haptics: [], announced: [], os: "ios" }); });

const AT = "2026-12-08T01:00:00.000Z", NEWER = "2026-12-08T03:30:00.000Z", id = (child: string, at = AT) => `labor-rule:${child}:${at}`;

describe("what reaches her when she isn't looking at the app (#979)", () => {
  it("schedules one local notice for a baby, in 30 seconds, with fixed words: no name, numbers or child in the text", async () => {
    await alertEffects.lockScreen("kami", "baby", "mine", AT);
    expect(native.scheduled).toEqual([{ identifier: id("baby"), content: expect.objectContaining({ title: "Håfa Baby", body: matchLockScreen("mine"), sound: "default", interruptionLevel: "timeSensitive",
      data: { laborOwner: "kami", child_id: "baby" } }), trigger: { type: "timeInterval", seconds: lockScreenDelaySeconds } }]);
    expect(lockScreenDelaySeconds).toBe(30);
    expect(`${native.scheduled[0].content.title} ${native.scheduled[0].content.body}`).not.toMatch(/\d|Mia|Kami/);
  });
  it("words the notice for her partner's phone without \"your\", and still has no name or numbers", async () => {
    await alertEffects.lockScreen("leon", "baby", { name: "Kami" }, AT);
    expect(native.scheduled[0].content.body).toBe("Contractions match the plan. Open Håfa Baby.");
  });
  it("never asks for permission: nothing is scheduled when notifications are off, and the banner still shows", async () => {
    native.granted = false;
    await alertEffects.lockScreen("kami", "baby");
    expect(native.asked).toBe(0);
    expect(native.scheduled).toEqual([]);
  });
  it("takes the waiting notice and one already delivered away when she dismisses the alert", async () => {
    await alertEffects.clearLockScreen("kami", "baby", AT);
    expect(native.cancelled).toEqual([id("baby")]);
    expect(native.dismissed).toEqual([id("baby")]);
  });
  it("takes the delivered one away even if nothing was waiting, and the waiting one even if nothing was delivered", async () => {
    native.cancelFails = true;
    await alertEffects.clearLockScreen("kami", "baby", AT);
    expect(native.dismissed).toEqual([id("baby")]);
    native.cancelFails = false; native.dismissFails = true; native.cancelled = []; native.dismissed = [];
    await alertEffects.clearLockScreen("kami", "baby", AT);
    expect(native.cancelled).toEqual([id("baby")]);
  });
  it("says whether the notice is gone, so a refusal can be tried again: nothing there is fine, the phone refusing either half is not", async () => {
    // Nothing waiting and nothing delivered (the phone has nothing to take, and says so by finishing) is a success, for one alert's notice and for all of a baby's.
    expect(await alertEffects.clearLockScreen("kami", "baby", AT)).toBe(true);
    expect(await alertEffects.clearLockScreen("kami", "baby")).toBe(true);
    // Either half refused: not gone, so the caller asks again (a delivered notice that can't be dismissed stays on the Lock Screen).
    native.cancelFails = true;
    expect(await alertEffects.clearLockScreen("kami", "baby", AT)).toBe(false);
    native.cancelFails = false; native.dismissFails = true;
    expect(await alertEffects.clearLockScreen("kami", "baby", AT)).toBe(false);
    native.allPresented = [{ request: { identifier: id("baby"), content: { data: { laborOwner: "kami", child_id: "baby" } } } }];
    expect(await alertEffects.clearLockScreen("kami", "baby")).toBe(false);
    native.dismissFails = false;
    expect(await alertEffects.clearLockScreen("kami", "baby")).toBe(true);
  });
  it("buzzes with a firm haptic and says it aloud", async () => {
    alertEffects.buzz();
    alertEffects.announce("Your contractions match your 5-1-1 plan for the last hour. Call your provider or head in, as planned.");
    await Promise.resolve();
    expect(native.haptics).toEqual(["warning"]);
    expect(native.announced).toHaveLength(1);
  });
  it("does nothing on the web, and never throws", async () => {
    native.os = "web";
    alertEffects.buzz();
    await alertEffects.lockScreen("kami", "baby", "mine", AT);
    await alertEffects.clearLockScreen("kami", "baby", AT);
    expect([native.haptics, native.scheduled, native.cancelled]).toEqual([[], [], []]);
  });
  it("takes this account's notices for a baby she's no longer expecting away, scheduled or delivered, and only those", async () => {
    const waiting = (identifier: string, child: string, owner = "kami") => ({ identifier, content: { data: { laborOwner: owner, child_id: child } } }), shown = (identifier: string, child: string, owner = "kami") => ({ request: { identifier, content: { data: { laborOwner: owner, child_id: child } } } });
    native.allScheduled = [waiting(id("baby"), "baby"), waiting(id("gone"), "gone"), waiting(id("theirs"), "theirs", "someone"), { identifier: "other", content: { data: {} } }];
    native.allPresented = [shown(id("baby"), "baby"), shown(id("gone"), "gone"), shown(id("theirs"), "theirs", "someone")];
    await alertEffects.reconcile("kami", ["baby"]);
    expect(native.cancelled).toEqual([id("gone")]);
    expect(native.dismissed).toEqual([id("gone")]);
    native.cancelled = []; native.dismissed = [];
    await alertEffects.reconcile("kami", []);
    expect(native.cancelled.sort()).toEqual([id("baby"), id("gone")]);
  });
  it("clearing one alert's notice leaves the one that replaced it alone, and a new one takes the old one for that baby away in the same step", async () => {
    const waiting = (identifier: string, child: string) => ({ identifier, content: { data: { laborOwner: "kami", child_id: child } } });
    native.allScheduled = [waiting(id("baby", AT), "baby"), waiting(id("sister", AT), "sister")];
    native.allPresented = [{ request: waiting(id("baby", AT), "baby") }];
    // The old alert's notice is cleared by its own id: a newer one for the same baby is untouched.
    native.allScheduled.push(waiting(id("baby", NEWER), "baby"));
    await alertEffects.clearLockScreen("kami", "baby", AT);
    expect(native.cancelled).toEqual([id("baby", AT)]);
    native.cancelled = []; native.dismissed = []; native.order = [];
    // A new alert for the baby: its older one goes (waiting or delivered), another baby's stays, and the new one is scheduled after.
    await alertEffects.lockScreen("kami", "baby", "mine", "2026-12-08T05:00:00.000Z");
    expect(native.cancelled.sort()).toEqual([id("baby", AT), id("baby", NEWER)].sort());
    expect(native.dismissed).toEqual([id("baby", AT)]);
    expect(native.order.lastIndexOf("schedule")).toBe(native.order.length - 1);
    expect(native.scheduled.map((r) => r.identifier)).toEqual([id("baby", "2026-12-08T05:00:00.000Z")]);
    // With no `at`, every notice for the baby goes (it was born, say), and nobody else's.
    native.cancelled = []; native.dismissed = [];
    native.allScheduled = [waiting(id("baby", AT), "baby"), waiting(id("baby", NEWER), "baby"), waiting(id("sister", AT), "sister")];
    await alertEffects.clearLockScreen("kami", "baby");
    expect(native.cancelled.sort()).toEqual([id("baby", AT), id("baby", NEWER)].sort());
  });
  it("runs one at a time, so a Dismiss during the permission check can't be overtaken by the notice it meant to cancel", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const notifications = await import("expo-notifications");
    (notifications.getPermissionsAsync as unknown as { mockImplementationOnce: (f: () => Promise<{ granted: boolean }>) => void }).mockImplementationOnce(async () => { await gate; return { granted: true }; });
    const scheduling = alertEffects.lockScreen("kami", "baby", "mine", AT), clearing = alertEffects.clearLockScreen("kami", "baby", AT);
    // Let everything that isn't held up run: the cancel must still be waiting behind the notice, not racing it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(native.order).toEqual([]);
    release();
    await Promise.all([scheduling, clearing]);
    expect(native.order[0]).toBe("schedule");
    expect(native.order.slice(1).sort()).toEqual(["cancel", "dismiss"]);
    expect(native.scheduled).toHaveLength(1);
  });
  it("is one line with sign-out's clear for the same owner: a notice being scheduled is cancelled by it, not left behind", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const notifications = await import("expo-notifications");
    (notifications.getPermissionsAsync as unknown as { mockImplementationOnce: (f: () => Promise<{ granted: boolean }>) => void }).mockImplementationOnce(async () => { await gate; return { granted: true }; });
    const { clearReminders } = await import("./reminders");
    const scheduling = alertEffects.lockScreen("kami", "baby", "mine", AT), signOut = clearReminders("kami");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(native.order).toEqual([]);
    release();
    await Promise.all([scheduling, signOut]);
    expect(native.order[0]).toBe("schedule");
    expect(native.order).toContain("cancel");
    expect(native.cancelled).toContain(id("baby"));
  });
  it("names a notice by its alert and its rule: clearing one never cancels a replacement for another rule at the same moment", async () => {
    const waiting = (identifier: string) => ({ identifier, content: { data: { laborOwner: "kami", child_id: "baby" } } });
    native.allScheduled = [waiting(id("baby", `${AT}:5-1-1`)), waiting(id("baby", `${AT}:3-1-1`))];
    await alertEffects.clearLockScreen("kami", "baby", `${AT}:5-1-1`);
    expect(native.cancelled).toEqual([id("baby", `${AT}:5-1-1`)]);
    // Clearing the baby's notices as a whole (no alert named) still takes both.
    native.cancelled = [];
    await alertEffects.clearLockScreen("kami", "baby");
    expect(native.cancelled.sort()).toEqual([id("baby", `${AT}:3-1-1`), id("baby", `${AT}:5-1-1`)].sort());
  });
});
