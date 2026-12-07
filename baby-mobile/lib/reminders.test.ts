import { beforeEach, describe, expect, it, vi } from "vitest";
import { optimisticRecord } from "./models";
const native = vi.hoisted(() => ({
  getPermissionsAsync: vi.fn(),
  getAllScheduledNotificationsAsync: vi.fn(),
  cancelScheduledNotificationAsync: vi.fn(),
  getPresentedNotificationsAsync: vi.fn(),
  dismissNotificationAsync: vi.fn(),
  scheduleNotificationAsync: vi.fn(),
  SchedulableTriggerInputTypes: { CALENDAR: "calendar", DATE: "date" },
}));
vi.mock("expo-notifications", () => native);
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
import { clearReminders, reconcileMedicineReminders, reconcileReminders } from "./reminders";
import { reminderNotificationData } from "./notification-route";
const row = (id: string, enabled = true) =>
  optimisticRecord({
    id,
    kind: "routine",
    title: id,
    body: "",
    child_id: null,
    occurred_at: "2026-10-20T00:00:00Z",
    data: { enabled, reminder_at: "2027-01-01T10:00:00Z", repeat: "daily" as const },
  });
const scheduled = (id: string, generation = 1) => ({
  identifier: id,
  content: { data: reminderNotificationData("owner", generation, row(id)) },
});
beforeEach(() => {
  vi.clearAllMocks();
  native.getPermissionsAsync.mockResolvedValue({ granted: true });
  native.getAllScheduledNotificationsAsync.mockResolvedValue([]);
});
describe("authoritative versus legacy reminder restoration", () => {
  it("preserves same-generation unmanaged reminders and never schedules stale cached routines", async () => {
    native.getAllScheduledNotificationsAsync.mockResolvedValue([
      scheduled("unknown-old"),
      scheduled("previous-generation", 0),
    ]);
    await reconcileReminders("owner", 1, [row("stale-cache")], { authoritative: false, managedIds: [] });
    expect(native.cancelScheduledNotificationAsync.mock.calls).toEqual([["previous-generation"]]);
    expect(native.scheduleNotificationAsync).not.toHaveBeenCalled();
  });
  it("honors explicit offline disable/delete/completion/discard without touching unmanaged reminders", async () => {
    native.getAllScheduledNotificationsAsync.mockResolvedValue([
      scheduled("disabled"),
      scheduled("deleted"),
      scheduled("done"),
      scheduled("discarded"),
      scheduled("unknown"),
    ]);
    await reconcileReminders(
      "owner",
      1,
      [
        row("disabled", false),
        {
          ...row("done"),
          data: { ...row("done").data, routine_type: "checklist", items: [{ id: "i", label: "Done", done: true }] },
        },
      ],
      { authoritative: false, managedIds: ["disabled", "deleted", "done", "discarded"] }
    );
    expect(native.cancelScheduledNotificationAsync.mock.calls.flat()).toEqual([
      "disabled",
      "deleted",
      "done",
      "discarded",
    ]);
  });
  it("schedules explicit local choices and removes remotely disabled/deleted routines after full restore", async () => {
    native.getAllScheduledNotificationsAsync.mockResolvedValue([scheduled("deleted"), scheduled("disabled")]);
    await reconcileReminders("owner", 1, [row("disabled", false), row("new")], { authoritative: true, managedIds: [] });
    expect(native.cancelScheduledNotificationAsync.mock.calls.flat()).toEqual(["deleted", "disabled"]);
    expect(native.scheduleNotificationAsync.mock.calls[0][0].content.data.recordId).toBe("new");
    native.scheduleNotificationAsync.mockClear();
    native.getAllScheduledNotificationsAsync.mockResolvedValue([]);
    await reconcileReminders("owner", 1, [row("chosen"), row("unverified")], {
      authoritative: false,
      managedIds: ["chosen"],
    });
    expect(native.scheduleNotificationAsync.mock.calls.map(([n]) => n.content.data.recordId)).toEqual(["chosen"]);
  });
  it("stops obsolete reconciliation while awaiting native permission state", async () => {
    let release!: (value: { granted: boolean }) => void,
      valid = true;
    native.getPermissionsAsync.mockReturnValue(
      new Promise((yes) => {
        release = yes;
      })
    );
    const work = reconcileReminders("owner", 1, [row("stale")], {
      authoritative: true,
      managedIds: [],
      current: () => valid,
    });
    await vi.waitFor(() => expect(native.getPermissionsAsync).toHaveBeenCalled());
    valid = false;
    release({ granted: true });
    await work;
    expect(native.scheduleNotificationAsync).not.toHaveBeenCalled();
    expect(native.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
  });
});

it("schedules healthy routines after a scheduler failure and reports it",async()=>{
  native.scheduleNotificationAsync.mockReset().mockRejectedValueOnce(Error("OS unavailable")).mockResolvedValue("scheduled");
  await expect(reconcileReminders("owner",1,[row("failed"),row("healthy")])).rejects.toThrow("reminder");
  expect(native.scheduleNotificationAsync.mock.calls.map(([n])=>n.content.data.recordId)).toEqual(["failed","healthy"]);
});
it("keeps the chosen timezone and schedules a healthy routine after a bad timezone",async()=>{
  native.scheduleNotificationAsync.mockReset().mockResolvedValue("scheduled");
  const invalid={...row("invalid"),data:{...row("invalid").data,timezone:"Invalid/Zone"}};
  await expect(reconcileReminders("owner",1,[invalid,row("healthy")])).rejects.toThrow("reminder");
  expect(native.scheduleNotificationAsync.mock.calls.map(([n])=>n.content.data.recordId)).toEqual(["healthy"]);
});
describe("a routine schedule from an earlier build", () => {
  it("is left exactly as it is by this one: same signature, no cancel, no reschedule", async () => {
    native.getAllScheduledNotificationsAsync.mockResolvedValue([scheduled("from-build-35")]);
    await reconcileReminders("owner", 1, [row("from-build-35")], { authoritative: true, managedIds: [] });
    expect(native.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
    expect(native.scheduleNotificationAsync).not.toHaveBeenCalled();
  });
  it("a build 35 payload's fields haven't changed", () => {
    expect(Object.keys(reminderNotificationData("owner", 1, row("a"))).sort()).toEqual(["babyOwner", "generation", "recordId", "signature"]);
  });
});

describe("medicine daily checks", () => {
  const wanted = [{ identity: "medicine:baby:vitamin d:2027-01-02", fire_at: "2027-01-02T19:00:00.000Z", child_id: "baby" }];
  it("are scheduled with words that say nothing on the lock screen, marked as this person's and naming only whose Today to open", async () => {
    await reconcileMedicineReminders("owner", wanted);
    expect(native.scheduleNotificationAsync).toHaveBeenCalledWith(expect.objectContaining({
      identifier: wanted[0].identity,
      content: expect.objectContaining({ title: "Daily check", body: "Open Håfa Baby to see your daily check.", data: { medicineOwner: "owner", fireAt: wanted[0].fire_at, child_id: "baby" } }),
    }));
    expect(JSON.stringify(native.scheduleNotificationAsync.mock.calls)).not.toMatch(/vitamin d"|dose/i);
  });
  it("keep one already held, and cancel one no longer wanted", async () => {
    native.getAllScheduledNotificationsAsync.mockResolvedValue([
      { identifier: wanted[0].identity, content: { data: { medicineOwner: "owner", fireAt: wanted[0].fire_at } } },
      { identifier: "medicine:baby:iron:2027-01-02", content: { data: { medicineOwner: "owner", fireAt: "2027-01-02T19:00:00.000Z" } } },
    ]);
    await reconcileMedicineReminders("owner", wanted);
    expect(native.cancelScheduledNotificationAsync.mock.calls).toEqual([["medicine:baby:iron:2027-01-02"]]);
    expect(native.scheduleNotificationAsync).not.toHaveBeenCalled();
  });
  it("respect the phone's permission: none held while notifications are off", async () => {
    native.getPermissionsAsync.mockResolvedValue({ granted: false });
    native.getAllScheduledNotificationsAsync.mockResolvedValue([{ identifier: wanted[0].identity, content: { data: { medicineOwner: "owner", fireAt: wanted[0].fire_at } } }]);
    await reconcileMedicineReminders("owner", wanted);
    expect(native.cancelScheduledNotificationAsync.mock.calls).toEqual([[wanted[0].identity]]);
    expect(native.scheduleNotificationAsync).not.toHaveBeenCalled();
  });
  it("are left alone by the routine reminders, and go with the rest at sign-out", async () => {
    const held = { identifier: wanted[0].identity, content: { data: { medicineOwner: "owner", fireAt: wanted[0].fire_at } } };
    native.getAllScheduledNotificationsAsync.mockResolvedValue([held]);
    await reconcileReminders("owner", 1, [], { authoritative: true, managedIds: [] });
    expect(native.cancelScheduledNotificationAsync).not.toHaveBeenCalled();
    await clearReminders("owner");
    expect(native.cancelScheduledNotificationAsync.mock.calls).toEqual([[wanted[0].identity]]);
  });
});

describe("the \"your contractions match your plan\" notice (#979)", () => {
  beforeEach(() => { native.getPresentedNotificationsAsync.mockReset(); native.dismissNotificationAsync.mockReset(); native.getAllScheduledNotificationsAsync.mockResolvedValue([]); });
  it("goes at sign-out, waiting or already on the Lock Screen, for that account only", async () => {
    native.getAllScheduledNotificationsAsync.mockResolvedValue([
      { identifier: "labor-rule:baby", content: { data: { laborOwner: "owner" } } }, { identifier: "labor-rule:other", content: { data: { laborOwner: "someone" } } }]);
    native.getPresentedNotificationsAsync.mockResolvedValue([
      { request: { identifier: "labor-rule:baby", content: { data: { laborOwner: "owner" } } } }, { request: { identifier: "labor-rule:other", content: { data: { laborOwner: "someone" } } } }]);
    await clearReminders("owner");
    expect(native.cancelScheduledNotificationAsync.mock.calls).toEqual([["labor-rule:baby"]]);
    expect(native.dismissNotificationAsync.mock.calls).toEqual([["labor-rule:baby"]]);
  });
  it("still cancels the waiting ones when the delivered ones can't be read", async () => {
    native.getPresentedNotificationsAsync.mockRejectedValue(Error("native"));
    native.getAllScheduledNotificationsAsync.mockResolvedValue([{ identifier: "labor-rule:baby", content: { data: { laborOwner: "owner" } } }]);
    await clearReminders("owner");
    expect(native.cancelScheduledNotificationAsync.mock.calls).toEqual([["labor-rule:baby"]]);
  });
  it("dismisses each delivered notice on its own at sign-out: one that won't go leaves the others no worse off", async () => {
    const shown = (id: string, owner = "owner") => ({ request: { identifier: id, content: { data: { laborOwner: owner } } } });
    native.getPresentedNotificationsAsync.mockResolvedValue([shown("labor-rule:a:1"), shown("labor-rule:b:1"), shown("labor-rule:c:1"), shown("labor-rule:theirs:1", "someone")]);
    native.dismissNotificationAsync.mockImplementation(async (id: string) => { if (id === "labor-rule:a:1") throw Error("won't go"); });
    native.getAllScheduledNotificationsAsync.mockResolvedValue([{ identifier: "labor-rule:d:1", content: { data: { laborOwner: "owner" } } }]);
    await clearReminders("owner");
    expect(native.dismissNotificationAsync.mock.calls.map(([id]) => id).sort()).toEqual(["labor-rule:a:1", "labor-rule:b:1", "labor-rule:c:1"]);
    expect(native.cancelScheduledNotificationAsync.mock.calls).toEqual([["labor-rule:d:1"]]);
  });
});
