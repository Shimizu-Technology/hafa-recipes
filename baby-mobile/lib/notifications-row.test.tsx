import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, type DeviceState } from "./models";

const scope = vi.hoisted(() => ({
  account: null as any, permissions: { granted: false, canAskAgain: true }, hold: 0, news: null as object | null, after: { granted: true, canAskAgain: true }, alerts: [] as any[],
  app: [] as ((status: string) => void)[], openSettings: vi.fn(async () => {}), request: vi.fn(), toast: vi.fn(),
}));
vi.mock("react-native", () => ({
  Alert: { alert: (...args: unknown[]) => scope.alerts.push(args) },
  AppState: { addEventListener: (_: string, listener: (status: string) => void) => { scope.app.push(listener); return { remove: () => { scope.app = scope.app.filter((one) => one !== listener); } }; } },
  Linking: { openSettings: scope.openSettings }, Platform: { OS: "ios" },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
// `hold` reads that never answer, as a slow first read on a busy phone.
vi.mock("expo-notifications", () => ({ getPermissionsAsync: () => scope.hold-- > 0 ? new Promise(() => {}) : Promise.resolve(scope.permissions) }));
vi.mock("./news-ask", () => ({ newsAskFor: () => scope.news }));
vi.mock("./reminders", () => ({ requestReminders: scope.request }));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/reminder-permission", () => import("./reminder-permission"));
vi.mock("./ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", Row: "Row", useToast: () => scope.toast }));
vi.mock("../components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", Row: "Row", useToast: () => scope.toast }));
import { NotificationsRow } from "../components/notifications-row";
import { NotifyPrompt } from "../components/notify-prompt";
import { askToNotify } from "./reminder-permission";

let view: ReactTestRenderer;
function account(extra: Partial<DeviceState> = {}) {
  const b: any = {
    owner: "me",
    state: { ...emptyState(), ...extra, bootstrap: { generation: 1, children: [], profile: {}, reminders: { push: true } } } as unknown as DeviceState,
    registerPush: vi.fn(async () => true),
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); }),
  };
  scope.account = b;
  return b;
}
const render = async (node: React.ReactElement) => { await act(async () => { view = create(node); }); };
const rerender = async (node: React.ReactElement) => { await act(async () => { view.update(node); }); };
const row = () => view.root.findAll((n) => String(n.type) === "Row")[0];
const buttons = () => view.root.findAll((n) => String(n.type) === "Button");
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("React", React);
  scope.permissions = { granted: false, canAskAgain: true }; scope.hold = 0; scope.news = null; scope.after = { granted: true, canAskAgain: true }; scope.alerts = []; scope.app = [];
  scope.openSettings.mockClear(); scope.toast.mockClear(); scope.request.mockReset();
  // The phone's own question: its answer is what the next read sees.
  scope.request.mockImplementation(async () => { scope.permissions = scope.after; if (!scope.after.granted) throw Error("Notifications are off."); });
});
afterEach(async () => { await act(async () => view.unmount()); vi.unstubAllGlobals(); });

it("never asked: Settings asks in the app with a reason, then the phone, then registers the push token", async () => {
  const b = account(), onError = vi.fn();
  await render(<NotificationsRow onError={onError} />);
  expect(row().props.detail).toMatch(/^Off/);
  await act(async () => { row().props.onPress(); });
  expect(scope.alerts[0][0]).toBe("Turn on notifications?");
  expect(scope.alerts[0][1]).toMatch(/reminders and family news reach this phone/);
  expect(scope.request).not.toHaveBeenCalled();
  await act(async () => { await scope.alerts[0][2][1].onPress(); });
  expect(scope.request).toHaveBeenCalledTimes(1);
  expect(scope.openSettings).not.toHaveBeenCalled();
  expect(b.registerPush).toHaveBeenCalled();
  expect(row().props.detail).toBe("On");
});

it("never asked: Not now asks the phone nothing and opens nothing", async () => {
  const b = account();
  await render(<NotificationsRow onError={vi.fn()} />);
  await act(async () => { row().props.onPress(); });
  await act(async () => { await scope.alerts[0][2][0].onPress(); });
  expect(scope.request).not.toHaveBeenCalled();
  expect(scope.openSettings).not.toHaveBeenCalled();
  expect(b.registerPush).not.toHaveBeenCalled();
  expect(row().props.detail).toMatch(/^Off/);
});

it("refused at the phone's question: the row now says why it opens the phone's Settings", async () => {
  const b = account();
  scope.after = { granted: false, canAskAgain: false };
  await render(<NotificationsRow onError={vi.fn()} />);
  await act(async () => { row().props.onPress(); });
  await act(async () => { await scope.alerts[0][2][1].onPress(); });
  expect(b.registerPush).not.toHaveBeenCalled();
  expect(row().props.detail).toMatch(/opens your phone’s Settings/);
});

it("denied: it opens the phone's Settings without asking, and says why", async () => {
  const onError = vi.fn();
  const b = account();
  scope.permissions = { granted: false, canAskAgain: false };
  await render(<NotificationsRow onError={onError} />);
  expect(row().props.detail).toBe("Off on this phone, so this opens your phone’s Settings");
  await act(async () => { row().props.onPress(); });
  expect(scope.alerts).toHaveLength(0);
  expect(scope.openSettings).toHaveBeenCalledTimes(1);
  expect(b.registerPush).not.toHaveBeenCalled();
  scope.openSettings.mockRejectedValueOnce(Error("no"));
  await act(async () => { row().props.onPress(); });
  expect(onError).toHaveBeenCalledWith(expect.stringMatching(/phone’s Settings/));
});

