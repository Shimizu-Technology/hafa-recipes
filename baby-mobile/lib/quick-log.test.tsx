import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { pendingRecords } from "./outbox";
import { reportDockedFooter } from "./bottom-overlay";
import { stoolLines } from "./medical-wording";
import { expectNothingAboveMoves } from "./expect-ui07";

const scope = vi.hoisted(() => ({ reader: false, readerAnswer: undefined as Promise<boolean> | undefined, account: null as any, toast: vi.fn(), taps: [] as string[], fontScale: 1, announced: [] as string[], details: true, thumbReach: false, settle: 0, width: 390, snapshots: false, blurs: new Set<() => void>(), arrivals: undefined as number | undefined, onKeyboardDismiss: undefined as undefined | (() => void) }));
const historyRead = vi.hoisted(() => vi.fn((_options: any) => ({ all: [] as BabyRecord[], loading: false, error: "", incomplete: false })));
vi.mock("@/lib/today-care", () => ({ useTodayCare: historyRead }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" }, KeyboardAvoidingView: "KeyboardAvoidingView", Modal: "Modal",
  View: "View", Text: "Text", Pressable: "Pressable", TextInput: "TextInput", ScrollView: "ScrollView", useWindowDimensions: () => ({ fontScale: scope.fontScale, height: 667, width: scope.width }),
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  Alert: { alert() {} }, Keyboard: { dismiss: () => { scope.taps.push("keyboard away"); scope.onKeyboardDismiss?.(); } },
  AccessibilityInfo: { isScreenReaderEnabled: () => scope.readerAnswer ?? Promise.resolve(scope.reader), announceForAccessibility: (text: string) => scope.announced.push(text) },
  Animated: { View: "AnimatedView", Value: class { setValue() {} stopAnimation() {} }, timing: () => ({ start(done?: (result: { finished: boolean }) => void) { done?.({ finished: true }); } }) },
}));
// As expo-router does it: each screen's blur handler runs when she leaves (`leave`), or on unmount if she hadn't.
vi.mock("expo-router", async () => {
  const React = await import("react");
  return { router: { push: vi.fn() }, useFocusEffect: (effect: () => void | (() => void)) => React.useEffect(() => {
    const blur = effect();
    if (blur) scope.blurs.add(blur);
    return () => { if (blur && scope.blurs.delete(blur)) blur(); };
  }, [effect]) };
});
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
// As the provider does it: each render gets its own state, fixed at that render, and `latest` reads what the phone holds now.
vi.mock("@/lib/context", () => ({ useBaby: () => scope.snapshots
  ? { ...scope.account, state: scope.account.state, records: scope.account.records, latest: () => scope.account.state }
  : scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/care-glance", () => import("./care-glance"));
vi.mock("@/lib/feed-timer", () => import("./feed-timer"));
vi.mock("@/lib/running-feed", () => import("./running-feed"));
vi.mock("@/lib/feed-reducer", () => import("./feed-reducer"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/api", () => ({ get sendsCareDetails() { return scope.details; } }));
vi.mock("../components/date-field", () => ({ DateField: "DateField" }));
vi.mock("../components/ui", () => ({ PressTarget: "Pressable", KeyboardDone: "KeyboardDone", Icon: "Icon", Button: "Button", Card: "Card", Copy: "Copy", Notice: "Notice", easeOut: () => 0,
  Chips: ({ label, options, value, onChange }: { label: string; options: { value: string; label: string }[]; value: string; onChange: (value: string) => void }) =>
    React.createElement("View", { accessibilityLabel: label }, options.map((option) =>
      React.createElement("Pressable", { key: option.value, accessibilityLabel: option.label, accessibilityState: { selected: value === option.value }, onPress: () => onChange(option.value) }))),
  get undoSettle() { return scope.settle; }, fonts: {}, sectionHeadingLimit: 2, radii: {}, typeScale: { number: { fontSize: 44, lineHeight: 50 }, footnote: { fontSize: 14, lineHeight: 19 } }, useColors: () => ({ action: "action", accentTint: "accentTint", tile: "tile", surface: "surface" }), useToast: () => scope.toast, tap: (kind = "select") => scope.taps.push(kind) }));
vi.mock("../components/motion", () => ({ useReducedMotion: () => false }));
import { QuickLog, abandonDraft, draftUnsent, longNames, newDraft, quickTarget, resetDraft, savedRowFits, savedWords, sendDraft, statusTextLimit, twoAcrossTextLimit } from "../components/quick-log";
import type { Tracker } from "./trackers";
import { amendCare, careWrite } from "./quick-care";
import { router } from "expo-router";
import { boundFeed, couldntCheckLockScreen, queueFeedTap, feedWrite, finishFeed, finishTimer, startFeed, stoppedOutsideApp, switchFeed, undoWindow } from "./running-feed";
import { CareGlance } from "../components/care-glance";
import { runningFeed, runningLimit } from "./feed-reducer";

const start = new Date("2026-11-04T17:00:00.000Z");
const child = { id: "baby", name: "Mia", revision: 1, birth_date: "2026-11-01" };
let renderer: ReactTestRenderer | undefined;
function setup() {
  const b = { units: "us" as "us" | "metric",
    get records() { return pendingRecords(b.state); },
    state: { ...emptyState(), bootstrap: { generation: 2, active: true, ai_available: false, children: [child],
      profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState,
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); }),
    queue: vi.fn(async (m: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; }),
    sync: vi.fn(async () => undefined),
  };
  scope.account = b;
  return b;
}
const breast = (id: string, side: "left" | "right" | "both", at = "2026-11-04T15:00:00.000Z") => ({ id, kind: "feeding", title: "Feeding", body: "", child_id: "baby",
  occurred_at: at, data: { method: "breast", side }, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
const View = "View" as React.ElementType;
const view = (rows: BabyRecord[]) => <QuickLog child={child} rows={[...pendingRecords(scope.account.state), ...rows]} now={new Date()}
  renderDock={scope.thumbReach ? (footer: React.ReactNode, content?: React.ReactNode, _other?: React.ReactNode, arrivals?: number) => <>
    {void (scope.arrivals = arrivals)}
    <View testID="today-dock">{footer}</View>
    <View testID="today-content">{content}</View>
  </> : undefined} />;
async function mount(rows: BabyRecord[] = []) { await act(async () => { renderer = create(view(rows)); }); }
async function refresh(rows: BabyRecord[] = []) { await act(async () => renderer!.update(view(rows))); }
function canReach(node: ReactTestInstance): boolean {
  // A faded inline save still occupies space, with its controls hidden by the row.
  return !node.props.accessibilityElementsHidden && (!node.parent || canReach(node.parent));
}
const targets = () => renderer!.root.findAll((n) => String(n.type) === "Pressable" && canReach(n));
// Durations and amounts tie each number to its unit with a no-break space ("3\u00A0oz", "1\u00A0h 20\u00A0min"); read here as a plain space.
const plain = (value: unknown) => String(value ?? "").replace(/\u00A0/g, " ");
const target = (label: string) => targets().find((n) => plain(n.props.accessibilityLabel) === label || plain(n.props.accessibilityLabel).startsWith(`${label},`));
async function press(label: string, rows: BabyRecord[] = []) {
  const node = target(label);
  expect(node, label).toBeDefined();
  await act(async () => { await node!.props.onPress(); });
  await refresh(rows);
}
/** Texture, the note and the photo wait behind one button under a diaper's colours. */
async function openDetails() {
  await act(async () => { targets().find((n) => String(n.props.accessibilityLabel).startsWith("Add details"))!.props.onPress(); });
}
const texts = () => renderer!.root.findAll((n) => String(n.type) === "Text").map((n) => plain([n.props.children].flat().join("")));
const lastSave = () => saves().at(-1)!.record;
const saves = () => scope.account.state.outbox.filter((m: Mutation) => m.type === "save") as Extract<Mutation, { type: "save" }>[];

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scope.reader = false; scope.readerAnswer = undefined; scope.toast.mockClear(); scope.taps = []; scope.fontScale = 1; scope.announced = []; scope.details = true; scope.thumbReach = false; scope.settle = 0; scope.width = 390; scope.snapshots = false; scope.blurs.clear(); scope.arrivals = undefined; scope.onKeyboardDismiss = undefined;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The room above and below what just saved, on its row. */
const savedRoom = (label: string) => {
  const words = renderer!.root.findAll((n) => String(n.type) === "Text" && dotsIn(n.props.children) === label).map((n) => n.parent!).find((n) => n.props.style?.paddingVertical !== undefined)!;
  return words.props.style.paddingVertical;
};
const dotsIn = (children: unknown) => String(children).replace(/\u00A0/g, " ");

it("saves a left feed in two taps: inline sides with next highlighted, no system sheet, haptic and Undo", async () => {
  const b = setup(), rows = [breast("last", "right")];
  await mount(rows);
  expect(target("Left")).toBeUndefined();
  await press("Breastfeed", rows);
  // Opposite of the side the last feed started on, marked in words as well as colour.
  expect(target("Left, Next")?.props.accessibilityLabel).toBe("Left, Next");
  expect(target("Right")?.props.accessibilityLabel).toBe("Right");
  expect(target("Both")).toBeDefined();
  expect(b.state.outbox).toEqual([]);
  await press("Left, Next", rows);
  expect(saves()).toHaveLength(1);
  expect(saves()[0].record).toMatchObject({ kind: "feeding", child_id: "baby", occurred_at: start.toISOString(),
    data: { method: "breast", side: "left", state: "running", actions: [{ action: "start", at: start.toISOString(), side: "left" }] } });
  expect(b.commit).toHaveBeenCalledOnce();
  expect(scope.taps.at(-1)).toBe("success");
  expect(target("Left")).toBeUndefined();
  expect(target("Undo Left")).toBeDefined();
  // Compact: the reassurance is spoken with the card rather than taking a line of the page.
  expect(target("Feeding")?.props.accessibilityLabel).toMatch(/stays saved/);
  expect(texts()).not.toContain("You can put the phone down. It stays saved.");
  expect(b.state.feedTimer).toBeUndefined();
});

it("saves through the outbox with no connection, so airplane mode changes nothing", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Right");
  expect(pendingRecords(b.state).map((r) => r.data.side)).toEqual(["right"]);
  expect(texts().some((t) => t.startsWith("Right · 00:00"))).toBe(true);
  expect(b.state.outbox.map((m) => m.type)).toEqual(["save"]);
});

it("saves Both finished, with no duration and no running card", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Both");
  expect(saves()[0].record.data).toEqual({ method: "breast", side: "both" });
  expect(target("Done")).toBeUndefined();
});

const feedActions = () => scope.account.state.outbox.filter((m: Mutation) => m.type === "feed_action") as Extract<Mutation, { type: "feed_action" }>[];

it.each([["Switch to Right", "Switching…", "switch"], ["Pause", "Pausing…", "pause"], ["Done", "Stopping…", "finish"]])(
  "acknowledges %s before the reader check and ignores repeat taps", async (button, pending, kind) => {
    setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    vi.setSystemTime(start.getTime() + 60_000);
    const at = new Date().toISOString();
    let release!: (on: boolean) => void;
    scope.readerAnswer = new Promise(resolve => { release = resolve; });
    const pressOnce = target(button)!.props.onPress;
    await act(async () => { pressOnce(); pressOnce(); });
    expect(texts()).toContain(pending);
    expect(target(pending)?.props.accessibilityState.busy).toBe(true);
    expect(feedActions()).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(6000); });
    if (kind === "pause") expect(texts()).toContain("Left · 01:00");
    await act(async () => release(true));
    await refresh();
    expect(texts()).not.toContain(pending);
    expect(feedActions()).toHaveLength(1);
    expect(feedActions()[0].action).toMatchObject({ action: kind, at });
  }
);

it("freezes on pause, acknowledges a delayed Resume once and counts only active time offline", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Left");
  const minute = (m: number) => new Date(start.getTime() + m * 60_000);
  vi.setSystemTime(minute(3));
  await press("Pause");
  expect(feedActions()[0].action).toEqual({ id: feedActions()[0].id, action: "pause", at: minute(3).toISOString() });
  expect(target("Switch to Right")?.props.disabled).toBe(true);
  await press("Switch to Right");
  expect(feedActions()).toHaveLength(1);
  expect(target("Done")?.props.disabled).toBe(false);
  expect(texts()).toContain("Left · 03:00");
  vi.setSystemTime(minute(10));
  let release!: (on: boolean) => void;
  scope.readerAnswer = new Promise(resolve => { release = resolve; });
  const resume = target("Resume")!.props.onPress;
  await act(async () => { resume(); resume(); });
  expect(target("Resuming…")?.props.accessibilityState).toEqual({ busy: true, disabled: true });
  expect(target("Done")?.props.disabled).toBe(true);
  expect(target("Switch to Right")?.props.disabled).toBe(true);
  await act(async () => { vi.advanceTimersByTime(6000); release(true); });
  await refresh();
  expect(feedActions()).toHaveLength(2);
  expect(feedActions()[1].action).toEqual({ id: feedActions()[1].id, action: "resume", at: minute(10).toISOString() });
  expect(Date.parse(feedActions()[1].hold_until!) - Date.now()).toBe(undoWindow(true));
  expect(texts()).toContain("Left · 03:06");
  vi.setSystemTime(minute(12));
  await press("Switch to Right");
  vi.setSystemTime(new Date(minute(16).getTime() - 1000));
  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(texts()).toEqual(expect.arrayContaining(["Feeding · Left 05:00 · Total 09:00", "Right · 04:00"]));
  await press("Done");
  expect(b.records[0].data).toMatchObject({ side: "both", state: "finished", duration_minutes: 9, end_at: minute(16).toISOString() });
  expect(target("Undo Breastfeeding · Both sides · 9 min")).toBeDefined();
  // Two lines of words get room above and below; one line keeps the row at its night-target height.
  expect(savedRoom("Breastfeeding · Both sides · 9 min")).toBe(8);
});
it("keeps the saved row's height when its words fit on one line", async () => {
  setup(); await mount();
  await press("Diaper"); await press("Pee");
  expect(savedRoom("Pee")).toBe(0);
});

it("keeps Undo for pause, resume and a paused stop, even after a long gap and a remount", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Right");
  vi.setSystemTime(start.getTime() + 3 * 60_000);
  await press("Pause");
  await press("Undo Feed paused");
  expect(target("Pause")).toBeDefined();
  await press("Pause");
  vi.setSystemTime(start.getTime() + 180 * 60_000);
  await act(async () => renderer!.unmount());
  await mount();
  expect(texts()).toContain("Right · 03:00");
  expect(texts()).not.toContain("Still feeding?");
  await press("Resume");
  expect(texts()).not.toContain("Still feeding?");
  await press("Undo Feed resumed");
  expect(target("Resume")).toBeDefined();
  await press("Done");
  expect(b.records[0].data).toMatchObject({ side: "right", state: "finished", duration_minutes: 3, end_at: new Date().toISOString() });
  await press("Undo Breastfeeding · Right side · 3 min");
  expect(target("Resume")).toBeDefined();
  const running = runningFeed(b.records, child.id)!;
  await act(async () => renderer!.update(<CareGlance child={child} rows={b.records} now={new Date()} running={running} />));
  expect(texts()).toContain("Feed paused");
  expect(plain(target("Feed paused")?.props.accessibilityLabel)).toContain("3 min active");
});

it("makes other save controls visibly unavailable while a feed ends, then enables them", async () => {
  const b = setup();
  await mount();
  await press("Sleep");
  await press("Start");
  await press("Breastfeed");
  await press("Left");
  vi.setSystemTime(start.getTime() + 60_000);
  let release!: (on: boolean) => void;
  scope.readerAnswer = new Promise(resolve => { release = resolve; });
  await act(async () => { target("Done")!.props.onPress(); });
  expect(target("End")?.props.disabled).toBe(true);
  await press("Diaper");
  expect(target("Pee")?.props.accessibilityState.disabled).toBe(true);
  await act(async () => { vi.advanceTimersByTime(6000); release(false); });
  await refresh();
  expect(target("End")?.props.disabled).toBe(false);
  expect(target("Pee")?.props.disabled).toBe(false);
  await press("End");
  expect(pendingRecords(b.state).find(row => row.kind === "sleep")?.data.end_at).toBeDefined();
  expect(feedActions()).toHaveLength(1);
});

it("releases the pending button on a failed Stop and lets the parent retry", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Left");
  vi.setSystemTime(start.getTime() + 60_000);
  b.queue.mockRejectedValueOnce(Error("Could not save"));
  await press("Done");
  expect(scope.toast).toHaveBeenCalled();
  expect(feedActions()).toHaveLength(0);
  expect(target("Done")?.props.accessibilityState.disabled).toBe(false);
  await press("Done");
  expect(feedActions()).toHaveLength(1);
});

it("shows a pending sleep end before the device answers", async () => {
  setup();
  await mount();
  await press("Sleep");
  await press("Start");
  await press("Sleeping");
  let release!: (on: boolean) => void;
  scope.readerAnswer = new Promise(resolve => { release = resolve; });
  await act(async () => { target("End")!.props.onPress(); });
  expect(target("Ending…")?.props.accessibilityState).toMatchObject({ busy: true, disabled: true });
  await act(async () => release(false));
  await refresh();
  expect(target("Ending…")).toBeUndefined();
  expect(pendingRecords(scope.account.state)[0].data.end_at).toBeDefined();
});

it("switches and finishes through durable actions behind the record: both sides, a duration only once finished", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Left");
  const id = saves()[0].record.id;
  expect(saves()[0].record.data.duration_minutes).toBeUndefined();
  vi.setSystemTime(start.getTime() + 5 * 60_000);
  await press("Switch to Right");
  expect(feedActions().map((m) => m.action.action)).toEqual(["switch"]);
  expect(feedActions()[0]).toMatchObject({ record_id: id, action: { side: "right", at: new Date(start.getTime() + 5 * 60_000).toISOString() } });
  expect(texts().some((t) => t.startsWith("Feeding · Left 05:00"))).toBe(true);
  vi.setSystemTime(start.getTime() + 8 * 60_000);
  await press("Done");
  expect(pendingRecords(b.state)).toHaveLength(1);
  expect(pendingRecords(b.state)[0]).toMatchObject({ occurred_at: start.toISOString(), data: { state: "finished", side: "both", duration_minutes: 8 } });
  expect(target("Done")).toBeUndefined();
  expect(saves()).toHaveLength(1);
});

it("undoes each step: start removes the record, switch and done are taken back before they leave the phone", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Left");
  await press("Undo Left");
  expect(pendingRecords(b.state)).toEqual([]);
  b.state = { ...b.state, outbox: [] };

  await refresh();
  await press("Breastfeed");
  await press("Left");
  vi.setSystemTime(start.getTime() + 60_000);
  await press("Switch to Right");
  await press("Undo Switched to Right");
  expect(feedActions()).toEqual([]);
  expect(pendingRecords(b.state)[0].data.side).toBe("left");
  vi.setSystemTime(start.getTime() + 3 * 60_000);
  await press("Done");
  expect(pendingRecords(b.state)[0].data.state).toBe("finished");
  const undo = targets().find((n) => n.props.accessibilityLabel?.startsWith("Undo Breastfeeding"));
  await act(async () => { await undo!.props.onPress(); });
  await refresh();
  expect(feedActions()).toEqual([]);
  expect(pendingRecords(b.state)[0].data.state).toBe("running");
  expect(pendingRecords(b.state)[0].data.duration_minutes).toBeUndefined();
  expect(target("Done")).toBeDefined();
});

it("says so when a finished feed has already reached the server, and switches back when a switch has", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Left");
  vi.setSystemTime(start.getTime() + 60_000);
  await press("Switch to Right");
  b.state = { ...b.state, outbox: b.state.outbox.filter((m) => m.type !== "feed_action"),
    records: [{ ...pendingRecords(b.state)[0], data: { method: "breast", side: "both", state: "running", actions: [
      ...saves()[0].record.data.actions!, { id: "sent", action: "switch", at: new Date().toISOString(), side: "right" }] } }] };
  await press("Undo Switched to Right");
  expect(feedActions()).toEqual([expect.objectContaining({ action: expect.objectContaining({ action: "switch", side: "left" }) })]);
  await refresh();
  vi.setSystemTime(start.getTime() + 2 * 60_000);
  await refresh();
  await press("Done");
  b.state = { ...b.state, outbox: [] };
  const undo = targets().find((n) => n.props.accessibilityLabel?.startsWith("Undo Breastfeeding"));
  await act(async () => { await undo!.props.onPress(); });
  expect(scope.toast).toHaveBeenCalledWith("This feed is already finished. You can change it in Tracker.");
});

it("keeps two taps in one frame from saving twice", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  const left = target("Left")!;
  await act(async () => { void left.props.onPress(); void left.props.onPress(); });
  expect(saves()).toHaveLength(1);
});

it("keeps a forgotten feed visible and asks before saving its end", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Left");
  expect(runningFeed(pendingRecords(b.state), "baby", new Date(start.getTime() + runningLimit - 1))).toBeDefined();
  expect(runningFeed(pendingRecords(b.state), "baby", new Date(start.getTime() + runningLimit))).toBeDefined();
  vi.setSystemTime(start.getTime() + runningLimit);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  await refresh();
  expect(target("Done")).toBeUndefined();
  expect(renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === "It ended at…")).toHaveLength(1);
  expect(pendingRecords(b.state)[0].data.duration_minutes).toBeUndefined();
  const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
  await act(async () => button("It ended at…").props.onPress());
  expect(b.state.outbox.filter((m) => m.type === "feed_action")).toHaveLength(0);
  const picker = renderer!.root.findAll((node) => String(node.type) === "DateField")[0];
  expect(picker.props.value).toBe(new Date(start.getTime() + 20 * 60_000).toISOString());
  await act(async () => button("Save end time").props.onPress());
  expect(b.state.outbox.filter((m) => m.type === "feed_action")).toMatchObject([
    { action: { action: "finish", at: new Date(start.getTime() + 20 * 60_000).toISOString() } },
  ]);
});

it("past the hour asks whether the feed ended, offers ending it now with its length, and shows what a chosen time makes", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Left");
  vi.setSystemTime(start.getTime() + 3 * 60 * 60_000);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  await refresh();
  expect(texts()).toContain("Still feeding?");
  // No ticking clock hours on: a start time, and how long it has run.
  expect(texts().some((t) => /^Left · started /.test(t))).toBe(true);
  expect(texts().some((t) => t.startsWith("Running 3 h"))).toBe(true);
  // Nobody touched it for hours, so "It ended at…" leads and the one tap doesn't.
  const now = target("Done — ended now")!, button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
  expect(plain(now.props.accessibilityLabel)).toBe("Done — ended now, 3 h feed");
  expect(button("It ended at…").props.secondary).toBe(false);
  await act(async () => button("It ended at…").props.onPress());
  const copy = () => renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => plain([n.props.children].flat().join("")));
  expect(copy()).toContain("Feed length: 20 min");
  await act(async () => renderer!.root.findAll((node) => String(node.type) === "DateField")[0].props.onChange(new Date(start.getTime() + 45 * 60_000).toISOString()));
  expect(copy()).toContain("Feed length: 45 min");
  await act(async () => button("Still feeding / Cancel").props.onPress());
  await press("Done — ended now");
  expect(feedActions()).toMatchObject([{ action: { action: "finish", at: new Date(Date.now()).toISOString() } }]);
  expect(b.state.outbox.filter((m) => m.type === "feed_action")).toHaveLength(1);
});

it("suggests now when a side was tapped in the last 15 minutes, and makes the one-tap end the main one", async () => {
  setup();
  await mount();
  await press("Breastfeed");
  await press("Left");
  vi.setSystemTime(start.getTime() + 55 * 60_000);
  await press("Switch to Right");
  vi.setSystemTime(start.getTime() + 65 * 60_000);
  await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
  await refresh();
  const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
  expect(button("It ended at…").props.secondary).toBe(true);
  await act(async () => button("It ended at…").props.onPress());
  expect(renderer!.root.findAll((node) => String(node.type) === "DateField")[0].props.value).toBe(new Date(Date.now()).toISOString());
});

it("shows a feed the other phone started, and finishes it from here", async () => {
  const b = setup(), startedElsewhere = { ...breast("elsewhere", "right", start.toISOString()),
    data: { method: "breast", side: "right", state: "running", actions: [{ id: "a1", action: "start", at: start.toISOString(), side: "right" }] } } as BabyRecord;
  b.state = { ...b.state, records: [startedElsewhere] };
  await mount();
  expect(texts().some((t) => t.startsWith("Right · 00:00"))).toBe(true);
  vi.setSystemTime(start.getTime() + 4 * 60_000);
  await press("Done");
  expect(feedActions()[0]).toMatchObject({ record_id: "elsewhere", action: { action: "finish" } });
  expect(pendingRecords(b.state)[0].data).toMatchObject({ state: "finished", duration_minutes: 4 });
});

it("moves a running feed's start with the time chip, and the clock follows", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Left");
  const chip = targets().find((n) => n.props.accessibilityLabel?.startsWith("Change time,"))!;
  await act(async () => chip.props.onPress());
  await refresh();
  await press("5 min ago");
  const moved = new Date(start.getTime() - 5 * 60_000).toISOString();
  expect(pendingRecords(b.state)[0]).toMatchObject({ occurred_at: moved, data: { actions: [{ action: "start", at: moved }] } });
  expect(texts().some((t) => t.startsWith("Left · 05:00"))).toBe(true);
});

