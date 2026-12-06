import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, type DeviceState, type MedicineCheck } from "./models";

const scope = vi.hoisted(() => ({ account: null as any, permissions: { granted: false, canAskAgain: true }, answer: "granted" as string, app: [] as ((status: string) => void)[], reconcile: vi.fn(), ask: vi.fn() }));
vi.mock("react-native", () => ({
  AppState: { addEventListener: (_: string, listener: (status: string) => void) => { scope.app.push(listener); return { remove: () => { scope.app = scope.app.filter((one) => one !== listener); } }; } },
  Linking: { openSettings: vi.fn(async () => {}) }, Platform: { OS: "ios" }, Switch: "Switch", Text: "Text", View: "View", useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock("expo-notifications", () => ({ getPermissionsAsync: async () => scope.permissions }));
vi.mock("expo-router", () => ({ Stack: { Screen: ({ options }: any) => options?.headerRight?.() ?? null }, useLocalSearchParams: () => ({ child: "baby", name: "Vitamin D" }) }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: (element: unknown) => ({ headerRight: () => element }) }));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", Grouped: "Grouped", Notice: "Notice", Row: "Row", Screen: "Screen", Section: "Section", fonts: {}, typeScale: {}, useColors: () => ({}) }));
vi.mock("@/components/time-field", () => ({ TimeField: "TimeField" }));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/medicine-checks", () => import("./medicine-checks"));
vi.mock("@/lib/reminders", () => ({ reconcileMedicineReminders: scope.reconcile }));
vi.mock("@/lib/reminder-permission", async () => ({ ...(await vi.importActual<object>("./reminder-permission")), medicineReason: "reason", askToNotify: scope.ask }));
import MedicineCheckScreen from "../app/medicine-check";

let view: ReactTestRenderer;
function account(medicineChecks?: MedicineCheck[]) {
  const b: any = {
    owner: "me",
    state: { ...emptyState(), medicineChecks, bootstrap: { generation: 1, active: true, children: [{ id: "baby" }], profile: { timezone: "UTC" } } } as unknown as DeviceState,
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); }),
  };
  scope.account = b;
  return b;
}
const render = async () => { await act(async () => { view = create(<MedicineCheckScreen />); }); };
const rerender = async () => { await act(async () => { view.update(<MedicineCheckScreen />); }); };
const daily = () => view.root.findAll((n) => String(n.type) === "Switch")[0];
const time = () => view.root.findAll((n) => String(n.type) === "TimeField")[0];
const notices = () => view.root.findAll((n) => String(n.type) === "Notice");
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("React", React);
  scope.permissions = { granted: false, canAskAgain: true }; scope.app = []; scope.reconcile.mockClear(); scope.ask.mockReset();
  scope.ask.mockImplementation(async () => scope.answer);
});
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

it("is off until she turns it on, and on asks the phone for nothing", async () => {
  const b = account();
  await render();
  expect(daily().props.value).toBe(false);
  expect(time()).toBeUndefined();
  await act(async () => { daily().props.onValueChange(true); });
  expect(b.state.medicineChecks).toEqual([{ child_id: "baby", name: "Vitamin D", remind_at: null }]);
  expect(scope.ask).not.toHaveBeenCalled();
});

it("has Help in its header, once", async () => {
  account();
  await render();
  expect(view.root.findAll((n) => String(n.type) === "CareActions")).toHaveLength(1);
});

it("Not now leaves the reminder unset", async () => {
  const b = account([{ child_id: "baby", name: "Vitamin D", remind_at: null }]);
  scope.answer = "later";
  await render();
  await act(async () => { await time().props.onChange("09:00"); });
  expect(scope.ask).toHaveBeenCalledWith("medicine_check", "reason");
  expect(b.state.medicineChecks[0].remind_at).toBeNull();
});

it("refused at the phone, it still saves and says the check only shows on Today", async () => {
  const b = account([{ child_id: "baby", name: "Vitamin D", remind_at: null }]);
  scope.answer = "denied";
  await render();
  await act(async () => { await time().props.onChange("09:00"); });
  await rerender();
  expect(b.state.medicineChecks[0].remind_at).toBe("09:00");
  expect(notices()).toHaveLength(1);
});

it("allowed, it saves the time with no notice", async () => {
  const b = account([{ child_id: "baby", name: "Vitamin D", remind_at: null }]);
  scope.answer = "granted";
  await render();
  scope.permissions = { granted: true, canAskAgain: true };
  await act(async () => { await time().props.onChange("09:00"); });
  await rerender();
  expect(b.state.medicineChecks[0].remind_at).toBe("09:00");
  expect(notices()).toHaveLength(0);
});

it("coming back from Settings with notifications allowed holds the reminder at once", async () => {
  account([{ child_id: "baby", name: "Vitamin D", remind_at: "09:00" }]);
  await render();
  expect(notices()).toHaveLength(1);
  expect(scope.reconcile).not.toHaveBeenCalled();
  scope.permissions = { granted: true, canAskAgain: true };
  await act(async () => { scope.app.forEach((listener) => listener("active")); });
  expect(notices()).toHaveLength(0);
  expect(scope.reconcile).toHaveBeenCalledWith("me", expect.arrayContaining([expect.objectContaining({ child_id: "baby" })]));
});

it("No reminder clears the time and keeps the check", async () => {
  const b = account([{ child_id: "baby", name: "Vitamin D", remind_at: "09:00" }]);
  await render();
  const clear = view.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "No reminder")!;
  await act(async () => { clear.props.onPress(); });
  expect(b.state.medicineChecks).toEqual([{ child_id: "baby", name: "Vitamin D", remind_at: null }]);
});

it("turning it off removes only this check", async () => {
  const b = account([{ child_id: "baby", name: "Vitamin D", remind_at: "09:00" }, { child_id: "baby", name: "Iron", remind_at: null }]);
  await render();
  await act(async () => { daily().props.onValueChange(false); });
  expect(b.state.medicineChecks).toEqual([{ child_id: "baby", name: "Iron", remind_at: null }]);
});
