import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type Child, type DeviceState } from "./models";

const scope = vi.hoisted(() => ({ account: null as any, push: vi.fn(), toast: vi.fn(), logCare: vi.fn(), undo: vi.fn() }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ router: { push: scope.push } }));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/medicine-checks", () => import("./medicine-checks"));
vi.mock("@/lib/quick-care", () => ({ careWrite: (kind: string, child_id: string, data: unknown) => ({ id: "new", kind, title: "Medicine", body: "", child_id, occurred_at: new Date().toISOString(), data }), logCare: scope.logCare }));
vi.mock("../components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", PressTarget: "PressTarget", tap: vi.fn(), useToast: () => scope.toast }));
import { MedicineToday } from "../components/medicine-today";

const family = "f", child = { id: "baby" } as Child, now = new Date("2026-12-20T18:00:00.000Z");
const given = (over: Partial<BabyRecord> = {}): BabyRecord => ({ ...optimisticRecord({ id: "d1", kind: "medicine", title: "Vitamin D", body: "", child_id: "baby", occurred_at: "2026-12-20T17:00:00.000Z", data: { name: "Vitamin D", dose: "1 dropper" } as never }), revision: 1, space_id: family, created_by: "them", ...over });
let view: ReactTestRenderer;
function setup(state: Partial<DeviceState> = {}) {
  scope.account = { owner: "me", state: { ...emptyState(), bootstrap: { generation: 1, children: [child], profile: { timezone: "UTC" }, personal_space_id: "p", people: { me: "Leon", them: "Kami" },
    spaces: [{ id: "p", kind: "personal", role: "parent" }, { id: family, kind: "family", role: "parent" }] }, ...state } as unknown as DeviceState };
}
const buttons = () => view.root.findAll((n) => String(n.type) === "Button");
const words = () => view.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children);
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("React", React); vi.clearAllMocks(); scope.logCare.mockResolvedValue(scope.undo); });
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); });

it("shows nothing with no medicine in the last few days and no daily check", async () => {
  setup();
  await act(async () => { view = create(<MedicineToday child={child} rows={[]} now={now} />); });
  expect(view.toJSON()).toBeNull();
});

it("says when it was last given and by whom, and one tap logs the same medicine and dose again, with Undo", async () => {
  setup();
  await act(async () => { view = create(<MedicineToday child={child} rows={[given()]} now={now} />); });
  expect(words()).toContain("Vitamin D");
  expect(words().find((text) => String(text).startsWith("Last given"))).toMatch(/by Kami · 1 dropper$/);
  const log = buttons()[0];
  expect(log.props.title).toBe("Log again");
  expect(log.props.accessibilityLabel).toBe("Log Vitamin D, 1 dropper, now");
  await act(async () => { log.props.onPress(); });
  const [, record] = scope.logCare.mock.calls[0];
  expect(record).toMatchObject({ kind: "medicine", child_id: "baby", title: "Vitamin D", data: { name: "Vitamin D", dose: "1 dropper" } });
  expect(Object.keys(record.data).sort()).toEqual(["dose", "name"]);
  expect(scope.toast).toHaveBeenCalledWith("Vitamin D logged", expect.objectContaining({ label: "Undo" }));
  scope.toast.mock.calls[0][1].onPress();
  expect(scope.undo).toHaveBeenCalled();
});

it("a daily check shows whether it was logged today, and its button opens the check", async () => {
  setup({ medicineChecks: [{ child_id: "baby", name: "Vitamin D", remind_at: null }] });
  await act(async () => { view = create(<MedicineToday child={child} rows={[given()]} now={now} />); });
  expect(words()).toContain("Logged today");
  const daily = buttons()[1];
  expect(daily.props.accessibilityLabel).toBe("Vitamin D daily check, on");
  await act(async () => { daily.props.onPress(); });
  expect(scope.push).toHaveBeenCalledWith({ pathname: "/medicine-check", params: { child: "baby", name: "Vitamin D" } });
});

it("a dose just logged shows straight away, before the screen's 30-second clock ticks", async () => {
  setup({ medicineChecks: [{ child_id: "baby", name: "Vitamin D", remind_at: null }] });
  const yesterday = given({ id: "y", occurred_at: "2026-12-19T17:00:00.000Z" }), just = given({ id: "just", occurred_at: "2026-12-20T18:00:04.000Z", created_by: undefined });
  await act(async () => { view = create(<MedicineToday child={child} rows={[yesterday, just]} now={now} />); });
  expect(words()).toContain("Logged today");
  expect(words().find((text) => String(text).startsWith("Last given"))).toMatch(/by you · 1 dropper$/);
});
