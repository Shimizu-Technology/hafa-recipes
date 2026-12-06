import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type Mutation } from "./models";

const scope = vi.hoisted(() => ({ account: null as any, toast: vi.fn() }));
vi.mock("react-native", () => ({ View: "View", Modal: "Modal", Platform: { OS: "ios" }, useColorScheme: () => "light", Alert: { alert: vi.fn() },
  AccessibilityInfo: { isScreenReaderEnabled: async () => false } }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/feed-reducer", () => import("./feed-reducer"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("../components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", Notice: "Notice", useColors: () => ({}), useToast: () => scope.toast }));
import { FeedEnded } from "../components/feed-ended";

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

it("stops a minute fix at the last side tap with that tap's own time, microseconds and all, so it saves", async () => {
  await act(async () => { view = create(<FeedEnded record={feed} timeZone="UTC" />); });
  await act(async () => button("It ended at…").props.onPress());
  expect(picker().props.value).toBe(new Date(start.getTime() + 25 * 60_000).toISOString());
  await act(async () => button("30 minutes earlier").props.onPress());
  expect(picker().props.value).toBe(tapped);
  // Already at the last tap: nothing earlier is offered.
  expect(button("5 minutes earlier").props.disabled).toBe(true);
  await act(async () => button("Save end time").props.onPress());
  expect(scope.account.state.outbox).toEqual([expect.objectContaining({ type: "feed_action", action: expect.objectContaining({ action: "finish", at: tapped }) })]);
});

it("moves forward with +5 min, never past now", async () => {
  await act(async () => { view = create(<FeedEnded record={feed} timeZone="UTC" />); });
  await act(async () => button("It ended at…").props.onPress());
  await act(async () => button("5 minutes earlier").props.onPress());
  expect(picker().props.value).toBe(new Date(start.getTime() + 20 * 60_000).toISOString().replace(".000", ".123456"));
  expect(button("5 minutes later").props.disabled).toBe(false);
  await act(async () => button("5 minutes later").props.onPress());
  expect(picker().props.value).toBe(new Date(start.getTime() + 25 * 60_000).toISOString());
  expect(button("5 minutes later").props.disabled).toBe(true);
});