it("leaves an older timer to finish on its own card first", async () => {
  const b = setup();
  b.state = { ...b.state, feedTimer: { child_id: "baby", generation: 2, started_at: start.toISOString(), segments: [{ side: "left", started_at: start.toISOString() }] } };
  await act(async () => { renderer = create(<QuickLog child={child} rows={[]} now={new Date()} />); });
  expect(target("Done")).toBeUndefined();
  await press("Feeding");
  expect(target("Left")).toBeUndefined();
  expect(scope.toast).toHaveBeenCalledWith(expect.stringContaining("timer is running"));
});

it("gives every night target at least 56pt; only the optional time chip is smaller, at 44pt", async () => {
  setup();
  await mount();
  const check = () => {
    for (const node of targets().filter((n) => n.props.accessibilityLabel !== undefined)) {
      const label: string = node.props.accessibilityLabel;
      expect(node.props.style.minHeight, label).toBeGreaterThanOrEqual(label.startsWith("Change time") ? 44 : quickTarget);
    }
  };
  for (const tile of ["Breastfeed", "Bottle", "Diaper", "Sleep"]) { await press(tile); check(); }
  await press("Breastfeed");
  await press("Left");
  check();
});

it("clears what saved on its own, and Undo goes with it", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Both");
  expect(target("Undo Both sides")).toBeDefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(7999); });
  expect(target("Undo Both sides")).toBeDefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(target("Undo Both sides")).toBeUndefined();
  expect(pendingRecords(b.state)).toHaveLength(1);
});

it("keeps the saved row's place when the tiles sit right under it, and lets it go in the dock, where they don't move", async () => {
  vi.useFakeTimers();
  const rowCount = () => renderer!.root.findAll((n) => String(n.type) === "AnimatedView").length;
  setup();
  scope.fontScale = 1.5;
  await mount();
  await press("Diaper");
  await press("Pee");
  await act(async () => { await vi.advanceTimersByTimeAsync(9100); });
  expect(rowCount()).toBe(1);
  expect(renderer!.root.findAll((n) => String(n.type) === "AnimatedView")[0].props.pointerEvents).toBe("none");
  await act(async () => renderer!.unmount());
  setup();
  scope.fontScale = 1;
  scope.thumbReach = true;
  await mount();
  await press("Diaper");
  await press("Pee");
  await act(async () => { await vi.advanceTimersByTimeAsync(9100); });
  expect(rowCount()).toBe(0);
  vi.useRealTimers();
});

it("keeps a saved row up long enough to reach Undo with VoiceOver, and says what saved", async () => {
  const { AccessibilityInfo } = await import("react-native");
  vi.spyOn(AccessibilityInfo, "isScreenReaderEnabled").mockResolvedValue(true);
  setup();
  await mount();
  await press("Breastfeed");
  await press("Both");
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(target("Undo Both sides")).toBeDefined();
  expect(scope.announced).toEqual(["Both sides saved. Undo available."]);
});

it("shows last fed and next side on opening, with no tap, for eyes and VoiceOver", async () => {
  setup();
  await act(async () => { renderer = create(<CareGlance child={child} rows={[breast("last", "left")]} now={new Date()} />); });
  expect(texts()).toEqual(expect.arrayContaining(["Last fed", "Next side", "Right"]));
  const hero = targets()[0];
  expect(plain(hero.props.accessibilityLabel)).toContain("Last fed 2 h ago.");
  expect(hero.props.accessibilityLabel).toContain("Next side right.");
});
it.each([1, 1.4, 2, 3.1])("keeps the side last fed on in the same place after a bottle, as a fact and not a next side, at the same height at text size %s (UI-07)", async (fontScale) => {
  setup();
  scope.fontScale = fontScale;
  const nursed = breast("last", "left"), topUp = bottle("top-up", { amount: 2, unit: "oz" }, "2026-11-04T16:00:00.000Z");
  // The last thing under the side: the two letters, or how long ago.
  const under = () => (renderer!.root.findAll((n) => String(n.type) === "View" && n.props.style?.borderLeftWidth !== undefined && n.props.style?.opacity === 1)[0].children.at(-1) as ReactTestInstance);
  await act(async () => { renderer = create(<CareGlance child={child} rows={[nursed]} now={new Date()} />); });
  const before = (under().children[0] as ReactTestInstance).props.style.height;
  await act(async () => renderer!.update(<CareGlance child={child} rows={[topUp, nursed]} now={new Date()} />));
  expect(texts()).toEqual(expect.arrayContaining(["Last side", "Left"]));
  expect(texts()).not.toContain("Next side");
  expect(under().props.style.height).toBe(before);
  expect(before).toBe(fontScale === 1 ? 24 : fontScale === 1.4 ? 27 : 31);
  expect(plain(targets()[0].props.accessibilityLabel)).toContain("Last side left, 2 h ago.");
  // Nursing switched off: no side at all.
  await act(async () => renderer!.update(<CareGlance child={child} rows={[topUp, nursed]} now={new Date()} sides={false} />));
  expect(texts()).not.toContain("Last side");
  scope.fontScale = 1;
});
it("keeps Last fed in view beside Next side: the next side's column takes at most half the row", async () => {
  setup();
  await act(async () => { renderer = create(<CareGlance child={child} rows={[breast("last", "left")]} now={new Date()} />); });
  const column = renderer!.root.findAll((n) => String(n.type) === "View" && n.props.style?.borderLeftWidth === 1)[0];
  expect(column.props.style).toMatchObject({ flexShrink: 1, maxWidth: "50%" });
});
it("lower-cases yesterday mid-sentence on an overdue feed", async () => {
  setup();
  await mount();
  await press("Breastfeed");
  await press("Left");
  vi.setSystemTime(start.getTime() + 24 * 60 * 60_000);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  await refresh();
  expect(texts().some((t) => /^Left · started yesterday /.test(t))).toBe(true);
});
it("shows the running side on the hero while feeding, and the next side comes back, without moving the page, once nothing is running", async () => {
  const b = setup();
  await mount();
  await press("Breastfeed");
  await press("Left");
  const running = runningFeed(pendingRecords(b.state), "baby", new Date())!;
  await act(async () => renderer!.update(<CareGlance child={child} rows={pendingRecords(b.state)} now={new Date()} running={running} />));
  expect(texts()).toEqual(expect.arrayContaining(["Feeding now", "Left"]));
  // The top of the card is as tall as the side to suggest either way, and the words about the feed are one line under it,
  // as wide with a side as without, so starting or ending a feed never changes the card's height (UI-07).
  const column = () => renderer!.root.findAll((n) => String(n.type) === "View" && n.props.style?.borderLeftWidth === 1)[0],
    top = () => renderer!.root.findAll((n) => String(n.type) === "View" && n.props.style?.minHeight === 19 + 46 + 24 + 4)[0],
    words = () => renderer!.root.findAll((n) => String(n.type) === "Copy" && n.props.fit === true && !top().findAll((inside) => inside === n).length);
  expect(column()).toBeUndefined();
  expect(top()).toBeDefined();
  expect(words()).toHaveLength(1);
  expect(renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).toContain("Last record only. Follow your care team’s feeding plan.");
  await act(async () => renderer!.update(<CareGlance child={child} rows={pendingRecords(b.state)} now={new Date()} />));
  expect(texts()).toEqual(expect.arrayContaining(["Next side", "Right"]));
  expect(column()).toBeDefined();
  expect(top().findAll((n) => n === column())).toHaveLength(1);
  expect(words()).toHaveLength(1);
  expect(renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).toContain("Last record only. Follow your care team’s feeding plan.");
});
it("opens the breastfeed the card names when a newer bottle top-up came after it", async () => {
  setup();
  vi.mocked(router.push).mockClear();
  const began = new Date(start.getTime() - 3 * 60 * 60_000).toISOString(), bottleAt = new Date(start.getTime() - 60 * 60_000).toISOString(),
    nursing = { ...breast("nursing", "left", began), data: { method: "breast", side: "left", state: "running", actions: [{ id: "nursing-start", action: "start", at: began, side: "left" }] } } as BabyRecord,
    bottle = { ...breast("bottle", "left", bottleAt), data: { method: "bottle", amount: 4, unit: "oz" } } as BabyRecord,
    rows = [nursing, bottle], running = runningFeed(rows, "baby", new Date())!;
  expect(running.record.id).toBe("nursing");
  await act(async () => { renderer = create(<CareGlance child={child} rows={rows} now={new Date()} running={running} />); });
  expect(texts()).toContain("Still feeding?");
  await act(async () => targets()[0].props.onPress());
  expect(router.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "nursing" } });
});
it("resets the end-time editor when the selected baby changes to another with an overdue feed", async () => {
  const b = setup(), sister = { id: "sister", name: "Ivy", revision: 1, birth_date: "2026-11-01" };
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [child, sister] } };
  const began = new Date(start.getTime() - 3 * 60 * 60_000).toISOString(),
    overdue = (id: string, childId: string) => ({ ...breast(id, "left", began), child_id: childId, data: { method: "breast", side: "left", state: "running", actions: [{ id: `${id}-start`, action: "start", at: began, side: "left" }] } }) as BabyRecord,
    rows = [overdue("mia-feed", "baby"), overdue("ivy-feed", "sister")],
    show = (who: typeof child) => <QuickLog child={who} rows={rows} now={new Date()} />,
    button = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === title)[0];
  await act(async () => { renderer = create(show(child)); });
  await act(async () => button("It ended at…").props.onPress());
  expect(renderer!.root.findAll((n) => String(n.type) === "DateField")).toHaveLength(1);
  await act(async () => renderer!.update(show(sister)));
  expect(renderer!.root.findAll((n) => String(n.type) === "DateField")).toHaveLength(0);
  expect(button("It ended at…")).toBeDefined();
  expect(button("Save end time")).toBeUndefined();
});
it("says Just now rather than 0m ago", async () => {
  setup();
  await act(async () => { renderer = create(<CareGlance child={child} rows={[breast("now", "left", start.toISOString())]} now={new Date()} />); });
  expect(texts()).toContain("Just now");
  expect(texts().join(" ")).not.toContain("0m");
});
it("has no next side to show before the first feed, and says so plainly", async () => {
  setup();
  await act(async () => { renderer = create(<CareGlance child={child} rows={[breast("last", "left")]} now={new Date()} sides={false} />); });
  expect(texts().join(" ")).not.toContain("Next side");
  act(() => renderer!.unmount());
  await act(async () => { renderer = create(<CareGlance child={child} rows={[]} now={new Date()} />); });
  expect(texts().join(" ")).not.toContain("Next side");
});

const bottle = (id: string, data: Partial<BabyRecord["data"]>, at = "2026-11-04T15:00:00.000Z") => ({ id, kind: "feeding", title: "Feeding", body: "", child_id: "baby",
  occurred_at: at, data: { method: "bottle", ...data }, revision: 1, created_at: at, updated_at: at }) as BabyRecord;

const bottleField = () => renderer!.root.findAll((n) => String(n.type) === "TextInput" && /^Amount in /.test(n.props.accessibilityLabel))[0];
const typeBottle = (value: string) => act(async () => bottleField().props.onChangeText(value));

it("steps through the midpoint between 10 and 20 mL and queues that exact amount", async () => {
  const rows = [bottle("last", { amount: 10, unit: "ml" })];
  setup();
  await mount(rows);
  await press("Bottle", rows);
  await press("More", rows);
  expect(bottleField().props.value).toBe("15");
  await press("Save formula", rows);
  expect(lastSave().data).toEqual({ method: "bottle", amount: 15, unit: "ml", contents: "formula" });
  expect(target("Undo Formula, 15 mL")).toBeDefined();
});

it("keeps an exact typed bottle across unit changes and the next bottle", async () => {
  setup();
  await mount();
  await press("Bottle");
  await press("Milliliters");
  await typeBottle("17");
  await press("Ounces");
  await press("Milliliters");
  expect(bottleField().props.value).toBe("17");
  await press("Save breast milk");
  expect(lastSave().data).toEqual({ method: "bottle", amount: 17, unit: "ml", contents: "breast_milk" });
  const rows = [bottle("saved", lastSave().data)];
  await refresh(rows);
  await press("Bottle", rows);
  expect(bottleField().props.value).toBe("17");
  await press("More", rows);
  expect(bottleField().props.value).toBe("22");
});

it("blocks an invalid bottle for either milk and lets her correct it", async () => {
  setup();
  await mount();
  await press("Bottle");
  for (const value of ["", "0", "-2", "1..5", "1e2", "10001"]) {
    await typeBottle(value);
    expect(target("Save formula")!.props.disabled).toBe(true);
    expect(target("Save breast milk")!.props.disabled).toBe(true);
    expect(saves()).toHaveLength(0);
  }
  await typeBottle("");
  await press("Milliliters");
  expect(target("Save formula")!.props.disabled).toBe(true);
  await press("Ounces");
  await typeBottle("1.25");
  expect(target("Save formula")!.props.disabled).toBe(false);
  await press("Save formula");
  expect(lastSave().data.amount).toBe(1.25);
});

it("starts a bottle from the last one and saves when a milk is chosen", async () => {
  const rows = [bottle("last", { amount: 2.5, unit: "oz", contents: "formula" })];
  setup();
  await mount(rows);
  await press("Bottle", rows);
  expect(bottleField().props.value).toBe("2.5");
  expect(texts()).toContain("Same as last time");
  await press("Save formula", rows);
  expect(lastSave().data).toEqual({ method: "bottle", amount: 2.5, unit: "oz", contents: "formula" });
  expect(lastSave().occurred_at).toBe(start.toISOString());
  expect(target("Undo Formula, 2.5 oz")).toBeDefined();
  // The amount never splits from its unit when the words wrap beside the time and Undo.
  expect(renderer!.root.findAll((n) => String(n.type) === "Text" && n.props.children === "Formula\u00a0· 2.5\u00a0oz")).toHaveLength(1);
});

it("defaults to ounces, steps the amount, and keeps the last unit used", async () => {
  setup();
  await mount();
  await press("Bottle");
  expect(bottleField().props.value).toBe("3");
  await press("More");
  expect(bottleField().props.value).toBe("3.5");
  await press("Less"); await press("Less");
  expect(bottleField().props.value).toBe("2.5");
  await press("Milliliters");
  expect(bottleField().props.value).toBe("75");
  await press("Save breast milk");
  expect(lastSave().data).toMatchObject({ amount: 75, unit: "ml", contents: "breast_milk" });
  const rows = [bottle("ml", { amount: 75, unit: "ml" })];
  await act(async () => renderer!.update(view(rows)));
  await press("Bottle", rows);
  expect(bottleField().props.value).toBe("75");
  expect(target("Milliliters")!.props.accessibilityState.selected).toBe(true);
});

it("saves a diaper on one choice in stored words, with no sheet and no Save", async () => {
  setup();
  await mount();
  await press("Diaper");
  for (const label of ["Pee", "Poo", "Both", "Dry"]) expect(target(label), label).toBeDefined();
  await press("Pee");
  expect(lastSave()).toMatchObject({ kind: "diaper", data: { type: "wet" } });
  expect(target("Black")).toBeUndefined();
  expect(target("Runny")).toBeUndefined();
  // Nothing to fill in: the note waits behind Add details.
  const boxes = () => renderer!.root.findAll((n) => String(n.type) === "TextInput");
  expect(boxes()).toHaveLength(0);
  await openDetails();
  expect(boxes()).toHaveLength(1);
});

it.each([["Poo", "dirty", "Poo"], ["Both", "both", "Pee and poo"]])("offers colour after %s, one tap per change, with Undo intact", async (label, type, saved) => {
  const b = setup();
  await mount();
  await press("Diaper");
  await press(label);
  expect(lastSave().data).toEqual({ type });
  for (const colour of ["Black", "Green", "Yellow", "Brown", "Other"]) expect(target(colour), colour).toBeDefined();
  await press("Green");
  expect(pendingRecords(b.state)[0].data).toEqual({ type, color: "green" });
  expect(target("Green")!.props.accessibilityState).toEqual({ selected: true });
  // A second tap clears it with an explicit null: the API keeps a field a PATCH leaves out.
  await press("Green");
  expect(pendingRecords(b.state)[0].data).toEqual({ type, color: null });
  await press(`Undo ${saved}`);
  expect(pendingRecords(b.state)).toEqual([]);
});

it("offers the colours first, and the rest in Add details' place, moving nothing above it", async () => {
  setup();
  await mount();
  await press("Diaper");
  await press("Poo");
  const more = () => targets().find((n) => String(n.props.accessibilityLabel).startsWith("Add details"))!;
  expect(more().props.accessibilityLabel).toBe("Add details: texture, a note, a photo");
  expect([target("Runny"), target("Add photo")]).toEqual([undefined, undefined]);
  // The last colour is right above it, and stays where it is.
  await expectNothingAboveMoves(renderer!, () => target("Other"), openDetails);
  expect(more()).toBeUndefined();
  expect(target("Runny")).toBeDefined();
  expect(target("Add photo")).toBeDefined();
});

it("in the dock, which grows upward, opens the rest over the colours, and the button under her thumb stays and closes it", async () => {
  const b = setup();
  scope.thumbReach = true;
  await mount();
  await press("Diaper");
  await press("Poo");
  const order = () => targets().map((n) => String(n.props.accessibilityLabel)).filter((label) => /^(Runny|Add photo|Yellow|White|Add details|Hide details|Breastfeed)/.test(label)).map((label) => label.split(":")[0]);
  expect(order()).toEqual(["Yellow", "White", "Add details", "Breastfeed"]);
  await openDetails();
  expect(order()).toEqual(["Runny", "Add photo", "Yellow", "White", "Hide details", "Breastfeed"]);
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "TextInput")[0].props.onFocus());
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "TextInput")[0].props.onChangeText("Seedy"));
  await press("Hide details");
  expect(order()).toEqual(["Yellow", "White", "Add details", "Breastfeed"]);
  // Nothing she wrote goes with it.
  expect(pendingRecords(b.state)[0].body).toBe("Seedy");
  scope.thumbReach = false;
});

it("opens the note for Other, which asks what colour it was", async () => {
  setup();
  await mount();
  await press("Diaper");
  await press("Poo");
  await press("Other");
  expect(renderer!.root.findAll((n) => String(n.type) === "TextInput").map((n) => n.props.placeholder)).toEqual(["What color? (optional)"]);
});

it("gives the colours two columns at the largest text, so no name breaks inside a word", async () => {
  setup();
  scope.fontScale = 3.1;
  await mount();
  await press("Diaper");
  await press("Poo");
  expect(target("White")!.props.style.flexBasis).toBe("45%");
  scope.fontScale = 1;
});

it("says black poo's line once the baby is past the first days, and nothing before", async () => {
  // It's November 5 in Guam: 4 days old, then 5.
  const said = () => renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children), b = setup();
  await mount();
  await press("Diaper");
  await press("Poo");
  await press("Black");
  expect(said()).not.toContain(stoolLines.black);
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ ...child, birth_date: "2026-10-31" }] } };
  await refresh();
  expect(said()).toContain(stoolLines.black);
});

it("says what just saved in a sentence", () => {
  expect(["Poo", "Formula, 3 oz", "Slept 1 h 20 min", "Sleep started"].map((label) => savedWords({ label }))).toEqual(["Poo saved.", "Formula, 3 oz saved.", "Slept 1 h 20 min.", "Sleep started."]);
  expect(savedWords({ label: "Left", recordId: "f" }, "f")).toBe("Feed started, left side.");
  expect(savedWords({ label: "Left", recordId: "f" })).toBe("Left saved.");
  // Several babies: whose it is goes last.
  expect(savedWords({ label: "Left, for Juniper", recordId: "f" }, "f")).toBe("Feed started, left side, for Juniper.");
  expect(["Poo, for Juniper", "2 sleeps ended, for Juniper", "Formula, 3 oz, for Juniper"].map((label) => savedWords({ label }))).toEqual(["Poo saved, for Juniper.", "2 sleeps ended, for Juniper.", "Formula, 3 oz saved, for Juniper."]);
});

it.each([["White", false], ["Red", false], ["White", true]] as const)("names %s and says its line as soon as it's saved, and takes it away when the colour is corrected (docked: %s)", async (colour, docked) => {
  const line = stoolLines[colour === "White" ? "white" : "red"];
  setup();
  scope.thumbReach = docked;
  const said = () => renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children);
  await mount();
  await press("Diaper");
  await press("Poo");
  expect(said()).not.toContain(line);
  await press(colour);
  expect(said().filter((words) => words === line)).toHaveLength(1);
  // Always on the far side of what she's tapping: under the picker inline, and over it in the dock, which grows upward.
  const order = () => renderer!.root.findAll((n) => (String(n.type) === "Copy" && n.props.children === line) || (String(n.type) === "View" && n.props.accessibilityLabel === "Color")).map((n) => String(n.type));
  expect(order()).toEqual(docked ? ["Copy", "View"] : ["View", "Copy"]);
  await press("Yellow");
  expect(said()).not.toContain(line);
});

it.each([[640, 0, true], [300, 0, false], [300, 220, true]])("says a warning over the page too when it comes up under its edge or the bar over it (at %s, bar %s: %s)", async (y, bar, over) => {
  setup();
  const owner = {};
  reportDockedFooter(owner, bar);
  await act(async () => { renderer = create(view([]), { createNodeMock: (one) => one.type === "View" ? { measureInWindow: (tell: (...at: number[]) => void) => tell(0, y, 300, 220) } : null }); });
  await press("Diaper");
  await press("Poo");
  scope.toast.mockClear();
  await press("White");
  expect(scope.toast.mock.calls).toEqual(over ? [[stoolLines.white]] : []);
  reportDockedFooter(owner, 0);
});

it("keeps the follow-up open while saving texture and a separate Other note", async () => {
  const b = setup();
  await mount();
  await press("Diaper");
  await press("Both");
  await openDetails();
  const groups = () => renderer!.root.findAll((n) => String(n.type) === "View" && ["Color", "Texture"].includes(n.props.accessibilityLabel));
  expect(groups().map((n) => n.props.accessibilityLabel)).toEqual(["Color", "Texture"]);
  const texture = () => groups()[1];
  expect(texture().findAll((n) => String(n.type) === "Pressable").map((n) => n.props.accessibilityLabel))
    .toEqual(["Runny", "Seedy", "Soft", "Formed", "Hard", "Sticky", "Other"]);

  await press("Yellow");
  await press("Seedy");
  expect(lastSave().data).toEqual({ type: "both", color: "yellow", texture: "seedy" });

  const other = texture().findAll((n) => String(n.type) === "Pressable").find((n) => n.props.accessibilityLabel === "Other");
  await act(async () => other!.props.onPress());
  await refresh();
  const note = () => renderer!.root.findAll((n) => String(n.type) === "TextInput" && n.props.accessibilityLabel === "Texture note")[0];
  expect(note().props.maxLength).toBe(40);
  await act(async () => { note().props.onFocus(); note().props.onChangeText("  stringy  "); });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(note().props.value).toBe("  stringy  ");
  await act(async () => note().props.onBlur());
  await refresh();
  expect(lastSave().body).toBe("");
  expect(lastSave().data).toEqual({ type: "both", color: "yellow", texture: "other", texture_note: "stringy" });

  await press("Sticky");
  expect(note()).toBeUndefined();
  expect(lastSave().data).toEqual({ type: "both", color: "yellow", texture: "sticky" });
  await press("Sticky");
  expect(lastSave().data).toEqual({ type: "both", color: "yellow", texture: null });
  await press("Undo Pee and poo");
  expect(pendingRecords(b.state)).toEqual([]);
});

it("stores no colour for Other: she says what it was in the note", async () => {
  const b = setup();
  await mount();
  await press("Diaper");
  await press("Poo");
  await press("Black");
  await press("Other");
  expect(pendingRecords(b.state)[0].data.color).toBeNull();
  expect(renderer!.root.findAll((n) => String(n.type) === "TextInput")[0].props.placeholder).toBe("What color? (optional)");
});

it("saves a note on leaving the field, as its own change, and holds the row while she writes", async () => {
  const b = setup();
  await mount();
  await press("Diaper");
  await press("Poo");
  await openDetails();
  const input = () => renderer!.root.findAll((n) => String(n.type) === "TextInput")[0];
  await act(async () => input().props.onFocus());
  await act(async () => input().props.onChangeText("  First black one  "));
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(target("Undo Poo")).toBeDefined();
  await act(async () => input().props.onBlur());
  expect(pendingRecords(b.state)[0].body).toBe("First black one");
  await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
  expect(target("Undo Poo")).toBeUndefined();
  expect(pendingRecords(b.state)[0].body).toBe("First black one");
});

it("keeps Formula and the colour chips she picked, with Other storing no colour", async () => {
  setup();
  await mount();
  await press("Diaper");
  await press("Poo");
  expect(["Black", "Green", "Yellow", "Brown", "Red", "White", "Other"].every((label) => target(label))).toBe(true);
  await press("Red");
  expect(lastSave().data.color).toBe("red");
  await press("Other");
  expect(lastSave().data.color).toBeNull();
  await press("Bottle");
  await press("Save formula");
  expect(lastSave().data).toEqual({ method: "bottle", amount: 3, unit: "oz", contents: "formula" });
});