it("granted: it says On and makes sure the token is registered", async () => {
  const b = account();
  scope.permissions = { granted: true, canAskAgain: true };
  await render(<NotificationsRow onError={vi.fn()} />);
  expect(row().props.detail).toBe("On");
  expect(b.registerPush).toHaveBeenCalledTimes(1);
  await act(async () => { row().props.onPress(); });
  expect(scope.alerts).toHaveLength(0);
  expect(scope.openSettings).toHaveBeenCalledTimes(1);
});

it("allowed in the phone's Settings: coming back reads it again and registers", async () => {
  const b = account();
  scope.permissions = { granted: false, canAskAgain: false };
  await render(<NotificationsRow onError={vi.fn()} />);
  expect(b.registerPush).not.toHaveBeenCalled();
  scope.permissions = { granted: true, canAskAgain: true };
  await act(async () => { scope.app.forEach((listener) => listener("active")); });
  expect(row().props.detail).toBe("On");
  expect(b.registerPush).toHaveBeenCalledTimes(1);
});

it("Today: shows once while never asked, and Not now is kept for this person on this phone", async () => {
  const b = account();
  await render(<NotifyPrompt />);
  expect(buttons().map((n) => n.props.title)).toEqual(["Turn on notifications", "Not now"]);
  await act(async () => { await buttons()[1].props.onPress(); });
  expect(b.state.notifyAskSeen).toBe(true);
  expect(scope.request).not.toHaveBeenCalled();
  await rerender(<NotifyPrompt />);
  expect(buttons()).toHaveLength(0);
});

it("Today: Turn on goes straight to the phone's question, registers, and doesn't come back", async () => {
  const b = account();
  await render(<NotifyPrompt />);
  await act(async () => { await buttons()[0].props.onPress(); });
  expect(scope.alerts).toHaveLength(0);
  expect(scope.request).toHaveBeenCalledTimes(1);
  expect(b.registerPush).toHaveBeenCalled();
  expect(b.state.notifyAskSeen).toBe(true);
  await rerender(<NotifyPrompt />);
  expect(buttons()).toHaveLength(0);
});

it.each([
  ["already asked", { granted: false, canAskAgain: false }, {}],
  ["already allowed", { granted: true, canAskAgain: true }, {}],
  ["dismissed here before", { granted: false, canAskAgain: true }, { notifyAskSeen: true }],
  ["answered on the labor-news card", { granted: false, canAskAgain: true }, { newsAskSeen: true }],
])("Today: not shown when %s", async (_, permissions, extra) => {
  account(extra);
  scope.permissions = permissions;
  await render(<NotifyPrompt />);
  expect(buttons()).toHaveLength(0);
});

it("Today: not shown before the API sends pushes", async () => {
  const b = account();
  b.state.bootstrap.reminders = undefined;
  await render(<NotifyPrompt />);
  expect(buttons()).toHaveLength(0);
});

it("tapped before the first read lands, a never-asked phone still asks here, not in the phone's Settings", async () => {
  account();
  scope.hold = 1;
  await render(<NotificationsRow onError={vi.fn()} />);
  expect(row().props.detail).toBeUndefined();
  await act(async () => { row().props.onPress(); });
  expect(scope.openSettings).not.toHaveBeenCalled();
  expect(scope.alerts).toHaveLength(1);
  await act(async () => { await scope.alerts[0][2][0].onPress(); });
});

it("a double tap on Settings asks once", async () => {
  account();
  await render(<NotificationsRow onError={vi.fn()} />);
  await act(async () => { row().props.onPress(); row().props.onPress(); });
  expect(scope.alerts).toHaveLength(1);
  await act(async () => { await scope.alerts[0][2][1].onPress(); });
  expect(scope.request).toHaveBeenCalledTimes(1);
  expect(scope.openSettings).not.toHaveBeenCalled();
});

it("two screens asking at once share one question and one answer", async () => {
  let first: Promise<string> = Promise.resolve(""), second: Promise<string> = Promise.resolve("");
  await act(async () => { first = askToNotify("family_news"); second = askToNotify("all"); });
  expect(scope.alerts).toHaveLength(1);
  await act(async () => { await scope.alerts[0][2][1].onPress(); });
  expect(await first).toBe("granted");
  expect(await second).toBe("granted");
  expect(scope.request).toHaveBeenCalledTimes(1);
  // Answered, the next one asks afresh.
  scope.permissions = { granted: false, canAskAgain: true };
  await act(async () => { void askToNotify("all"); });
  expect(scope.alerts).toHaveLength(2);
  await act(async () => { await scope.alerts[1][2][0].onPress(); });
});

it("Today: hidden while the partner's labor-news card is due, even before it's answered", async () => {
  account();
  scope.news = { name: "Kami", reason: "So Kami can tell you." };
  await render(<NotifyPrompt />);
  expect(buttons()).toHaveLength(0);
});

it("Today: refused at the phone's question, it says so, registers nothing and doesn't come back", async () => {
  const b = account();
  scope.after = { granted: false, canAskAgain: false };
  await render(<NotifyPrompt />);
  await act(async () => { await buttons()[0].props.onPress(); });
  expect(scope.toast).toHaveBeenCalledWith(expect.stringMatching(/^Notifications are off/));
  expect(b.registerPush).not.toHaveBeenCalled();
  expect(b.state.notifyAskSeen).toBe(true);
  await rerender(<NotifyPrompt />);
  expect(buttons()).toHaveLength(0);
});
