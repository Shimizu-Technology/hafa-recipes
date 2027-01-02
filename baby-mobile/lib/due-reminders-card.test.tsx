import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, type DeviceState, type DueReminder } from "./models";

const scope = vi.hoisted(() => ({ account: null as any, navigate: vi.fn(), toast: vi.fn() }));
const screen = vi.hoisted(() => ({ width: 393 }));
vi.mock("react-native", () => ({ View: "View", useWindowDimensions: () => ({ width: screen.width, fontScale: 3 }) }));
vi.mock("expo-router", () => ({ router: { navigate: scope.navigate }, usePathname: () => "/" }));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/notification-route", () => import("./notification-route"));
vi.mock("@/lib/reminder-due", () => import("./reminder-due"));
vi.mock("@/lib/reminder-open", () => import("./reminder-open"));
vi.mock("../components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", PressTarget: "PressTarget", undoSettle: 350, useClosingToast: () => scope.toast, useToast: () => scope.toast }));
import { DueReminders } from "../components/due-reminders";

const id = "378b714d-a2b5-444a-a3bc-c7c9ec7708bd";
const due = (n: string, extra: Partial<DueReminder> = {}): DueReminder => ({ id: n, kind: "event", text: `Reminder ${n}`, due_at: "2026-11-06T00:00:00Z", delivery: "accepted", identity: n, data: { event_id: id }, ...extra });
let view: ReactTestRenderer;
function setup(items: DueReminder[], reminders: { push?: boolean } | undefined = { push: true }) {
  const b: any = {
    state: { ...emptyState(), dueReminders: items, bootstrap: { generation: 1, children: [{ id: "baby" }], reminders } } as unknown as DeviceState,
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); }), sync: vi.fn(async () => {}), refresh: vi.fn(),
  };
  scope.account = b;
  return b;
}
const render = async () => { await act(async () => { view = create(<DueReminders />); }); };
const buttons = () => view.root.findAll((n) => String(n.type) === "Button");
const presses = () => view.root.findAll((n) => String(n.type) === "PressTarget");
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("React", React); scope.navigate.mockClear(); scope.toast.mockClear(); });
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

it("shows nothing at all with the flag off", async () => {
  setup([due("a")], {});
  await render();
  expect(view.toJSON()).toBeNull();
});
it("each has a way to dismiss it, and it goes at once", async () => {
  const b = setup([due("a"), due("b")]);
  await render();
  expect(buttons().map((n) => n.props.accessibilityLabel)).toEqual(["Dismiss: Reminder a", "Dismiss: Reminder b"]);
  await act(async () => { buttons()[0].props.onPress(); });
  expect(b.state.dismissing).toEqual(["a"]);
  await act(async () => { view.update(<DueReminders />); });
  expect(buttons()).toHaveLength(1);
});
it("tapping one opens where it lives", async () => {
  setup([due("a", { space_id: "s" })]);
  await render();
  await act(async () => { presses()[0].props.onPress(); });
  expect(scope.navigate).toHaveBeenCalledWith({ pathname: "/event/[id]", params: { id } });
});
it("one with nowhere to open says so, plainly", async () => {
  setup([due("a", { kind: "unknown" })]);
  await render();
  await act(async () => { presses()[0].props.onPress(); });
  expect(scope.navigate).not.toHaveBeenCalled();
  expect(scope.toast).toHaveBeenCalledWith("That reminder isn’t here any more.");
});
it("a long list stays short until she asks", async () => {
  setup(["a", "b", "c", "d", "e"].map((n) => due(n)));
  await render();
  expect(buttons()).toHaveLength(3);
  await act(async () => { presses()[3].props.onPress(); });
  expect(buttons()).toHaveLength(5);
});

const copies = () => view.root.findAll((n) => String(n.type) === "Copy");
it("stops a long word growing past the line at the largest text, so \"contractions\" never breaks mid-word", async () => {
  setup([due("a", { text: "Kami: contractions have started." }), due("b", { text: "Reminder b" })]);
  await render();
  const [news, short] = copies().filter((n) => n.props.kind === "label");
  // 393 - 2 × 16 - 2 × 22 = 317pt: "contractions" (12 letters of a 17pt face) fits up to about 2.5×, not the 3× iOS goes to.
  const wide = news.props.limit as number;
  expect(wide).toBeGreaterThanOrEqual(2);
  expect(wide).toBeLessThan(3);
  expect(short.props.limit).toBe(0);
  await act(async () => view.unmount());
  screen.width = 320;
  await render();
  expect(copies().find((n) => n.props.kind === "label")!.props.limit).toBeLessThan(wide);
  screen.width = 393;
});

it("a double tap's second tap on Dismiss can't dismiss the next one, which has no Undo (UI-07)", async () => {
  vi.useFakeTimers({ now: new Date("2026-11-06T01:00:00Z") });
  try {
    const b = setup([due("a"), due("b"), due("c")]);
    await render();
    await act(async () => { buttons()[0].props.onPress(); });
    await act(async () => { view.update(<DueReminders />); });
    // "b" has moved up into the place "a" had: the second tap lands on it.
    expect(buttons()[0].props.accessibilityLabel).toBe("Dismiss: Reminder b");
    await act(async () => { vi.advanceTimersByTime(120); buttons()[0].props.onPress(); });
    expect(b.state.dismissing).toEqual(["a"]);
    // A tap meant for it, a moment later, still works.
    await act(async () => { vi.advanceTimersByTime(400); buttons()[0].props.onPress(); });
    expect(b.state.dismissing).toEqual(["a", "b"]);
  } finally { vi.useRealTimers(); }
});
