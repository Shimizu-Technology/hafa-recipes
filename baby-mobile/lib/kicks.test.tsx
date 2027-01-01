import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { pendingRecords } from "./outbox";
import { kickDetail, openSessions, ownSessions, sessionLimit, sessionSeconds } from "./kicks";

const scope = vi.hoisted(() => ({ careError: "", account: null as any, toast: vi.fn(), open: vi.fn(async () => undefined), push: vi.fn() }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", useWindowDimensions: () => ({ fontScale: 1 }), Linking: { openURL: scope.open },
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) } }));
vi.mock("expo-router", () => ({ Stack: { Screen: "StackScreen" }, router: { push: scope.push }, useFocusEffect: () => undefined }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: (element: unknown) => ({ headerRight: () => element }) }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/kicks", () => import("./kicks"));
vi.mock("@/lib/contractions", () => import("./contractions"));
vi.mock("@/lib/medical-wording", () => import("./medical-wording"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/session-actions", () => import("./session-actions"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/today-care", () => ({ useTodayCare: () => ({ all: pendingRecords(scope.account.state), rows: [], loading: false, error: scope.careError ?? "", refresh: vi.fn() }) }));
const ui = vi.hoisted(() => ({ Button: "Button", Card: "Card", Copy: "Copy", Empty: "Empty", Grouped: "Grouped", Icon: "Icon", Notice: "Notice", PressTarget: "Pressable", Row: "Row", Screen: "Screen", Section: "Section",
  fonts: {}, radii: {}, tap: () => undefined, useColors: () => ({}), useToast: () => scope.toast }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("@/components/care-glance", () => ({ useMinuteClock: () => new Date() }));
vi.mock("@/components/feed-timer", async () => {
  const { useRef } = await import("react");
  // As the real one: it stops moving when asked not to tick.
  return { useSecondClock: (running: boolean) => { const held = useRef(new Date()); if (running) held.current = new Date(); return held.current; } };
});
vi.mock("@/components/medical-source", () => import("../components/medical-source"));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus" }));
import Kicks from "../app/kicks";

const start = new Date("2026-11-05T02:00:00.000Z");
let renderer: ReactTestRenderer | undefined;
function setup() {
  const b = {
    get records() { return pendingRecords(b.state); },
    state: { ...emptyState(), bootstrap: { generation: 2, active: true, ai_available: false, children: [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10" }],
      profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState,
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); }),
    queue: vi.fn(async (m: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; }),
    sync: vi.fn(async () => undefined),
  };
  scope.account = b;
  return b;
}
const mount = () => act(async () => { renderer = create(<Kicks />); });
const refresh = () => act(async () => renderer!.update(<Kicks />));
const movement = async () => { await act(async () => { renderer!.root.findAll((n) => String(n.type) === "Pressable").find((n) => String(n.props.accessibilityLabel).startsWith("Movement"))!.props.onPress(); }); await refresh(); };
const button = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === title);
const session = () => pendingRecords(scope.account.state).find((row: BabyRecord) => row.kind === "kick_session");
const words = () => renderer!.root.findAll((n) => ["Copy", "Text", "Notice", "Empty"].includes(String(n.type))).map((n) => [n.props.children].flat().join("") + (n.props.body ?? "")).join(" | ");

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  scope.toast.mockClear(); scope.open.mockClear();
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("starts a session on the first tap and counts each one after, all saved", async () => {
  setup();
  await mount();
  await movement();
  expect(session()).toMatchObject({ kind: "kick_session", child_id: "baby", title: "Kick count", occurred_at: start.toISOString(), data: { count: 1 } });
  await movement(); await movement();
  expect(session()?.data.count).toBe(3);
  expect(pendingRecords(scope.account.state).filter((row: BabyRecord) => row.kind === "kick_session")).toHaveLength(1);
});

it("counts two taps in the same moment, from one render", async () => {
  setup();
  await mount();
  await movement();
  const press = renderer!.root.findAll((n) => String(n.type) === "Pressable").find((n) => String(n.props.accessibilityLabel).startsWith("Movement"))!.props.onPress;
  await act(async () => { press(); press(); });
  expect(session()?.data.count).toBe(3);
});

it("makes one session of two taps before the first has saved", async () => {
  setup();
  await mount();
  const press = renderer!.root.findAll((n) => String(n.type) === "Pressable").find((n) => String(n.props.accessibilityLabel).startsWith("Movement"))!.props.onPress;
  await act(async () => { press(); press(); });
  expect(pendingRecords(scope.account.state).filter((row: BabyRecord) => row.kind === "kick_session")).toHaveLength(1);
});

it("keeps every tap made before the first save finishes, behind that session's create", async () => {
  const b = setup();
  // A slow write: the session isn't on screen until it lands, however many taps come first.
  let release = () => {};
  const gate = new Promise<void>((yes) => { release = yes; }), original = b.queue;
  b.queue = vi.fn(async (m: Mutation) => { await gate; return original(m); });
  await mount();
  const press = renderer!.root.findAll((n) => String(n.type) === "Pressable").find((n) => String(n.props.accessibilityLabel).startsWith("Movement"))!.props.onPress;
  await act(async () => { press(); press(); press(); });
  expect(b.state.outbox).toEqual([]);
  await act(async () => { release(); });
  await refresh();
  expect(pendingRecords(b.state).filter((row: BabyRecord) => row.kind === "kick_session")).toHaveLength(1);
  expect(session()?.data.count).toBe(3);
  expect(b.state.outbox.map((m) => m.type)).toEqual(["save", "session_action", "session_action"]);
  // The first tap's create goes first, and each later tap names that session.
  const create = b.state.outbox[0] as Extract<Mutation, { type: "save" }>;
  expect(b.state.outbox.slice(1).map((m) => (m as any).record_id)).toEqual([create.record.id, create.record.id]);
});

it("gives each tap its own identity, so two phones' taps add up instead of both saying two", async () => {
  const b = setup();
  await mount();
  await movement(); await movement();
  const tap = b.state.outbox[1] as Extract<Mutation, { type: "session_action" }>;
  expect(tap).toMatchObject({ type: "session_action", action: { action: "tap" } });
  // The other phone's tap reaches this one's copy of the session: this one's own still counts on top.
  const record = (b.state.outbox[0] as Extract<Mutation, { type: "save" }>).record;
  const theirs = { id: "theirs", action: "tap" as const, at: start.toISOString(), revision: 2 };
  const landed = { ...record, revision: 2, created_at: "", updated_at: "", data: { ...record.data, count: 2, session_actions: [...record.data.session_actions!, theirs] } };
  b.state = { ...b.state, records: [landed], outbox: [tap] };
  await refresh();
  expect(session()?.data.count).toBe(3);
});

it("keeps two overlapping sessions in reach, counts on the newest, and finishes either", async () => {
  const b = setup();
  const open = (id: string, minutes: number): BabyRecord => ({ ...optimisticRecord({ id, kind: "kick_session", title: "Kick count", body: "", child_id: "baby", occurred_at: new Date(start.getTime() - minutes * 60_000).toISOString(),
    data: { count: 1, session_actions: [{ id: `${id}-tap`, action: "tap", at: new Date(start.getTime() - minutes * 60_000).toISOString() }] } }), revision: 1 });
  b.state = { ...b.state, records: [open("mine", 1), open("theirs", 2)] };
  await mount();
  await movement();
  expect(pendingRecords(b.state).find((row) => row.id === "mine")?.data.count).toBe(2);
  expect(words()).toContain("Another session is still open");
  await act(async () => { button("Finish this one")!.props.onPress(); }); await refresh();
  expect(pendingRecords(b.state).find((row) => row.id === "theirs")?.data.end_at).toBe(start.toISOString());
  expect(button("Finish this one")).toBeUndefined();
  await act(async () => { button("Finish")!.props.onPress(); }); await refresh();
  expect(button("Finish")!.props.disabled).toBe(true);
});

it("takes one back, and the session with its only movement", async () => {
  setup();
  await mount();
  await movement(); await movement();
  await act(async () => { button("Take one back")!.props.onPress(); }); await refresh();
  expect(session()?.data.count).toBe(1);
  await act(async () => { button("Take one back")!.props.onPress(); }); await refresh();
  expect(session()).toBeUndefined();
  // Still there, so nothing below moves up under her thumb, but there's nothing to finish.
  expect(button("Finish")!.props.disabled).toBe(true);
  expect(button("Take one back")!.props.disabled).toBe(true);
});

it("finishes with the time, and the next tap starts a new session in the history", async () => {
  setup();
  await mount();
  await movement();
  await act(async () => { vi.advanceTimersByTime(600_000); });
  await act(async () => { button("Finish")!.props.onPress(); }); await refresh();
  expect(session()?.data.end_at).toBe(new Date(start.getTime() + 600_000).toISOString());
  await act(async () => { vi.advanceTimersByTime(1000); });
  await movement();
  expect(ownSessions(pendingRecords(scope.account.state), "baby").map((row) => row.data.count)).toEqual([1, 1]);
  const rows = renderer!.root.findAll((n) => String(n.type) === "Row").map((n) => n.props.detail);
  expect(rows).toEqual(["1 movement so far", "1 movement in 10 min"]);
});

it("has no target and no result, at any count", async () => {
  setup();
  await mount();
  for (let i = 0; i < 11; i++) await movement();
  const all = words();
  expect(all).not.toMatch(/\b10 (kicks|movements)|target|goal|reached|well done|good|2 hours|healthy|too few/i);
});

it("keeps CDC wording and adds immediate routing before the counter", async () => {
  setup();
  await mount();
  const all = words();
  expect(all).toContain("Seek medical care immediately if you experience any signs or symptoms that are listed below.");
  expect(all).toContain("Baby's movement stopping or slowing during pregnancy");
  expect(all).toContain("You feel that your baby has stopped moving or your baby is moving less than before. There is no specific number of movements that is considered normal. A change in your baby's movement is what is important.");
  expect(all).toContain("CDC, Hear Her: Urgent Maternal Warning Signs");
  expect(all).toContain("Don’t wait to finish a count");
  expect(JSON.stringify(renderer!.toJSON()).indexOf("Seek medical care immediately")).toBeLessThan(JSON.stringify(renderer!.toJSON()).indexOf("Tap for each movement"));
  await act(async () => { renderer!.root.findAll((n) => String(n.type) === "Pressable").find((n) => String(n.props.accessibilityLabel).startsWith("Source: CDC"))!.props.onPress(); });
  expect(scope.open).toHaveBeenCalledWith("https://www.cdc.gov/hearher/maternal-warning-signs/index.html");
});

describe("sessions", () => {
  const row = (id: string, at: string, data: BabyRecord["data"], child = "baby") => optimisticRecord({ id, kind: "kick_session", title: "Kick count", body: "", child_id: child, occurred_at: at, data });
  it("is open only while the newest has no end, and not forever", () => {
    expect(openSessions([row("a", start.toISOString(), { count: 2 })], "baby", start).map((r) => r.id)).toEqual(["a"]);
    expect(openSessions([row("a", start.toISOString(), { count: 2, end_at: start.toISOString() })], "baby", start)).toEqual([]);
    expect(openSessions([row("a", start.toISOString(), { count: 2 })], "baby", new Date(start.getTime() + sessionLimit))).toEqual([]);
    expect(openSessions([row("a", start.toISOString(), { count: 2 }, "other")], "baby", start)).toEqual([]);
  });
  it("says count and time, and one nobody finished says so", () => {
    const finished = row("a", start.toISOString(), { count: 12, end_at: new Date(start.getTime() + 1_080_000).toISOString() });
    expect(kickDetail(finished)).toBe("12 movements in 18 min");
    expect(sessionSeconds(finished)).toBe(1080);
    expect(kickDetail(row("b", start.toISOString(), { count: 1 }), new Date(start.getTime() + 60_000))).toBe("1 movement so far");
    expect(kickDetail(row("b", start.toISOString(), { count: 1 }), new Date(start.getTime() + sessionLimit))).toBe("1 movement, not finished");
  });
});

it("leaves being offline to the one calm line, and still says when something else went wrong", async () => {
  const account = setup() as ReturnType<typeof setup> & { unreachable?: boolean; online?: boolean };
  scope.careError = "Could not connect.";
  account.unreachable = true;
  await mount();
  const notices = () => JSON.stringify(renderer!.toJSON());
  expect(notices()).not.toContain("Could not connect.");
  await act(async () => renderer!.unmount());
  account.unreachable = false; account.online = false;
  await mount();
  expect(notices()).not.toContain("Could not connect.");
  await act(async () => renderer!.unmount());
  account.online = true;
  scope.careError = "Something else went wrong.";
  await mount();
  expect(notices()).toContain("Something else went wrong.");
  scope.careError = "";
});

it("offers Undo after Finish, and Undo opens the same session again so the count carries on", async () => {
  setup();
  await mount();
  await movement();
  await act(async () => { button("Finish")!.props.onPress(); }); await refresh();
  expect(session()?.data.end_at).toBeDefined();
  const [message, action] = scope.toast.mock.calls.at(-1)!;
  expect(message).toBe("Session finished.");
  expect(action.label).toBe("Undo");
  await act(async () => { await action.onPress(); }); await refresh();
  expect(scope.toast).toHaveBeenLastCalledWith("Undone.");
  expect(session()?.data.end_at).toBeUndefined();
  expect(button("Finish")).toBeDefined();
  await movement();
  expect(ownSessions(pendingRecords(scope.account.state), "baby").map((row) => row.data.count)).toEqual([2]);
});

it("finishes once from a double tap on Finish, so Undo opens the session again", async () => {
  setup();
  await mount();
  await movement();
  const finish = button("Finish")!;
  await act(async () => { finish.props.onPress(); finish.props.onPress(); }); await refresh();
  const finishes = scope.account.state.outbox.filter((m: Mutation) => m.type === "session_action" && m.action.action === "finish");
  expect(finishes).toHaveLength(1);
  await act(async () => { await scope.toast.mock.calls.at(-1)![1].onPress(); }); await refresh();
  expect(session()?.data.end_at).toBeUndefined();
  // Open again after Undo, so Finish works again.
  await act(async () => { button("Finish")!.props.onPress(); }); await refresh();
  expect(session()?.data.end_at).toBeDefined();
});

it("lets Finish work again once the other phone's Undo opens the session", async () => {
  const b = setup();
  await mount();
  await movement();
  await act(async () => { button("Finish")!.props.onPress(); }); await refresh();
  const finish = b.state.outbox.find((m: Mutation) => m.type === "session_action" && m.action.action === "finish") as Extract<Mutation, { type: "session_action" }>;
  // The other phone's Undo, arriving here as its own action.
  b.state = { ...b.state, outbox: [...b.state.outbox, { id: "theirs", generation: 2, type: "session_action", record_id: finish.record_id, action: { id: "theirs", action: "undo", target: finish.action.id, at: new Date().toISOString() } }] };
  await refresh();
  expect(session()?.data.end_at).toBeUndefined();
  await act(async () => { button("Finish")!.props.onPress(); }); await refresh();
  expect(session()?.data.end_at).toBeDefined();
});

describe("a tap never moves the target (UI-07)", () => {
  const card = () => renderer!.root.findAll((n) => String(n.type) === "Pressable").find((n) => String(n.props.accessibilityLabel).startsWith("Movement"))!;
  /** Each line inside the target, by the room it takes. Shown or not doesn't change it. */
  const shape = () => card().findAll((n) => String(n.type) === "Text").map((n) => ({ fontSize: n.props.style.fontSize, lineHeight: n.props.style.lineHeight, lines: n.props.numberOfLines }));
  /** What sits on the page above the target, in order. */
  const above = () => {
    const page = renderer!.root.findAll((n) => String(n.type) === "Screen")[0].children as { type: unknown; props: Record<string, unknown> }[];
    return page.slice(0, page.findIndex((n) => String(n.props.accessibilityLabel).startsWith("Movement"))).map((n) => String(n.type));
  };
  const order = () => JSON.stringify(renderer!.toJSON());
  it("keeps the timer's line, the buttons, and the sync line's room from before the first tap", async () => {
    setup();
    await mount();
    const before = { shape: shape(), above: above(), minHeight: card().props.style.minHeight };
    const timer = () => card().findAll((n) => String(n.type) === "Text")[2];
    // There, unseen and unread, before the first tap.
    expect(timer().props.style.opacity).toBe(0);
    expect(timer().props.accessibilityElementsHidden).toBe(true);
    expect(button("Finish")!.props.disabled).toBe(true);
    expect(renderer!.root.findAll((n) => String(n.type) === "SyncStatus").map((n) => n.props.reserve)).toEqual([true]);
    await movement();
    expect({ shape: shape(), above: above(), minHeight: card().props.style.minHeight }).toEqual(before);
    expect(timer().props.style.opacity).toBe(1);
    expect(timer().props.children).toBe("0 sec");
    expect(button("Finish")!.props.disabled).toBe(false);
    // Under the target and its buttons, never above them.
    expect(order().indexOf("Tap for each movement")).toBeLessThan(order().indexOf("SyncStatus"));
    expect(renderer!.root.findAll((n) => String(n.type) === "SyncStatus").map((n) => n.props.reserve)).toEqual([true]);
  });
  it("keeps that room tight under the buttons, not a page gap away", async () => {
    setup();
    await mount();
    const status = renderer!.root.findAll((n) => String(n.type) === "SyncStatus")[0];
    expect(String(status.parent!.type)).toBe("View");
    expect(status.parent!.props.style).toEqual({ gap: 4 });
    expect(status.parent!.findAll((n) => String(n.type) === "Button").map((n) => n.props.title)).toEqual(["Take one back", "Finish"]);
  });
});
