import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { MorningReminder } from "@/components/morning-reminder";
import { morningPermissionDenied, reminderTimeDate, type RemindersController } from "./reminders";

vi.mock("@/components/ui", () => ({ Button: "Button", Card: "Card", Choice: "Choice", Notice: "Notice" }));
vi.mock("@/components/morning-time-picker", () => ({ MorningTimePicker: "MorningTimePicker" }));

it("keeps the switch off after denial and opens Settings from the recovery action", async () => {
  const saveMorning = vi.fn().mockRejectedValue(Error(morningPermissionDenied));
  const openSettings = vi.fn().mockResolvedValue(undefined);
  const controller = {
    snapshot: () => ({ settings: {} }),
    saveMorning,
    openSettings,
  } as unknown as RemindersController;
  let view!: ReactTestRenderer;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => { view = create(createElement(MorningReminder, { controller })); });
    const choice = () => view.root.findByType("Choice" as never);
    const button = (title: string) => view.root.findAllByType("Button" as never).find((node) => node.props.title === title)!;
    expect(choice().props.selected).toBe(false);
    await act(async () => { choice().props.onPress(); });
    expect(saveMorning).not.toHaveBeenCalled();
    const picker = view.root.findByType("MorningTimePicker" as never);
    await act(async () => { picker.props.onChange({ hour: 8, minute: 20 }); });
    await act(async () => { button("Save morning reminder").props.onPress(); });
    expect(saveMorning).toHaveBeenCalledExactlyOnceWith({ hour: 8, minute: 20 });
    expect(choice().props.selected).toBe(false);
    expect(view.root.findByType("Notice" as never).props.children).toBe(morningPermissionDenied);
    await act(async () => { button("Open Settings").props.onPress(); });
    expect(openSettings).toHaveBeenCalledOnce();
  } finally {
    if (view) await act(async () => { view.unmount(); });
    vi.unstubAllGlobals();
  }
});

it("keeps a recurring time exact even when today has a daylight-saving gap", () => {
  const original = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    const date = reminderTimeDate({ hour: 2, minute: 30 });
    expect([date.getHours(), date.getMinutes()]).toEqual([2, 30]);
  } finally {
    process.env.TZ = original;
  }
});
