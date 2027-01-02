import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PendingCareTap } from "../modules/hafa-baby-care/src";

// The real WidgetTaps, with the native queue, the account and the dialogs stood in for.
const scope = vi.hoisted(() => ({
  taps: [] as PendingCareTap[] | null, fail: false, owners: [] as string[],
  alerts: [] as { title: string; buttons: { text: string; style?: string; onPress?: () => void }[] }[],
}));
vi.mock("react-native", () => ({
  Alert: { alert: (title: string, _message: string, buttons: { text: string; style?: string; onPress?: () => void }[]) => scope.alerts.push({ title, buttons }) },
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ owner: "leon", syncing: false, changeTick: 0 }) }));
vi.mock("@/modules/hafa-baby-care/src", () => ({
  pendingCareTaps: (owner: string) => { scope.owners.push(owner); return scope.taps; },
  discardCareTaps: (ids: string[], owner: string) => {
    if (scope.fail) throw new Error("The queue couldn't be written");
    scope.taps = (scope.taps ?? []).filter((tap) => !(ids.includes(tap.id) && owner === "leon"));
    return 1;
  },
}));
vi.mock("../lib/care-widget", () => ({ careTapLabel: () => "Diaper · Pee" }));
vi.mock("./ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", Notice: "Notice", Section: "Section" }));
vi.mock("../components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", Notice: "Notice", Section: "Section" }));
import { WidgetTaps } from "../components/widget-taps";

let view: ReactTestRenderer | undefined;
const tap = (id: string): PendingCareTap => ({ id, kind: "log", body: { kind: "diaper", data: { type: "wet" } }, created_at: "2026-12-06T03:12:00Z",
  attempts: 0, space_id: "family", child_id: "baby", generation: 4 });
const cards = () => view!.root.findAll((n) => String(n.type) === "Card").length;
const notices = () => view!.root.findAll((n) => String(n.type) === "Notice").map((n) => [n.props.children].flat().join(""));
async function discardFirst() {
  await act(async () => view!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Discard this widget tap")!.props.onPress());
  await act(async () => scope.alerts.at(-1)!.buttons.find((b) => b.text === "Discard")!.onPress!());
}
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); scope.alerts = []; scope.fail = false; scope.owners = []; });
afterEach(async () => { await act(async () => view?.unmount()); view = undefined; vi.unstubAllGlobals(); });

it("lists this account's unsent widget taps and discards one after she confirms", async () => {
  scope.taps = [tap("one"), tap("two")];
  await act(async () => { view = create(<WidgetTaps />); });
  expect(scope.owners.every((owner) => owner === "leon") && scope.owners.length > 0).toBe(true);
  expect(cards()).toBe(2);
  await discardFirst();
  expect(scope.alerts[0].title).toBe("Discard this widget tap?");
  expect(cards()).toBe(1);
  expect(notices()).not.toContain("Håfa Baby couldn’t discard this widget tap. Try again.");
});

it("tells the screen after a discard, so Sync's all-clear can show once the last tap goes", async () => {
  scope.taps = [tap("last")];
  const changed = vi.fn();
  await act(async () => { view = create(<WidgetTaps onChange={changed} />); });
  await discardFirst();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(view!.toJSON()).toBeNull();
});

it("keeps the tap and says so when the discard can't be written", async () => {
  scope.taps = [tap("one")];
  scope.fail = true;
  await act(async () => { view = create(<WidgetTaps />); });
  await discardFirst();
  expect(cards()).toBe(1);
  expect(notices()).toContain("Håfa Baby couldn’t discard this widget tap. Try again.");
});

it("says it couldn't check the taps when the queue can't be read, instead of showing none", async () => {
  scope.taps = null;
  await act(async () => { view = create(<WidgetTaps />); });
  expect(notices().some((text) => text.includes("couldn’t check widget taps"))).toBe(true);
});

it("shows nothing when no tap waits", async () => {
  scope.taps = [];
  await act(async () => { view = create(<WidgetTaps />); });
  expect(view!.toJSON()).toBeNull();
});
