import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type Mutation } from "./models";

const scope = vi.hoisted(() => ({ account: null as any, toast: vi.fn(), announce: vi.fn() }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }));
vi.mock("react-native", () => ({ KeyboardAvoidingView: "KeyboardAvoidingView", Pressable: "Pressable", ScrollView: "ScrollView", View: "View", Modal: "Modal", Platform: { OS: "ios" }, useColorScheme: () => "light", Alert: { alert: vi.fn() },
  AccessibilityInfo: { announceForAccessibility: scope.announce, isScreenReaderEnabled: async () => false } }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/feed-reducer", () => import("./feed-reducer"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("../components/ui", () => ({ sectionHeadingLimit: 2, radii: {}, Button: "Button", Card: "Card", Copy: "Copy", Notice: "Notice", useColors: () => ({}), useToast: () => scope.toast }));
import { FeedEnded, noLength } from "../components/feed-ended";

const start = new Date("2026-11-04T17:00:00.000Z");
// The API keeps microseconds; a time cut to milliseconds would land before this tap.
const tapped = "2026-11-04T17:20:00.123456Z";
const feed = { ...optimisticRecord({ id: "feed", kind: "feeding", title: "Feeding", body: "", child_id: "baby", occurred_at: start.toISOString(),
  data: { method: "breast", side: "left", state: "running", actions: [{ id: "a1", action: "start", at: start.toISOString(), side: "left" }, { id: "a2", action: "switch", at: tapped, side: "right" }] } }), revision: 2 } as BabyRecord;
let view: ReactTestRenderer | undefined;
const buttons = () => view!.root.findAll((n) => String(n.type) === "Button");
const button = (spoken: string) => buttons().find((n) => n.props.accessibilityLabel === spoken || n.props.title === spoken)!;
const picker = () => view!.root.findAll((n) => (n.type as { name?: string })?.name === "DateField")[0];
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(start.getTime() + 25 * 60_000) });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scope.toast.mockClear();
  const b: any = { state: { ...emptyState(), records: [feed], bootstrap: { generation: 1, children: [], profile: { timezone: "UTC" } } } as unknown as DeviceState,
    get records() { return [feed]; },
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { b.state = change(b.state); }),
    queue: vi.fn(async (m: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; }), sync: vi.fn(async () => undefined) };
  scope.account = b;
});
afterEach(async () => { await act(async () => view?.unmount()); view = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });


it("keeps a picked end at the last side tap with that tap's own time, microseconds and all, so it saves", async () => {
  await act(async () => { view = create(<FeedEnded record={feed} timeZone="UTC" />); });
  await act(async () => button("It ended at…").props.onPress());
  expect(picker().props.value).toBe(new Date(start.getTime() + 25 * 60_000).toISOString());
  // Says what the end can't go before.
  expect(view!.root.findAll((n) => String(n.type) === "Copy").map((n) => String(n.props.children)).join(" ")).toContain("Last switch, to Right: 5:20 PM.");
  await act(async () => picker().props.onChange(new Date(Date.parse(tapped)).toISOString()));
  expect(picker().props.value).toBe(tapped);
  await act(async () => button("Save end time").props.onPress());
  expect(scope.account.state.outbox).toEqual([expect.objectContaining({ type: "feed_action", action: expect.objectContaining({ action: "finish", at: tapped }) })]);
});

it("offers only minute fixes that move the end by exactly what they say", async () => {
  await act(async () => { view = create(<FeedEnded record={feed} timeZone="UTC" />); });
  await act(async () => button("It ended at…").props.onPress());
  // 25 minutes in, last switch at 20: 5 earlier would land a hair before that switch, so none fits, and +5 is past now.
  for (const label of ["30 minutes earlier", "15 minutes earlier", "5 minutes earlier", "5 minutes later"]) expect(button(label), label).toBeUndefined();
});

