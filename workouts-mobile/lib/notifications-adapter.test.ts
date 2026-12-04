import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import type { NotificationResponse } from "expo-notifications";
import { nativeNotifications, notificationOwner, observeNotificationResponses } from "./notifications-adapter";

const native = vi.hoisted(() => ({
  setHandler: vi.fn(),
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
  setNotificationHandler: native.setHandler,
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

it("imports expo-notifications statically so non-dev Metro bundles do not fail on async chunk URLs", () => {
  const source = readFileSync(new URL("./notifications-adapter.ts", import.meta.url), "utf8");
  expect(source).not.toMatch(/\bimport\s*\(\s*["']expo-notifications["']\s*\)/);
});

it("logs swallowed native notification setup errors in development builds only, without user content", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  native.setHandler.mockImplementationOnce(() => {
    throw new Error("Native handler init failed");
  });
  vi.stubGlobal("__DEV__", true);
  try {
    const adapter = await nativeNotifications();
    expect(await adapter.permission(false)).toBe("unavailable");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("nativeNotifications");
    expect(String(warn.mock.calls[0][0])).toContain("Error: Native handler init failed");
  } finally {
    vi.unstubAllGlobals();
  }

  warn.mockClear();
  native.setHandler.mockImplementationOnce(() => {
    throw new Error("Native handler init failed");
  });
  vi.stubGlobal("__DEV__", false);
  try {
    const adapter = await nativeNotifications();
    expect(await adapter.permission(false)).toBe("unavailable");
    expect(warn).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    warn.mockRestore();
  }
});
