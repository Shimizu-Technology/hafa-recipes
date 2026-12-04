import { it, expect, vi } from "vitest";
import {
  createReminders,
  defaultReminderSettings,
  notificationIntents,
  reminderErrors,
  type LocalNotifications,
  type NotificationIntent,
} from "./reminders";
function fixture() {
  const saved = new Map<string, string>();
  const pending = new Map<string, NotificationIntent>();
  let current: string | null = "stable:workouts:2";
  let permission: "granted" | "denied" = "granted";
  const adapter: LocalNotifications = {
    permission: vi.fn(async () => permission),
    list: vi.fn(async () => [...pending.values()]),
    schedule: vi.fn(async (intent) => {
      pending.set(intent.id, intent);
    }),
    cancel: vi.fn(async (id) => {
      pending.delete(id);
    }),
    openSettings: vi.fn(async () => {}),
  };
  const deps = {
    storage: {
      getItem: async (k: string) => saved.get(k) ?? null,
      setItem: async (k: string, v: string) => {
        saved.set(k, v);
      },
      removeItem: async (k: string) => {
        saved.delete(k);
      },
    },
    adapter,
    owner_scope: "stable:workouts:2",
    currentOwnerScope: () => current,
    now: () => 10000,
  };
  return {
    saved,
    pending,
    adapter,
    deps,
    controller: createReminders(deps),
    owner: (value: string | null) => {
      current = value;
    },
    permission: (value: "granted" | "denied") => {
      permission = value;
    },
  };
}
it("maps Monday-zero profile days to Sunday-one device trigger days without inferring completion", () => {
  const result = notificationIntents(
    "scope",
    { ...defaultReminderSettings(), weekly_enabled: true, days: [0, 6] },
    null,
    0
  );
  expect(result.map((item) => item.weekday)).toEqual([2, 1]);
  expect(result.every((item) => item.kind === "routine")).toBe(true);
  expect(reminderErrors({ ...defaultReminderSettings(), weekly_enabled: true })).toHaveLength(1);
});
it("rest alerts follow persisted deadlines and cancel on pause/finish rather than completing a set", async () => {
  const f = fixture();
  await f.controller.load();
  await f.controller.save({ ...defaultReminderSettings(), rest_enabled: true });
  await f.controller.timer({ session_id: "session", until: 20000 });
  expect([...f.pending.values()][0]).toMatchObject({ until: 20000, session_id: "session" });
  await f.controller.timer(null);
  expect(f.pending.size).toBe(0);
  expect(f.controller.snapshot().timer).toBeNull();
});
it("permission denial saves optional preferences and keeps timers usable without scheduling", async () => {
  const f = fixture();
  await f.controller.load();
  f.permission("denied");
  await f.controller.save({ ...defaultReminderSettings(), rest_enabled: true });
  await f.controller.timer({ session_id: "session", until: 20000 });
  expect(f.controller.snapshot().permission).toBe("denied");
  expect(f.controller.snapshot().settings.rest_enabled).toBe(true);
  expect(f.pending.size).toBe(0);
});
it("restarts from exact timer/settings checkpoints and does not create another copy of an existing alert", async () => {
  const f = fixture();
  await f.controller.load();
  await f.controller.save({ ...defaultReminderSettings(), rest_enabled: true });
  await f.controller.timer({ session_id: "session", until: 20000 });
  const before = vi.mocked(f.adapter.schedule).mock.calls.length;
  const restored = createReminders(f.deps);
  await restored.load();
  expect(restored.snapshot().timer).toEqual({ session_id: "session", until: 20000 });
  expect(f.adapter.schedule).toHaveBeenCalledTimes(before);
});
it("account switches during an OS schedule cancel that exact owned alert and never cancel unrelated app data", async () => {
  const f = fixture();
  await f.controller.load();
  vi.mocked(f.adapter.schedule).mockImplementationOnce(async (intent) => {
    f.pending.set(intent.id, intent);
    f.owner("other:workouts:2");
  });
  await expect(f.controller.save({ ...defaultReminderSettings(), weekly_enabled: true, days: [0] })).rejects.toThrow(
    "account changed"
  );
  expect(f.pending.size).toBe(0);
});
it("cleanup only cancels the original account namespace and leaves other owners alone", async () => {
  const f = fixture();
  await f.controller.load();
  await f.controller.save({ ...defaultReminderSettings(), weekly_enabled: true, days: [0] });
  const unrelated = {
    id: "hafa-workouts:v1:other:routine:1",
    owner_scope: "other",
    kind: "routine" as const,
    fingerprint: "other",
  };
  f.pending.set(unrelated.id, unrelated);
  f.owner(null);
  await f.controller.cleanupOwned();
  expect([...f.pending.values()]).toEqual([unrelated]);
});
it("does not overwrite malformed preferences when a timer update is attempted after load failure", async () => {
  const f = fixture();
  f.saved.set("hafa-workouts:reminders:v1:stable%3Aworkouts%3A2", "broken");
  await expect(f.controller.load()).rejects.toThrow();
  await expect(f.controller.timer(null)).rejects.toThrow("load");
  expect([...f.saved.values()]).toEqual(["broken"]);
});
it("the countdown saves when it's picked, keeps the other choices and schedules nothing", async () => {
  const f = fixture();
  await f.controller.load();
  await f.controller.save({ ...defaultReminderSettings(), rest_enabled: true });
  await f.controller.setLeadIn(0);
  expect(f.controller.snapshot().settings).toMatchObject({ rest_enabled: true, lead_in_seconds: 0 });
  expect(JSON.parse([...f.saved.values()][0]).settings.lead_in_seconds).toBe(0);
  expect(f.pending.size).toBe(0);
  await expect(f.controller.setLeadIn(7)).rejects.toThrow("Choose a countdown of off, 3, 5 or 10 seconds.");
  expect(f.controller.snapshot().settings.lead_in_seconds).toBe(0);
});