it("closes an open panel when she changes baby, so a tap can't land on the other one", async () => {
  setup();
  await mount();
  await press("Diaper");
  expect(target("Pee")).toBeDefined();
  await act(async () => renderer!.update(<QuickLog child={{ ...child, id: "other", name: "Noa" }} rows={[]} now={new Date()} />));
  expect(target("Pee")).toBeUndefined();
  expect(target("Diaper")).toBeDefined();
});

it("starts and ends sleep from one panel, and undoes the end", async () => {
  const b = setup();
  await mount();
  await press("Sleep");
  await press("Start");
  expect(lastSave()).toMatchObject({ kind: "sleep", data: {}, occurred_at: start.toISOString() });
  vi.setSystemTime(start.getTime() + 90 * 60_000);
  await refresh();
  expect(target("Sleeping")).toBeDefined();
  await press("Sleeping");
  await press("End");
  expect(pendingRecords(b.state)[0].data.end_at).toBe(new Date(start.getTime() + 90 * 60_000).toISOString());
  await press("Undo Slept 1 h 30 min");
  expect(pendingRecords(b.state)[0].data.end_at).toBeUndefined();
});

it("two phones' sleeps: says both are running, ends both at the chosen time in one tap, and Undo restores both", async () => {
  const b = setup();
  const sleep = (id: string, at: string) => ({ id, kind: "sleep", title: "Sleep", body: "", child_id: "baby", occurred_at: at, data: {}, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
  const rows = [sleep("a", "2026-11-04T16:30:00.000Z"), sleep("b", "2026-11-04T15:00:00.000Z")];
  b.state = { ...b.state, records: rows };
  await mount();
  await press("Sleeping");
  expect(target("Start")).toBeUndefined();
  expect(texts().join(" ")).toContain("2 sleeps running");
  await press("End both");
  const ended = pendingRecords(b.state).filter((row) => row.kind === "sleep");
  expect(ended.map((row) => row.data.end_at)).toEqual([start.toISOString(), start.toISOString()]);
  await press("Undo 2 sleeps ended");
  expect(pendingRecords(b.state).filter((row) => row.kind === "sleep" && !row.data.end_at)).toHaveLength(2);
});
it("ends a sleep at its own start if the chosen time is earlier, not before it began", async () => {
  const b = setup();
  const late = { id: "late", kind: "sleep", title: "Sleep", body: "", child_id: "baby", occurred_at: start.toISOString(), data: {}, revision: 1, created_at: start.toISOString(), updated_at: start.toISOString() } as BabyRecord,
    early = { ...late, id: "early", occurred_at: "2026-11-04T15:00:00.000Z" };
  vi.setSystemTime(start.getTime() - 60_000);
  b.state = { ...b.state, records: [late, early] };
  await mount();
  await press("Sleeping");
  await press("End both");
  const end = (id: string) => pendingRecords(b.state).find((row) => row.id === id)!.data.end_at;
  expect(end("late")).toBe(start.toISOString());
  expect(end("early")).toBe(new Date(start.getTime() - 60_000).toISOString());
});
it("still starts offline with no sleep open, whatever the other phone may have", async () => {
  setup();
  await mount();
  await press("Sleep");
  expect(target("Start")).toBeDefined();
  await press("Start");
  expect(lastSave()).toMatchObject({ kind: "sleep", data: {} });
});
it("a save finishing late leaves a panel she's since opened alone, and still shows it saved", async () => {
  const b = setup(); let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  b.queue = vi.fn(async (m: Mutation) => { await wait; b.state = { ...b.state, outbox: [...b.state.outbox, m] }; });
  await mount();
  await press("Diaper");
  await act(async () => { target("Pee")!.props.onPress(); await Promise.resolve(); });
  await press("Bottle");
  expect(target("Save formula")).toBeDefined();
  await act(async () => { release(); await wait; });
  await refresh();
  expect(target("Save formula")).toBeDefined();
  expect(target("Undo Pee")).toBeDefined();
});
it("stamps a log now by default, and the time chip changes it before or after saving", async () => {
  const b = setup();
  await mount();
  await press("Diaper");
  await press("Change time, Now");
  await press("15 min ago");
  await press("Pee");
  expect(lastSave().occurred_at).toBe(new Date(start.getTime() - 15 * 60_000).toISOString());
  // The next log is back to now.
  await press("Diaper");
  expect(target("Change time, Now")).toBeDefined();
  await press("Dry");
  expect(lastSave().occurred_at).toBe(start.toISOString());
  const chip = targets().find((n) => n.props.accessibilityLabel?.startsWith("Change time,"))!;
  await act(async () => chip.props.onPress());
  await refresh();
  await press("30 min ago");
  const moved = pendingRecords(b.state).find((r) => r.data.type === "dry")!;
  expect(moved.occurred_at).toBe(new Date(start.getTime() - 30 * 60_000).toISOString());
});

it("holds no health advice in anything the log shows", async () => {
  setup();
  await mount();
  await press("Diaper");
  await press("Poo");
  await press("Black");
  expect(texts().join(" ")).not.toMatch(/doctor|call|normal|meconium|expected|worry|concern/i);
});

describe("logging another day", () => {
  const pastDay = { key: "2026-11-01", timezone: "Pacific/Guam" }, noon = "2026-11-01T02:00:00.000Z";
  const past = () => <QuickLog child={child} rows={[breast("last", "left")]} now={new Date()} pastDay={pastDay} />;
  async function mountPast() { await act(async () => { renderer = create(past()); }); }
  async function tapPast(label: string) {
    const node = target(label);
    expect(node, label).toBeDefined();
    await act(async () => { await node!.props.onPress(); });
    await act(async () => renderer!.update(past()));
  }
  it("asks for the time, on that day, with the times already open", async () => {
    setup();
    await mountPast();
    await tapPast("Diaper");
    for (const label of ["8 AM", "12 PM", "4 PM", "8 PM", "11 PM", "Pick a time"]) expect(target(label), label).toBeDefined();
    expect(target("Now")).toBeUndefined();
    await tapPast("4 PM");
    await tapPast("Pee");
    expect(lastSave().occurred_at).toBe("2026-11-01T06:00:00.000Z");
  });
  it("saves nothing until she chooses a time: opening the choices isn't an answer", async () => {
    const b = setup();
    await mountPast();
    await tapPast("Diaper");
    expect(target("Change time, Choose a time")).toBeDefined();
    await tapPast("Dry");
    expect(b.state.outbox).toEqual([]);
    expect(texts()).toContain("Choose a time first.");
    await tapPast("8 PM");
    expect(texts()).not.toContain("Choose a time first.");
    await tapPast("Dry");
    expect(lastSave().occurred_at).toBe("2026-11-01T10:00:00.000Z");
  });
  it("asks on every kind: feed, bottle and sleep", async () => {
    const b = setup();
    await mountPast();
    await tapPast("Breastfeed"); await tapPast("Left");
    await tapPast("Bottle"); await tapPast("Save formula");
    await tapPast("Sleep"); await tapPast("2 hr");
    expect(b.state.outbox).toEqual([]);
  });
  const saveButton = () => renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Save feed")[0];
  it("saves a left feed on that day with no running card, and no start action, once she says Save", async () => {
    const b = setup();
    await mountPast();
    await tapPast("Breastfeed");
    await tapPast("12 PM");
    await tapPast("Left");
    // The side opens the finished feed: how long is asked, never guessed, and nothing is saved yet.
    expect(b.state.outbox).toEqual([]);
    expect(target("Left")?.props.accessibilityState.selected).toBe(true);
    expect(saveButton().props.disabled).toBe(false);
    await act(async () => saveButton().props.onPress());
    await act(async () => renderer!.update(past()));
    expect(lastSave()).toMatchObject({ occurred_at: noon, data: { method: "breast", side: "left" } });
    expect(lastSave().data.actions).toBeUndefined();
    expect(lastSave().data.duration_minutes).toBeUndefined();
    expect(target("Done")).toBeUndefined();
    expect(runningFeed(pendingRecords(b.state), "baby", new Date("2026-11-01T02:30:00.000Z"))).toBeUndefined();
  });
  it("checks the next day for an overnight Tracker overlap and removes keyboard Save", async () => {
    setup();
    await mountPast();
    await tapPast("Breastfeed");
    await tapPast("11 PM");
    await tapPast("Left");
    const field = renderer!.root.findAll(n => String(n.type) === "DateField")[0];
    await act(async () => field.props.onChange("2026-11-01T13:50:00.000Z"));
    const input = renderer!.root.findAll(n => n.props.accessibilityLabel === "Minutes, exact")[0];
    historyRead.mockReturnValueOnce({ all: [breast("next", "left", "2026-11-01T14:05:00.000Z")], loading: false, error: "", incomplete: false });
    await act(async () => input.props.onChangeText("30"));
    expect(historyRead).toHaveBeenLastCalledWith(expect.objectContaining({ skip: false, occurred_to: "2026-11-02T14:00:00.000Z" }));
    expect(renderer!.root.findByProps({ id: "feed-length-done" }).props.save).toBeNull();
    expect(renderer!.root.findAll(n => String(n.type) === "Button" && n.props.title === "Save anyway")).toHaveLength(1);
  });

  it("warns about a feed on the selected day outside the recent care window", async () => {
    setup();
    await mountPast();
    await tapPast("Breastfeed");
    await tapPast("12 PM");
    await tapPast("Left");
    expect(saveButton()).toBeDefined();
    await act(async () => renderer!.update(React.cloneElement(past(), { dayRows: [breast("older", "left", noon)] })));
    expect(saveButton()).toBeUndefined();
    expect(renderer!.root.findAll(n => String(n.type) === "Button" && n.props.title === "Save anyway")).toHaveLength(1);
  });

  it("saves a 30-minute right feed on that day, from the time she chose, never ending now", async () => {
    setup();
    await mountPast();
    await tapPast("Breastfeed");
    await tapPast("8 PM");
    await tapPast("Right");
    expect(renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "It just ended")).toEqual([]);
    await tapPast("30 minutes");
    await act(async () => saveButton().props.onPress());
    expect(lastSave()).toMatchObject({ occurred_at: "2026-11-01T10:00:00.000Z", data: { method: "breast", side: "right", duration_minutes: 30 } });
    expect(lastSave().data.actions).toBeUndefined();
  });
  it("logs a sleep whole, with how long instead of Start and End", async () => {
    setup();
    await mountPast();
    await tapPast("Sleep");
    expect(target("Start")).toBeUndefined();
    await tapPast("12 PM");
    await tapPast("2 hr");
    expect(lastSave()).toMatchObject({ kind: "sleep", occurred_at: noon, data: { end_at: "2026-11-01T04:00:00.000Z" } });
  });
});

it("shrinks what just saved to one line when another log opens, so the dock never buries the page", async () => {
  setup();
  await mount();
  await press("Diaper");
  await press("Poo");
  expect(target("Green")).toBeDefined();
  await press("Bottle");
  expect(target("Green")).toBeUndefined();
  expect(renderer!.root.findAll((n) => String(n.type) === "TextInput")).toEqual([bottleField()]);
  expect(target("Undo Poo")).toBeDefined();
  // Closing the other log brings it back, while it's still there.
  await press("Bottle");
  expect(target("Green")).toBeDefined();
});

it("keeps a note she was mid-way through when the next log saves, and starts the next row empty", async () => {
  const b = setup();
  await mount();
  await press("Diaper");
  await press("Poo");
  await openDetails();
  const input = () => renderer!.root.findAll((n) => String(n.type) === "TextInput")[0];
  await act(async () => input().props.onChangeText("Half a thought"));
  await press("Diaper");
  await press("Pee");
  expect(pendingRecords(b.state).find((r) => r.data.type === "dirty")!.body).toBe("Half a thought");
  await openDetails();
  expect(input().props.value).toBe("");
  expect(pendingRecords(b.state).find((r) => r.data.type === "wet")!.body).toBe("");
});

it("drops a half-written note when the entry itself is undone, and doesn't bring the entry back", async () => {
  const b = setup();
  await mount();
  await press("Diaper");
  await press("Poo");
  await openDetails();
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "TextInput")[0].props.onChangeText("Never mind"));
  await press("Undo Poo");
  expect(pendingRecords(b.state)).toEqual([]);
  // Still held on this phone, so Undo takes it back whole: nothing is left to send.
  expect(b.state.outbox).toEqual([]);
});

it("two taps on Undo in one frame take the entry back once, and queue no delete for a log that never left", async () => {
  const b = setup();
  await mount();
  await press("Diaper");
  await press("Pee");
  const undo = target("Undo Pee")!;
  await act(async () => { undo.props.onPress(); undo.props.onPress(); await vi.advanceTimersByTimeAsync(0); });
  await refresh();
  expect(pendingRecords(b.state)).toEqual([]);
  expect(b.state.outbox).toEqual([]);
});

it("Tap to fix ends the row's Undo as Edit opens, so coming back can't delete what she changes there", async () => {
  setup();
  vi.mocked(router.push).mockClear();
  await mount();
  await press("Diaper");
  await press("Poo");
  const id = lastSave().id;
  await press("Saved: Poo");
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await refresh();
  expect(router.push).toHaveBeenCalledWith({ pathname: "/edit", params: { id } });
  // Back from Edit: no Undo left to delete the entry and what she changed in it.
  expect(target("Undo Poo")).toBeUndefined();
});

it("a colour from the saved row is Undo's own: its delete follows it", async () => {
  const b = setup();
  await mount();
  await press("Diaper");
  await press("Poo");
  await press("Green");
  const colour = b.state.outbox.at(-1)!.id;
  // Both have gone; the API made revisions 1 and 2. The other phone then changed it again.
  const create = b.state.outbox[0].id, record = { ...lastSave(), revision: 3, created_at: "", updated_at: "" } as BabyRecord;
  b.state = { ...b.state, outbox: [], settled: { [create]: { made: 1 }, [colour]: { made: 2 } }, records: [record] };
  await press("Undo Poo");
  expect(b.state.outbox).toEqual([expect.objectContaining({ type: "delete", record: expect.objectContaining({ revision: 2 }) })]);
});

it("keeps a one-word tile label whole, and lets a longer one wrap between its words", async () => {
  setup();
  const tile = (id: string, label: string) => ({ id, label, icon: "thermometer-outline", opens: "/more" }) as unknown as Tracker;
  await act(async () => { renderer = create(<QuickLog child={child} rows={[]} now={new Date()} tiles={[tile("temperature", "Temperature"), tile("vitamins", "My vitamins & medicine")]} />); });
  const text = (label: string) => renderer!.root.findAll((n) => String(n.type) === "Text" && n.props.children === label)[0].props;
  expect(text("Temperature")).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true });
  expect(text("My vitamins & medicine").numberOfLines).toBeUndefined();
  expect(text("My vitamins & medicine").adjustsFontSizeToFit).toBe(false);
});

it("gives each tile its own row at the largest text sizes, so no word breaks in half", async () => {
  setup();
  scope.fontScale = 3.1;
  await mount();
  expect(target("Breastfeed")!.props.style.flexBasis).toBe("100%");
  scope.fontScale = 1.4;
  await refresh();
  expect(target("Breastfeed")!.props.style.flexBasis).toBe("45%");
  scope.fontScale = 1;
  await refresh();
  expect(target("Breastfeed")!.props.style.flexBasis).toBe(0);
});

it("keeps the large-text Today dock to two short rows on an iPhone SE at the largest text, so the page keeps its room (QA build 73 F6)", async () => {
  setup();
  scope.fontScale = 3.12; scope.width = 375;
  scope.thumbReach = true;
  await mount();
  const dock = renderer!.root.findByProps({ testID: "today-dock" }),
    tiles = ["Breastfeed", "Bottle", "Diaper", "Sleep"].map((label) => dock.findByProps({ accessibilityLabel: label }));
  for (const tile of tiles) {
    // Icon beside the word, a quick target tall, and the word at no more than twice its size.
    expect(tile.props.style).toMatchObject({ flexDirection: "row", minHeight: quickTarget, flexBasis: "45%" });
    expect(tile.findByType("Text" as React.ElementType).props.maxFontSizeMultiplier).toBe(2);
  }
  // Two rows of two: each as tall as the larger of its target and its word's line plus padding, with the gap and the dock's
  // own padding. It was about 280 of the SE's 667 points; now it leaves over three quarters of the screen to the page.
  const row = (tile: typeof tiles[number]) => Math.max(tile.props.style.minHeight, 2 * tile.props.style.paddingVertical + 16 * 2 + 4),
    height = row(tiles[0]) + 8 + row(tiles[2]) + 2 * 10;
  expect(height).toBeLessThanOrEqual(667 * 0.25);
  // "Breastfeed" stays whole beside its icon in a half-width tile on the SE's 375pt: the row less gutters and gap, halved,
  // less the tile's padding, border, icon and gap, holds ten letters (about 0.58em each) at the smallest it may shrink to.
  const breastfeed = tiles[0].findByType("Text" as React.ElementType), style = tiles[0].props.style,
    textRoom = (375 - 2 * 16 - 8) / 2 - 2 * style.paddingHorizontal - 2 * style.borderWidth - 24 - style.gap,
    smallest = 13 * breastfeed.props.maxFontSizeMultiplier * breastfeed.props.minimumFontScale;
  expect(breastfeed.props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true });
  expect("Breastfeed".length * 0.58 * smallest).toBeLessThanOrEqual(textRoom);
  // Normal text keeps the column tile.
  scope.fontScale = 1; scope.thumbReach = false;
  await refresh();
  expect(target("Breastfeed")!.props.style).toMatchObject({ flexDirection: "column", minHeight: 76 });
});

it.each([
  ["Breastfeed", "Left", "feeding", "45%"],
  ["Bottle", "Save formula", "feeding", "45%"],
  ["Diaper", "Pee", "diaper", "45%"],
  ["Sleep", "Start", "sleep", "100%"],
] as const)("keeps %s and its save action in the large-text Today dock", async (tile, choice, kind, choiceWidth) => {
  setup();
  scope.fontScale = 2.35;
  scope.thumbReach = true;
  await mount();
  const dock = () => renderer!.root.findByProps({ testID: "today-dock" });
  expect(dock().findByProps({ accessibilityLabel: tile }).props.style.flexBasis).toBe("45%");
  await press(tile);
  expect(target(tile)).toBeUndefined();
  expect(target(choice)?.props.style.flexBasis).toBe(choiceWidth);
  expect(dock().findByProps({ accessibilityLabel: choice })).toBe(target(choice));
  await press(choice);
  expect(saves()).toHaveLength(1);
  expect(lastSave().kind).toBe(kind);
  expect(target(choice)).toBeUndefined();
  expect(renderer!.root.findByProps({ testID: "today-content" }).findAll(
    (node) => String(node.type) === "Text" && String(node.props.children).startsWith("Saved"),
  )).toHaveLength(1);
});

describe("a note and a colour, seconds apart", () => {
  it("builds each change inside the write, so the colour never undoes the note", async () => {
    const b = setup(), record = careWrite("diaper", "baby", { type: "dirty" }, start);
    b.state = { ...b.state, outbox: [{ id: "create", generation: 2, type: "save", record, files: [] }] };
    // What a screen holds is a render old: it hasn't seen the note yet.
    const rendered = { ...b, get records() { return [{ ...record, revision: 0, created_at: "", updated_at: "" }]; } };
    await amendCare(rendered as never, record.id, () => ({ body: "seedy" }));
    await amendCare(rendered as never, record.id, (row) => ({ data: { ...row.data, color: "yellow" } }));
    expect(lastSave()).toMatchObject({ body: "seedy", data: { color: "yellow" } });
    expect(pendingRecords(b.state)[0]).toMatchObject({ body: "seedy", data: { color: "yellow" } });
  });
});

describe("a note on a diaper with a photo still waiting to upload (#977)", () => {
  it("carries the photo forward, so the note, now the latest save, doesn't drop it", async () => {
    const b = setup(), record = careWrite("diaper", "baby", { type: "dirty" }, start),
      photo = { id: "f", uri: "file:///f.jpg", name: "f.jpg", mime_type: "image/jpeg" };
    b.state = { ...b.state, outbox: [{ id: "create", generation: 2, type: "save", record, files: [photo] }] };
    await amendCare(b as never, record.id, () => ({ body: "seedy" }));
    const last = b.state.outbox.at(-1)!;
    expect(last.type === "save" && last.files).toEqual([photo]);
    expect(b.state.outbox[0]).toMatchObject({ id: "create", files: [photo] });
  });
});

describe("a timer from an older build", () => {
  const timer = (started = start) => ({ child_id: "baby", generation: 2, started_at: started.toISOString(), segments: [{ side: "left" as const, started_at: started.toISOString() }] });
  it("stops another feed starting from any screen, because the guard is in the write", async () => {
    const b = setup();
    b.state = { ...b.state, feedTimer: timer() };
    await expect(startFeed(b as never, feedWrite("baby", "left", start))).rejects.toThrow("timer is running");
    expect(b.state.outbox).toEqual([]);
    await expect(startFeed(b as never, careWrite("feeding", "baby", { method: "breast", side: "both" }, start))).rejects.toThrow("timer is running");
    await expect(startFeed(b as never, feedWrite("sibling", "left", start))).resolves.toBeTypeOf("function");
  });
  it("finishes into a new entry when nothing is bound to it, and clears in one write", async () => {
    const b = setup();
    b.state = { ...b.state, feedTimer: timer() };
    await finishTimer(b as never, timer(), new Date(start.getTime() + 300_000));
    expect(saves()).toHaveLength(1);
    expect(b.state.feedTimer).toBeUndefined();
  });
  it("doesn't finish someone else's feed that merely began during it: the timer saves its own", async () => {
    const b = setup(), theirs = feedWrite("baby", "right", new Date(start.getTime() + 60_000));
    b.state = { ...b.state, feedTimer: timer(), outbox: [{ id: "create", generation: 2, type: "save", record: theirs, files: [] }] };
    await finishTimer(b as never, timer(), new Date(start.getTime() + 300_000));
    expect(feedActions()).toEqual([]);
    expect(saves().map((m) => m.record.data.method)).toEqual(["breast", "breast"]);
    expect(saves()[1].record.id).not.toBe(theirs.id);
    expect(pendingRecords(b.state).find((row) => row.id === theirs.id)?.data.state).toBe("running");
    expect(b.state.feedTimer).toBeUndefined();
  });
  it("doesn't finish the record it names when the Lock Screen already stopped it", async () => {
    const b = setup(), started = feedWrite("baby", "right", new Date(start.getTime() + 60_000)), named = { ...timer(), record_id: started.id };
    b.state = { ...b.state, feedTimer: named, outbox: [{ id: "create", generation: 2, type: "save", record: started, files: [] }] };
    const stopped = Object.assign(b, { careStopped: (id: string) => id === started.id });
    await expect(finishTimer(stopped as never, named, new Date(start.getTime() + 300_000))).rejects.toThrow(stoppedOutsideApp);
    expect(feedActions()).toEqual([]);
    expect(b.state.feedTimer).toEqual(named);
  });
  it("doesn't save a second feed when the Lock Screen's Stop has already reached the rows", async () => {
    // The named feed shows as finished now, so it isn't "bound" any more; without the check this would save a new feed.
    const b = setup(), started = feedWrite("baby", "right", new Date(start.getTime() + 60_000)), named = { ...timer(), record_id: started.id };
    const finished = { ...started, data: { ...started.data, actions: [...started.data.actions!, { id: "lock-stop", action: "finish" as const, at: new Date(start.getTime() + 120_000).toISOString() }] } };
    b.state = { ...b.state, feedTimer: named, outbox: [{ id: "create", generation: 2, type: "save", record: finished, files: [] }] };
    const stopped = Object.assign(b, { careStopped: (id: string) => id === started.id });
    await expect(finishTimer(stopped as never, named, new Date(start.getTime() + 300_000))).rejects.toThrow(stoppedOutsideApp);
    expect(saves()).toHaveLength(1);
  });
  it("finishes against the record it names, never a second log", async () => {
    const b = setup(), started = feedWrite("baby", "right", new Date(start.getTime() + 60_000)), named = { ...timer(), record_id: started.id };
    b.state = { ...b.state, feedTimer: named, outbox: [{ id: "create", generation: 2, type: "save", record: started, files: [] }] };
    const done = await finishTimer(b as never, named, new Date(start.getTime() + 300_000));
    expect(saves()).toHaveLength(1);
    expect(feedActions()).toEqual([expect.objectContaining({ record_id: started.id, action: expect.objectContaining({ action: "finish" }) })]);
    expect(b.state.feedTimer).toBeUndefined();
    await done.undo();
    expect(feedActions()).toEqual([]);
    expect(b.state.feedTimer?.started_at).toBe(start.toISOString());
  });
  it("binds by identity only, whenever the feed began", () => {
    setup();
    const row = (at: number) => ({ ...feedWrite("baby", "right", new Date(start.getTime() + at)), revision: 1, created_at: "", updated_at: "" });
    expect(boundFeed([row(-60_000)], timer(), new Date(start.getTime() + 60_000))).toBeUndefined();
    expect(boundFeed([row(30_000)], timer(), new Date(start.getTime() + 60_000))).toBeUndefined();
    const named = row(30_000);
    expect(boundFeed([named], { ...timer(), record_id: named.id }, new Date(start.getTime() + 60_000))?.record.id).toBe(named.id);
  });
});

