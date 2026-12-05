import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState } from "./models";

const scope = vi.hoisted(() => ({ account: null as any, push: vi.fn(), app: [] as ((status: string) => void)[] }));
vi.mock("react-native", () => ({ View: "View", AppState: { currentState: "active", addEventListener: (_: string, listener: (status: string) => void) => { scope.app.push(listener); return { remove: () => { scope.app = scope.app.filter((one) => one !== listener); } }; } } }));
vi.mock("expo-router", async () => { const { useEffect } = await import("react"); return { router: { push: scope.push }, useFocusEffect: (effect: () => (() => void) | void) => useEffect(effect, [effect]) }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/while-you-slept", () => import("./while-you-slept"));
vi.mock("../components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", PressTarget: "PressTarget" }));
import { WhileYouSlept } from "../components/while-you-slept";

const family = "f", ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString(), since = ago(6);
const fed = (created_by: string, created_at: string): BabyRecord => ({ ...optimisticRecord({ id: `${created_by}-${created_at}`, kind: "feeding", title: "", body: "", child_id: "baby", occurred_at: created_at, data: { method: "bottle" } }), revision: 1, space_id: family, created_by, created_at });
let view: ReactTestRenderer;
function setup(todaySeen?: Record<string, string>) {
  const b: any = {
    owner: "me",
    state: { ...emptyState(), todaySeen, bootstrap: { generation: 1, children: [{ id: "baby" }], profile: { timezone: "UTC" }, personal_space_id: "p", people: { me: "Leon", them: "Kami" },
      spaces: [{ id: "p", kind: "personal", role: "parent" }, { id: family, kind: "family", role: "parent" }] } } as unknown as DeviceState,
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); }),
  };
  scope.account = b;
  return b;
}
const card = (rows: BabyRecord[], readAt: number, refresh = vi.fn()) => <WhileYouSlept childId="baby" rows={rows} readAt={readAt} now={new Date()} refresh={refresh} />;
const words = () => view.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children);
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("React", React); scope.push.mockClear(); scope.app = []; });
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); });

it("shows what the other parent logged since this person last looked, once the API has answered, and moves the mark on", async () => {
  const b = setup({ baby: since }), rows = [fed("them", ago(2)), fed("me", ago(1))];
  await act(async () => { view = create(card(rows, 0)); });
  expect(view.toJSON()).toBeNull();
  const answered = Date.now();
  await act(async () => { view.update(card(rows, answered)); });
  expect(words()).toContain("Kami: 1 feed");
  expect(words()).toContain("While you were away");
  expect(b.state.todaySeen.baby).toBe(new Date(answered).toISOString());
});

it("Got it closes the card and nothing else: the entries are untouched", async () => {
  const b = setup({ baby: since }), rows = [fed("them", ago(2))], before = JSON.stringify(rows);
  await act(async () => { view = create(card(rows, Date.now())); });
  const done = view.root.findAll((n) => String(n.type) === "Button")[0];
  expect(done.props.title).toBe("Got it");
  await act(async () => { done.props.onPress(); });
  expect(view.toJSON()).toBeNull();
  expect(JSON.stringify(rows)).toBe(before);
  expect(b.state.records).toEqual([]);
});

it("the first look on a phone shows nothing and only sets the mark", async () => {
  const b = setup(undefined);
  await act(async () => { view = create(card([fed("them", ago(2))], Date.now())); });
  expect(view.toJSON()).toBeNull();
  expect(b.state.todaySeen.baby).toBeTruthy();
});

it("an answer from before Today came into view doesn't count as having looked", async () => {
  const b = setup({ baby: since });
  await act(async () => { view = create(card([fed("them", ago(2))], Date.now() - 60_000)); });
  expect(view.toJSON()).toBeNull();
  expect(b.state.todaySeen.baby).toBe(since);
});

it("coming back from the background is a new look, and asks the API again; a moment of Control Center isn't", async () => {
  setup({ baby: since });
  const refresh = vi.fn();
  await act(async () => { view = create(card([], Date.now(), refresh)); });
  await act(async () => { scope.app.forEach((listener) => listener("inactive")); scope.app.forEach((listener) => listener("active")); });
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => { scope.app.forEach((listener) => listener("background")); scope.app.forEach((listener) => listener("active")); });
  expect(refresh).toHaveBeenCalledTimes(1);
});