const morning = { hour: 7, minute: 15 };

it("starts off and requests notification permission only when saving the morning reminder on", async () => {
  const f = fixture();
  f.permission("denied");
  await f.controller.load();
  expect(f.controller.snapshot().settings.morning).toBeFalsy();
  await f.controller.saveMorning(null);
  await f.controller.resume();
  expect(f.adapter.permission).not.toHaveBeenCalledWith(true);
  expect(f.pending.size).toBe(0);

  vi.mocked(f.adapter.permission).mockImplementation(async (request) => request ? "granted" : "denied");
  await f.controller.saveMorning(morning);
  expect(vi.mocked(f.adapter.permission).mock.calls.filter(([request]) => request)).toEqual([[true]]);
  expect([...f.pending.values()]).toEqual([expect.objectContaining({ kind: "morning", ...morning })]);
});

it("edits the morning time in place and leaves the existing alert choices intact", async () => {
  const f = fixture();
  await f.controller.load();
  const otherSettings = { ...defaultReminderSettings(), weekly_enabled: true, days: [1] };
  await f.controller.save(otherSettings);
  vi.mocked(f.adapter.permission).mockClear();
  await f.controller.saveMorning(morning);
  const original = [...f.pending.values()].find(({ kind }) => kind === "morning")!;
  await f.controller.saveMorning({ hour: 8, minute: 30 });
  expect(f.adapter.cancel).toHaveBeenCalledWith(original.id);
  expect(f.pending.size).toBe(2);
  expect(f.pending.get(original.id)).toMatchObject({ hour: 8, minute: 30 });
  expect(f.adapter.permission).not.toHaveBeenCalledWith(true);

  await f.controller.save(otherSettings);
  const restored = createReminders(f.deps);
  await restored.load();
  expect(restored.snapshot().settings.morning).toEqual({ hour: 8, minute: 30 });
});

it("disables and cancels the saved morning reminder without requesting permission", async () => {
  const f = fixture();
  await f.controller.load();
  await f.controller.saveMorning(morning);
  const [intent] = f.pending.values();
  await f.controller.saveMorning(null);
  expect(f.adapter.cancel).toHaveBeenCalledWith(intent.id);
  expect(f.pending.size).toBe(0);
  expect(f.controller.snapshot().settings.morning).toBeNull();
  expect(f.adapter.permission).not.toHaveBeenCalledWith(true);
});

it("cancels an outstanding morning reminder during the sign-out cleanup", async () => {
  const f = fixture();
  await f.controller.load();
  await f.controller.saveMorning(morning);
  const [intent] = f.pending.values();
  f.owner(null);
  await f.controller.cleanupOwned();
  expect(f.adapter.cancel).toHaveBeenCalledWith(intent.id);
  expect(f.pending.size).toBe(0);
});

it("keeps the morning reminder off on denial and provides the device Settings path", async () => {
  const f = fixture();
  f.permission("denied");
  await f.controller.load();
  await expect(f.controller.saveMorning(morning)).rejects.toThrow(
    "The morning reminder is off. Allow notifications for Håfa Workouts in Settings"
  );
  expect(f.controller.snapshot().settings.morning).toBeNull();
  expect(f.adapter.schedule).not.toHaveBeenCalled();
  await f.controller.openSettings();
  expect(f.adapter.openSettings).toHaveBeenCalledOnce();
});

it("reconciles a timezone change at the same wall-clock time without a second alert", async () => {
  const f = fixture();
  const formatter = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
  const options = Intl.DateTimeFormat().resolvedOptions();
  try {
    formatter.mockReturnValue({ ...options, timeZone: "Pacific/Guam" });
    await f.controller.load();
    await f.controller.saveMorning(morning);
    const [original] = f.pending.values();
    formatter.mockReturnValue({ ...options, timeZone: "America/Los_Angeles" });
    await f.controller.resume();
    expect(f.adapter.cancel).toHaveBeenCalledWith(original.id);
    expect(f.pending.size).toBe(1);
    expect(f.pending.get(original.id)).toMatchObject({
      ...morning,
      fingerprint: expect.stringContaining("America/Los_Angeles"),
    });
    expect(f.adapter.permission).not.toHaveBeenCalledWith(true);
  } finally {
    formatter.mockRestore();
  }
});