describe("the running card", () => {
  it("opens the running record", async () => {
    setup(); await mount(); await press("Breastfeed"); await press("Left");
    const card = targets().find((n) => String(n.props.accessibilityLabel).startsWith("Feeding, left side"))!;
    await act(async () => card.props.onPress());
    expect(router.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: saves()[0].record.id } });
  });
});

describe("the running-sleep card", () => {
  const sleep = (id: string, at: string, data = {}) => ({ id, kind: "sleep", title: "Sleep", body: "", child_id: "baby", occurred_at: at, data, revision: 3, created_at: at, updated_at: at }) as BabyRecord;
  const card = () => targets().find((n) => /^Asleep since|sleeps running, the newest/.test(String(n.props.accessibilityLabel)));
  it("shows how long, ends in one tap at now without moving the start, and Undo brings the card back", async () => {
    const b = setup();
    await mount();
    expect(card()).toBeUndefined();
    await press("Sleep");
    await press("Start");
    vi.setSystemTime(start.getTime() + 75 * 60_000 - 1000);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await refresh();
    expect(card()!.props.accessibilityLabel).toMatch(/^Asleep since 3:00.AM$/);
    expect(texts()).toContain("Sleeping");
    expect(targets().some((n) => /^Change time, since 3:00.AM$/.test(n.props.accessibilityLabel))).toBe(true);
    expect(texts()).toContain("1:15:00");
    expect(target("End")!.props.accessibilityHint).toBe("Records that this sleep ended just now");
    await press("End");
    const ended = pendingRecords(b.state)[0];
    expect(ended).toMatchObject({ kind: "sleep", occurred_at: start.toISOString(), data: { end_at: new Date(start.getTime() + 75 * 60_000).toISOString() } });
    expect(card()).toBeUndefined();
    // The saved row offers Undo, and no time chip that would move when it began.
    expect(target("Change time")).toBeUndefined();
    await press("Undo Slept 1 h 15 min");
    expect(pendingRecords(b.state)[0].data.end_at).toBeUndefined();
    expect(pendingRecords(b.state)[0].occurred_at).toBe(start.toISOString());
    expect(card()).toBeDefined();
  });
  it("ends through the outbox with no connection, as one ordinary save", async () => {
    const b = setup();
    b.state = { ...b.state, records: [sleep("nap", "2026-11-04T16:00:00.000Z")] };
    await mount();
    await press("End");
    expect(b.state.outbox).toHaveLength(1);
    expect(lastSave()).toMatchObject({ id: "nap", revision: 3, occurred_at: "2026-11-04T16:00:00.000Z", data: { end_at: start.toISOString() } });
  });
  it("two phones: ends the other phone's sleep, ends both when each started one, and goes when the other phone ends it", async () => {
    const b = setup(), theirs = sleep("theirs", "2026-11-04T16:30:00.000Z"), mine = sleep("mine", "2026-11-04T16:40:00.000Z");
    b.state = { ...b.state, records: [mine, theirs] };
    await mount();
    expect(card()!.props.accessibilityLabel).toMatch(/^2 sleeps running, the newest since 2:40.AM$/);
    expect(texts()).toContain("2 sleeps running");
    await press("End both");
    expect(pendingRecords(b.state).filter((row) => row.kind === "sleep").map((row) => [row.id, row.occurred_at, row.data.end_at])).toEqual([
      ["mine", mine.occurred_at, start.toISOString()], ["theirs", theirs.occurred_at, start.toISOString()]]);
    await press("Undo 2 sleeps ended");
    expect(pendingRecords(b.state).filter((row) => row.kind === "sleep" && !row.data.end_at)).toHaveLength(2);
    // The other phone ends both before this one does: the card goes, with nothing left to end here.
    b.state = { ...b.state, outbox: [], records: [sleep("mine", mine.occurred_at, { end_at: start.toISOString() }), sleep("theirs", theirs.occurred_at, { end_at: start.toISOString() })] };
    await refresh();
    expect(card()).toBeUndefined();
    expect(target("End both")).toBeUndefined();
  });
  it("opens the sleep, and sits in the status area above the page in large text", async () => {
    scope.thumbReach = true; scope.fontScale = 1.6;
    const b = setup();
    b.state = { ...b.state, records: [sleep("nap", "2026-11-04T16:00:00.000Z")] };
    await mount();
    const status = renderer!.root.findByProps({ testID: "today-content" });
    expect(status.findAll((n) => String(n.props.accessibilityLabel).startsWith("Asleep since")).length).toBeGreaterThan(0);
    await act(async () => card()!.props.onPress());
    expect(router.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "nap" } });
  });
  it("in large text, tells the page when a save or a sleep is new to the status, and not when either goes away", async () => {
    scope.thumbReach = true; scope.fontScale = 3.1;
    setup();
    await mount();
    expect(scope.arrivals).toBe(0);
    await press("Sleep");
    await press("Start");
    // "Sleep started" and the running card: the page brings them into view, wherever it was scrolled.
    const started = scope.arrivals!;
    expect(started).toBeGreaterThan(0);
    expect(target("End")).toBeDefined();
    // The saved row fading leaves the page alone.
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    await refresh();
    expect(targets().some((n) => String(n.props.accessibilityLabel).startsWith("Undo"))).toBe(false);
    expect(scope.arrivals).toBe(started);
    await press("End");
    // "Slept …" is new, so it comes into view too; the card going isn't counted.
    expect(targets().some((n) => /^Undo Slept/.test(String(n.props.accessibilityLabel)))).toBe(true);
    expect(scope.arrivals).toBe(started + 1);
  });
  it("at the largest text, stacks what saved over its time and Undo, and keeps its words and the card's label to twice the size", async () => {
    scope.thumbReach = true; scope.fontScale = 3.1;
    setup();
    await mount();
    await press("Sleep");
    await press("Start");
    // The sleep card's own time chip comes first here: what saved sits under the card (UI-07).
    const words = target("Saved: Sleep started")!, undo = target("Undo Sleep started")!, chip = targets().filter((n) => String(n.props.accessibilityLabel).startsWith("Change time")).at(-1)!;
    // Words on their own lines; the time and Undo on the row under them, at opposite ends.
    expect(undo.parent!.findAll((n) => n === words)).toHaveLength(0);
    expect(undo.parent!.findAll((n) => n === chip)).toHaveLength(1);
    expect(undo.parent!.props.style.justifyContent).toBe("space-between");
    const sized = (text: string) => renderer!.root.findAll((n) => String(n.type) === "Text" && n.props.children === text).map((n) => n.props.maxFontSizeMultiplier);
    expect(sized("Sleep started")).toEqual([2]);
    expect(sized("Saved\u00a0· Fix")).toEqual([2]);
    expect(sized("Undo")).toEqual([2]);
    expect(card()!.findAll((n) => String(n.type) === "Text" && n.props.children === "Sleeping").map((n) => n.props.maxFontSizeMultiplier)).toEqual([2]);
    // Its tap target doesn't shrink with the words.
    expect(undo.props.style).toMatchObject({ minHeight: quickTarget, minWidth: quickTarget });
    // A long time wraps under Undo rather than leaving the card, and a full clearance stays between them.
    expect(undo.parent!.props.style).toMatchObject({ flexWrap: "wrap", gap: 16 });
    // At 100% on a phone wide enough for one row (a Pro Max), it's one row again.
    scope.fontScale = 1; scope.width = 440;
    await refresh();
    expect(target("Undo Sleep started")!.parent!.findAll((n) => n === target("Saved: Sleep started"))).toHaveLength(1);
  });
  it("counts a sleep as new by itself, not by which running sleep the card shows first", async () => {
    scope.thumbReach = true; scope.fontScale = 3.1;
    const b = setup();
    b.state = { ...b.state, records: [sleep("nap", "2026-11-04T16:00:00.000Z"), sleep("nap2", "2026-11-04T16:30:00.000Z")] };
    await mount();
    expect(scope.arrivals).toBe(1);
    // The other phone ends the newer one: the older one showing first isn't new.
    b.state = { ...b.state, records: [sleep("nap", "2026-11-04T16:00:00.000Z"), sleep("nap2", "2026-11-04T16:30:00.000Z", { end_at: "2026-11-04T16:40:00.000Z" })] };
    await refresh();
    expect(scope.arrivals).toBe(1);
    // A sleep the other phone started earlier than the one shown is new, though the card still leads with the newer one.
    b.state = { ...b.state, records: [...b.state.records, sleep("nap3", "2026-11-04T15:30:00.000Z")] };
    await refresh();
    expect(scope.arrivals).toBe(2);
  });
  it("keeps a running sleep in view on opening, without counting it as new", async () => {
    scope.thumbReach = true; scope.fontScale = 3.1;
    const b = setup();
    b.state = { ...b.state, records: [sleep("nap", "2026-11-04T16:00:00.000Z")] };
    await mount();
    expect(scope.arrivals).toBe(1);
    await refresh();
    expect(scope.arrivals).toBe(1);
  });
  it.each([["End", 1], ["End both", 2]] as const)("%s queues nothing, says the sleeps changed, and leaves the card when her access to the family changes while the screen reader is asked", async (label, count) => {
    const b = setup(), spaces = [{ id: "p", kind: "personal", role: "parent", generation: 2, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }];
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, active: true, personal_space_id: "p", spaces } as any,
      records: ["nap", "nap2"].slice(0, count).map((id, at) => ({ ...sleep(id, `2026-11-04T1${5 + at}:00:00.000Z`), space_id: "f", generation: 2, body: "The other parent's note" }) as BabyRecord) };
    await mount();
    let answer!: (reader: boolean) => void;
    scope.readerAnswer = new Promise((done) => { answer = done; });
    const end = target(label)!;
    let ending!: Promise<void>;
    await act(async () => { ending = end.props.onPress(); });
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, spaces: [spaces[0], { ...spaces[1], access_version: 2 }] } as any };
    await act(async () => { answer(false); await ending; });
    await refresh();
    expect(b.state.outbox).toEqual([]);
    expect(targets().some((n) => String(n.props.accessibilityLabel).startsWith("Undo"))).toBe(false);
    expect(texts()).not.toContain("Saved");
    // One short line instead, so it doesn't look like a tap that didn't land.
    expect(scope.toast.mock.calls).toEqual([["The running sleeps changed. Try again."]]);
    expect(scope.taps).not.toContain("success");
    expect(card()).toBeDefined();
  });
  it("isn't shown while logging another day", async () => {
    const b = setup();
    b.state = { ...b.state, records: [sleep("nap", "2026-11-04T16:00:00.000Z")] };
    await act(async () => { renderer = create(<QuickLog child={child} rows={pendingRecords(b.state)} now={new Date()} pastDay={{ key: "2026-11-01", timezone: "Pacific/Guam" }} />); });
    expect(card()).toBeUndefined();
  });
});

describe("the Undo window", () => {
  const running = async () => { const b = setup(); await mount(); await press("Breastfeed"); await press("Left"); return b; };
  const held = () => Date.parse(feedActions()[0].hold_until!) - Date.now();
  it("holds a Done as long as Undo shows, and takes Undo away before it can send", async () => {
    await running();
    await press("Done");
    expect(held()).toBe(undoWindow(false));
    await act(async () => { await vi.advanceTimersByTimeAsync(7900); });
    expect(targets().some((n) => String(n.props.accessibilityLabel).startsWith("Undo Breastfeeding"))).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    await refresh();
    expect(targets().some((n) => String(n.props.accessibilityLabel).startsWith("Undo"))).toBe(false);
  });
  it("gives VoiceOver the full 20 seconds on both", async () => {
    scope.reader = true;
    await running();
    await press("Switch to Right");
    expect(held()).toBe(20_500);
    await act(async () => { await vi.advanceTimersByTimeAsync(19_000); });
    expect(targets().some((n) => String(n.props.accessibilityLabel).startsWith("Undo Switched"))).toBe(true);
    expect(Date.parse(feedActions()[0].hold_until!)).toBeGreaterThan(Date.now());
  });
  it("doesn't restart when another panel opens, so it can't outlast the hold", async () => {
    await running();
    await press("Done");
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    await press("Diaper");
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    await refresh();
    expect(targets().some((n) => String(n.props.accessibilityLabel).startsWith("Undo"))).toBe(false);
  });
  it("can't take back a tap whose request has begun: the API may accept it", async () => {
    const b = await running(), feed = runningFeed(pendingRecords(b.state), "baby", new Date())!;
    const undoDone = await finishFeed(b as never, feed), id = feedActions()[0].id;
    b.state = { ...b.state, outbox: b.state.outbox.map((m: Mutation) => (m.id === id ? { ...m, sent: true } : m)) };
    await expect(undoDone()).rejects.toThrow("already finished");
    expect(feedActions().map((m) => m.id)).toEqual([id]);
  });
  it("doesn't finish or switch a feed already stopped from the Lock Screen, which the rows don't show yet", async () => {
    const b = await running(), feed = runningFeed(pendingRecords(b.state), "baby", new Date())!;
    const stopped = Object.assign(b, { careStopped: (id: string) => id === feed.record.id });
    await expect(finishFeed(stopped as never, feed)).rejects.toThrow(stoppedOutsideApp);
    await expect(switchFeed(stopped as never, feed)).rejects.toThrow(stoppedOutsideApp);
    await expect(queueFeedTap(stopped as never, feed, "pause", new Date(), 0)).rejects.toThrow(stoppedOutsideApp);
    await expect(queueFeedTap(stopped as never, { ...feed, paused: true }, "resume", new Date(), 0)).rejects.toThrow(stoppedOutsideApp);
    expect(feedActions()).toEqual([]);
    // The Lock Screen's taps couldn't be read: neither goes, and she's asked to try again.
    stopped.careStopped = (() => null) as never;
    await expect(finishFeed(stopped as never, feed)).rejects.toThrow(couldntCheckLockScreen);
    await expect(switchFeed(stopped as never, feed)).rejects.toThrow(couldntCheckLockScreen);
    expect(feedActions()).toEqual([]);
    // Another feed, or no Stop from there: Done goes as always.
    stopped.careStopped = () => false;
    await finishFeed(stopped as never, feed);
    expect(feedActions().map((m) => m.action.action)).toEqual(["finish"]);
  });
  it("answers a switch already on its way with the opposite switch", async () => {
    const b = await running(), feed = runningFeed(pendingRecords(b.state), "baby", new Date())!;
    const undoSwitch = await switchFeed(b as never, feed), id = feedActions()[0].id;
    b.state = { ...b.state, outbox: b.state.outbox.map((m: Mutation) => (m.id === id ? { ...m, sent: true } : m)) };
    await undoSwitch();
    expect(feedActions().map((m) => m.action.side)).toEqual(["right", "left"]);
  });
});

it("gives every time choice a 56pt target, on another day too", async () => {
  setup();
  await act(async () => { renderer = create(<QuickLog child={child} rows={[]} now={new Date()} pastDay={{ key: "2026-11-01", timezone: "Pacific/Guam" }} />); });
  await act(async () => target("Diaper")!.props.onPress());
  for (const label of ["8 AM", "12 PM", "4 PM", "8 PM", "11 PM", "Pick a time"]) expect(target(label)!.props.style.minHeight).toBeGreaterThanOrEqual(56);
  await act(async () => renderer!.unmount());
  renderer = undefined;
  await mount();
  await press("Diaper");
  await press("Dry");
  await press("Change time");
  for (const label of ["Now", "5 min ago", "15 min ago", "30 min ago", "1 hour ago", "Pick a time"]) expect(target(label)!.props.style.minHeight).toBeGreaterThanOrEqual(56);
});

it("hides the next side in the panel while a feed runs", async () => {
  setup();
  const rows = [breast("last", "right")];
  await mount(rows);
  await press("Breastfeed", rows);
  expect(target("Left, Next")).toBeDefined();
  await press("Left", rows);
  await press("Feeding", rows);
  expect(target("Left, Next")).toBeUndefined();
  expect(target("Right, Next")).toBeUndefined();
});

it("reads and offers times on the family's clock, not the phone's", async () => {
  // 17:00Z reads as 2:00 AM only on this clock, whatever zone the machine running this is in.
  const b = setup();
  b.state.bootstrap!.profile.timezone = "Asia/Tokyo";
  await mount();
  await press("Diaper");
  await press("Dry");
  expect(target("Change time")!.props.accessibilityLabel).toMatch(/2:00.AM/);
  await press("Change time");
  await press("Pick a time");
  expect(renderer!.root.findAll((n) => String(n.type) === "DateField")[0].props.timeZone).toBe("Asia/Tokyo");
});

describe("ounces or milliliters", () => {
  const openBottle = async (rows = [] as BabyRecord[]) => { setup(); await mount(rows); await press("Bottle", rows); };
  it("starts in ounces, with one plain tap to milliliters and back, whatever the note says", async () => {
    await openBottle();
    expect(bottleField().props.value).toBe("3");
    expect(target("Ounces")!.props.accessibilityState.selected).toBe(true);
    await press("Milliliters");
    expect(bottleField().props.value).toBe("90");
    expect(target("Milliliters")!.props.accessibilityState.selected).toBe(true);
    await press("Ounces");
    expect(bottleField().props.value).toBe("3");
  });
  it("starts a first bottle in the units chosen in Settings, and later ones in the unit used last", async () => {
    setup().units = "metric"; await mount(); await press("Bottle");
    expect(bottleField().props.value).toBe("90");
    setup().units = "metric"; const rows = [bottle("last", { amount: 2.5, unit: "oz", contents: "formula" })]; await mount(rows); await press("Bottle", rows);
    expect(bottleField().props.value).toBe("2.5");
  });
  it("still has the switch when the note says it's the same as last time", async () => {
    await openBottle([bottle("last", { amount: 2.5, unit: "oz", contents: "formula" })]);
    expect(texts()).toContain("Same as last time");
    expect(target("Milliliters")).toBeDefined();
    await press("Milliliters");
    expect(bottleField().props.value).toBe("75");
  });
  it("switching twice gives the same bottle back, and what's saved holds only the amount and unit", async () => {
    await openBottle([bottle("last", { amount: 10, unit: "ml", contents: "formula" })]);
    await press("Ounces");
    expect(bottleField().props.value).toBe("0.5");
    await press("Milliliters");
    expect(bottleField().props.value).toBe("10");
    await press("Ounces");
    await press("Save breast milk");
    expect(lastSave().data).toEqual({ method: "bottle", amount: 0.5, unit: "oz", contents: "breast_milk" });
  });
  it("tapping the unit it's already in changes nothing", async () => {
    await openBottle();
    await press("Ounces");
    expect(bottleField().props.value).toBe("3");
    expect(target("Ounces")!.props.accessibilityState.selected).toBe(true);
  });
  it("remembers milliliters from the last bottle", async () => {
    await openBottle([bottle("last", { amount: 120, unit: "ml", contents: "formula" })]);
    expect(target("Milliliters")!.props.accessibilityState.selected).toBe(true);
    expect(bottleField().props.value).toBe("120");
  });
});

describe("Undo that can't be hit by accident", () => {
  const undoNode = () => targets().find((n) => String(n.props.accessibilityLabel).startsWith("Undo"))!;
  const running = async () => { const b = setup(); await mount(); await press("Breastfeed"); await press("Left"); return b; };

  it("ignores a tap on Undo for 700 ms after it appears, so a slow double tap can't undo what it saved", async () => {
    scope.settle = 350;
    const b = setup();
    await mount();
    await press("Breastfeed");
    await press("Both");
    await press("Undo Both sides");
    expect(target("Undo Both sides")).toBeDefined();
    expect(saves()).toHaveLength(1);
    expect(b.state.outbox.map((m) => m.type)).toEqual(["save"]);
    await act(async () => { vi.advanceTimersByTime(699); });
    await press("Undo Both sides");
    expect(b.state.outbox.map((m) => m.type)).toEqual(["save"]);
    await act(async () => { vi.advanceTimersByTime(1); });
    await press("Undo Both sides");
    expect(target("Undo Both sides")).toBeUndefined();
    expect(pendingRecords(b.state)).toEqual([]);
  });

  it("takes what saved away from its ×, keeping the entry, and ignores the second tap of a double tap", async () => {
    scope.settle = 350;
    const b = setup();
    await mount();
    await press("Breastfeed");
    await press("Both");
    expect(target("Dismiss")!.props).toMatchObject({ accessibilityRole: "button", accessibilityLabel: "Dismiss" });
    await press("Dismiss");
    expect(target("Undo Both sides")).toBeDefined();
    await act(async () => { vi.advanceTimersByTime(700); });
    await press("Dismiss");
    expect(target("Undo Both sides")).toBeUndefined();
    expect(target("Dismiss")).toBeUndefined();
    // Only the row went: the feed is saved, and nothing was taken back.
    expect(pendingRecords(b.state)).toHaveLength(1);
    expect(b.state.outbox.map((m) => m.type)).toEqual(["save"]);
  });
  it("keeps what she was writing when she dismisses a diaper mid-note, and puts the keyboard away", async () => {
    const b = setup();
    await mount();
    await press("Diaper");
    await press("Poo");
    await openDetails();
    const note = renderer!.root.findAll((n) => String(n.type) === "TextInput").find((n) => n.props.accessibilityLabel === "Add a note")!;
    await act(async () => { note.props.onFocus(); note.props.onChangeText("After the bath"); });
    await press("Dismiss");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(target("Undo Poo")).toBeUndefined();
    expect(scope.taps).toContain("keyboard away");
    expect(pendingRecords(b.state)).toHaveLength(1);
    expect(pendingRecords(b.state)[0].body).toBe("After the bath");
  });
  it("puts the × after Undo, a full clearance from it, where one row fits; elsewhere it's up with the words, over the time and Undo", async () => {
    scope.width = 440;
    setup();
    await mount();
    await press("Diaper");
    await press("Pee");
    let close = target("Dismiss")!, row = close.parent!;
    expect(row.children.at(-1)).toBe(close);
    expect(row.children.at(-2)).toBe(undoNode());
    expect(close.props.style).toMatchObject({ width: 44, minHeight: quickTarget });
    expect(close.props.style.marginLeft + row.props.style.gap).toBeGreaterThanOrEqual(16);
    // A 360 pt phone, with the time and Undo both on the row: the words keep their width, and the × doesn't sit beside Undo.
    await act(async () => renderer!.unmount());
    scope.width = 360;
    setup();
    await mount();
    await press("Diaper");
    await press("Pee");
    close = target("Dismiss")!;
    expect(close.parent!.findAll((n) => n === target("Saved: Pee"))).toHaveLength(1);
    expect(close.parent!.findAll((n) => n === undoNode())).toHaveLength(0);
    expect(close.props.style.marginLeft).toBeUndefined();
    expect(undoNode().parent!.props.style).toMatchObject({ flexWrap: "wrap", gap: 16 });
    // Below the largest text only the top padding tightens: every target stays 56 pt, and Undo a full clearance below the ×.
    const card = close.parent!.parent!;
    expect(card.props.style).toMatchObject({ paddingTop: 4, paddingBottom: 4, gap: 16 });
    expect([close, undoNode(), target("Saved: Pee")!].map((n) => n.props.style.minHeight)).toEqual([quickTarget, quickTarget, quickTarget]);
  });
  it("stays on one row on a narrow phone when there's no time on it, as after a feed's Done (Neon, #1343)", async () => {
    scope.width = 375;
    await running();
    await press("Done");
    const close = target("Dismiss")!;
    expect(close.parent).toBe(undoNode().parent);
    expect(close.parent!.children.at(-1)).toBe(close);
    expect(close.props.style.marginLeft + close.parent!.props.style.gap).toBeGreaterThanOrEqual(16);
  });
  it("only takes two rows where the words, the time, Undo and the × don't fit on one", () => {
    const fits = (width: number, time?: string, undo = true, fontScale = 1) => savedRowFits({ width, fontScale, time, undo });
    // With a clock time and Undo at 100% text: two rows on a 375 pt phone, one from 393 pt up.
    expect([375, 393, 402, 430, 440].map((width) => fits(width, "10:40 PM"))).toEqual([false, true, true, true, true]);
    // Without the time, or without Undo, one row on the smallest phone.
    expect(fits(375)).toBe(true);
    expect(fits(375, "10:40 PM", false)).toBe(true);
    // Larger text needs more room.
    expect(fits(430, "10:40 PM", true, 1.3)).toBe(false);
  });
  it("runs only the first of × and Undo tapped in the same frame (Neon, #1343)", async () => {
    let b = setup();
    await mount();
    await press("Breastfeed");
    await press("Both");
    let [close, undo] = [target("Dismiss")!, target("Undo Both sides")!];
    await act(async () => { close.props.onPress(); undo.props.onPress(); });
    // × first: the feed stays, and nothing is taken back.
    expect(pendingRecords(b.state)).toHaveLength(1);
    expect(b.state.outbox.map((m) => m.type)).toEqual(["save"]);
    await act(async () => renderer!.unmount());
    b = setup();
    await mount();
    await press("Breastfeed");
    await press("Both");
    [close, undo] = [target("Dismiss")!, target("Undo Both sides")!];
    await act(async () => { undo.props.onPress(); close.props.onPress(); });
    // Undo first: it's taken back, once.
    expect(pendingRecords(b.state)).toEqual([]);
  });

  it("keeps Undo on the right after every kind of log, where toasts have it", async () => {
    const onRight = () => { const undo = undoNode(); expect(undo.parent!.children.at(-2)).toBe(undo); expect(undo.parent!.children.at(-1)).toBe(target("Dismiss")); };
    scope.width = 440;
    await running();
    await press("Done");
    onRight();
    for (const [tile, choice] of [["Bottle", "Save formula"], ["Bottle", "Save breast milk"], ["Diaper", "Pee"], ["Sleep", "Start"]]) {
      await act(async () => renderer!.unmount());
      setup();
      await mount();
      await press(tile);
      await press(choice);
      onRight();
    }
  });

  it("keeps Undo on the right after End, and × waits as long as Undo does", async () => {
    scope.width = 440;
    setup();
    await mount();
    await press("Sleep");
    await press("Start");
    scope.settle = 350;
    await press("End");
    expect(undoNode().parent!.children.at(-2)).toBe(undoNode());
    await act(async () => { vi.advanceTimersByTime(699); });
    await press("Dismiss");
    expect(target("Dismiss")).toBeDefined();
    await act(async () => { vi.advanceTimersByTime(1); });
    await press("Dismiss");
    expect(target("Dismiss")).toBeUndefined();
  });

  it("uses the dark fill only for what saves or is chosen: Bottle's two are the same, Next and Breastfeed are a tint", async () => {
    const fill = (label: string) => target(label)!.props.style.backgroundColor;
    setup();
    await mount();
    expect([fill("Breastfeed"), fill("Bottle"), fill("Diaper")]).toEqual(["accentTint", "surface", "surface"]);
    await press("Bottle");
    expect(fill("Save formula")).toBe(fill("Save breast milk"));
    await press("Breastfeed");
    await press("Left");
    await press("Done");
    await press("Breastfeed");
    expect([fill("Right"), fill("Left"), fill("Both")]).toEqual(["accentTint", "tile", "tile"]);
  });

  it("at the largest text, ends the stacked row with Undo, and the time chip reaches nothing toward it", async () => {
    scope.fontScale = 3.1;
    setup();
    await mount();
    await press("Diaper");
    await press("Pee");
    const undo = undoNode(), chip = target("Change time")!;
    expect(undo.parent!.children.at(-1)).toBe(undo);
    expect(chip.props.hitSlop).toEqual({ top: 8, bottom: 8, left: 8, right: 0 });
  });

  it("keeps the time chip 16 pt clear of Undo, with no reach toward it", async () => {
    scope.width = 440;
    setup();
    await mount();
    await press("Diaper");
    await press("Pee");
    const undo = undoNode(), row = undo.parent!, chip = target("Change time")!;
    // Undo ends the row's choices; only the × comes after it.
    expect(row.children.at(-2)).toBe(undo);
    expect(row.children.at(-1)).toBe(target("Dismiss"));
    expect(chip.props.hitSlop).toEqual({ top: 8, bottom: 8, left: 8, right: 0 });
    expect(undo.props.style.marginLeft + row.props.style.gap).toBeGreaterThanOrEqual(16);
  });

  it("opens what it saved when its words are tapped, including a Done, so a wrong time is one tap from fixing", async () => {
    const b = await running();
    const id = saves()[0].record.id;
    await press("Done");
    vi.mocked(router.push).mockClear();
    const fix = targets().find((n) => String(n.props.accessibilityLabel).startsWith("Saved: Breastfeeding"))!;
    expect(fix.props.accessibilityHint).toBe("Opens it so you can fix it");
    await act(async () => fix.props.onPress());
    expect(router.push).toHaveBeenCalledWith({ pathname: "/edit", params: { id } });
    expect(b.state.outbox.map((m) => m.type)).toEqual(["save", "feed_action"]);
  });

  it("shows for 8 seconds, not 6", async () => {
    setup();
    await mount();
    await press("Diaper");
    await press("Dry");
    await act(async () => { await vi.advanceTimersByTimeAsync(7900); });
    expect(target("Undo Dry")).toBeDefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(target("Undo Dry")).toBeUndefined();
  });
});