it("on a 69-second timer, hides unusable steps, and won't save an end at its start", async () => {
  const record = { ...feed, id: "short", data: { method: "breast", side: "left", state: "running", actions: [{ id: "s1", action: "start", at: start.toISOString(), side: "left" }] } } as BabyRecord;
  vi.setSystemTime(start.getTime() + 69_000);
  await act(async () => { view = create(<FeedEnded record={record} timeZone="UTC" />); });
  await act(async () => button("It ended at…").props.onPress());
  for (const label of ["30 minutes earlier", "15 minutes earlier", "5 minutes earlier", "5 minutes later"]) expect(button(label), label).toBeUndefined();
  expect(view!.root.findAll((n) => String(n.type) === "Copy").map((n) => String(n.props.children)).join(" ")).toContain("Started Left: 5:00 PM.");
  await act(async () => picker().props.onChange(start.toISOString()));
  expect(button("Save end time").props.disabled).toBe(true);
  expect(view!.root.findAll((n) => String(n.type) === "Copy").map((n) => String(n.props.children))).toContain(noLength);
  await act(async () => button("Save end time").props.onPress());
  expect(scope.announce).toHaveBeenCalledWith(noLength);
  expect(scope.account.state.outbox).toEqual([]);
});

it.each([5, 15, 30])("does not offer a step that erases all %i minutes", async (minutes) => {
  const record = { ...feed, data: { ...feed.data, actions: feed.data.actions!.slice(0, 1) } };
  vi.setSystemTime(start.getTime() + minutes * 60_000);
  await act(async () => { view = create(<FeedEnded record={record} timeZone="UTC" />); });
  await act(async () => button("It ended at…").props.onPress());
  if (minutes === 5) expect(button("5 minutes earlier")).toBeUndefined();
  else expect(button(`${minutes} minutes earlier`).props.disabled).toBe(true);
});

it("on a 20-minute timer, −30 is greyed and −15 moves exactly 15", async () => {
  const record = { ...feed, id: "twenty", data: { method: "breast", side: "left", state: "running", actions: [{ id: "s1", action: "start", at: start.toISOString(), side: "left" }] } } as BabyRecord;
  vi.setSystemTime(start.getTime() + 20 * 60_000);
  await act(async () => { view = create(<FeedEnded record={record} timeZone="UTC" />); });
  await act(async () => button("It ended at…").props.onPress());
  expect(button("30 minutes earlier").props.disabled).toBe(true);
  expect(button("5 minutes later").props.disabled).toBe(true);
  await act(async () => button("15 minutes earlier").props.onPress());
  expect(picker().props.value).toBe(new Date(start.getTime() + 5 * 60_000).toISOString());
  expect(button("5 minutes later").props.disabled).toBe(false);
  await act(async () => button("5 minutes later").props.onPress());
  expect(picker().props.value).toBe(new Date(start.getTime() + 10 * 60_000).toISOString());
});

it("shows the corrected start when it is later than the last switch", async () => {
  const at = "2026-11-04T17:25:00.000Z";
  const record = { ...feed, occurred_at: at, data: { ...feed.data, side: "both" as const,
    actions: feed.data.actions!.map(action => action.action === "start" ? { ...action, at } : action) } };
  vi.setSystemTime(Date.parse(at) + 600_000);
  await act(async () => { view = create(<FeedEnded record={record} timeZone="UTC" />); });
  await act(async () => button("It ended at…").props.onPress());
  expect(view!.root.findAll(n => String(n.type) === "Copy").map(n => n.props.children).join(" ")).toContain("Started Left: 5:25 PM.");
});

it("hides every step when an eight-minute timer is moved to its midpoint", async () => {
  const record = { ...feed, data: { ...feed.data, actions: feed.data.actions!.slice(0, 1) } };
  vi.setSystemTime(start.getTime() + 8 * 60_000);
  await act(async () => { view = create(<FeedEnded record={record} timeZone="UTC" />); });
  await act(async () => button("It ended at…").props.onPress());
  expect(button("5 minutes earlier")).toBeDefined();
  await act(async () => picker().props.onChange(new Date(start.getTime() + 4 * 60_000).toISOString()));
  expect(button("5 minutes earlier")).toBeUndefined();
  expect(button("5 minutes later")).toBeUndefined();
});
