import { expect, it, vi } from "vitest";
import type { NotificationResponse } from "expo-notifications";
import { nativeNotifications, notificationOwner, observeNotificationResponses } from "./notifications-adapter";

const native = vi.hoisted(() => ({
  last: vi.fn(),
  clear: vi.fn(async () => {}),
  listen: vi.fn<(handler: (response: NotificationResponse) => void) => { remove(): void }>(),
  schedule: vi.fn(),
  list: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" }, Linking: {} }));
vi.mock("expo-notifications", () => ({
  DEFAULT_ACTION_IDENTIFIER: "default",
  SchedulableTriggerInputTypes: { DAILY: "daily" },
  setNotificationHandler: vi.fn(),
  getLastNotificationResponseAsync: native.last,
  clearLastNotificationResponseAsync: native.clear,
  addNotificationResponseReceivedListener: native.listen,
  scheduleNotificationAsync: native.schedule,
  getAllScheduledNotificationsAsync: native.list,
  cancelScheduledNotificationAsync: native.cancel,
}));

it("schedules an owned daily calendar trigger without a fixed offset", async () => {
  const adapter = await nativeNotifications();
  const intent = {
    id: "hafa-workouts:v1:owner:morning", owner_scope: "owner", kind: "morning" as const,
    hour: 7, minute: 15, fingerprint: "morning",
  };
  await adapter.schedule(intent);
  const [request] = native.schedule.mock.calls[0];
  expect(request).toMatchObject({
    identifier: intent.id,
    trigger: { type: "daily", hour: 7, minute: 15, channelId: "hafa-workouts-reminders" },
  });
  native.list.mockResolvedValue([request]);
  expect(await adapter.list()).toEqual([intent]);
});

it("delivers duplicate cold and warm taps once per morning, even after resubscribing", async () => {
  const scope = "tap-owner";
  const response = (date: number) => ({
    actionIdentifier: "default",
    notification: {
      date,
      request: {
        identifier: `hafa-workouts:v1:${scope}:morning`,
        content: { data: { kind: "morning", owner_scope: scope } },
      },
    },
  }) as unknown as NotificationResponse;
  const first = response(1000);
  const next = response(86_401_000);
  native.last.mockResolvedValue(first);
  native.listen.mockReturnValue({ remove: vi.fn() });
  const open = vi.fn();
  notificationOwner(scope);
  const close = await observeNotificationResponses(scope, open);
  const tap = native.listen.mock.lastCall![0];
  tap(first);
  tap(first);
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "morning" }));
  tap(next);
  tap(next);
  expect(open).toHaveBeenCalledTimes(2);
  expect(native.clear).toHaveBeenCalledTimes(2);

  close();
  native.last.mockResolvedValue(next);
  const closeAgain = await observeNotificationResponses(scope, open);
  expect(open).toHaveBeenCalledTimes(2);
  closeAgain();
  notificationOwner(null);
});