describe("It ended at…", () => {
  it("holds the end on this phone while Undo shows, and Undo takes it back so the feed runs on", async () => {
    const b = setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    vi.setSystemTime(start.getTime() + runningLimit);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await refresh();
    const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
    await act(async () => button("It ended at…").props.onPress());
    await act(async () => button("Save end time").props.onPress());
    const [finish] = feedActions();
    expect(Date.parse(finish.hold_until!) - Date.now()).toBe(undoWindow(false));
    const [message, action] = scope.toast.mock.calls.at(-1)!;
    expect(message).toBe("Feed end saved.");
    expect(action).toMatchObject({ label: "Undo", until: Date.now() + 8000 });
    await act(async () => { await action.onPress(); });
    expect(feedActions()).toEqual([]);
    expect(scope.toast).toHaveBeenLastCalledWith("Undone.");
    expect(runningFeed(pendingRecords(b.state), "baby", new Date())).toBeDefined();
  });
});

describe("quick time fixes", () => {
  it("offers 10 and 20 minutes ago on what just saved", async () => {
    setup();
    await mount();
    await press("Diaper");
    await press("Pee");
    await press("Change time");
    expect(target("10 min ago")).toBeDefined();
    await press("20 min ago");
    expect(lastSave().occurred_at).toBe(new Date(start.getTime() - 20 * 60_000).toISOString());
  });

  it("moves a running sleep's start from its card in two taps: since 3:00 AM, then 20 min ago", async () => {
    setup();
    await mount();
    await press("Sleep");
    await press("Start");
    const id = lastSave().id;
    await act(async () => { vi.advanceTimersByTime(9000); });
    await refresh();
    const since = targets().find((n) => /^Change time, since/.test(n.props.accessibilityLabel))!;
    await act(async () => since.props.onPress());
    await refresh();
    await press("20 min ago");
    expect(lastSave()).toMatchObject({ id, kind: "sleep", occurred_at: new Date(Date.now() - 20 * 60_000).toISOString() });
    expect(lastSave().data.end_at).toBeUndefined();
  });

  it("offers Ended earlier… on a running feed well before the hour, held with Undo like Done", async () => {
    setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    vi.setSystemTime(start.getTime() + 25 * 60_000);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await refresh();
    const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
    expect(target("Done")).toBeDefined();
    expect(button("Ended earlier…")).toBeDefined();
    await act(async () => button("Ended earlier…").props.onPress());
    await act(async () => button("Save end time").props.onPress());
    expect(feedActions()).toEqual([expect.objectContaining({ action: expect.objectContaining({ action: "finish" }), hold_until: expect.any(String) })]);
    expect(scope.toast.mock.calls.at(-1)![1]).toMatchObject({ label: "Undo" });
  });
});

describe("a new log goes at once, and Undo still takes it back (E2)", () => {
  const undoShowing = (label: string) => targets().some((n) => n.props.accessibilityLabel === `Undo ${label}`);
  it("sends a diaper at once, and Undo takes it off this phone while its request hasn't begun", async () => {
    const b = setup();
    await mount();
    await press("Diaper");
    await press("Pee");
    expect(saves()[0]).toMatchObject({ held_create: true });
    // Nothing holds it: the sync loop sends it on its next pass, which queueing starts (context-routines.test.ts).
    expect(saves()[0]).not.toHaveProperty("hold_until");
    await press("Undo Pee");
    expect(b.state.outbox).toEqual([]);
  });
  it("deletes it once its request has begun, since the API may have it", async () => {
    const b = setup();
    await mount();
    await press("Diaper");
    await press("Pee");
    b.state = { ...b.state, outbox: b.state.outbox.map((m: Mutation) => ({ ...m, sent: true })) };
    await press("Undo Pee");
    expect(b.state.outbox.map((m: Mutation) => m.type)).toEqual(["save", "delete"]);
    expect(b.state.outbox[1]).toMatchObject({ type: "delete", record: { id: saves()[0].record.id } });
  });
  it("sends every one-tap start at once: a feed side and a sleep", async () => {
    setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    await press("Sleep");
    await press("Start");
    expect(saves().map((m) => [m.record.kind, m.held_create, m.hold_until])).toEqual([["feeding", true, undefined], ["sleep", true, undefined]]);
  });
  it("keeps Undo on screen as long as before: 8 seconds, counted again when she changes something", async () => {
    setup();
    await mount();
    await press("Diaper");
    await press("Poo");
    await act(async () => { vi.advanceTimersByTime(5000); });
    await press("Yellow");
    await act(async () => { await vi.advanceTimersByTimeAsync(7900); });
    expect(undoShowing("Poo")).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await refresh();
    expect(undoShowing("Poo")).toBe(false);
    expect(saves()[0]).not.toHaveProperty("hold_until");
  });
  it("gives VoiceOver the same 20 seconds and the same announcement, though the log has already gone", async () => {
    scope.reader = true;
    setup();
    await mount();
    await press("Diaper");
    await press("Pee");
    expect(scope.announced).toContain("Pee saved. Undo available.");
    expect(saves()[0]).not.toHaveProperty("hold_until");
    await act(async () => { await vi.advanceTimersByTimeAsync(19_900); });
    expect(undoShowing("Pee")).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    await refresh();
    expect(undoShowing("Pee")).toBe(false);
  });
  it("still holds what ends something: a feed's Done waits as long as Undo shows, VoiceOver's too", async () => {
    scope.reader = true;
    setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    expect(saves()[0]).not.toHaveProperty("hold_until");
    await press("Done");
    expect(Date.parse(feedActions()[0].hold_until!) - Date.now()).toBe(undoWindow(true));
  });
});

describe("nothing on the saved row answers the second tap of a double tap", () => {
  const undoNode = () => targets().find((n) => String(n.props.accessibilityLabel).startsWith("Undo"))!;
  const running = async () => { const b = setup(); await mount(); await press("Breastfeed"); await press("Left"); return b; };

  it("its words don't open Edit, and its time chip doesn't open, for 350 ms", async () => {
    scope.settle = 350;
    await running();
    await press("Done");
    vi.mocked(router.push).mockClear();
    const words = () => targets().find((n) => String(n.props.accessibilityLabel).startsWith("Saved: Breastfeeding"))!;
    await act(async () => words().props.onPress());
    expect(router.push).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(350); });
    await act(async () => words().props.onPress());
    expect(router.push).toHaveBeenCalledOnce();
    await press("Diaper");
    await press("Pee");
    await press("Change time");
    expect(target("15 min ago")).toBeUndefined();
    await act(async () => { vi.advanceTimersByTime(350); });
    await press("Change time");
    expect(target("15 min ago")).toBeDefined();
  });

  it("keeps Undo a full clearance from the words after Done, with no time on the row", async () => {
    scope.width = 440;
    await running();
    await press("Done");
    expect(undoNode().props.style.marginLeft + undoNode().parent!.props.style.gap).toBeGreaterThanOrEqual(16);
  });
});

describe("It ended at…, saved once", () => {
  const overdue = async () => {
    const b = setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    vi.setSystemTime(start.getTime() + runningLimit);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await refresh();
    const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
    await act(async () => button("It ended at…").props.onPress());
    return { b, button };
  };
  it("queues one finish from a double tap on Save end time", async () => {
    const { button } = await overdue();
    const save = button("Save end time");
    await act(async () => { void save.props.onPress(); void save.props.onPress(); });
    expect(feedActions()).toHaveLength(1);
  });
  it("starts Undo's time when its toast shows, after a slow write, and holds the finish that long too", async () => {
    const { b, button } = await overdue();
    b.queue.mockImplementationOnce(async (m: Mutation) => { vi.setSystemTime(Date.now() + 5000); b.state = { ...b.state, outbox: [...b.state.outbox, m] }; });
    await act(async () => button("Save end time").props.onPress());
    const action = scope.toast.mock.calls.at(-1)![1];
    expect(action.until).toBe(Date.now() + 8000);
    expect(Date.parse(feedActions()[0].hold_until!)).toBe(action.until + 500);
  });
});

describe("a new log kept open while she changes it", () => {
  it("keeps Undo while she writes a note, though the log itself has already gone", async () => {
    setup();
    await mount();
    await press("Diaper");
    await press("Poo");
    await openDetails();
    const note = renderer!.root.findAll((n) => String(n.type) === "TextInput").find((n) => n.props.accessibilityLabel === "Add a note")!;
    await act(async () => note.props.onFocus());
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(target("Undo Poo")).toBeDefined();
    expect(saves()[0]).not.toHaveProperty("hold_until");
  });
  it("keeps Undo while she chooses a time, past 30 seconds", async () => {
    setup();
    await mount();
    await press("Diaper");
    await press("Pee");
    await press("Change time");
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
    expect(target("Undo Pee")).toBeDefined();
  });
});

describe("Ended earlier… at the hour", () => {
  it("stays open with the time she'd chosen when the card turns into Still feeding?", async () => {
    setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    vi.setSystemTime(start.getTime() + 50 * 60_000);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await refresh();
    const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
    await act(async () => button("Ended earlier…").props.onPress());
    const picker = () => renderer!.root.findAll((node) => String(node.type) === "DateField")[0];
    const chosen = new Date(start.getTime() + 12 * 60_000).toISOString();
    await act(async () => picker().props.onChange(chosen));
    vi.setSystemTime(start.getTime() + runningLimit + 60_000);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await refresh();
    expect(texts()).toContain("Still feeding?");
    expect(button("Save end time")).toBeDefined();
    expect(picker().props.value).toBe(chosen);
  });
});

describe("a running sleep's start, moved from its card", () => {
  it("never moves past now, even when a later time is picked", async () => {
    setup();
    await mount();
    await press("Sleep");
    await press("Start");
    await act(async () => { vi.advanceTimersByTime(9000); });
    await refresh();
    await act(async () => targets().find((n) => /^Change time, since/.test(n.props.accessibilityLabel))!.props.onPress());
    await refresh();
    await press("Pick a time");
    const picker = renderer!.root.findAll((node) => String(node.type) === "DateField").at(-1)!;
    await act(async () => picker.props.onChange(new Date(Date.now() + 60 * 60_000).toISOString()));
    expect(lastSave()).toMatchObject({ kind: "sleep", occurred_at: new Date().toISOString() });
  });
});

describe("with the provider's render-time state, as on a phone", () => {
  it("keeps Undo for as long as she writes its note, well past the first window", async () => {
    scope.snapshots = true;
    setup();
    await mount();
    await press("Diaper");
    await press("Poo");
    await openDetails();
    const note = renderer!.root.findAll((n) => String(n.type) === "TextInput").find((n) => n.props.accessibilityLabel === "Add a note")!;
    await act(async () => note.props.onFocus());
    for (let second = 0; second < 40; second += 2) {
      // Still writing: a word every ten seconds.
      if (second % 10 === 0) await act(async () => renderer!.root.findAll((n) => String(n.type) === "TextInput").find((n) => n.props.accessibilityLabel === "Add a note")!.props.onChangeText(`word ${second}`));
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(target("Undo Poo")).toBeDefined();
    }
  });
  it("offers no Undo on a Done once leaving the app has sent it", async () => {
    scope.snapshots = true;
    const b = setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    await press("Done");
    expect(targets().some((n) => String(n.props.accessibilityLabel).startsWith("Undo Breastfeeding"))).toBe(true);
    // What leaving the app does to it (`withHeldReleased`).
    b.state = { ...b.state, outbox: b.state.outbox.map((m: Mutation) => (m.type === "feed_action" ? { ...m, hold_until: new Date().toISOString() } : m)) };
    await refresh();
    expect(targets().some((n) => String(n.props.accessibilityLabel).startsWith("Undo"))).toBe(false);
  });
});

describe("a log kept open, and she leaves", () => {
  // Each runs once: a blur that ran doesn't run again on unmount.
  const leave = () => act(async () => { const blurs = [...scope.blurs]; scope.blurs.clear(); blurs.forEach((blur) => blur()); });
  it("closes the time choices when she leaves the screen with them open", async () => {
    setup();
    await mount();
    await press("Diaper");
    await press("Pee");
    await press("Change time");
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await leave();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(target("15 min ago")).toBeUndefined();
  });
  it("sends what she wrote when she taps its words to fix it, so Edit opens on it", async () => {
    const b = setup();
    await mount();
    await press("Diaper");
    await press("Poo");
    await openDetails();
    const note = () => renderer!.root.findAll((n) => String(n.type) === "TextInput").find((n) => n.props.accessibilityLabel === "Add a note")!;
    await act(async () => note().props.onFocus());
    await act(async () => note().props.onChangeText("seedy"));
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    const fix = targets().find((n) => String(n.props.accessibilityLabel).startsWith("Saved: Poo"))!;
    await act(async () => fix.props.onPress());
    expect(router.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { id: saves()[0].record.id } });
    expect(pendingRecords(b.state)[0].body).toBe("seedy");
  });
});

describe("round 5: what leaving, Undo and fixing send", () => {
  const note = () => renderer!.root.findAll((n) => String(n.type) === "TextInput").find((n) => n.props.accessibilityLabel === "Add a note")!;
  it("sends no note when she types one and then undoes the log, though the row's screen effect cleans up as it goes", async () => {
    const b = setup();
    await mount();
    await press("Diaper");
    await press("Poo");
    await openDetails();
    // The log has already reached the other phone, so Undo deletes it.
    b.state = { ...b.state, outbox: b.state.outbox.map((m: Mutation) => ({ ...m, sent: true })) };
    await act(async () => note().props.onFocus());
    await act(async () => note().props.onChangeText("Never mind"));
    // The delete's write lands a moment later, so the row is gone (and cleans up) before it does, as on a phone.
    const commit = b.commit.getMockImplementation()!;
    b.commit.mockImplementation(async (change: (state: DeviceState) => DeviceState) => { await new Promise((done) => setTimeout(done, 50)); await commit(change); });
    const undo = target("Undo Poo")!;
    await act(async () => { void undo.props.onPress(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(b.state.outbox.map((m: Mutation) => m.type)).toEqual(["save", "delete"]);
  });
  it("opens Edit only once the note she wrote is written, with a write that lands a moment later, and once for a double tap", async () => {
    const b = setup(), commit = b.commit.getMockImplementation()!;
    await mount();
    await press("Diaper");
    await press("Poo");
    await openDetails();
    await act(async () => note().props.onFocus());
    await act(async () => note().props.onChangeText("seedy"));
    b.commit.mockImplementation(async (change: (state: DeviceState) => DeviceState) => { await Promise.resolve(); await Promise.resolve(); await commit(change); });
    const opened: (string | undefined)[] = [];
    vi.mocked(router.push).mockImplementation((() => { opened.push(pendingRecords(b.state)[0].body); }) as never);
    const fix = targets().find((n) => String(n.props.accessibilityLabel).startsWith("Saved: Poo"))!;
    await act(async () => { void fix.props.onPress(); void fix.props.onPress(); await vi.advanceTimersByTimeAsync(0); });
    expect(opened).toEqual(["seedy"]);
    vi.mocked(router.push).mockReset();
  });
  it("opens Edit anyway after 3 seconds when what it writes first never settles, and the row's Undo goes with it (#946, E2 review)", async () => {
    const b = setup();
    await mount();
    await press("Diaper");
    await press("Poo");
    await openDetails();
    await act(async () => note().props.onFocus());
    await act(async () => note().props.onChangeText("seedy"));
    // A vault or keychain promise that never answers.
    b.commit.mockImplementation(() => new Promise<void>(() => undefined));
    vi.mocked(router.push).mockClear();
    const fix = targets().find((n) => String(n.props.accessibilityLabel).startsWith("Saved: Poo"))!;
    await act(async () => { void fix.props.onPress(); await vi.advanceTimersByTimeAsync(2900); });
    expect(router.push).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(router.push).toHaveBeenCalledOnce();
    expect(router.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { id: saves()[0].record.id } });
    // Edit is open on it, so the row has gone: back from Edit, no Undo is left to delete what she changed there.
    await refresh();
    expect(target("Undo Poo")).toBeUndefined();
    expect(targets().find((n) => String(n.props.accessibilityLabel).startsWith("Saved: Poo"))).toBeUndefined();
  });
  it("doesn't open Edit when the row goes away while Tap to fix is still writing (#946)", async () => {
    const b = setup();
    await mount();
    await press("Diaper");
    await press("Poo");
    await openDetails();
    await act(async () => note().props.onFocus());
    await act(async () => note().props.onChangeText("seedy"));
    b.commit.mockImplementation(() => new Promise<void>(() => undefined));
    vi.mocked(router.push).mockClear();
    const fix = targets().find((n) => String(n.props.accessibilityLabel).startsWith("Saved: Poo"))!;
    await act(async () => { void fix.props.onPress(); await vi.advanceTimersByTimeAsync(500); });
    await act(async () => { renderer!.unmount(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(router.push).not.toHaveBeenCalled();
  });
  it("doesn't open Edit when she taps Undo while Tap to fix is still writing (#946)", async () => {
    const b = setup(), commit = b.commit.getMockImplementation()!;
    await mount();
    await press("Diaper");
    await press("Poo");
    await openDetails();
    await act(async () => note().props.onFocus());
    await act(async () => note().props.onChangeText("seedy"));
    b.commit.mockImplementation(async (change: (state: DeviceState) => DeviceState) => { await new Promise((done) => setTimeout(done, 50)); await commit(change); });
    vi.mocked(router.push).mockClear();
    const fix = targets().find((n) => String(n.props.accessibilityLabel).startsWith("Saved: Poo"))!, undo = target("Undo Poo")!;
    await act(async () => { void fix.props.onPress(); void undo.props.onPress(); await vi.advanceTimersByTimeAsync(500); });
    expect(router.push).not.toHaveBeenCalled();
    expect(saves()).toHaveLength(0);
  });
  it("doesn't open Edit when she taps × while Tap to fix is still writing, though the row stays in its place (Neon, #1343)", async () => {
    const b = setup(), commit = b.commit.getMockImplementation()!;
    await mount();
    await press("Diaper");
    await press("Poo");
    await openDetails();
    await act(async () => note().props.onFocus());
    await act(async () => note().props.onChangeText("seedy"));
    b.commit.mockImplementation(async (change: (state: DeviceState) => DeviceState) => { await new Promise((done) => setTimeout(done, 50)); await commit(change); });
    vi.mocked(router.push).mockClear();
    const fix = targets().find((n) => String(n.props.accessibilityLabel).startsWith("Saved: Poo"))!, close = target("Dismiss")!;
    await act(async () => { void fix.props.onPress(); close.props.onPress(); await vi.advanceTimersByTimeAsync(500); });
    // Inline, the row keeps its place (faded, still mounted) so the tiles under it don't move.
    const row = renderer!.root.findAll((n) => String(n.type) === "AnimatedView")[0];
    expect(row.props.pointerEvents).toBe("none");
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(router.push).not.toHaveBeenCalled();
    // The diaper and its note stay.
    expect(pendingRecords(b.state)).toHaveLength(1);
    expect(pendingRecords(b.state)[0].body).toBe("seedy");
  });
  describe("a × with a note still to send (CodeRabbit, #1343)", () => {
    const row = () => renderer!.root.findAll((n) => String(n.type) === "AnimatedView")[0];
    const notes = (b: ReturnType<typeof setup>) => b.state.outbox.filter((m) => m.type === "save" && m.record.body === "seedy");
    async function typed() {
      const b = setup(), commit = b.commit.getMockImplementation()!;
      await mount();
      await press("Diaper");
      await press("Poo");
      await openDetails();
      await act(async () => note().props.onFocus());
      await act(async () => note().props.onChangeText("seedy"));
      return { b, commit };
    }
    it("goes only once the phone has kept the note, and a second × while it writes writes nothing more", async () => {
      const { b, commit } = await typed();
      b.commit.mockImplementation(async (change: (state: DeviceState) => DeviceState) => { await new Promise((done) => setTimeout(done, 50)); await commit(change); });
      const close = target("Dismiss")!;
      await act(async () => { void close.props.onPress(); void close.props.onPress(); await vi.advanceTimersByTimeAsync(10); });
      // Still writing: the row is still there, open.
      expect(row().props.pointerEvents).toBeUndefined();
      expect(target("Dismiss")).toBeDefined();
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(100); });
      expect(row().props.pointerEvents).toBe("none");
      expect(pendingRecords(b.state)).toHaveLength(1);
      expect(pendingRecords(b.state)[0].body).toBe("seedy");
      // One write of the note for all three taps (and the blur that put the keyboard away).
      expect(b.commit).toHaveBeenCalledTimes(1);
      expect(notes(b)).toHaveLength(1);
    });
    it("stays open with what she wrote when the note can't be kept, then goes once it can; Undo stays done with", async () => {
      const { b, commit } = await typed();
      b.commit.mockImplementation(async () => { throw new Error("The phone is locked."); });
      scope.toast.mockClear();
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(0); });
      expect(scope.toast).toHaveBeenCalled();
      // Open, her words still in the box to edit, and it doesn't fade while it waits.
      expect(row().props.pointerEvents).toBeUndefined();
      expect(note().props.value).toBe("seedy");
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(row().props.pointerEvents).toBeUndefined();
      expect(target("Dismiss")).toBeDefined();
      // Undo stays where it was, dimmed, and does nothing: her × kept the entry.
      const undo = target("Undo Poo")!;
      expect(undo.props).toMatchObject({ disabled: true, accessibilityState: { disabled: true } });
      await act(async () => { undo.props.onPress(); });
      expect(pendingRecords(b.state)).toHaveLength(1);
      // She can still change the note, and the next × sends that.
      await act(async () => note().props.onChangeText("seedy, after the bath"));
      b.commit.mockImplementation(commit);
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(0); });
      expect(row().props.pointerEvents).toBe("none");
      expect(pendingRecords(b.state)).toHaveLength(1);
      expect(pendingRecords(b.state)[0].body).toBe("seedy, after the bath");
    });
    /** As on a phone: putting the keyboard away blurs the box a frame later, not in the same call. */
    const blurLater = () => { scope.onKeyboardDismiss = () => { setTimeout(() => { note().props.onBlur(); }, 16); }; };
    it("makes no second write or toast when the blur lands after a × that failed fast, and doesn't fade (Neon round 3)", async () => {
      const { b } = await typed();
      blurLater();
      b.commit.mockImplementation(async () => { throw new Error("The phone is locked."); });
      scope.toast.mockClear();
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(b.commit).toHaveBeenCalledTimes(1);
      expect(scope.toast).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(row().props.pointerEvents).toBeUndefined();
      expect(note().props.value).toBe("seedy");
    });
    it("stays while a write takes longer than 8 s, says so after 3 s, and a × then writes it afresh (Neon round 3)", async () => {
      const { b, commit } = await typed();
      blurLater();
      // The first write answers only after 10 s.
      b.commit.mockImplementationOnce(async (change: (state: DeviceState) => DeviceState) => { await new Promise((done) => setTimeout(done, 10_000)); await commit(change); });
      scope.toast.mockClear();
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(20); });
      expect(b.commit).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(scope.toast).toHaveBeenCalledWith("Your note isn't saved yet. Tap × to try again.");
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      // Past 8 s and past the late write: still open, still hers, × working again.
      expect(row().props.pointerEvents).toBeUndefined();
      expect(note().props.value).toBe("seedy");
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(0); });
      expect(b.commit).toHaveBeenCalledTimes(2);
      expect(row().props.pointerEvents).toBe("none");
      expect(pendingRecords(b.state)[0].body).toBe("seedy");
    });
    it("frees the row from a write that never answers, and a × then writes it afresh (Neon round 3)", async () => {
      const { b, commit } = await typed();
      b.commit.mockImplementationOnce(() => new Promise<void>(() => undefined));
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(3000); });
      expect(row().props.pointerEvents).toBeUndefined();
      // Tap to fix and the time answer again.
      await act(async () => { target("Change time")!.props.onPress(); });
      expect(target("Change time")!.props.accessibilityState).toMatchObject({ expanded: true });
      await act(async () => { target("Change time")!.props.onPress(); });
      b.commit.mockImplementation(commit);
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(0); });
      expect(row().props.pointerEvents).toBe("none");
      expect(pendingRecords(b.state)[0].body).toBe("seedy");
    });
    it("sends what she typed while the × was writing before it goes (Neon round 3)", async () => {
      const { b, commit } = await typed();
      b.commit.mockImplementation(async (change: (state: DeviceState) => DeviceState) => { await new Promise((done) => setTimeout(done, 50)); await commit(change); });
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(10); });
      // Autocorrect lands, or she keeps typing, while "seedy" is being written.
      await act(async () => note().props.onChangeText("seedy, then runny"));
      await act(async () => { await vi.advanceTimersByTimeAsync(60); });
      expect(row().props.pointerEvents).toBeUndefined();
      await act(async () => { await vi.advanceTimersByTimeAsync(60); });
      expect(row().props.pointerEvents).toBe("none");
      expect(pendingRecords(b.state)[0].body).toBe("seedy, then runny");
    });
    it("doesn't fade when the note's own blur couldn't keep it, without any ×, and doesn't retry it on the next blur (Neon round 3)", async () => {
      const { b } = await typed();
      b.commit.mockImplementation(async () => { throw new Error("The phone is locked."); });
      scope.toast.mockClear();
      await act(async () => { note().props.onBlur(); await vi.advanceTimersByTimeAsync(0); });
      await act(async () => { note().props.onFocus(); note().props.onBlur(); await vi.advanceTimersByTimeAsync(0); });
      expect(b.commit).toHaveBeenCalledTimes(1);
      expect(scope.toast).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(row().props.pointerEvents).toBeUndefined();
      expect(note().props.value).toBe("seedy");
    });
    it("keeps what she typed when another panel opens over it, and stays until it's sent (Neon round 3)", async () => {
      await typed();
      await press("Breastfeed");
      expect(note()).toBeUndefined();
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      await press("Breastfeed");
      expect(note().props.value).toBe("seedy");
    });
    it("writes no note for a log she undid, when the box blurs after Undo (Neon rounds 3 and 4)", async () => {
      const { b, commit } = await typed();
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      // Undo's own write, queued first, removes the entry, so a note write after it would change nothing it can see.
      // What's counted is the writes: Undo's take-back is the only one.
      const after: DeviceState[] = [];
      b.commit.mockImplementation(async (change: (state: DeviceState) => DeviceState) => { await commit(change); after.push(b.state); });
      // The blur Undo's tap brings lands on the box as it goes: it sends nothing for the undone entry.
      const box = note();
      await act(async () => { target("Undo Poo")!.props.onPress(); box.props.onBlur(); await vi.advanceTimersByTimeAsync(30_000); });
      expect(after).toHaveLength(1);
      expect(pendingRecords(after[0])).toHaveLength(0);
    });
    /** A first note write that answers after `wait`; every later one at once, in order behind it, as the account's do. */
    function slowFirst(b: ReturnType<typeof setup>, commit: (change: (state: DeviceState) => DeviceState) => Promise<void>, wait: number) {
      let line: Promise<unknown> = Promise.resolve(), slow = true;
      b.commit.mockImplementation((change: (state: DeviceState) => DeviceState) => {
        const delay = slow ? wait : 0;
        slow = false;
        const next = line.then(() => new Promise((done) => setTimeout(done, delay))).then(() => commit(change));
        line = next.catch(() => undefined);
        return next;
      });
    }
    it("closes with the note as she left it when she empties it while it writes, then taps × (Neon round 5)", async () => {
      const { b, commit } = await typed();
      blurLater();
      slowFirst(b, commit, 1000);
      await act(async () => { note().props.onBlur(); await vi.advanceTimersByTimeAsync(10); });
      await act(async () => note().props.onChangeText(""));
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(2000); });
      expect(row().props.pointerEvents).toBe("none");
      expect(pendingRecords(b.state)[0].body).toBe("");
    });
    it("keeps the note as she left it when she empties it while it writes and logs something else (Neon round 5)", async () => {
      const { b, commit } = await typed();
      slowFirst(b, commit, 1000);
      await act(async () => { note().props.onBlur(); await vi.advanceTimersByTimeAsync(10); });
      await act(async () => note().props.onChangeText(""));
      await press("Diaper");
      await press("Pee");
      await openDetails();
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      // The Poo and the Pee, neither with the words she took out.
      expect(pendingRecords(b.state).map((r) => r.body)).toEqual(["", ""]);
    });
    it("writes an emptied note after an older one landed and the newer failed (Neon round 5)", async () => {
      const { b, commit } = await typed();
      blurLater();
      // "seedy" lands slowly; the change after it can't be kept.
      let line: Promise<unknown> = Promise.resolve(), n = 0;
      b.commit.mockImplementation((change: (state: DeviceState) => DeviceState) => {
        const mine = n++;
        const next = line.then(() => new Promise((done) => setTimeout(done, mine === 0 ? 1000 : 0))).then(() => {
          if (mine === 1) throw new Error("The phone is locked.");
          return commit(change);
        });
        line = next.catch(() => undefined);
        return next;
      });
      await act(async () => { note().props.onBlur(); await vi.advanceTimersByTimeAsync(10); });
      await act(async () => { note().props.onFocus(); note().props.onChangeText("seedy, then runny"); note().props.onBlur(); await vi.advanceTimersByTimeAsync(2000); });
      expect(pendingRecords(b.state)[0].body).toBe("seedy");
      await act(async () => { note().props.onFocus(); note().props.onChangeText(""); });
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(100); });
      expect(row().props.pointerEvents).toBe("none");
      expect(pendingRecords(b.state)[0].body).toBe("");
    });
    it.each(["Saved: Poo", "Add photo"])("stays open with her note when %s can't keep it first, says so once, and opens Edit on a retry (Neon rounds 5 and 6)", async (label) => {
      // In the dock the row would go as Edit opens, rather than fading in its place.
      scope.thumbReach = true;
      vi.mocked(router.push).mockClear();
      const { b, commit } = await typed();
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      b.commit.mockImplementation(async () => { throw new Error("The phone is locked."); });
      scope.toast.mockClear();
      await act(async () => { target(label)!.props.onPress(); await vi.advanceTimersByTimeAsync(3500); });
      expect(router.push).not.toHaveBeenCalled();
      expect(b.commit).toHaveBeenCalledTimes(1);
      expect(scope.toast).toHaveBeenCalledTimes(1);
      expect(note().props.value).toBe("seedy");
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(target(label)).toBeDefined();
      // The phone can keep it now: the next tap writes it, then opens Edit.
      b.commit.mockImplementation(commit);
      await act(async () => { target(label)!.props.onPress(); await vi.advanceTimersByTimeAsync(0); });
      expect(router.push).toHaveBeenCalledTimes(1);
      expect(pendingRecords(b.state)[0].body).toBe("seedy");
    });
    it("writes a texture note typed after Other was tapped off and on while × was writing (Neon round 6)", async () => {
      const b = setup(), commit = b.commit.getMockImplementation()!;
      blurLater();
      await mount();
      await press("Diaper");
      await press("Poo");
      await openDetails();
      const texture = () => renderer!.root.findAll((n) => String(n.type) === "View" && n.props.accessibilityLabel === "Texture")[0];
      const other = () => texture().findAll((n) => String(n.type) === "Pressable").find((n) => n.props.accessibilityLabel === "Other")!;
      const box = () => renderer!.root.findAll((n) => String(n.type) === "TextInput" && n.props.accessibilityLabel === "Texture note")[0];
      await act(async () => other().props.onPress());
      await refresh();
      await act(async () => { box().props.onFocus(); box().props.onChangeText("lumpy"); });
      slowFirst(b, commit, 1000);
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(10); });
      // Other off, then on again, while "lumpy" writes; then other words.
      await act(async () => other().props.onPress());
      await refresh();
      if (!box()) { await act(async () => other().props.onPress()); await refresh(); }
      await act(async () => box().props.onChangeText("mucusy"));
      scope.toast.mockClear();
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      await refresh();
      // It went with what she last wrote, or it stayed and said why: never quietly neither.
      expect(row().props.pointerEvents).toBe("none");
      expect(pendingRecords(b.state)[0].data).toMatchObject({ texture: "other", texture_note: "mucusy" });
    });
    it("fades as usual once another panel has come and gone over a note box she'd only focused (Neon round 4)", async () => {
      setup();
      await mount();
      await press("Diaper");
      await press("Poo");
      await openDetails();
      await act(async () => note().props.onFocus());
      // Breastfeed hides the box with no blur, then closes again.
      await press("Breastfeed");
      await press("Breastfeed");
      expect(target("Undo Poo")).toBeDefined();
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(target("Undo Poo")).toBeUndefined();
    });
    it("writes, after the slow write it gave up on, a note she then emptied (Neon round 4)", async () => {
      const { b, commit } = await typed();
      // Writes queue in order, as the account's do: a later one lands after an earlier one, however slow.
      let line: Promise<unknown> = Promise.resolve(), slow = true;
      b.commit.mockImplementation((change: (state: DeviceState) => DeviceState) => {
        const wait = slow ? 4000 : 0;
        slow = false;
        const next = line.then(() => new Promise((done) => setTimeout(done, wait))).then(() => commit(change));
        line = next.catch(() => undefined);
        return next;
      });
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(3000); });
      expect(scope.toast).toHaveBeenCalledWith("Your note isn't saved yet. Tap × to try again.");
      await act(async () => note().props.onChangeText(""));
      // Her × now waits behind that write, then writes the empty note after it.
      await act(async () => { void target("Dismiss")!.props.onPress(); await vi.advanceTimersByTimeAsync(2000); });
      expect(row().props.pointerEvents).toBe("none");
      expect(pendingRecords(b.state)[0].body).toBe("");
    });
    it("tries a failed note once more as the row goes for a new log, and when she presses Done (Neon round 4)", async () => {
      const { b, commit } = await typed();
      b.commit.mockImplementation(async () => { throw new Error("The phone is locked."); });
      await act(async () => { note().props.onBlur(); await vi.advanceTimersByTimeAsync(0); });
      expect(b.commit).toHaveBeenCalledTimes(1);
      // Done, without changing a word, tries again.
      await act(async () => { note().props.onSubmitEditing(); note().props.onBlur(); await vi.advanceTimersByTimeAsync(0); });
      expect(b.commit).toHaveBeenCalledTimes(2);
      // The phone can keep it now, and a new log takes the row's place.
      b.commit.mockImplementation(commit);
      await press("Diaper");
      await press("Pee");
      await openDetails();
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(b.state.outbox.some((m) => m.type === "save" && m.record.body === "seedy")).toBe(true);
    });
    it("says it saved once, not again as she writes its note (Neon round 4)", async () => {
      scope.reader = true;
      await typed();
      await act(async () => note().props.onChangeText("seedy, after"));
      await act(async () => { note().props.onBlur(); await vi.advanceTimersByTimeAsync(0); });
      await act(async () => note().props.onFocus());
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(scope.announced.filter((text) => text.startsWith("Poo saved"))).toHaveLength(1);
    });
    it("opens no time choices from a tap on the time while the × is writing (Neon, #1343)", async () => {
      const { b, commit } = await typed();
      b.commit.mockImplementation(async (change: (state: DeviceState) => DeviceState) => { await new Promise((done) => setTimeout(done, 50)); await commit(change); });
      const chip = target("Change time")!;
      await act(async () => { void target("Dismiss")!.props.onPress(); chip.props.onPress(); await vi.advanceTimersByTimeAsync(0); });
      expect(target("Change time")!.props.accessibilityState).toMatchObject({ expanded: false });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    });
  });
});

describe("a Switch never pushes down the card it was tapped on (UI-07)", () => {
  it("keeps Juniper’s inline timer in place and holds the save row after it fades at normal text size", async () => {
    const b = setup(), juniper = { id: "older", name: "Juniper", revision: 1, birth_date: "2019-11-01" };
    b.state.bootstrap!.children = [juniper];
    const at = new Date(start.getTime() - 60_000).toISOString();
    b.state.records = [{ ...breast("feed", "left", at), child_id: juniper.id,
      data: { method: "breast", actions: [{ id: "start", action: "start", side: "left", at }] } }];
    const draw = () => <QuickLog child={juniper} rows={pendingRecords(b.state)} now={new Date()} />;
    await act(async () => { renderer = create(draw()); });

    const switchSide = () => target("Switch to Left") ?? target("Switch to Right");
    await expectNothingAboveMoves(renderer!, switchSide, async () => {
      await switchSide()!.props.onPress();
      renderer!.update(draw());
    });
    expect(target("Undo Switched to Right")).toBeDefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(undoWindow(false) + 1000); });
    expect(target("Undo Switched to Right")).toBeUndefined();
    expect(renderer!.root.findAll((node) => String(node.type) === "AnimatedView" && node.props.accessibilityElementsHidden)).toHaveLength(1);
  });
  /** Labels of the status's taps in order, top to bottom, inside `root`. */
  const order = (root: { findAll: (match: (n: any) => boolean) => any[] }) => root.findAll((n) => String(n.type) === "Pressable").map((n) => String(n.props.accessibilityLabel));
  const before = (labels: string[], first: RegExp, second: RegExp) => labels.findIndex((l) => first.test(l)) < labels.findIndex((l) => second.test(l));
  it.each([["the large-text lead", true], ["an inline log at large text", false]])("in %s, what saved goes under the running card", async (_, docked) => {
    scope.thumbReach = docked; scope.fontScale = 1.6;
    setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    const area = () => docked ? renderer!.root.find((n) => n.props.testID === "today-content") : renderer!.root;
    // Nothing above the card it's about to be tapped on.
    const card = () => order(area()).findIndex((l) => /^Feeding, left side/.test(l) || /^Feeding, right side/.test(l));
    const above = order(area()).slice(0, card()).filter((l) => !/^Undo Left|^Saved: Left/.test(l));
    vi.setSystemTime(start.getTime() + 60_000);
    await press("Switch to Right");
    expect(target("Undo Switched to Right")).toBeDefined();
    expect(order(area()).slice(0, card())).toEqual(above);
    expect(before(order(area()), /^Feeding, right side/, /^Undo Switched to Right/)).toBe(true);
  });
  it.each([3, 65])("keeps the same controls above Pause and Resume at %i active minutes", async (minutes) => {
    scope.fontScale = 1.6;
    setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    vi.setSystemTime(start.getTime() + minutes * 60_000);
    await act(async () => { vi.advanceTimersByTime(1000); });
    const toggle = () => target("Pause") ?? target("Resume");
    await expectNothingAboveMoves(renderer!, toggle, () => press("Pause"));
    expect(target("Resume")).toBeDefined();
    vi.setSystemTime(Date.now() + 60_000);
    await expectNothingAboveMoves(renderer!, toggle, () => press("Resume"));
    expect(target("Pause")).toBeDefined();
  });
  it("keeps the sides so far to one line on the card, so a second Switch can't grow it and push Switch down", async () => {
    scope.fontScale = 2;
    setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    for (const [minute, side] of [[1, "Right"], [2, "Left"], [3, "Right"]] as const) {
      vi.setSystemTime(start.getTime() + minute * 60_000);
      await press(`Switch to ${side}`);
    }
    const eyebrow = renderer!.root.findAll((n) => String(n.type) === "Text" && /^Feeding · /.test(String([n.props.children].flat().join(""))));
    expect(eyebrow).toHaveLength(1);
    expect(eyebrow[0].props.numberOfLines).toBe(1);
  });
  it("docked at the bottom at everyday sizes, what saved stays over the card, which the footer anchors", async () => {
    scope.thumbReach = true; scope.fontScale = 1;
    setup();
    await mount();
    await press("Breastfeed");
    await press("Left");
    vi.setSystemTime(start.getTime() + 60_000);
    await press("Switch to Right");
    expect(before(order(renderer!.root.find((n) => n.props.testID === "today-dock")), /^Undo Switched to Right/, /^Feeding, right side/)).toBe(true);
  });
});

describe("a panel's times and notes never move what she's reaching for (UI-07, #1009)", () => {
  const chip = () => targets().find((n) => String(n.props.accessibilityLabel).startsWith("Change time"))!;
  const order = (label: string) => targets().findIndex((n) => n.props.accessibilityLabel === label);
  it("on a page that reads down, the times open under the sides, so Left stays where it was", async () => {
    setup();
    await mount();
    await press("Breastfeed");
    await expectNothingAboveMoves(renderer!, () => target("Left"), () => chip().props.onPress());
    expect(order("5 min ago")).toBeGreaterThan(order("Both"));
  });
  it("in a dock that grows upward, they open over the sides, which stay on the dock's edge", async () => {
    setup();
    await act(async () => { renderer = create(<QuickLog child={child} rows={[]} now={new Date()} docked />); });
    await act(async () => { target("Breastfeed")!.props.onPress(); });
    await act(async () => { chip().props.onPress(); });
    expect(order("5 min ago")).toBeGreaterThanOrEqual(0);
    expect(order("5 min ago")).toBeLessThan(order("Left"));
  });
  it("Same as last time keeps its line when a step takes it away, so the milks don't move up", async () => {
    const rows = [bottle("last", { amount: 2.5, unit: "oz", contents: "formula" })];
    setup();
    await mount(rows);
    await press("Bottle", rows);
    const note = () => renderer!.root.findAll((n) => String(n.type) === "Text" && n.props.style?.position === "absolute").map((n) => n.props.children);
    expect(note()).toEqual(["Same as last time"]);
    await expectNothingAboveMoves(renderer!, () => target("Save formula"), () => press("More", rows));
    expect(note()).toEqual(["Tap the number to type it"]);
  });
  it("in large text the unit sits under the number, so a step to a wider number can't wrap it there", async () => {
    scope.fontScale = 2;
    setup();
    await mount();
    await press("Bottle");
    const row = () => renderer!.root.findAll((n) => String(n.type) === "View" && n.props.style?.flexWrap === "wrap" && n.findAll((m) => m.props.accessibilityLabel === "Unit").length > 0).at(-1)!;
    expect(row().props.style.flexDirection).toBe("column");
    await expectNothingAboveMoves(renderer!, () => target("Save formula"), () => press("More"));
    scope.fontScale = 1;
  });
});

it.each([
  ["Breastfeed", ["Left", "Right", "Both"], "Which side?"],
  ["Bottle", ["Save breast milk", "Save formula"], "Bottle"],
  ["Diaper", ["Pee", "Poo", "Both", "Dry"], "Diaper"],
])("at the largest text on an SE, %s's choices keep each word whole and in the panel's first screen (#909)", async (tile, choices, title) => {
  setup();
  scope.fontScale = 3.12; scope.width = 375;
  scope.thumbReach = true;
  await mount();
  await press(tile);
  const text = (word: string) => renderer!.root.findAll((n) => String(n.type) === "Text" && [n.props.children].flat().join("") === word);
  for (const choice of choices) {
    const label = text(choice).at(-1)!;
    expect(label.props.maxFontSizeMultiplier, choice).toBe(twoAcrossTextLimit);
    // Each word of a half-width choice fits its tile on the SE: the panel less its padding and the gap, halved, less the tile's padding.
    const longest = Math.max(...choice.split(" ").map((word) => word.length));
    expect(longest * 0.6 * 18 * twoAcrossTextLimit, choice).toBeLessThanOrEqual((375 - 2 * 16 - 2 * 12 - 8) / 2 - 2 * 6);
  }
  // What sits under them stops growing at the same size, so it stays whole too.
  const under = { Breastfeed: ["Log a finished feed"], Bottle: [], Diaper: ["Add photo & details"] }[tile]!;
  for (const label of under) expect(text(label).at(-1)!.props.maxFontSizeMultiplier, label).toBe(twoAcrossTextLimit);
  // The panel's title no longer fills the first screen and pushes the choices below it.
  const heading = renderer!.root.findAll((n) => String(n.type) === "Text" && [n.props.children].flat()[0] === title)[0];
  expect(heading.props.maxFontSizeMultiplier).toBe(statusTextLimit);
  // The bottle's amount and its line stop growing at the same size, so its milks are in sight too.
  if (tile === "Bottle") {
    const amount = renderer!.root.findAll((n) => String(n.type) === "TextInput" && / (mL|oz)$/.test(n.props.accessibilityLabel ?? ""));
    expect(amount).toHaveLength(1);
    expect(amount[0].props.maxFontSizeMultiplier).toBe(statusTextLimit);
  }
});

describe("a finished breastfeed", () => {
  const minutes = (n: number) => new Date(start.getTime() - n * 60_000).toISOString();
  const button = (title: string) => renderer!.root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
  const words = (type: string) => renderer!.root.findAll((n) => String(n.type) === type).map((n) => plain([n.props.children].flat().join("")));
  const picker = () => renderer!.root.findAll((n) => String(n.type) === "DateField")[0];
  async function open(rows: BabyRecord[] = []) { await mount(rows); await press("Breastfeed", rows); await press("Log a finished feed", rows); }
  async function tapButton(title: string, rows: BabyRecord[] = []) { await act(async () => button(title).props.onPress()); await refresh(rows); }
  async function pick(iso: string, rows: BabyRecord[] = []) { await act(async () => picker().props.onChange(iso)); await refresh(rows); }
  const running = (id: string, childId: string, at: string) => ({ ...breast(id, "left", at), child_id: childId,
    data: { method: "breast", side: "left", state: "running", actions: [{ id: `${id}-a`, action: "start", at, side: "left" }] } }) as BabyRecord;

  it("just finished, Left, 15 minutes: ends now, the start worked out and shown, no timer", async () => {
    const b = setup();
    await open();
    expect(b.state.outbox).toEqual([]);
    expect(button("Save feed").props.disabled).toBe(true);
    await press("Left");
    await press("15 minutes");
    expect(words("Copy")).toContain("Left · 2:45 AM to now · 15 min");
    await tapButton("Save feed");
    expect(saves()).toHaveLength(1);
    expect(lastSave()).toMatchObject({ kind: "feeding", child_id: "baby", occurred_at: minutes(15), data: { method: "breast", side: "left", duration_minutes: 15 } });
    expect(lastSave().data.actions).toBeUndefined();
    expect(targets().some((n) => /^Feeding, left side/.test(String(n.props.accessibilityLabel)))).toBe(false);
    expect(target("Undo Breastfeeding · Left side · 15 min")).toBeDefined();
    expect(b.state.feedTimer).toBeUndefined();
  });

  it("with no length, asks when it started instead of saving zero or inventing a start", async () => {
    setup();
    await open();
    await press("Right");
    expect(button("Save feed").props.disabled).toBe(true);
    expect(words("Notice")).not.toContain("Choose how long it lasted, or when it started.");
    await tapButton("Set when it started");
    await pick(minutes(40));
    expect(words("Copy")).toContain("Length not known: it's saved with its start only, never as zero.");
    await tapButton("Save feed");
    expect(lastSave()).toMatchObject({ occurred_at: minutes(40), data: { method: "breast", side: "right" } });
    expect("duration_minutes" in lastSave().data).toBe(false);
  });

  it("keeps the form scrollable with the keyboard and lets her clear a length after moving the start", async () => {
    setup();
    await open();
    const sheet = renderer!.root.findAll(n => String(n.type) === "KeyboardAvoidingView")[0];
    const scroll = sheet.findAll(n => String(n.type) === "ScrollView")[0];
    expect(scroll.props.keyboardShouldPersistTaps).toBe("handled");
    expect(scroll.findAll(n => n.props.title === "Save feed").length).toBeGreaterThan(0);
    await press("Left");
    await press("10 minutes");
    await tapButton("Set when it started");
    await pick(minutes(3));
    expect(button("Save feed").props.disabled).toBe(true);
    expect(target("10 minutes, would end after now")?.props.disabled).toBe(false);
    await press("10 minutes, would end after now");
    await tapButton("Save feed");
    expect(lastSave().data.duration_minutes).toBeUndefined();
  });

  it("checks the day picked inside the form, including an old feed outside recent care", async () => {
    setup();
    await open();
    await press("Left");
    await tapButton("Set when it started");
    const at = "2026-11-01T02:00:00.000Z";
    historyRead.mockReturnValueOnce({ all: [breast("older", "left", at)], loading: false, error: "", incomplete: false });
    await act(async () => picker().props.onChange(at));
    expect(historyRead).toHaveBeenLastCalledWith(expect.objectContaining({ child: "baby", skip: false,
      occurred_from: "2026-10-30T14:00:00.000Z", occurred_to: "2026-11-02T14:00:00.000Z" }));
    expect(button("Save anyway")).toBeDefined();
  });

  it("from a start she chose, greys a length that would end after now, and takes an exact one typed", async () => {
    setup();
    await open();
    await press("Left");
    await tapButton("Set when it started");
    await pick(minutes(12));
    expect(target("15 minutes, would end after now")?.props.disabled).toBe(true);
    expect(target("10 minutes")?.props.disabled).toBe(false);
    const type = async (text: string) => {
      const field = renderer!.root.findAll((n) => String(n.type) === "TextInput" && n.props.accessibilityLabel === "Minutes, exact")[0];
      await act(async () => field.props.onChangeText(text));
    };
    await type("0");
    expect(words("Notice")).toContain("Enter at least 1 minute, or leave it blank.");
    await type("13");
    expect(words("Notice")).toContain("That would end after now. Choose a shorter length or an earlier start.");
    expect(button("Save feed").props.disabled).toBe(true);
    await type("11");
    expect(words("Copy")).toContain("Left · 2:48 AM to 2:59 AM · 11 min");
    await tapButton("Save feed");
    expect(lastSave()).toMatchObject({ occurred_at: minutes(12), data: { side: "left", duration_minutes: 11 } });
  });

  it("an earlier side opens a finished feed without starting a timer", async () => {
    setup();
    await mount();
    await press("Breastfeed");
    await press("Change time");
    await press("30 min ago");
    await press("Left");
    expect(saves()).toHaveLength(0);
    expect(picker().props.value).toBe(minutes(30));
    await press("Right");
    await press("20 minutes");
    await tapButton("Save feed");
    expect(lastSave()).toMatchObject({ occurred_at: minutes(30), data: { side: "right", duration_minutes: 20 } });
  });

  it("can explicitly start a live timer from an earlier time", async () => {
    setup();
    await mount();
    await press("Breastfeed");
    await press("Change time");
    await press("30 min ago");
    await press("Start left timer");
    expect(lastSave()).toMatchObject({ occurred_at: minutes(30), data: { state: "running", side: "left" } });
  });

  it("calculates a completed feed from two times, keeping the chosen end as the start changes", async () => {
    setup();
    await open();
    await press("Left");
    await tapButton("Set when it started");
    await pick(minutes(35));
    await press("End time");
    expect(button("Save feed").props.disabled).toBe(true);
    const end = () => renderer!.root.findAll(n => String(n.type) === "DateField" && n.props.label === "Ended")[0];
    await act(async () => end().props.onChange(minutes(30)));
    expect(words("Copy")).toContain("Left · 2:25 AM to 2:30 AM · 5 min");
    await pick(minutes(40));
    expect(words("Copy")).toContain("Left · 2:20 AM to 2:30 AM · 10 min");
    await tapButton("Save feed");
    expect(lastSave()).toMatchObject({ occurred_at: minutes(40), data: { side: "left", duration_minutes: 10 } });
    expect(lastSave().data.actions).toBeUndefined();
  });

  it("Both is one total", async () => {
    setup();
    await open();
    await press("Both");
    await press("30 minutes");
    expect(words("Copy")).toContain("How long, both sides together?");
    expect(words("Copy")).toContain("Both · 2:30 AM to now · 30 min total");
    await tapButton("Save feed");
    expect(lastSave().data).toEqual({ method: "breast", side: "both", duration_minutes: 30 });
  });

  it.each(["loading", "offline", "incomplete"])("lets her save across midnight with %s history", async status => {
    vi.setSystemTime(new Date("2026-11-04T14:10:00.000Z"));
    setup();
    await open();
    await press("Left");
    historyRead.mockReturnValueOnce({ all: [], loading: status === "loading", error: status === "offline" ? "offline" : "", incomplete: status === "incomplete" });
    await act(async () => target("30 minutes")!.props.onPress());
    expect(historyRead).toHaveBeenLastCalledWith(expect.objectContaining({ skip: false }));
    expect(button("Save feed").props.disabled).toBe(false);
    if (status !== "loading") expect(words("Notice").join(" ")).toContain("Some feeds may be missing");
    await tapButton("Save feed");
    expect(lastSave().occurred_at).toBe("2026-11-04T13:40:00.000Z");
  });

  it("skips history for a future date", async () => {
    setup();
    await open();
    await press("Left");
    await tapButton("Set when it started");
    await pick("2027-01-01T02:00:00.000Z");
    expect(historyRead).toHaveBeenLastCalledWith(expect.objectContaining({ skip: true }));
    expect(button("Save feed").props.disabled).toBe(true);
  });

  it("across midnight, a feed that just ended starts yesterday", async () => {
    vi.setSystemTime(new Date("2026-11-04T14:10:00.000Z")); // 12:10 AM, Nov 5, in Guam.
    setup();
    await open();
    await press("Left");
    await press("30 minutes");
    expect(words("Copy")).toContain("Left · Yesterday 11:40 PM to now · 30 min");
    await tapButton("Save feed");
    expect(lastSave().occurred_at).toBe("2026-11-04T13:40:00.000Z");
  });

  it("never ends this baby's running feed, and only warns where it overlaps", async () => {
    setup();
    const rows = [running("live", "baby", minutes(10))];
    await mount(rows);
    // The tile says a feed is running; it still opens the sides and the finished feed.
    const tile = targets().find((n) => n.props.accessibilityLabel === "Feeding")!;
    await act(async () => tile.props.onPress());
    await refresh(rows);
    await press("Log a finished feed", rows);
    await press("Left", rows);
    await press("5 minutes", rows);
    // Ending now, it would start after the running feed and become the newest, ending it.
    expect(words("Notice")[0]).toMatch(/^A feed is running since 2:50 AM/);
    expect(button("Save feed").props.disabled).toBe(true);
    // Starting earlier, it's saved beside it, with a warning.
    await press("15 minutes", rows);
    expect(words("Notice")).toEqual(["Already logged: Breastfeeding · Left side, 2:50 AM. Save only if this is a different feed."]);
    await tapButton("Save anyway", rows);
    expect(lastSave()).toMatchObject({ occurred_at: minutes(15), data: { duration_minutes: 15 } });
    expect(runningFeed([...pendingRecords(scope.account.state), ...rows], "baby", new Date())?.record.id).toBe("live");
  });

  it("warns on the same feed logged twice, and ignores another baby's feeds and timer", async () => {
    setup();
    const rows = [running("theirs", "twin", minutes(5)), { ...breast("same", "left", minutes(17)), data: { method: "breast", side: "left", duration_minutes: 15 } } as BabyRecord];
    await open(rows);
    await press("Left", rows);
    await press("15 minutes", rows);
    expect(words("Notice")).toEqual(["Already logged: Breastfeeding · Left side · 15 min, 2:43 AM. Save only if this is a different feed."]);
    const theirs = rows.slice(0, 1);
    await refresh(theirs);
    expect(words("Notice")).toEqual([]);
    await tapButton("Save feed", theirs);
    expect(lastSave()).toMatchObject({ child_id: "baby", occurred_at: minutes(15) });
    expect(runningFeed(theirs, "twin", new Date())?.record.id).toBe("theirs");
  });

  it("Cancel goes back to the sides with nothing saved; a double tap on Save saves once; Undo takes it back", async () => {
    const b = setup();
    await open();
    await press("Left");
    await tapButton("Cancel");
    expect(target("Log a finished feed")).toBeDefined();
    expect(b.state.outbox).toEqual([]);
    await press("Log a finished feed");
    expect(target("Left")?.props.accessibilityState.selected).toBe(false);
    await press("Left");
    await press("10 minutes");
    await act(async () => { button("Save feed").props.onPress(); button("Save feed").props.onPress(); });
    await refresh();
    expect(saves()).toHaveLength(1);
    await press("Undo Breastfeeding · Left side · 10 min");
    expect(pendingRecords(b.state)).toEqual([]);
  });

  it("cannot cancel, edit or replace a finished feed while storage is busy", async () => {
    const b = setup();
    await open();
    await press("Left");
    await press("10 minutes");
    let release!: () => void;
    b.commit.mockImplementationOnce(async change => {
      await new Promise<void>(resolve => { release = resolve; });
      b.state = change(b.state);
    });
    await act(async () => { void button("Save feed").props.onPress(); });
    expect(button("Save feed").props.busy).toBe(true);
    expect(target("Right")?.props.disabled).toBe(true);
    expect(button("Cancel").props.disabled).toBe(true);
    await act(async () => { button("Cancel").props.onPress(); });
    expect(button("Save feed").props.busy).toBe(true);
    await act(async () => { release(); });
    expect(saves()).toHaveLength(1);
  });

  it("keyboard Save uses the previewed interval even when the clock advances across a duplicate boundary", async () => {
    setup();
    const rows = [breast("both", "both", new Date(start.getTime() + 5000).toISOString())];
    await open(rows);
    await press("Left", rows);
    const input = renderer!.root.findAll(n => n.props.accessibilityLabel === "Minutes, exact")[0];
    await act(async () => input.props.onChangeText("5"));
    vi.setSystemTime(start.getTime() + 20000);
    await act(async () => renderer!.root.findByProps({ id: "feed-length-done" }).props.save.onPress());
    expect(lastSave().occurred_at).toBe(minutes(5));
  });

  it.each([false, true])("ignores only the exact timer missing from a complete care read (replaced: %s)", async replaced => {
    const b = setup(), old = running("deleted", "baby", minutes(10));
    await open();
    await press("Left");
    await press("5 minutes");
    b.state.records = [old];
    await act(async () => renderer!.update(<QuickLog child={child} rows={[]} now={new Date()} absentFeeds={new WeakSet([old])} />));
    if (replaced) b.state.records = [{ ...old, revision: 2 }];
    await act(async () => button("Save feed").props.onPress());
    expect(saves()).toHaveLength(replaced ? 0 : 1);
    if (!replaced) expect(lastSave().preserve_running_feed).toBe(true);
  });

  it("keeps a timer visible when it arrives after an offline finished feed was queued", async () => {
    const b = setup();
    await open();
    await press("Left");
    await press("5 minutes");
    await tapButton("Save feed");
    expect(lastSave().preserve_running_feed).toBe(true);
    b.state.records = [running("other-phone", "baby", minutes(10))];
    expect(runningFeed(pendingRecords(b.state), "baby")?.record.id).toBe("other-phone");
  });

  it("checks again in the write: a feed another phone started since won't be ended by it", async () => {
    const b = setup();
    await open();
    await press("Left");
    await press("5 minutes");
    b.state = { ...b.state, records: [running("other-phone", "baby", minutes(10))] };
    await tapButton("Save feed");
    expect(saves()).toEqual([]);
    expect(words("Notice")).toContain("A feed is running for this baby. Log this one before it started, or end that one first.");
    expect(scope.announced).toContain("A feed is running for this baby. Log this one before it started, or end that one first.");
  });

  it("shows a storage failure inside the sheet and retries the same feed once", async () => {
    const b = setup();
    await open();
    await press("Right");
    await press("15 minutes");
    b.commit.mockRejectedValueOnce(new Error("Storage is busy. Try again."));
    await tapButton("Save feed");
    expect(saves()).toHaveLength(0);
    expect(words("Notice")).toContain("Storage is busy. Try again.");
    expect(button("Save feed").props.busy).toBe(false);
    expect(target("Right")?.props.accessibilityState.selected).toBe(true);
    expect(target("15 minutes")?.props.accessibilityState.selected).toBe(true);
    await tapButton("Save feed");
    expect(saves()).toHaveLength(1);
    expect(lastSave().data).toMatchObject({ side: "right", duration_minutes: 15 });
  });

  it("goes at once, as every quick log does, and Undo can still take it back", async () => {
    setup();
    await open();
    await press("Right");
    await press("20 minutes");
    await tapButton("Save feed");
    expect(saves()[0]).toMatchObject({ held_create: true });
    expect(saves()[0]).not.toHaveProperty("hold_until");
  });

  it("goes away when the baby changes, so a form open for one never saves for the other", async () => {
    const b = setup();
    await open();
    await press("Left");
    const twin = { id: "twin", name: "Ana", revision: 1, birth_date: "2026-11-01" };
    await act(async () => renderer!.update(<QuickLog child={twin} rows={[]} now={new Date()} />));
    expect(button("Save feed")).toBeUndefined();
    expect(b.state.outbox).toEqual([]);
  });

  it("keeps night-size targets and half-width choices at the largest text", async () => {
    setup();
    scope.fontScale = 3;
    await open();
    for (const label of ["Left", "Right", "Both", "5 minutes", "45 minutes"]) expect(target(label)!.props.style.minHeight, label).toBeGreaterThanOrEqual(quickTarget);
    expect(target("Left")!.props.style.flexBasis).toBe("45%");
  });
});

describe("a diaper with a photo: Add photo & details", () => {
  beforeEach(() => { vi.mocked(router.push).mockClear(); });
  const note = () => renderer!.root.findAll((n) => String(n.type) === "TextInput").find((n) => n.props.accessibilityLabel === "Add a note")!;
  const caregiving = (b: ReturnType<typeof setup>) => {
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, personal_space_id: "me", spaces: [
      { id: "me", kind: "personal", role: "owner", generation: 1 }, { id: "fam", kind: "family", role: "caregiver", generation: 1 }] as never,
      children: [{ ...child, space_id: "fam" }] as never } };
  };
  it("sits under Pee, Poo, Both and Dry before anything saves, and opens one page for this baby at the time chosen", async () => {
    const b = setup();
    await mount();
    await press("Diaper");
    for (const label of ["Pee", "Poo", "Both", "Dry"]) expect(target(label), label).toBeDefined();
    const details = target("Add photo & details")!;
    expect(details.props.accessibilityLabel).toBe("Add photo & details, Photo, color or a note, then Save");
    expect(details.props.accessibilityHint).toBe("Nothing is saved until you tap Save");
    expect(details.props.style.minHeight).toBeGreaterThanOrEqual(quickTarget);
    await press("Change time, Now");
    await press("15 min ago");
    await press("Add photo & details");
    expect(router.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "diaper", details: "1", child: "baby",
      when: new Date(start.getTime() - 15 * 60_000).toISOString() } });
    // Nothing is logged here: the page it opens saves it once.
    expect(b.state.outbox).toEqual([]);
    // A second tap while the page is coming up doesn't open it twice.
    await press("Add photo & details");
    expect(router.push).toHaveBeenCalledOnce();
  });
  it("keeps a quick tap one tap, with Undo, and offers Add photo on what saved, which opens that same diaper", async () => {
    const b = setup();
    await mount();
    await press("Diaper");
    await press("Poo");
    await openDetails();
    expect(saves()).toHaveLength(1);
    expect(target("Undo Poo")).toBeDefined();
    const id = saves()[0].record.id;
    await act(async () => note().props.onFocus());
    await act(async () => note().props.onChangeText("seedy, after the bottle"));
    await press("Add photo");
    expect(router.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { id } });
    // Her note went with it, on the same diaper: one entry, never a second.
    expect(pendingRecords(b.state)).toHaveLength(1);
    expect(pendingRecords(b.state)[0]).toMatchObject({ id, body: "seedy, after the bottle", data: { type: "dirty" } });
    expect(new Set(saves().map((m) => m.record.id))).toEqual(new Set([id]));
  });
  it("on another day asks for the time first, and opens nothing until she gives one", async () => {
    setup();
    const pastDay = { key: "2026-11-01", timezone: "Pacific/Guam" },
      past = () => <QuickLog child={child} rows={[]} now={new Date()} pastDay={pastDay} />;
    await act(async () => { renderer = create(past()); });
    const tapPast = async (label: string) => { await act(async () => { await target(label)!.props.onPress(); }); await act(async () => renderer!.update(past())); };
    await tapPast("Diaper");
    await tapPast("Add photo & details");
    expect(router.push).not.toHaveBeenCalled();
    expect(texts()).toContain("Choose a time first.");
    await tapPast("4 PM");
    await tapPast("Add photo & details");
    expect(router.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "diaper", details: "1", child: "baby", when: "2026-11-01T06:00:00.000Z" } });
  });
  it("offers a caregiver the details without photos, and no Add photo on what saved", async () => {
    const b = setup();
    caregiving(b);
    await mount();
    await press("Diaper");
    expect(target("Add photo & details")).toBeUndefined();
    expect(target("Add details")?.props.accessibilityLabel).toBe("Add details, Color or a note, then Save");
    await press("Poo");
    expect(target("Undo Poo")).toBeDefined();
    expect(target("Add photo")).toBeUndefined();
    expect(texts().some((text) => /photo/i.test(text))).toBe(false);
  });
});

describe("bottle good for", () => {
  const usual = { bottle: { amount: 60, unit: "ml" as const } };
  const drankField = () => renderer!.root.findAll((n) => String(n.type) === "TextInput" && /^Drank in /.test(n.props.accessibilityLabel))[0];
  const chosen = (label: string) => target(label)?.props.accessibilityState?.selected;
  beforeEach(() => { Object.assign(child, { details: usual }); });
  afterEach(() => { delete (child as { details?: unknown }).details; });

  it("makes a new bottle from the usual size, then logs from the leftover without restarting its hour", async () => {
    setup();
    const rows: BabyRecord[] = [bottle("last", { amount: 35, unit: "ml", contents: "formula" }, "2026-11-04T16:00:00.000Z")];
    await mount(rows);
    await press("Bottle", rows);
    // Nothing left over yet: no choice to make, and the bottle starts at the usual size.
    expect(target("Same bottle, 25 mL left")).toBeUndefined();
    expect(texts()).toEqual(expect.arrayContaining(["Made 60 mL", "Leaves 25 mL · good for 1 hour"]));
    expect(renderer!.root.findAll((n) => String(n.type) === "Copy" && n.props.children === "Drank")).toHaveLength(1);
    expect(drankField().props.value).toBe("35");
    await press("Save formula", rows);
    const first = lastSave();
    expect(first.data).toEqual({ method: "bottle", amount: 35, unit: "ml", contents: "formula", made: { amount: 60, unit: "ml" } });

    // Twenty minutes on, the leftover is still good: the log starts from it, with what's left as the amount.
    vi.setSystemTime(new Date(start.getTime() + 20 * 60_000));
    const after = [first as BabyRecord, ...rows];
    await refresh(after);
    await press("Bottle", after);
    expect(chosen("Same bottle, 25 mL left")).toBe(true);
    expect(texts()).toEqual(expect.arrayContaining(["25 mL in the bottle", "Nothing left over"]));
    expect(drankField().props.value).toBe("25");
    await act(async () => drankField().props.onChangeText("10"));
    expect(texts()).toContain("Leaves 15 mL · keeps its hour");
    await press("Save formula", after);
    expect(lastSave().data).toEqual({ method: "bottle", amount: 10, unit: "ml", contents: "formula", from_bottle: first.id });
  });

  it("a new bottle while a leftover is still good starts a new hour, and breast milk takes nothing from it", async () => {
    setup();
    const made = bottle("made", { amount: 35, unit: "ml", contents: "formula", made: { amount: 60, unit: "ml" } }, new Date(start.getTime() - 10 * 60_000).toISOString()),
      rows = [made];
    await mount(rows);
    await press("Bottle", rows);
    await press("New bottle", rows);
    expect(chosen("New bottle")).toBe(true);
    expect(texts()).toContain("Made 60 mL");
    await press("More made", rows);
    expect(texts()).toContain("Made 65 mL");
    await press("Save formula", rows);
    expect(lastSave().data).toMatchObject({ contents: "formula", made: { amount: 65, unit: "ml" } });
    expect(lastSave().data.from_bottle).toBeUndefined();
    const refreshed = [lastSave() as BabyRecord, ...rows];
    await refresh(refreshed);
    await press("Bottle", refreshed);
    await press("Save breast milk", refreshed);
    expect(lastSave().data).not.toHaveProperty("made");
    expect(lastSave().data).not.toHaveProperty("from_bottle");
  });

  it("counts down on the last-feed card by the minute, says it once for VoiceOver, and keeps its room", async () => {
    setup();
    const made = bottle("made", { amount: 35, unit: "ml", contents: "formula", made: { amount: 60, unit: "ml" } }, new Date(start.getTime() - 18 * 60_000).toISOString());
    const card = (rows: BabyRecord[], now: Date) => <CareGlance child={child} rows={rows} now={now} />;
    const line = () => renderer!.root.findAll((n) => String(n.type) === "Text" && n.props.style?.position === "absolute")[0];
    await act(async () => { renderer = create(card([made], start)); });
    expect(plain(line().props.children)).toBe("Bottle good for 42 min · 25 mL left");
    expect(targets()[0].props.accessibilityLabel).toMatch(/Leftover bottle, 25 milliliters, good for 42 more minutes\.$/);
    // Nothing is announced on its own as it ticks: it's read when she reaches the card.
    expect(renderer!.root.findAll((n) => n.props.accessibilityLiveRegion)).toHaveLength(0);
    await act(async () => renderer!.update(card([made], new Date(start.getTime() + 42 * 60_000))));
    expect(plain(line().props.children)).toBe("Bottle past 1 hour · Toss the 25 mL left");
    // Gone half an hour later, with its room still held, so the card doesn't move.
    await act(async () => renderer!.update(card([made], new Date(start.getTime() + 72 * 60_000))));
    expect(line().props.children).toBe("");
    expect(texts()).toContain("Bottle past 1 hour · Toss the 999.99 mL left");
  });

  // A bottle made 50 minutes ago: 25 mL left, good for 10 more minutes.
  const madeAgo = (minutes: number, id = "made") => bottle(id, { amount: 35, unit: "ml", contents: "formula", made: { amount: 60, unit: "ml" } },
    new Date(start.getTime() - minutes * 60_000).toISOString());
  const later = async (minutes: number, rows: BabyRecord[]) => { vi.setSystemTime(new Date(start.getTime() + minutes * 60_000)); await refresh(rows); };

  it("left open past the hour, what she drank is still from that bottle, and Today shows no countdown", async () => {
    setup();
    const rows = [madeAgo(50)];
    await mount(rows);
    await press("Bottle", rows);
    expect(chosen("Same bottle, 25 mL left")).toBe(true);
    await later(15, rows);
    // Still on screen, so nothing moves under her thumb, but the save is checked against the clock.
    expect(target("Same bottle, 25 mL left")).toBeDefined();
    await press("Save formula", rows);
    // Never a fresh 60 mL bottle with a new hour on formula that's already past one.
    expect(lastSave().data).toEqual({ method: "bottle", amount: 25, unit: "ml", contents: "formula", from_bottle: "made" });
    const after = [lastSave() as BabyRecord, ...rows];
    await act(async () => renderer!.update(<CareGlance child={child} rows={after} now={new Date()} />));
    expect(texts().filter((text) => /good for/.test(text))).toEqual([]);
    expect(renderer!.root.findAll((n) => String(n.type) === "Text" && n.props.style?.position === "absolute")[0].props.children).toBe("");
  });

  it("past the hour the same bottle is still offered, a new one is where it starts, and the rest never starts a new hour", async () => {
    setup();
    const rows = [madeAgo(75)];
    await mount(rows);
    await press("Bottle", rows);
    expect(chosen("New bottle")).toBe(true);
    expect(chosen("Same bottle, past 1 hour")).toBe(false);
    expect(texts()).toContain("Made 60 mL");
    await press("Same bottle, past 1 hour", rows);
    expect(chosen("Same bottle, past 1 hour")).toBe(true);
    expect(texts()).toContain("25 mL in the bottle");
    expect(drankField().props.value).toBe("25");
    await act(async () => drankField().props.onChangeText("10"));
    expect(texts()).toContain("Leaves 15 mL · past 1 hour");
    await press("Save formula", rows);
    expect(lastSave().data).toEqual({ method: "bottle", amount: 10, unit: "ml", contents: "formula", from_bottle: "made" });
    // Today keeps the bottle's own hour: past it, with what's really left.
    const after = [lastSave() as BabyRecord, ...rows];
    await act(async () => renderer!.update(<CareGlance child={child} rows={after} now={start} />));
    expect(plain(renderer!.root.findAll((n) => String(n.type) === "Text" && n.props.style?.position === "absolute")[0].props.children)).toBe("Bottle past 1 hour · Toss the 15 mL left");
  });

  it("stops offering the same bottle once it's empty, a new one is made, or four hours are up", async () => {
    const emptied = bottle("rest", { amount: 25, unit: "ml", contents: "formula", from_bottle: "made" }, new Date(start.getTime() - 5 * 60_000).toISOString());
    for (const [rows, offered] of [[[madeAgo(239)], true], [[madeAgo(240)], false], [[emptied, madeAgo(75)], false]] as const) {
      setup();
      await mount([...rows]);
      await press("Bottle", [...rows]);
      expect(!!target("Same bottle, past 1 hour")).toBe(offered);
      await act(async () => renderer!.unmount());
    }
    setup();
    const replaced = [madeAgo(65, "newer"), madeAgo(120)];
    await mount(replaced);
    await press("Bottle", replaced);
    await press("Same bottle, past 1 hour", replaced);
    await press("Save formula", replaced);
    expect(lastSave().data.from_bottle).toBe("newer");
  });

  it("the other phone made another bottle while the log was open: she still drank from the one she chose; deleted, it saves unlinked", async () => {
    for (const change of ["deleted", "replaced"] as const) {
      setup();
      const rows = [madeAgo(30)];
      await mount(rows);
      await press("Bottle", rows);
      expect(chosen("Same bottle, 25 mL left")).toBe(true);
      const now = change === "deleted" ? [] : [madeAgo(1, "theirs"), ...rows];
      await refresh(now);
      await press("Save formula", now);
      expect(lastSave().data, change).toEqual({ method: "bottle", amount: 25, unit: "ml", contents: "formula", ...(change === "replaced" ? { from_bottle: "made" } : {}) });
      await act(async () => renderer!.unmount());
    }
  });

  it("with a time she set, the other phone deleting the bottle keeps her choice and what she typed, and saves no new bottle", async () => {
    setup();
    // An older feed stays, so a new bottle would start Drank at its 35 mL.
    const older = bottle("older", { amount: 35, unit: "ml", contents: "formula" }), rows = [madeAgo(30), older];
    await mount(rows);
    await press("Bottle", rows);
    await press("Change time, Now", rows);
    await press("15 min ago", rows);
    expect(chosen("Same bottle, 25 mL left")).toBe(true);
    await act(async () => drankField().props.onChangeText("10"));
    // The source bottle is deleted on the other phone while the panel is open.
    await refresh([older]);
    expect(chosen("Same bottle, 25 mL left")).toBe(true);
    expect(drankField().props.value).toBe("10");
    await press("Save formula", [older]);
    expect(lastSave().data).toEqual({ method: "bottle", amount: 10, unit: "ml", contents: "formula" });
  });

  it("what she typed for one bottle doesn't stay when she switches to the other", async () => {
    setup();
    const rows = [madeAgo(30)];
    await mount(rows);
    await press("Bottle", rows);
    await act(async () => drankField().props.onChangeText("12"));
    expect(drankField().props.value).toBe("12");
    await press("New bottle", rows);
    expect(drankField().props.value).toBe("35");
    await act(async () => drankField().props.onChangeText("40"));
    await press("Same bottle, 25 mL left", rows);
    expect(drankField().props.value).toBe("25");
    await press("Save formula", rows);
    expect(lastSave().data).toMatchObject({ amount: 25, from_bottle: "made" });
  });

  it("a time moved to before the bottle isn't offered its leftover, nor called good for an hour that's gone", async () => {
    setup();
    const rows = [madeAgo(40)];
    await mount(rows);
    await press("Bottle", rows);
    await press("Change time, Now", rows);
    await press("30 min ago", rows);
    // Ten minutes after the bottle was made: still its hour.
    expect(target("Same bottle, 25 mL left")).toBeDefined();
    await press("Change time", rows);
    await press("1 hour ago", rows);
    // Before the bottle was made: there was no leftover then.
    expect(target("Same bottle, 25 mL left")).toBeUndefined();
    // Drank starts again for a new bottle, as if she'd chosen it.
    expect(drankField().props.value).toBe("35");
    expect(texts()).toEqual(expect.arrayContaining(["Made 60 mL", "Leaves 25 mL · past 1 hour"]));
    expect(texts()).not.toContain("Leaves 25 mL · good for 1 hour");
    await press("Save formula", rows);
    expect(lastSave().occurred_at).toBe(new Date(start.getTime() - 60 * 60_000).toISOString());
    expect(lastSave().data).toEqual({ method: "bottle", amount: 35, unit: "ml", contents: "formula", made: { amount: 60, unit: "ml" } });
  });

  it("the very first bottle starts at the usual size, and its size line holds its room either way", async () => {
    setup();
    Object.assign(child, { details: { bottle: { amount: 4, unit: "oz" } } });
    await mount();
    await press("Bottle");
    expect(drankField().props.value).toBe("4");
    expect(drankField().props.accessibilityLabel).toBe("Drank in oz");
    expect(texts()).toEqual(expect.arrayContaining(["Made 4 oz", "999.99 mL in the bottle"]));
    // More made stops at the most the API keeps.
    for (let i = 0; i < 200; i++) await act(async () => target("More made")!.props.onPress());
    await refresh();
    expect(texts()).toContain("Made 34 oz");
  });

  it("changes right on the hour, not at the clock's next tick, on the card and in the log", async () => {
    setup();
    // Good for 20 more seconds, and the screens' minute clock won't tick again for 30.
    const rows = [madeAgo(59 + 40 / 60)], line = () => renderer!.root.findAll((n) => String(n.type) === "Text" && n.props.style?.position === "absolute")[0];
    await act(async () => { renderer = create(<CareGlance child={child} rows={rows} now={start} />); });
    expect(plain(line().props.children)).toBe("Bottle good for 1 min · 25 mL left");
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(plain(line().props.children)).toBe("Bottle past 1 hour · Toss the 25 mL left");
    await act(async () => renderer!.unmount());

    vi.setSystemTime(start);
    const opened = start, log = () => <QuickLog child={child} rows={rows} now={opened} />;
    await act(async () => { renderer = create(log()); });
    await act(async () => { await target("Bottle")!.props.onPress(); });
    await act(async () => renderer!.update(log()));
    await act(async () => drankField().props.onChangeText("10"));
    expect(texts()).toContain("Leaves 15 mL · keeps its hour");
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(texts()).toContain("Leaves 15 mL · past 1 hour");
  });

  it("opens against the time it really is, not a screen clock half a minute behind", async () => {
    setup();
    // Past its hour by 10 seconds; the screen's clock still says 20 seconds before. So it doesn't start from it.
    const rows = [madeAgo(60 + 10 / 60)], stale = new Date(start.getTime() - 30_000), log = () => <QuickLog child={child} rows={rows} now={stale} />;
    await act(async () => { renderer = create(log()); });
    await act(async () => { await target("Bottle")!.props.onPress(); });
    await act(async () => renderer!.update(log()));
    expect(target("Same bottle, 25 mL left")).toBeUndefined();
    expect(chosen("Same bottle, past 1 hour")).toBe(false);
    expect(texts()).toContain("Made 60 mL");
  });

  it.each([["Now", false], ["a time she set", true]])("a bottle start corrected on the other phone moves the hour its leftover keeps, at %s, and keeps her source", async (_, timed) => {
    setup();
    const rows = [madeAgo(30)], corrected = [madeAgo(70)];
    await mount(rows);
    await press("Bottle", rows);
    if (timed) { await press("Change time", rows); await press("5 min ago", rows); }
    await act(async () => drankField().props.onChangeText("10"));
    expect(texts()).toContain("Leaves 15 mL · keeps its hour");
    await refresh(corrected);
    expect(chosen("Same bottle, 25 mL left")).toBe(true);
    expect(drankField().props.value).toBe("10");
    expect(texts()).toContain("Leaves 15 mL · past 1 hour");
  });
  it("back to Now from a time she set, offers the bottle in hand now, not one the other phone replaced", async () => {
    setup();
    const first = [madeAgo(30, "first")],
      replaced = [bottle("second", { amount: 20, unit: "ml", contents: "formula", made: { amount: 60, unit: "ml" } }, new Date(start.getTime() - 10 * 60_000).toISOString())];
    await mount(first);
    await press("Bottle", first);
    expect(chosen("Same bottle, 25 mL left")).toBe(true);
    await press("Change time", first);
    await press("5 min ago", replaced);
    await press("Change time", replaced);
    await press("Now", replaced);
    expect(target("Same bottle, 25 mL left")).toBeUndefined();
    expect(chosen("Same bottle, 40 mL left")).toBe(true);
  });
  it("a time moved from one bottle's hour into another's starts Drank again from that bottle", async () => {
    setup();
    const older = bottle("older", { amount: 35, unit: "ml", contents: "formula", made: { amount: 60, unit: "ml" } }, new Date(start.getTime() - 90 * 60_000).toISOString()),
      newer = bottle("newer", { amount: 20, unit: "ml", contents: "formula", made: { amount: 60, unit: "ml" } }, new Date(start.getTime() - 40 * 60_000).toISOString()),
      rows = [newer, older];
    await mount(rows);
    await press("Bottle", rows);
    expect(chosen("Same bottle, 40 mL left")).toBe(true);
    await act(async () => drankField().props.onChangeText("12"));
    await press("Change time, Now", rows);
    await press("1 hour ago", rows);
    // An hour ago the older bottle was the one in hand, and still good.
    expect(chosen("Same bottle, 25 mL left")).toBe(true);
    expect(drankField().props.value).toBe("25");
    await press("Save formula", rows);
    expect(lastSave().data).toEqual({ method: "bottle", amount: 25, unit: "ml", contents: "formula", from_bottle: "older" });
  });

  it("on a past day with no time yet, nothing it leaves is called good for an hour", async () => {
    setup();
    const rows = [bottle("last", { amount: 35, unit: "ml", contents: "formula" })],
      past = () => <QuickLog child={child} rows={rows} now={new Date()} pastDay={{ key: "2026-11-01", timezone: "Pacific/Guam" }} />;
    await act(async () => { renderer = create(past()); });
    await act(async () => { await target("Bottle")!.props.onPress(); });
    await act(async () => renderer!.update(past()));
    expect(texts()).toContain("Leaves 25 mL · past 1 hour");
    expect(texts()).not.toContain("Leaves 25 mL · good for 1 hour");
  });

  it("New bottle, tapped while it's already showing, stays her choice when the time goes back to the bottle she'd picked", async () => {
    setup();
    const made = (id: string, minutes: number, amount: number) => ({ ...madeAgo(minutes, id), data: { ...madeAgo(minutes, id).data, amount } }), rows = [made("b", 90, 20), made("a", 200, 35)];
    await mount(rows);
    await press("Bottle", rows);
    await press("Same bottle, past 1 hour", rows);
    const picker = () => renderer!.root.findAll((n) => typeof n.props.onTime === "function")[0],
      at = async (minutes: number) => { await act(async () => picker().props.onTime(new Date(start.getTime() - minutes * 60_000).toISOString())); await refresh(rows); };
    await at(120);
    // Another bottle was in hand then: it isn't the one she tapped.
    expect(chosen("New bottle")).toBe(true);
    await press("New bottle", rows);
    await at(5);
    expect(chosen("New bottle")).toBe(true);
    await press("Save formula", rows);
    expect(lastSave().data).not.toHaveProperty("from_bottle");
  });

  it("doesn't start from a bottle past its hour because she'd chosen it for a time inside the hour", async () => {
    setup();
    const rows = [madeAgo(75)];
    await mount(rows);
    await press("Bottle", rows);
    const picker = () => renderer!.root.findAll((n) => typeof n.props.onTime === "function")[0],
      at = async (minutes: number | null) => { await act(async () => picker().props.onTime(minutes === null ? null : new Date(start.getTime() - minutes * 60_000).toISOString())); await refresh(rows); };
    await at(60);
    await press("Same bottle, 25 mL left", rows);
    await at(null);
    expect(chosen("Same bottle, past 1 hour")).toBe(false);
    // Tapped as past its hour, it stays hers for another time past it.
    await press("Same bottle, past 1 hour", rows);
    await at(5);
    expect(chosen("Same bottle, past 1 hour")).toBe(true);
  });

  it("Drank follows what the other phone left in the bottle, unless she's set her own", async () => {
    setup();
    const source = madeAgo(30), rows = [source], drunk = { ...madeAgo(8, "theirs"), data: { method: "bottle", amount: 10, unit: "ml", contents: "formula", from_bottle: source.id } } as BabyRecord, both = [drunk, source],
      picker = () => renderer!.root.findAll((n) => typeof n.props.onTime === "function")[0], drank = () => renderer!.root.findAll((n) => String(n.type) === "TextInput")[0].props.value;
    for (const [typed, after] of [[null, "15"], ["12", "12"], ["25", "25"]] as const) {
      await mount(rows);
      await press("Bottle", rows);
      await act(async () => picker().props.onTime(new Date(start.getTime() - 20 * 60_000).toISOString()));
      await refresh(rows);
      if (typed) await act(async () => { renderer!.root.findAll((n) => String(n.type) === "TextInput")[0].props.onChangeText(typed); });
      expect(drank()).toBe(typed ?? "25");
      await refresh(both);
      await act(async () => picker().props.onTime(null));
      await refresh(both);
      expect(target("Same bottle, 15 mL left")).toBeTruthy();
      expect(drank()).toBe(after);
      await act(async () => renderer!.unmount());
    }
  });

  it("keeps the amount she typed when the time goes back to Now, for a bottle that came in after the log opened", async () => {
    setup();
    await mount([]);
    await press("Bottle", []);
    const rows = [madeAgo(30)], picker = () => renderer!.root.findAll((n) => typeof n.props.onTime === "function")[0], box = () => renderer!.root.findAll((n) => String(n.type) === "TextInput")[0];
    await refresh(rows);
    await act(async () => picker().props.onTime(new Date(start.getTime() - 10 * 60_000).toISOString()));
    await refresh(rows);
    await press("Same bottle, 25 mL left", rows);
    await act(async () => { box().props.onChangeText("12"); });
    await act(async () => picker().props.onTime(null));
    await refresh(rows);
    expect(chosen("Same bottle, 25 mL left")).toBe(true);
    expect(box().props.value).toBe("12");
    // What's saved is what's on screen, too.
    await press("Save formula", rows);
    expect(lastSave().data).toMatchObject({ amount: 12, from_bottle: rows[0].id });
  });

  it("on a past day, offers the bottle in hand at the time she sets, from that day's own feeds", async () => {
    setup();
    const made = bottle("made", { amount: 35, unit: "ml", contents: "formula", made: { amount: 60, unit: "ml" } }, "2026-11-03T03:00:00.000Z"),
      past = () => <QuickLog child={child} rows={[]} dayRows={[made]} now={new Date()} pastDay={{ key: "2026-11-03", timezone: "Pacific/Guam" }} />,
      tapped = async (label: string) => { await act(async () => { await target(label)!.props.onPress(); }); await act(async () => renderer!.update(past())); };
    await act(async () => { renderer = create(past()); });
    await tapped("Bottle");
    expect(target("Same bottle, past 1 hour")).toBeUndefined();
    const picker = () => renderer!.root.findAll((n) => typeof n.props.onTime === "function")[0];
    await act(async () => picker().props.onTime("2026-11-03T05:00:00.000Z"));
    await act(async () => renderer!.update(past()));
    await tapped("Same bottle, past 1 hour");
    await tapped("Save formula");
    expect(lastSave()).toMatchObject({ occurred_at: "2026-11-03T05:00:00.000Z", data: { amount: 25, from_bottle: "made" } });
    expect(lastSave().data).not.toHaveProperty("made");
  });

  it("the next new bottle starts at the last new one's amount, not what finished an old one", async () => {
    setup();
    const rows = [bottle("rest", { amount: 25, unit: "ml", contents: "formula", from_bottle: "made" }, new Date(start.getTime() - 5 * 60_000).toISOString()), madeAgo(75)];
    await mount(rows);
    await press("Bottle", rows);
    expect(drankField().props.value).toBe("35");
  });

  it("from a leftover with no usual size set, it still shows the bottle and asks what she drank", async () => {
    setup();
    delete (child as { details?: unknown }).details;
    const rows = [madeAgo(90)];
    await mount(rows);
    await press("Bottle", rows);
    expect(target("Same bottle, 25 mL left")).toBeUndefined();
    await press("Change time, Now", rows);
    await press("1 hour ago", rows);
    await press("Same bottle, 25 mL left", rows);
    expect(texts()).toContain("25 mL in the bottle");
    expect(renderer!.root.findAll((n) => String(n.type) === "Copy" && n.props.children === "Drank")).toHaveLength(1);
    expect(drankField().props.value).toBe("25");
    await press("Save formula", rows);
    expect(lastSave().data).toEqual({ method: "bottle", amount: 25, unit: "ml", contents: "formula", from_bottle: "made" });
  });

  it("a usual size the API wouldn't keep isn't offered as the bottle made", async () => {
    setup();
    Object.assign(child, { details: { bottle: { amount: 2000, unit: "ml" } } });
    await mount();
    await press("Bottle");
    expect(texts().some((text) => /Made 2000/.test(text))).toBe(false);
    expect(target("More made")).toBeUndefined();
  });

  it("the card's empty bottle line isn't read by VoiceOver", async () => {
    setup();
    await act(async () => { renderer = create(<CareGlance child={child} rows={[]} now={start} />); });
    const line = renderer!.root.findAll((n) => String(n.type) === "Text" && n.props.style?.position === "absolute")[0];
    expect(line.props.children).toBe("");
    expect(line.props.accessibilityElementsHidden).toBe(true);
    expect(line.props.importantForAccessibility).toBe("no-hide-descendants");
  });

  it("the leftover choice grows only as far as the log's other words", async () => {
    setup();
    const rows = [madeAgo(30)];
    await mount(rows);
    await press("Bottle", rows);
    expect(renderer!.root.findAll((n) => n.props.label === "Formula" && Array.isArray(n.props.options))[0].props.limit).toBe(statusTextLimit);
  });
});

describe("what she types on a saved row (Draft)", () => {
  it("counts words as sent only once kept, shares a write on its way, and lets her retry what failed", async () => {
    const draft = newDraft(""), writes: string[] = [];
    let answer!: (kept: boolean) => void;
    draft.text = "seedy";
    expect(draftUnsent(draft)).toBe(true);
    const write = (text: string) => { writes.push(text); return new Promise<boolean>((done) => { answer = done; }); };
    const first = sendDraft(draft, write), again = sendDraft(draft, write);
    await Promise.resolve(); await Promise.resolve();
    expect(writes).toEqual(["seedy"]);
    answer(false);
    expect([await first, await again]).toEqual([false, false]);
    expect(draft.sent).toBe("");
    expect(draftUnsent(draft)).toBe(true);
    // Leaving the box doesn't try the same words again; her own retry does.
    expect(await sendDraft(draft, write, true)).toBe(false);
    expect(writes).toEqual(["seedy"]);
    const retry = sendDraft(draft, write);
    await Promise.resolve(); await Promise.resolve();
    answer(true);
    expect(await retry).toBe(true);
    expect(draft.sent).toBe("seedy");
    expect(draftUnsent(draft)).toBe(false);
  });
  it("keeps the newest words when an earlier write answers after it", async () => {
    const draft = newDraft(""), answers: ((kept: boolean) => void)[] = [];
    const write = () => new Promise<boolean>((done) => { answers.push(done); });
    draft.text = "seedy";
    const first = sendDraft(draft, write);
    await Promise.resolve(); await Promise.resolve();
    draft.text = "seedy, then runny";
    const second = sendDraft(draft, write);
    await Promise.resolve(); await Promise.resolve();
    answers[1](true);
    expect(await second).toBe(true);
    answers[0](true);
    // The earlier write answers as what's in the box now: kept.
    expect(await first).toBe(true);
    expect(draft.sent).toBe("seedy, then runny");
    expect(draftUnsent(draft)).toBe(false);
  });
  it("writes the kept words again when she goes back to them while other words are writing (Neon round 5)", async () => {
    const draft = newDraft(""), writes: string[] = [], answers: ((kept: boolean) => void)[] = [];
    const write = (text: string) => { writes.push(text); return new Promise<boolean>((done) => { answers.push(done); }); };
    draft.text = "seedy";
    void sendDraft(draft, write);
    await Promise.resolve(); await Promise.resolve();
    draft.text = "";
    const back = sendDraft(draft, write);
    await Promise.resolve(); await Promise.resolve();
    expect(writes).toEqual(["seedy", ""]);
    answers[0](true);
    answers[1](true);
    expect(await back).toBe(true);
    expect(draft.sent).toBe("");
  });
  it("knows nothing is kept when an older write landed and the newer failed (Neon round 5)", async () => {
    const draft = newDraft(""), writes: string[] = [], answers: ((kept: boolean) => void)[] = [];
    const write = (text: string) => { writes.push(text); return new Promise<boolean>((done) => { answers.push(done); }); };
    draft.text = "seedy";
    void sendDraft(draft, write);
    await Promise.resolve(); await Promise.resolve();
    draft.text = "seedy, then runny";
    const newer = sendDraft(draft, write);
    await Promise.resolve(); await Promise.resolve();
    answers[0](true);
    answers[1](false);
    expect(await newer).toBe(false);
    // She clears it: that's written, as "seedy" may be what landed.
    draft.text = "";
    expect(draftUnsent(draft)).toBe(true);
    void sendDraft(draft, write);
    await Promise.resolve(); await Promise.resolve();
    expect(writes).toEqual(["seedy", "seedy, then runny", ""]);
  });
  it("lets what waited on a write from before a reset go on to the new words, rather than call them failed (Neon round 6)", async () => {
    const draft = newDraft("");
    let answer!: (kept: boolean) => void;
    draft.text = "lumpy";
    const stale = sendDraft(draft, () => new Promise<boolean>((done) => { answer = done; }));
    await Promise.resolve(); await Promise.resolve();
    resetDraft(draft, "");
    draft.text = "mucusy";
    answer(false);
    // Not failed: "mucusy" was never tried. Still unsent, for the next round to write.
    expect(await stale).toBe(true);
    expect(draftUnsent(draft)).toBe(true);
    expect(draft.failed).toBeUndefined();
  });
  it("ignores a write from before the box was reset or the write was given up on", async () => {
    const draft = newDraft("");
    let answer!: (kept: boolean) => void;
    draft.text = "lumpy";
    const stale = sendDraft(draft, () => new Promise<boolean>((done) => { answer = done; }));
    await Promise.resolve(); await Promise.resolve();
    // The texture moved off Other: its note is gone, and kept as gone.
    resetDraft(draft, "");
    answer(true);
    // It doesn't count, and answers as the box now stands: nothing in it to keep.
    expect(await stale).toBe(true);
    expect(draft).toMatchObject({ text: "", sent: "", writing: undefined });
    expect(draftUnsent(draft)).toBe(false);
    // Given up on: the words stay unsent, and the next try writes afresh.
    draft.text = "seedy";
    void sendDraft(draft, () => new Promise<boolean>(() => undefined));
    abandonDraft(draft);
    expect(draftUnsent(draft)).toBe(true);
    // What's kept isn't known now: even an empty box would be written.
    expect(draft.sent).toBeNull();
    const writes: string[] = [];
    expect(await sendDraft(draft, (text) => { writes.push(text); return true; })).toBe(true);
    expect(writes).toEqual(["seedy"]);
  });
});

describe("names she typed on the log buttons", () => {
  it("gives each a whole row once one would split or stand tall in a third of it", () => {
    expect(longNames(["Tylenol", "Vitamin D", "Iron"])).toBe(false);
    expect(longNames(["Tylenol", "Cholecalciferol", "Iron"])).toBe(true);
    expect(longNames(["Tylenol", "Vitamin D drops, one a day", "Iron"])).toBe(true);
    expect(longNames(["Cholecalciferol"])).toBe(false);
  });
});
