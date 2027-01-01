import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { pendingRecords } from "./outbox";
import { drawnAbove, expectNothingAboveMoves } from "./expect-ui07";
import type { LaborAlert as LaborAlertT } from "./labor-rule";
import { applyChanges } from "./changes";
import { sanitizeFamilyAccess } from "./family-access";

const scope = vi.hoisted(() => ({ careAll: null as any, height: 0, fontScale: 1, careError: "", retryCare: vi.fn(), account: null as any, toast: vi.fn(), open: vi.fn(async () => undefined), push: vi.fn(),
  careOptions: null as unknown, olderOptions: null as unknown, older: (_before: string) => [] as BabyRecord[], incomplete: false,
  // How the older days' read stands: on its way, failed, or more on the API. Nothing set is a complete page.
  olderState: {} as Partial<{ read: boolean; loading: boolean; error: string; incomplete: boolean }>, olderRefresh: vi.fn(), read: true, path: "/contractions", copy: vi.fn(async (_: string) => true), share: vi.fn(async (_: { message: string }) => ({ action: "sharedAction" })) }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", TextInput: "TextInput", Pressable: "Pressable", useWindowDimensions: () => ({ fontScale: scope.fontScale, height: scope.height }), Linking: { openURL: scope.open },
  // As the real one draws it: each section's header, its rows (none for a closed hour), then its footer.
  SectionList: ({ sections, renderSectionHeader, renderItem, renderSectionFooter, keyExtractor, ...props }: any) => React.createElement("SectionList", props, sections.flatMap((section: any) => [
    React.createElement(React.Fragment, { key: `h:${section.key}` }, renderSectionHeader({ section })),
    ...section.data.map((item: any, index: number) => React.createElement(React.Fragment, { key: keyExtractor(item) }, renderItem({ item, index, section }))),
    React.createElement(React.Fragment, { key: `f:${section.key}` }, renderSectionFooter?.({ section }) ?? null)])),
  Share: { share: scope.share },
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) } }));
vi.mock("expo-router", () => ({ Stack: { Screen: "StackScreen" }, router: { push: scope.push }, useFocusEffect: () => undefined, usePathname: () => scope.path }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Line: "Line", Path: "Path", Text: "SvgText" }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("expo-clipboard", () => ({ setStringAsync: scope.copy }));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
// The pinned Call button is the real one, so a tap dials as Help's do.
vi.mock("@/components/call-contact", async () => ({ ...await import("../components/call-contact"), CallContact: "CallContact" }));
vi.mock("../components/expecting-ask", () => ({ ExpectingAsk: "ExpectingAsk" }));
vi.mock("@/lib/contractions", () => import("./contractions"));
vi.mock("@/lib/medical-wording", () => import("./medical-wording"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/session-actions", () => import("./session-actions"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/feed-timer", () => import("./feed-timer"));
vi.mock("@/lib/running-feed", () => ({ finishTimer: vi.fn() }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: (options: { occurred_to?: string; skip?: boolean }) => {
  // The older days' read (item 8): nothing while skipped, then the page `scope.older` gives for what's before `occurred_to`.
  if (options.skip || options.occurred_to) {
    scope.olderOptions = options;
    return options.skip ? { all: [], rows: [], read: false, loading: false, error: "", incomplete: false, refresh: scope.olderRefresh }
      : { all: scope.older(options.occurred_to!), rows: [], read: true, loading: false, error: "", incomplete: false, refresh: scope.olderRefresh, ...scope.olderState };
  }
  scope.careOptions = options;
  return { all: scope.careAll ?? pendingRecords(scope.account.state), rows: [], read: scope.read, loading: false, error: scope.careError ?? "", incomplete: scope.incomplete, refresh: scope.retryCare };
} }));
const ui = vi.hoisted(() => ({ Button: "Button", Card: "Card", Chips: "Chips", Choice: "Choice", Copy: "Copy", Field: "Field", Grouped: "Grouped", HeaderAction: "HeaderAction", Icon: "Icon", Notice: "Notice", PressTarget: "Pressable", QuietRow: "QuietRow", Row: "Row", Screen: "Screen", Section: "Section",
  fonts: {}, radii: {}, space: {}, tap: () => undefined, typeScale: {}, useColors: () => ({ addFill: "clay", onAdd: "white", action: "cocoa" }), useToast: () => scope.toast }));
vi.mock("@/components/ui", () => ui);
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: (element: unknown) => ({ headerRight: () => element }) }));
vi.mock("../components/ui", () => ui);
vi.mock("@/components/care-glance", () => ({ useMinuteClock: () => new Date() }));
vi.mock("@/components/feed-timer", async () => {
  const { useRef } = await import("react");
  // As the real one: it stops moving when asked not to tick.
  return { useSecondClock: (running: boolean) => { const held = useRef(new Date()); if (running) held.current = new Date(); return held.current; } };
});
vi.mock("@/components/doctor-note", () => import("../components/doctor-note"));
vi.mock("@/components/medical-source", () => import("../components/medical-source"));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus" }));
/** The sheet over the page, drawn only while it's open, as a Modal is. */
vi.mock("../components/sheet", () => ({ Sheet: ({ visible, children, ...props }: { visible: boolean; children?: React.ReactNode }) => visible ? React.createElement("Sheet", props, children) : null,
  SheetProblem: ({ children }: { children: string }) => children ? React.createElement("SheetProblem", null, children) : null }));
vi.mock("@/components/birth-day", () => ({ BirthDaySteps: "BirthDaySteps", WaterRow: "WaterRow" }));
const effects = vi.hoisted(() => ({ buzz: vi.fn(), lockScreen: vi.fn(async (_owner: string, _child: string) => undefined), announce: vi.fn(), clearLockScreen: vi.fn(async (_owner: string, _child: string) => undefined), reconcile: vi.fn(async (_owner: string, _expecting: readonly string[]) => undefined) }));
vi.mock("../lib/labor-alert-effects", () => ({ alertEffects: effects }));
import Contractions from "../app/contractions";
import { LaborAlertWatcher } from "../components/labor-alert-watcher";
/** The app mounts the watcher beside every screen (app/_layout.tsx). */
const Both = () => <><LaborAlertWatcher /><Contractions /></>;

const start = new Date("2026-11-05T02:00:00.000Z");
let renderer: ReactTestRenderer | undefined;
function setup() {
  const b = {
    owner: "kami",
    get records() { return pendingRecords(b.state); },
    latest: () => b.state,
    state: { ...emptyState(), bootstrap: { generation: 2, active: true, ai_available: false, children: [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10" }],
      profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState,
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); }),
    queue: vi.fn(async (m: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; }),
    sync: vi.fn(async () => undefined),
    api: { search: vi.fn(async () => ({ items: [] as BabyRecord[], total: 0, has_more: false })) },
  };
  scope.account = b;
  return b;
}
const mount = () => act(async () => { renderer = create(<Both />); });
const refresh = () => act(async () => renderer!.update(<Both />));
const target = (label: string) => renderer!.root.findAll((n) => String(n.type) === "Pressable").find((n) => String(n.props.accessibilityLabel).startsWith(label));
// A row ties each number to its unit with a no-break space ("7\u00A0min 3\u00A0sec"); read here as a plain space.
const words = () => renderer!.root.findAll((n) => ["Copy", "Text", "Notice"].includes(String(n.type))).map((n) => [n.props.children].flat().join("")).join(" | ").replace(/\u00A0/g, " ");
const saves = () => scope.account.state.outbox.filter((m: Mutation) => m.type === "save") as Extract<Mutation, { type: "save" }>[];
const stops = () => scope.account.state.outbox.filter((m: Mutation) => m.type === "session_action") as Extract<Mutation, { type: "session_action" }>[];
const running = (id: string, minutes = 0): BabyRecord => ({ ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: new Date(start.getTime() - minutes * 60_000).toISOString(), data: {} }), revision: 1 });
const button = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Button").filter((n) => (n.props.accessibilityLabel ?? n.props.title) === title);
const previewSheet = () => renderer!.root.findAll((n) => String(n.type) === "Sheet")[0];
const previewChoices = () => previewSheet()?.findAll((n) => String(n.type) === "Choice") ?? [];
const openCopyPreview = async () => { await act(async () => { button("Copy")[0].props.onPress(); }); };
const openSharePreview = async () => { await act(async () => { button("Share")[0].props.onPress(); }); };
const confirmCopy = async () => { await openCopyPreview(); await act(async () => { await button("Copy text")[0].props.onPress(); }); };
const confirmShare = async () => { await openSharePreview(); await act(async () => { await button("Share text")[0].props.onPress(); }); };

const strips = () => renderer!.root.findAll((n) => String(n.type) === "View" && String(n.props.accessibilityLabel).startsWith("This session:")).map((n) => n.props.accessibilityLabel);
const strip = () => strips()[0];
/** The top card's last hour, as VoiceOver hears it. */
const now = () => renderer!.root.findAll((n) => String(n.type) === "View" && String(n.props.accessibilityLabel).startsWith("Last hour:"))[0].props.accessibilityLabel;
const listed = () => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityRole === "button" && /(AM|PM)/.test(String(n.props.accessibilityLabel)) && !String(n.props.accessibilityLabel).startsWith("St"));
// The header's Help is an element, not text: left out so the tree can be read as words in order.
const json = () => JSON.stringify(renderer!.toJSON(), (key, value) => key === "action" ? undefined : value).replace(/\u00A0/g, " ");
const help = () => renderer!.root.findAll((n) => String(n.type) === "StackScreen")[0].props.options.headerRight();
/** Every list header's plain text, "8 PM · 8 · every ~2½ min · ~40 sec each", in order: its summary is drawn with bold numbers. */
const headings = () => renderer!.root.findAll((n) => (n.type as { name?: string })?.name === "FoldHeader").map((n) => `${n.props.heading.label} · ${n.props.heading.parts.map((part: { text: string }) => part.text).join("")}`);
const ended = (id: string, startMinutes: number, seconds: number): BabyRecord => ({ ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby",
  occurred_at: new Date(start.getTime() - startMinutes * 60_000).toISOString(), data: { end_at: new Date(start.getTime() - startMinutes * 60_000 + seconds * 1000).toISOString() } }), revision: 1 });

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  scope.olderState = {}; scope.olderRefresh.mockClear();
  scope.careAll = null; scope.incomplete = false; scope.read = true; scope.path = "/contractions"; scope.height = 0; scope.fontScale = 1;
  Object.values(effects).forEach((effect) => effect.mockClear());
  scope.toast.mockClear(); scope.open.mockClear(); scope.push.mockClear(); scope.copy.mockClear(); scope.share.mockClear();
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("offers where she plans to deliver as a call, a quiet line, or nothing, and never during a contraction", async () => {
  const b = setup(), calls = () => renderer!.root.findAll((n) => String(n.type) === "CallContact"),
    quiet = () => renderer!.root.findAll((n) => String(n.type) === "QuietRow" && n.props.title === "Add where you plan to deliver");
  await mount();
  expect(calls().length + quiet().length).toBe(0);
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, contacts: {} } };
  await refresh();
  expect(quiet()[0].props.title).toBe("Add where you plan to deliver");
  // Mid-contraction it rests where it was, so Start never moves what's under it.
  await act(async () => target("Start")!.props.onPress());
  await refresh();
  expect(quiet().map((row) => row.props.disabled)).toEqual([true]);
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, contacts: { delivery: { name: "GMH", phone: "671-555-0103" } } } };
  await refresh();
  // Once, on the call sheet, whether or not one's timing.
  expect(calls().map((call) => call.props.line.contact.name)).toEqual(["GMH"]);
});
it("shows the people she chose for the call sheet, in her order, and nobody else", async () => {
  const b = setup(), calls = () => renderer!.root.findAll((n) => String(n.type) === "CallContact").map((call) => call.props.line.contact.name);
  const people = { entries: [
    { id: "g", name: "Guam Memorial", phone: "671-555-0103", call: false, role: "delivery" as const },
    { id: "c", name: "Dr. Sheih’s clinic", phone: "671-555-0100", note: "Not sure if it’s time", call: true },
    { id: "s", name: "Dr. Sheih", phone: "671-555-0199", note: "Emergencies", call: true },
  ], call_sheet: ["c", "s"] };
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, contacts: { delivery: { name: "Guam Memorial", phone: "671-555-0103" } },
    care_contacts: { space_id: null, revision: 1, shared: false, people } } };
  await mount();
  expect(calls()).toEqual(["Dr. Sheih’s clinic", "Dr. Sheih"]);
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, care_contacts: { space_id: null, revision: 2, shared: false, people: { ...people, call_sheet: ["s", "c"] } } } };
  await refresh();
  expect(calls()).toEqual(["Dr. Sheih", "Dr. Sheih’s clinic"]);
  // An older API has no list: where she plans to deliver, as before.
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, care_contacts: undefined } };
  await refresh();
  expect(calls()).toEqual(["Guam Memorial"]);
});
it("saves on Start and on Stop, as one record, with Undo, in a big target", async () => {
  setup();
  await mount();
  expect(target("Start")!.props.style.minHeight).toBeGreaterThanOrEqual(120);
  await act(async () => { await target("Start")!.props.onPress(); });
  await refresh();
  expect(saves()).toHaveLength(1);
  expect(saves()[0].record).toMatchObject({ kind: "contraction", child_id: "baby", title: "Contraction", occurred_at: start.toISOString(), data: {} });
  expect(scope.toast.mock.lastCall![1].label).toBe("Undo");
  await act(async () => { vi.advanceTimersByTime(45_000); });
  await act(async () => { await target("Stop")!.props.onPress(); });
  await refresh();
  // The stop is its own durable change with its own identity, not an edit that could conflict.
  expect(saves()).toHaveLength(1);
  expect(stops()).toEqual([expect.objectContaining({ record_id: saves()[0].record.id, action: expect.objectContaining({ action: "finish", at: new Date(start.getTime() + 45_000).toISOString() }) })]);
  expect(pendingRecords(scope.account.state)[0].data.end_at).toBe(new Date(start.getTime() + 45_000).toISOString());
  expect(target("Start")).toBeDefined();
  expect(strip()).toBe("This session: 1 timed, average length 45 seconds");
});

it("takes back the stop on Undo, with its own identity, even after the stop has gone out", async () => {
  setup();
  await mount();
  await act(async () => { await target("Start")!.props.onPress(); }); await refresh();
  await act(async () => { await target("Stop")!.props.onPress(); }); await refresh();
  await act(async () => { await scope.toast.mock.lastCall![1].onPress(); }); await refresh();
  expect(stops().map((m) => m.action.action)).toEqual(["finish", "undo"]);
  expect(stops()[1].action.target).toBe(stops()[0].id);
  expect(target("Stop")).toBeDefined();
});

it("keeps the session after a stop, and starts a new one after a break of over 2 hours", async () => {
  setup();
  await mount();
  await act(async () => { await target("Start")!.props.onPress(); }); await refresh();
  await act(async () => { vi.advanceTimersByTime(45_000); });
  await act(async () => { await target("Stop")!.props.onPress(); }); await refresh();
  expect(strip()).toContain("1 timed");
  await act(async () => { vi.advanceTimersByTime(2 * 60 * 60_000); }); await refresh();
  // Nothing in this session: no whole-session line, and the last hour reads 0.
  expect(strips()).toEqual([]);
  expect(now()).toBe("Last hour: 0 timed");
  // Earlier sessions come straight after this one's list, one line each (item 8); Call stays pinned under the timer.
  expect(json()).toContain("Earlier today");
  expect(json().indexOf("Earlier today")).toBeLessThan(json().indexOf("Hospital call sheet"))
  // Its own session, with no "apart" back to the last one.
  await act(async () => { await target("Start")!.props.onPress(); }); await refresh();
  expect(strip()).toBe("This session: 1 timed");
  expect(listed()[0].props.accessibilityLabel).not.toContain("apart");
});

describe("the first screen", () => {
  it("puts the timer, what to do first, this session's numbers and its list in that order, before anything else", async () => {
    const b = setup();
    b.state = { ...b.state, records: [ended("c", 2, 62), ended("b", 7, 58), ended("a", 12, 60)] };
    await mount();
    expect(strip()).toBe("This session: 3 timed, average length 1 minute, average apart 5 minutes, start to start");
    const tree = json(), order = ["Start", "right away", "Last hour", "Apart is from the start of one", "This session · since", "\"1 min 2 sec\"", "What my doctor told me", "Hospital call sheet", "When to call", "CDC, Hear Her"];
    order.forEach((text) => expect(tree).toContain(text));
    expect(order.map((text) => tree.indexOf(text))).toEqual(order.map((text) => tree.indexOf(text)).sort((x, y) => x - y));
    // One line in three columns: started, apart, length, in minutes and seconds.
    expect(words()).toContain("5 min | 1 min 2 sec");
  });
  it("shows how far along in weeks and days, and when timing began", async () => {
    const b = setup();
    b.state = { ...b.state, records: [ended("b", 7, 58), ended("a", 12, 60)] };
    await mount();
    // Counted on the profile's calendar (Guam), as the screen does, not the test machine's.
    const { pregnancyProgress, profileToday } = await import("./timing");
    const progress = pregnancyProgress("2026-12-10", profileToday(new Date(start), "Pacific/Guam"))!;
    expect(words()).toContain(`${progress.week} weeks${progress.day ? ` ${progress.day} day${progress.day === 1 ? "" : "s"}` : ""}`);
    expect(words()).toMatch(/This session · since \d{1,2}:\d{2}/);
  });
  it("keeps rest time off the list: spacing there is start to start", async () => {
    const b = setup();
    b.state = { ...b.state, records: [ended("b", 7, 58), ended("a", 12, 60)] };
    await mount();
    expect(listed().map((row) => row.props.accessibilityLabel)).toEqual([expect.stringMatching(/58 seconds long, 5 minutes apart$/), expect.stringMatching(/1 minute long$/)]);
    expect(json()).not.toMatch(/rest/i);
  });
  it("keeps Help one tap away in the header", async () => {
    setup();
    await mount();
    // The shared care header, the same word pill as every other page (its own tests are in ui-primitives.test.tsx).
    expect(String(help().type)).toBe("CareActions");
  });
});

describe("a long labor", () => {
  const many = (count: number) => Array.from({ length: count }, (_, i) => ended(`m${i}`, i * 3 + 1, 50));
  it("reads enough pages for the whole session", async () => {
    setup();
    await mount();
    expect(scope.careOptions).toMatchObject({ kinds: ["contraction"], limit: 500, pages: 5 });
  });
  it("says what the summary covers, not when timing began, once the session runs past what's loaded", async () => {
    const b = setup();
    b.state = { ...b.state, records: many(500) };
    scope.incomplete = true;
    await mount();
    expect(words()).toContain("Summary covers the last 500 contractions");
    expect(words()).not.toContain("Timing began");
    await confirmCopy();
    expect(scope.copy.mock.lastCall![0]).toContain("Summary covers the last 500 contractions");
    expect(scope.copy.mock.lastCall![0]).not.toMatch(/Timing began|Since then/);
  });
  it("says when timing began when the whole session is loaded, even at exactly 500", async () => {
    const b = setup();
    b.state = { ...b.state, records: many(500) };
    await mount();
    expect(words()).toContain("This session · since");
    expect(words()).not.toContain("Summary covers");
  });
  it("says when timing began when there's more, but this session started within what's loaded", async () => {
    const b = setup();
    b.state = { ...b.state, records: [ended("now", 2, 50), ended("then", 3 * 60, 50)] };
    scope.incomplete = true;
    await mount();
    expect(words()).toContain("This session · since");
  });
});

it("keeps a second phone's timer to one line above this session's numbers, its Stop a full-size target", async () => {
  const b = setup();
  b.state = { ...b.state, records: [running("mine", 1), running("theirs", 2), ended("before", 8, 60)] };
  await mount();
  const stopOne = button("Stop this one")[0];
  // A short label, so the Stop beside it never pushes the line onto a second.
  expect(stopOne.props.title).toBe("Stop");
  expect(stopOne.props.size).toBeUndefined();
  const line = renderer!.root.findAll((n) => String(n.type) === "View" && n.props.style?.flexDirection === "row" && n.findAll((m) => m === stopOne).length > 0)[0];
  expect(line.props.style.flexWrap).toBeUndefined();
  expect(line.props.style.padding).toBeUndefined();
  expect(line.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).toEqual(["Also timing · 2 minutes"]);
  expect(line.findAll((n) => String(n.props.accessibilityLabel).startsWith("Another one is still timing, started"))).toHaveLength(1);
  expect(renderer!.root.findAll((n) => String(n.type) === "Card" && n.findAll((m) => m === stopOne).length > 0)).toEqual([]);
  const tree = json();
  expect(tree.indexOf("Also timing")).toBeLessThan(tree.indexOf("Apart is from the start of one"));
  // A sync alert showing up comes after its Stop, so it can't move that button under her finger (UI-07, #1009).
  expect(tree.indexOf("Stop this one")).toBeLessThan(tree.indexOf("SyncStatus"));
  expect(tree.indexOf("SyncStatus")).toBeLessThan(tree.indexOf("Apart is from the start of one"));
});

it("uses the small title on an iPhone SE, so this session's first row is on the first screen", async () => {
  setup();
  await mount();
  expect(renderer!.root.findAll((n) => String(n.type) === "Screen")[0].props.compactTitle).toBe(false);
  scope.height = 667;
  try {
    await refresh();
    expect(renderer!.root.findAll((n) => String(n.type) === "Screen")[0].props.compactTitle).toBe(true);
    expect(target("Start")!.props.style.minHeight).toBeGreaterThanOrEqual(140);
  } finally { scope.height = 0; }
});

it("keeps Started and Stopped, with their Undo, below this session's numbers rather than over them", async () => {
  setup();
  await mount();
  expect(renderer!.root.findAll((n) => String(n.type) === "Screen")[0].props.lowToasts).toBe(true);
});

describe("the hospital call sheet", () => {
  it("copies and shares the same plain summary, with what she typed about other symptoms", async () => {
    const b = setup();
    b.state = { ...b.state, records: [ended("c", 2, 62), ended("b", 7, 58), ended("a", 12, 60)] };
    await mount();
    const field = renderer!.root.findAll((n) => String(n.type) === "Field").find((n) => n.props.label === "Other symptoms")!;
    await act(async () => field.props.onChange("Some fluid"));
    await confirmCopy();
    await confirmShare();
    const copied = scope.copy.mock.lastCall![0];
    expect(scope.share.mock.lastCall![0]).toEqual({ message: copied });
    expect(copied).toMatch(/^Contraction timing\nPregnancy: \d+ weeks/);
    expect(copied).toContain("Last hour: 3 contractions, about 5 minutes apart, about 1 minute long");
    expect(copied).toContain("Since then: 3 contractions, average apart 5 minutes, average length 1 minute");
    expect(copied).toContain("Other symptoms: Some fluid");
    expect(copied).not.toMatch(/5-1-1|hospital|labor|normal|should/i);
    expect(scope.toast).toHaveBeenCalledWith("Copied.");
  });
  it("still shows what to do first with nothing timed, since some calls come before any math", async () => {
    setup();
    await mount();
    expect(strips()).toEqual([]);
    expect(now()).toBe("Last hour: 0 timed");
    expect(words()).toContain("right away or go to the hospital");
    expect(words()).toContain("Nothing timed in this session yet");
  });
});

it("keeps two overlapping contractions in reach, and either can be stopped", async () => {
  const b = setup();
  b.state = { ...b.state, records: [running("mine", 1), running("theirs", 2)] };
  await mount();
  // The big button stops the newest. The other is named beside it, not hidden.
  expect(target("Stop")).toBeDefined();
  expect(words()).toContain("Also timing");
  await act(async () => { await button("Stop this one")[0].props.onPress(); }); await refresh();
  expect(stops()).toEqual([expect.objectContaining({ record_id: "theirs" })]);
  expect(button("Stop this one")).toEqual([]);
  await act(async () => { await target("Stop")!.props.onPress(); }); await refresh();
  expect(stops().map((m) => m.record_id)).toEqual(["theirs", "mine"]);
  expect(target("Start")).toBeDefined();
});

describe("the doctor note", () => {
  const note = (id: string, child: string, body: string): BabyRecord => ({ ...optimisticRecord({ id, kind: "journal", title: "What my doctor told me", body, child_id: child, occurred_at: start.toISOString(), data: { provenance: "clinician_instruction" } }), revision: 1 });
  const field = () => renderer!.root.findAll((n) => String(n.type) === "TextInput")[0];
  const sisters = (b: ReturnType<typeof setup>, selected: string) => {
    b.state = { ...b.state, selectedChild: selected, bootstrap: { ...b.state.bootstrap!, children: [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10" }, { id: "sister", name: "Noa", revision: 1, due_date: "2026-12-10" }] } };
  };
  it("never shows or overwrites another baby's", async () => {
    const b = setup();
    sisters(b, "baby");
    b.state = { ...b.state, records: [note("theirs", "sister", "Sister's note")] };
    await mount();
    expect(field().props.value).toBe("");
    await act(async () => field().props.onChangeText("Mia's note"));
    await act(async () => field().props.onBlur());
    expect(saves()[0].record).toMatchObject({ child_id: "baby", body: "Mia's note" });
    expect(saves()[0].record.id).not.toBe("theirs");
  });
  it("looks for this baby's only", async () => {
    const b = setup();
    sisters(b, "baby");
    b.api.search = vi.fn(async () => ({ items: [note("theirs", "sister", "Sister's note")], total: 1, has_more: false }));
    await mount();
    expect(b.api.search).toHaveBeenCalledWith("What my doctor told me", "journal", "baby", { limit: 5 });
    expect(b.state.records.some((row) => row.id === "theirs")).toBe(false);
  });
  it("saves what's typed to the baby it was typed for, and starts from the other's when the baby changes", async () => {
    const b = setup();
    sisters(b, "baby");
    b.state = { ...b.state, records: [note("theirs", "sister", "Sister's note")] };
    await mount();
    await act(async () => field().props.onChangeText("Half typed for Mia"));
    b.state = { ...b.state, selectedChild: "sister" };
    await refresh();
    expect(field().props.value).toBe("Sister's note");
    expect(saves()[0].record).toMatchObject({ child_id: "baby", body: "Half typed for Mia" });
    expect(pendingRecords(b.state).find((row) => row.id === "theirs")?.body).toBe("Sister's note");
  });
});

it("starts once on a double tap", async () => {
  setup();
  await mount();
  await act(async () => { const press = target("Start")!.props.onPress; void press(); void press(); });
  expect(saves()).toHaveLength(1);
});

it("shows immediate preterm routing before the timer's numbers, without a timing rule", async () => {
  setup();
  await mount();
  const all = words();
  expect(all).toContain("Before 37 weeks");
  expect(all).toContain("right away or go to the hospital");
  expect(all).not.toMatch(/5-1-1|wait an hour|you are okay/);
  expect(json().indexOf("right away")).toBeLessThan(json().indexOf("What my doctor told me"));
  expect(all).toContain("Urgent maternal warning signs, during pregnancy and in the year after delivery.");
  expect(all).toContain("CDC, Hear Her: Urgent Maternal Warning Signs");
  await act(async () => { target("Source: CDC")!.props.onPress(); });
  expect(scope.open).toHaveBeenCalledWith("https://www.cdc.gov/hearher/maternal-warning-signs/index.html");
});

it("keeps what her doctor told her as one private entry labelled a clinician instruction, offline too", async () => {
  const b = setup();
  await mount();
  const field = () => renderer!.root.findAll((n) => String(n.type) === "TextInput")[0];
  expect(field().props.accessibilityLabel).toBe("What my doctor told me");
  await act(async () => field().props.onChangeText("Call the office at 5 minutes apart"));
  await act(async () => field().props.onBlur());
  expect(saves()[0].record).toMatchObject({ kind: "journal", title: "What my doctor told me", body: "Call the office at 5 minutes apart", data: { provenance: "clinician_instruction" } });
  await refresh();
  await act(async () => field().props.onChangeText("Call at 4 minutes apart"));
  await act(async () => field().props.onBlur());
  expect(saves()).toHaveLength(2);
  expect(saves()[1].record.id).toBe(saves()[0].record.id);
  expect(b.records.filter((row: BabyRecord) => row.kind === "journal")).toHaveLength(1);
  await refresh();
  await act(async () => field().props.onBlur());
  expect(saves()).toHaveLength(2);
});

it("saves a note she leaves mid-typing, and finds one from another phone", async () => {
  const b = setup();
  const remote = optimisticRecord({ id: "note", kind: "journal", title: "What my doctor told me", body: "From the other phone", child_id: "baby", occurred_at: start.toISOString(), data: { provenance: "clinician_instruction" } });
  b.api.search.mockResolvedValueOnce({ items: [remote], total: 1, has_more: false });
  await mount();
  await refresh();
  expect(renderer!.root.findAll((n) => String(n.type) === "TextInput")[0].props.value).toBe("From the other phone");
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "TextInput")[0].props.onChangeText("Changed, then left"));
  await act(async () => renderer!.unmount());
  renderer = undefined;
  expect(saves()[0].record).toMatchObject({ id: "note", body: "Changed, then left" });
});

it("leaves being offline to the one calm line, and still says when something else went wrong", async () => {
  const account = setup() as ReturnType<typeof setup> & { unreachable?: boolean; online?: boolean };
  scope.careError = "Could not connect.";
  account.unreachable = true;
  await mount();
  const notices = () => json();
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


it("makes Start the most prominent control, capped at 1.5× text", async () => {
  setup();
  await mount();
  const start = target("Start")!;
  expect(start.props.style.backgroundColor).toBe("clay");
  const label = start.findAll((n) => String(n.type) === "Text")[0];
  expect(label.props.maxFontSizeMultiplier).toBe(1.5);
  expect(label.props.style.fontSize).toBeGreaterThan(40);
  expect(json().indexOf("Start")).toBe(json().search(/Start|right away|Timed/));
});

it("ships every preterm sign and do-not-wait route", async () => {
  await mount();
  const text = json();
  expect(text.indexOf("Before 37 weeks")).toBeLessThan(text.indexOf("Apart is from the start of one"));
  // Each sign starts its own line in the list now, with a capital letter: the words are the reviewed ones.
  for (const phrase of ["Before 37 weeks", "don’t wait", "cramps with or without diarrhea", "watery, bloody or mucus discharge", "more discharge", "pelvic or lower belly pressure", "constant low, dull backache", "water breaking with a gush or trickle", "right away or go to the hospital"])
    expect(text.toLowerCase()).toContain(phrase.toLowerCase());
});
it("reads as Kami's contractions on her partner's phone, and plain Contractions on hers or when it isn't clear", async () => {
  const b = setup(), title = () => renderer!.root.findAll((n) => String(n.type) === "Screen")[0].props.title;
  const people = (kamiRole: string) => ({ items: [{ app_user_id: "kami", role: kamiRole, status: "active", access_version: 1, display_name: "Kami" },
    { app_user_id: "leon", role: "parent", status: "active", access_version: 1, display_name: "Leon" }] });
  Object.assign(b.state.bootstrap!, { people: { kami: "Kami", leon: "Leon" }, reminders: { push: true, family_news: true },
    spaces: [{ id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }] });
  Object.assign(b.state.bootstrap!.children[0], { details: { expecting_member: "kami", expecting_confirmed: true }, space_id: "fam" });
  Object.assign(b, { owner: "leon", api: { ...b.api, familyMembers: vi.fn(async () => people("parent")) } });
  await mount();
  expect(title()).toBe("Kami’s contractions");
  // The week's guidance under her name is about her too, not "you".
  expect(words()).toContain("don’t wait if Kami has any signs of preterm labor");
  await act(async () => renderer!.unmount());
  Object.assign(b, { owner: "kami" });
  await mount();
  expect(title()).toBe("Contractions");
  await act(async () => renderer!.unmount());
  // Kami isn't a parent here: the answer doesn't hold, so no guessing.
  Object.assign(b, { owner: "leon", api: { ...b.api, familyMembers: vi.fn(async () => people("caregiver")) } });
  await mount();
  expect(title()).toBe("Contractions");
  await act(async () => renderer!.unmount());
  // With no signal, the family's answer on this phone still stands.
  Object.assign(b, { api: { ...b.api, familyMembers: vi.fn(async () => { throw new Error("offline"); }) } });
  await mount();
  expect(title()).toBe("Kami’s contractions");
  await act(async () => renderer!.unmount());
  // Nobody has said, and a guess settles nothing: everyday words, on his phone and on hers.
  b.state.bootstrap!.children[0].details = { expecting_member: "leon", expecting_confirmed: false };
  Object.assign(b, { api: { ...b.api, familyMembers: vi.fn(async () => people("parent")) } });
  await mount();
  expect(title()).toBe("Contractions");
  expect(words()).toContain("don’t wait if there are any signs of preterm labor");
  await act(async () => renderer!.unmount());
  Object.assign(b, { owner: "kami" });
  await mount();
  expect(title()).toBe("Contractions");
  expect(words()).not.toContain("Leon’s");
});

it("on her partner's phone, the note, the early-labor notice and the care-team line are about Kami, and the saved note still has its one title", async () => {
  const b = setup(), people = { items: [{ app_user_id: "kami", role: "parent", status: "active", access_version: 1, display_name: "Kami" },
    { app_user_id: "leon", role: "parent", status: "active", access_version: 1, display_name: "Leon" }] };
  Object.assign(b.state.bootstrap!, { people: { kami: "Kami", leon: "Leon" }, reminders: { push: true, family_news: true },
    spaces: [{ id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }] });
  Object.assign(b.state.bootstrap!.children[0], { details: { expecting_member: "kami", expecting_confirmed: true }, space_id: "fam" });
  Object.assign(b, { owner: "leon", api: { ...b.api, familyMembers: vi.fn(async () => people) } });
  await mount();
  const field = () => renderer!.root.findAll((n) => String(n.type) === "TextInput")[0];
  expect(field().props.accessibilityLabel).toBe("What Kami’s doctor said");
  expect(words()).toContain("What Kami’s doctor said");
  expect(words()).toContain("Before 37 weeks, don’t wait if Kami has any signs of preterm labor. Call Kami’s care team right away");
  expect(words()).toContain("Kami’s care team says when to call or go in.");
  expect(words()).not.toMatch(/What my doctor|Your care team|don’t wait if you|your water/);
  await act(async () => field().props.onChangeText("Come in at 5 minutes apart"));
  await act(async () => field().props.onBlur());
  expect(saves()[0].record).toMatchObject({ title: "What my doctor told me", data: { provenance: "clinician_instruction" } });
  await act(async () => renderer!.unmount());
  // Not said yet: everyday words, never "you" and never a guessed name.
  b.state.bootstrap!.children[0].details = { expecting_member: "leon", expecting_confirmed: false };
  await mount();
  expect(words()).toContain("What the doctor said");
  expect(words()).toContain("The care team says when to call or go in.");
  expect(words()).not.toMatch(/Kami’s|Leon’s|What my doctor|Your care team/);
  await act(async () => renderer!.unmount());
  // Hers: unchanged.
  Object.assign(b, { owner: "kami" });
  b.state.bootstrap!.children[0].details = { expecting_member: "kami", expecting_confirmed: true };
  await mount();
  expect(words()).toContain("What my doctor told me");
  expect(words()).toContain("Your care team tells you when to call or go in.");
});

it("shows live time since last start and last duration on Start, and duration plus gap on Stop", async () => {
  setup();
  await mount();
  await act(async () => { await target("Start")!.props.onPress(); }); await refresh();
  await act(async () => { vi.advanceTimersByTime(50_000); }); await refresh();
  const firstStop = target("Stop")!;
  expect(firstStop.props.accessibilityLiveRegion).toBeUndefined();
  expect(firstStop.props.accessibilityLabel).toMatch(/^Stop\. Timing, 50 sec, started .+$/);
  expect(firstStop.props.accessibilityLabel).not.toContain("from last start");
  await act(async () => { await firstStop.props.onPress(); }); await refresh();
  await act(async () => { vi.advanceTimersByTime(200_000); }); await refresh();
  expect(words()).toContain("4 min 10 sec since last start · last 50 sec");
  expect(target("Start")!.props.accessibilityLabel).toBe("Start. 4 min 10 sec since last start · last 50 sec");
  await act(async () => { await target("Start")!.props.onPress(); }); await refresh();
  await act(async () => { vi.advanceTimersByTime(15_000); }); await refresh();
  expect(words()).toContain("4 min 10 sec from last start");
  const secondStop = target("Stop")!;
  expect(secondStop.props.accessibilityLiveRegion).toBeUndefined();
  expect(secondStop.props.accessibilityLabel).toMatch(/^Stop\. Timing, 15 sec, started .+\. 4 min 10 sec from last start$/);
});

it("ignores a stale primary or extra Stop press once the 30-minute cutoff has passed", async () => {
  const b = setup();
  b.state = { ...b.state, records: [running("mine", 29), running("theirs", 29)] };
  await mount();
  const stalePrimaryStop = target("Stop")!.props.onPress as () => Promise<void>;
  const staleExtraStop = button("Stop this one")[0].props.onPress as () => Promise<void>;
  // Advance past 30 minutes without re-rendering first, simulating a press between ticks.
  vi.setSystemTime(new Date(start.getTime() + 60_000));
  await act(async () => { await staleExtraStop(); });
  expect(stops()).toEqual([]);
  expect(scope.toast).not.toHaveBeenCalled();
  await act(async () => { await stalePrimaryStop(); });
  expect(stops()).toEqual([]);
  expect(scope.toast).not.toHaveBeenCalled();
  expect(target("Start")).toBeDefined();
  expect(button("Stop this one")).toEqual([]);
});

describe("the pinned Call button (#912)", () => {
  // Leon's list, Dec 6 (#905).
  const clinic = { id: "c", name: "Dr. Sheih’s clinic", phone: "671-555-0100", note: "Not sure if it’s time", call: true };
  const sheih = { id: "s", name: "Dr. Sheih", phone: "671-555-0199", note: "Emergencies", call: true };
  const withPeople = (b: ReturnType<typeof setup>, entries: object[], call_sheet: string[]) => {
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, contacts: {}, care_contacts: { space_id: null, revision: 1, shared: false, people: { entries, call_sheet } } } as DeviceState["bootstrap"] };
  };
  const pinned = () => renderer!.root.findAll((n) => String(n.type) === "Button" && String(n.props.title).startsWith("Call "));

  it("calls the first person on the call sheet, straight under the timer and ahead of the warning notice, and dials as Help does", async () => {
    const b = setup();
    withPeople(b, [clinic, sheih], ["c", "s"]);
    await mount();
    expect(pinned()).toHaveLength(1);
    expect(pinned()[0].props).toMatchObject({ title: "Call Dr. Sheih’s clinic", accessibilityLabel: "Call Dr. Sheih’s clinic, 671-555-0100", size: "lg" });
    // The call first, then the warning notice, what needs her about sync, then the rest of the first screen.
    const tree = json(), order = ["Start", "Call Dr. Sheih’s clinic", "right away", "SyncStatus", "Last hour"];
    expect(order.map((text) => tree.indexOf(text))).toEqual(order.map((text) => tree.indexOf(text)).sort((x, y) => x - y));
    expect(tree.indexOf("right away")).toBeGreaterThanOrEqual(0);
    await act(async () => pinned()[0].props.onPress());
    expect(scope.open).toHaveBeenCalledWith("tel:6715550100");
    // Her order decides who it is.
    withPeople(b, [clinic, sheih], ["s", "c"]);
    await refresh();
    expect(pinned().map((call) => call.props.title)).toEqual(["Call Dr. Sheih"]);
  });
  it("says the number when the phone can't call", async () => {
    const b = setup();
    withPeople(b, [clinic], ["c"]);
    scope.open.mockRejectedValueOnce(new Error("no phone"));
    await mount();
    await act(async () => { pinned()[0].props.onPress(); await Promise.resolve(); });
    expect(scope.toast).toHaveBeenCalledWith("This device couldn’t do that. The number is 671-555-0100.");
  });
  it("shows nothing without a number or with the call button off, and never moves on to the next person", async () => {
    const b = setup();
    withPeople(b, [{ ...clinic, call: false }, sheih], ["c", "s"]);
    await mount();
    expect(pinned()).toEqual([]);
    withPeople(b, [{ ...clinic, phone: "" }, sheih], ["c", "s"]);
    await refresh();
    expect(pinned()).toEqual([]);
    withPeople(b, [clinic, sheih], []);
    await refresh();
    expect(pinned()).toEqual([]);
    // Nobody saved, and an older API's delivery place.
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, care_contacts: undefined, contacts: { delivery: { name: "GMH", phone: "671-555-0103" } } } };
    await refresh();
    expect(pinned().map((call) => call.props.title)).toEqual(["Call GMH"]);
  });
  it("keeps Start at least 140pt on an SE, with the call straight under it at every text size", async () => {
    const b = setup();
    withPeople(b, [clinic], ["c"]);
    scope.height = 667;
    for (const fontScale of [1, 3]) {
      scope.fontScale = fontScale;
      await act(async () => renderer?.unmount()); renderer = undefined;
      await mount();
      expect(target("Start")!.props.style.minHeight).toBeGreaterThanOrEqual(140);
      // The name only, so it doesn't break mid-number, and its text stops growing before it takes the first screen.
      expect(pinned()[0].props).toMatchObject({ title: "Call Dr. Sheih’s clinic", maxFontSizeMultiplier: 2 });
      expect(pinned()[0].props.title).not.toContain("671");
    }
  });
});

describe("Start and Stop never change the target's size (UI-07)", () => {
  const card = () => target("Start") ?? target("Stop")!;
  const shape = () => card().findAll((n) => String(n.type) === "Text").map((n) => ({ fontSize: n.props.style.fontSize, lineHeight: n.props.style.lineHeight, minHeight: n.props.style.minHeight, lines: n.props.numberOfLines }));
  it.each([1, 1.3, 3])("keeps the clock's and the spacing's lines, at text size %s", async (fontScale) => {
    setup();
    scope.fontScale = fontScale;
    await mount();
    const before = shape(), hidden = () => card().findAll((n) => String(n.type) === "Text").map((n) => n.props.style.opacity ?? 1);
    expect(hidden()).toEqual([1, 0, 0]);
    // Two lines of room for the spacing, at the size it grows to.
    expect(before[2].minHeight).toBe(2 * 20 * Math.min(fontScale, 1.3));
    await act(async () => target("Start")!.props.onPress()); await refresh();
    expect(target("Stop")).toBeDefined();
    expect(shape()).toEqual(before);
    expect(hidden()[1]).toBe(1);
    await act(async () => { vi.advanceTimersByTime(45_000); });
    await act(async () => target("Stop")!.props.onPress()); await refresh();
    // Stopped: the spacing says when the last one was, in the same room.
    expect(shape()).toEqual(before);
    expect(hidden()).toEqual([1, 0, 1]);
  });
});

describe("sync on the timer screen (UI-07)", () => {
  const statuses = () => renderer!.root.findAll((n) => String(n.type) === "SyncStatus").map((n) => ({ only: n.props.only, reserve: !!n.props.reserve }));
  it("keeps what needs her above this session's numbers, and the quiet line's room under its list", async () => {
    const b = setup();
    b.state = { ...b.state, outbox: [], } as DeviceState;
    await mount();
    for (let i = 0; i < 3; i++) {
      await act(async () => target("Start")!.props.onPress()); await refresh();
      await act(async () => { vi.advanceTimersByTime(30_000); });
      await act(async () => target("Stop")!.props.onPress()); await refresh();
      await act(async () => { vi.advanceTimersByTime(60_000); });
    }
    expect(statuses()).toEqual([{ only: "alerts", reserve: false }, { only: "line", reserve: true }]);
    const tree = json();
    // "Sign-in needed to sync" is never under a long list: it comes before the numbers and the first row.
    expect(tree.indexOf("SyncStatus")).toBeLessThan(tree.indexOf("Apart is from the start of one"));
    expect(tree.lastIndexOf("SyncStatus")).toBeGreaterThan(tree.indexOf("Apart is from the start of one"));
    expect(listed().length).toBeGreaterThan(0);
    expect(tree.lastIndexOf("SyncStatus")).toBeGreaterThan(tree.indexOf(String(listed().at(-1)!.props.accessibilityLabel)));
  });
  it.each([1, 1.3, 3])("draws Start down by half of what's unseen under it, at text size %s, so it reads centred", async (fontScale) => {
    setup();
    scope.fontScale = fontScale;
    await mount();
    const label = () => target("Start")!.findAll((n) => String(n.type) === "Text")[0].props.style.transform[0].translateY;
    // Nothing timed yet: both lines unseen.
    expect(label()).toBe((28 * Math.min(fontScale, 1.4) + 4 + 2 * 20 * Math.min(fontScale, 1.3) + 4) / 2);
    await act(async () => target("Start")!.props.onPress()); await refresh();
    // The first one timing: its clock shows, and only the spacing is unseen.
    const [stop, clock] = target("Stop")!.findAll((n) => String(n.type) === "Text");
    expect(stop.props.style.transform[0].translateY).toBe((2 * 20 * Math.min(fontScale, 1.3) + 4) / 2);
    // Its clock moves with it, so Stop never draws over the time.
    expect(clock.props.style.transform[0].translateY).toBe(stop.props.style.transform[0].translateY);
  });
});

describe("when her rule is met (#979)", () => {
  /** Full term, so the app's own 5-1-1 applies. */
  function term(patch: Record<string, unknown> = {}) {
    const b = setup(), child = { ...b.state.bootstrap!.children[0], due_date: "2026-11-20", ...patch };
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [child as any] } };
    return b;
  }
  /** Eleven, 5 minutes apart, 60 seconds each, the oldest 55 minutes ago: one more at the start makes an hour of 5-1-1. */
  const almost = () => Array.from({ length: 11 }, (_, k) => ended(`h${k}`, 5 + 5 * k, 60));
  const alerts = () => renderer!.root.findAll((n) => String(n.type) === "View" && n.props.accessibilityRole === "alert");
  const parked = () => renderer!.root.findAll((n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel).startsWith("Rule matched. Show"));
  const settle = async () => { await refresh(); await refresh(); };
  const timeOne = async (seconds = 60) => {
    await act(async () => { await target("Start")!.props.onPress(); }); await refresh();
    await act(async () => { vi.advanceTimersByTime(seconds * 1000); });
    await act(async () => { await target("Stop")!.props.onPress(); }); await settle();
  };
  const dismiss = async () => { await act(async () => { await button("Dismiss this alert")[0].props.onPress(); }); await settle(); };
  const headline = "Your contractions match your 5-1-1 plan for the last hour.", action = "Call your provider or head in, as planned.";
  const titled = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === title);
  /** What the open sheet says went wrong, straight under its Save and above Cancel (#1051 review). */
  const sheetProblem = () => {
    const sheet = renderer!.root.findAll((n) => String(n.type) === "Sheet")[0];
    const order = sheet.children.map((n) => typeof n === "string" ? n : String(n.type) === "Button" ? n.props.title : typeof n.type === "function" ? "SheetProblem" : String(n.type));
    expect(order.slice(order.indexOf("Save"), order.indexOf("Save") + 3)).toEqual(["Save", "SheetProblem", "Cancel"]);
    return sheet.findAll((n) => String(n.type) === "SheetProblem")[0]?.props.children;
  };

  it("shows the rule the timer is checking, on the first screen, from a known 37 weeks", async () => {
    term();
    await mount();
    expect(words()).toContain("When to go: 5-1-1");
    expect(json().indexOf("When to go: 5-1-1")).toBeLessThan(json().indexOf("Nothing timed in this session yet."));
  });

  it("keeps the family and generation an alert was raised for, and the contraction its session has reached (#991)", async () => {
    const b = term({ space_id: "fam" });
    b.state = { ...b.state, records: almost(), bootstrap: { ...b.state.bootstrap!, personal_space_id: "p",
      spaces: [{ id: "p", kind: "personal", role: "parent", generation: 2, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 7, access_version: 1 }] } as DeviceState["bootstrap"] };
    await mount();
    await timeOne();
    expect(b.state.laborAlerts!.baby).toMatchObject({ space_id: "fam", generation: 7, through: start.toISOString() });
  });
  it("says the plan matched, in the past, once contractions have stopped, and changes no more than those words (QA build 73 P7)", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    const banner = () => alerts()[0].findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join(""));
    const raised = banner(), held = b.state.laborAlerts!.baby;
    expect(raised[0]).toBe(headline);
    // Within the rule's own spacing it's still now.
    await act(async () => { vi.advanceTimersByTime(10 * 60_000); }); await settle();
    expect(banner()[0]).toBe(headline);
    // 34 minutes on, with nothing timing: past tense, and the same time under it.
    await act(async () => { vi.advanceTimersByTime(24 * 60_000); }); await settle();
    expect(banner()).toEqual(["Your contractions matched your 5-1-1 plan.", ...raised.slice(1)]);
    expect(raised[2]).toMatch(/^Matched /);
    // The alert itself is unchanged: same match, still shown, nothing raised again.
    expect(b.state.laborAlerts!.baby).toEqual(held);
    expect(effects.buzz).toHaveBeenCalledTimes(1);
    // Timing again, it's about now once more.
    await act(async () => { await target("Start")!.props.onPress(); }); await refresh();
    expect(banner()[0]).toBe(headline);
  });
  it("reads the banner's tense from the rows the alert uses, so another phone's new contraction counts before the page reloads (#1060 review)", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    await act(async () => { vi.advanceTimersByTime(34 * 60_000); }); await settle();
    expect(alerts()[0].findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join(""))[0]).toBe("Your contractions matched your 5-1-1 plan.");
    // The care page's list stays as it was (a quiet refresh that failed), while sync brings in one started on the other phone.
    scope.careAll = pendingRecords(b.state);
    b.state = { ...b.state, records: [...b.state.records, { ...optimisticRecord({ id: "other-phone", kind: "contraction", title: "Contraction", body: "", child_id: "baby",
      occurred_at: new Date(Date.now() - 20_000).toISOString(), data: {} }), revision: 1 }] };
    await settle();
    expect(alerts()[0].findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join(""))[0]).toBe(headline);
  });
  it("raises a banner with a haptic after the stop that completes the hour, once, and keeps it through later contractions", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    expect(alerts()).toHaveLength(0);
    expect(effects.buzz).not.toHaveBeenCalled();
    await timeOne();
    expect(alerts()).toHaveLength(1);
    expect(words()).toContain(headline);
    expect(words()).toContain(action);
    expect(effects.buzz).toHaveBeenCalledTimes(1);
    expect(effects.announce).toHaveBeenCalledWith(`${headline} ${action}`);
    expect(effects.lockScreen).toHaveBeenCalledWith("kami", "baby", "mine", `${b.state.laborAlerts!.baby.at}:5-1-1`);
    const { through: _through, space_id: _space, generation: _generation, ...raised } = b.state.laborAlerts!.baby;
    expect(raised).toEqual({ at: start.toISOString(), anchorId: saves()[0].record.id, rule: { apart_min: 5, long_min: 1, hours: 1 }, notice: start.toISOString(), author: "kami" });
    // It doesn't nag: more contractions, slower ones too, keep the same banner and raise nothing.
    await act(async () => { vi.advanceTimersByTime(20 * 60_000); });
    await timeOne(30);
    await timeOne(20);
    expect(alerts()).toHaveLength(1);
    expect(effects.buzz).toHaveBeenCalledTimes(1);
    expect(effects.lockScreen).toHaveBeenCalledTimes(1);
    // Slowing down never takes it back, up to the end of its session. With nothing timed for so long, it says so in the past.
    await act(async () => { vi.advanceTimersByTime(90 * 60_000); }); await settle();
    expect(alerts()).toHaveLength(1);
    expect(words()).toContain("Your contractions matched your 5-1-1 plan.");
    // Once nothing has been timed for 2 hours, the session is over: the banner goes (and nothing is left to show).
    await act(async () => { vi.advanceTimersByTime(3 * 60 * 60_000); }); await settle();
    expect(alerts()).toHaveLength(0);
    expect(parked()).toHaveLength(0);
    expect(effects.clearLockScreen).toHaveBeenCalledWith("kami", "baby", expect.any(String));
  });

  it("keeps Call where it was, above the banner rather than in it, with her doctor's note, and one call button in all", async () => {
    const b = term(), people = { entries: [{ id: "c", name: "Dr. Sheih’s clinic", phone: "671-555-0100", call: true }], call_sheet: ["c"] };
    b.state = { ...b.state, records: [...almost(), { ...optimisticRecord({ id: "note", kind: "journal", title: "What my doctor told me", body: "Come in at 5-1-1, call first", child_id: "baby",
      occurred_at: start.toISOString(), data: { provenance: "clinician_instruction" } }), revision: 1 }],
      bootstrap: { ...b.state.bootstrap!, contacts: {}, care_contacts: { space_id: null, revision: 1, shared: false, people } } as DeviceState["bootstrap"] };
    await mount();
    const calls = () => renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Call Dr. Sheih’s clinic");
    expect(calls()).toHaveLength(1);
    await timeOne();
    expect(alerts()).toHaveLength(1);
    expect(words()).toContain("Come in at 5-1-1, call first");
    expect(calls()).toHaveLength(1);
    expect(alerts()[0].findAll((n) => String(n.type) === "Button" && n.props.title === "Call Dr. Sheih’s clinic")).toHaveLength(0);
    const tree = json();
    expect(tree.indexOf("Call Dr. Sheih’s clinic")).toBeGreaterThanOrEqual(0);
    expect(tree.indexOf("Call Dr. Sheih’s clinic")).toBeLessThan(tree.indexOf(headline));
    expect(tree.indexOf(headline)).toBeLessThan(tree.indexOf(action));
    expect(tree.indexOf(action)).toBeLessThan(tree.indexOf("Come in at 5-1-1"));
  });

  it("is dismissed with one quiet tap and an Undo, leaves a way back while the session goes on, and is never raised again for it", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    // Dismiss is a quiet button, apart from Call.
    expect(titled("Dismiss")[0].props).toMatchObject({ variant: "ghost", maxFontSizeMultiplier: 2 });
    await dismiss();
    expect(alerts()).toHaveLength(0);
    expect(scope.toast.mock.lastCall![0]).toBe("Alert dismissed.");
    expect(scope.toast.mock.lastCall![1].label).toBe("Undo");
    expect(effects.clearLockScreen).toHaveBeenCalledWith("kami", "baby", expect.any(String));
    // Later contractions in the same session don't bring it back. A Started or Stopped toast replaces its Undo, but the row stays.
    await act(async () => { vi.advanceTimersByTime(6 * 60_000); });
    await timeOne();
    await timeOne();
    expect(alerts()).toHaveLength(0);
    expect(effects.buzz).toHaveBeenCalledTimes(1);
    expect(parked()).toHaveLength(1);
    await act(async () => { parked()[0].props.onPress(); }); await settle();
    expect(alerts()).toHaveLength(1);
    expect(parked()).toHaveLength(0);
    expect(b.state.laborAlerts!.baby.dismissed).toBe(false);
    expect(effects.buzz).toHaveBeenCalledTimes(1);
  });

  it("brings the banner back on the toast's Undo, without raising anything again", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    await dismiss();
    await act(async () => { await scope.toast.mock.lastCall![1].onPress(); }); await settle();
    expect(alerts()).toHaveLength(1);
    expect(b.state.laborAlerts!.baby.dismissed).toBe(false);
    expect(effects.buzz).toHaveBeenCalledTimes(1);
  });

  it("raises it again for a new session", async () => {
    const b = term();
    b.state = { ...b.state, records: almost(), laborAlerts: { baby: { at: new Date(start.getTime() - 9 * 3600_000).toISOString(), anchorId: "yesterday", rule: { apart_min: 5, long_min: 1, hours: 1 }, dismissed: true } } };
    await mount();
    await timeOne();
    expect(alerts()).toHaveLength(1);
    expect(effects.buzz).toHaveBeenCalledTimes(1);
  });

  it("doesn't raise it again when an older contraction syncs late or the full list replaces the cached rows", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    await dismiss();
    scope.read = false;
    await settle();
    b.state = { ...b.state, records: [...b.state.records, ended("late", 62, 60), ended("later", 67, 60)] };
    scope.read = true;
    await settle();
    // The oldest one deleted too: still the same session by time.
    b.state = { ...b.state, records: b.state.records.filter((r: BabyRecord) => r.id !== "h10" && r.id !== "later") };
    await settle();
    expect(effects.buzz).toHaveBeenCalledTimes(1);
    expect(alerts()).toHaveLength(0);
  });

  it("withdraws it, with a tombstone, and its Lock Screen notice, when the stop it matched at is undone, whether or not the list has been read, and raises a new match after", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    expect(alerts()).toHaveLength(1);
    // Offline, or the list cut short: the contraction is provably reopened here, so it doesn't matter.
    scope.read = false; scope.incomplete = true;
    b.state = { ...b.state, outbox: b.state.outbox.filter((m: Mutation) => m.type !== "session_action") };
    await settle();
    expect(alerts()).toHaveLength(0);
    expect(b.state.laborAlerts!.baby).toMatchObject({ retracted: true });
    expect(effects.clearLockScreen).toHaveBeenCalledWith("kami", "baby", expect.any(String));
    const clears = effects.clearLockScreen.mock.calls.length;
    await settle(); await settle();
    // Once: it settles, and nothing is cleared again.
    expect(effects.clearLockScreen.mock.calls.length).toBe(clears);
    // Stop again: a new match, so it buzzes and warns again.
    scope.read = true; scope.incomplete = false;
    await act(async () => { vi.advanceTimersByTime(90_000); });
    await act(async () => { await target("Stop")!.props.onPress(); }); await settle();
    expect(alerts()).toHaveLength(1);
    expect(effects.buzz).toHaveBeenCalledTimes(2);
    expect(effects.lockScreen).toHaveBeenCalledTimes(2);
    expect(b.state.laborAlerts!.baby.retracted).toBeUndefined();
  });

  it("only the watcher decides: the timer never raises or retracts, however its own list differs", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    // The timer's list (care.all) comes from the same state, so a delete anywhere shows here as the watcher sees it: one commit, no flapping.
    const saved = vi.fn(), commit = b.commit;
    b.commit = vi.fn(async (change: (state: DeviceState) => DeviceState) => { const before = b.state.laborAlerts; await commit(change); if (b.state.laborAlerts !== before) saved(); }) as any;
    b.state = { ...b.state, outbox: b.state.outbox.filter((m: Mutation) => m.type !== "session_action") };
    for (let n = 0; n < 6; n++) await settle();
    expect(saved).toHaveBeenCalledTimes(1);
    expect(effects.clearLockScreen.mock.calls.filter(([, id]) => id === "baby")).toHaveLength(1);
  });

  it("the timer's own list missing the anchor changes nothing the watcher holds", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    const held = b.state.laborAlerts!.baby;
    // `useTodayCare` hands the screen an independent list that lacks the anchor (a read of its own, before another phone's rows landed).
    scope.careAll = pendingRecords(b.state).filter((r: BabyRecord) => r.id !== held.anchorId);
    scope.read = true; scope.incomplete = false;
    for (let n = 0; n < 4; n++) await settle();
    expect(b.state.laborAlerts!.baby).toEqual(held);
    expect(alerts()).toHaveLength(1);
  });

  it("moves it to the newest contraction when the one it matched at is deleted and the rule still holds: no buzz, and a dismissal stays", async () => {
    const b = term(), rows = Array.from({ length: 13 }, (_, k) => ended(`m${k}`, 1 + 5 * k, 60));
    b.state = { ...b.state, records: rows, laborAlerts: { baby: { at: rows[1].occurred_at, anchorId: "m1", rule: { apart_min: 5, long_min: 1, hours: 1 }, dismissed: true } } };
    await mount();
    expect(effects.buzz).not.toHaveBeenCalled();
    b.state = { ...b.state, records: rows.filter((r) => r.id !== "m1") };
    await settle();
    expect(effects.buzz).not.toHaveBeenCalled();
    expect(b.state.laborAlerts!.baby).toMatchObject({ anchorId: "m0", dismissed: true });
    // Written explicitly on a move, so an alert stored before notices were recorded keeps the notice it was raised with.
    expect(b.state.laborAlerts!.baby.notice).toBe(rows[1].occurred_at);
    expect(alerts()).toHaveLength(0);
    expect(parked()).toHaveLength(1);
  });

  it("stays dismissed through an unbroken labor of 3 hours: no second buzz at 2 hours, read or not", async () => {
    const b = term(), labor = Array.from({ length: 37 }, (_, k) => ended(`l${k}`, 1 + 5 * k, 60)), first = labor[labor.length - 1];
    b.state = { ...b.state, records: labor, laborAlerts: { baby: { at: new Date(new Date(first.occurred_at).getTime() + 55 * 60_000).toISOString(), anchorId: "l24", rule: { apart_min: 5, long_min: 1, hours: 1 }, dismissed: true } } };
    scope.read = false;
    await mount();
    scope.read = true;
    await settle();
    expect(effects.buzz).not.toHaveBeenCalled();
    expect(b.state.laborAlerts!.baby.dismissed).toBe(true);
    expect(parked()).toHaveLength(1);
  });

  it("doesn't bring yesterday's alert back on the first contraction of a new session", async () => {
    const b = term();
    b.state = { ...b.state, laborAlerts: { baby: { at: new Date(start.getTime() - 9 * 3600_000).toISOString(), anchorId: "old", rule: { apart_min: 5, long_min: 1, hours: 1 } } } };
    await mount();
    expect(alerts()).toHaveLength(0);
    await act(async () => { await target("Start")!.props.onPress(); }); await settle();
    expect(alerts()).toHaveLength(0);
    expect(parked()).toHaveLength(0);
  });

  it("watches every baby she's expecting, not the one the timer follows, and opens that baby's timer from the toast", async () => {
    const b = term();
    const sibling = { id: "sib", name: "Noa", revision: 1, due_date: "2026-11-25", birth_date: undefined };
    // The older child is unborn too, and selected; the matched contractions are the other baby's.
    b.state = { ...b.state, selectedChild: "sib", records: [ended("h-1", 0.5, 60), ...almost()],
      bootstrap: { ...b.state.bootstrap!, children: [sibling as any, ...b.state.bootstrap!.children] } };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(effects.buzz).toHaveBeenCalledTimes(1);
    expect(b.state.laborAlerts!.baby).toBeDefined();
    expect(b.state.laborAlerts!.sib).toBeUndefined();
    await act(async () => scope.toast.mock.lastCall![1].onPress());
    expect(b.state.selectedChild).toBe("baby");
    expect(scope.push).toHaveBeenCalledWith("/contractions");
  });

  it("takes this account's notices for a baby she's no longer expecting away, and keeps the ones for her babies", async () => {
    const b = term();
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    expect(effects.reconcile).toHaveBeenLastCalledWith("kami", ["baby"]);
    // The family is left or removed: the baby is gone from this phone.
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [] } };
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(effects.reconcile).toHaveBeenLastCalledWith("kami", []);
  });

  it("only keeps its clock running while there's a baby she's expecting or an alert, and not for a born baby", async () => {
    const b = term({ birth_date: "2026-11-01" });
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    expect(vi.getTimerCount()).toBe(0);
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], birth_date: undefined }] } };
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(vi.getTimerCount()).toBe(1);
  });

  it("tries to clear an alert for a born baby again if the save fails, and marks it done only once it's gone", async () => {
    const b = term({ birth_date: "2026-11-05" });
    // Its session is long over.
    b.state = { ...b.state, laborAlerts: { baby: { at: new Date(start.getTime() - 5 * 3600_000).toISOString(), anchorId: "h0", rule: { apart_min: 5, long_min: 1, hours: 1 } } } };
    let fails = 1;
    b.commit = vi.fn(async (change: (state: DeviceState) => DeviceState) => { if (fails-- > 0) throw Error("disk"); b.state = change(b.state); });
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    expect(b.state.laborAlerts!.baby).toBeDefined();
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(b.state.laborAlerts).toEqual({});
  });

  it("shows the rule that actually matched, and raises a new rule met later in the same session even after a dismissal", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    await dismiss();
    // She changes the rule to a stricter one the contractions don't meet: the old alert, dismissed, stays as it was.
    const set = (rule: { apart_min: number; long_min: number; hours: number }) => { b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], details: { labor_rule: rule } }] } }; };
    set({ apart_min: 3, long_min: 1, hours: 1 });
    await settle();
    expect(alerts()).toHaveLength(0);
    expect(words()).toContain("When to go: 3-1-1");
    // Brought back, it still says the rule it matched.
    await act(async () => { parked()[0].props.onPress(); }); await settle();
    expect(words()).toContain(headline);
    expect(words()).not.toContain("3-1-1 plan");
    await dismiss();
    // Contractions 3 minutes apart meet the new rule in this same session: it raises again, with the new numbers.
    b.state = { ...b.state, records: [...b.state.records, ...Array.from({ length: 21 }, (_, k) => ended(`q${k}`, -2 + 3 * k, 60))] };
    await act(async () => { vi.advanceTimersByTime(65 * 60_000); });
    b.state = { ...b.state, records: [...b.state.records.filter((r: BabyRecord) => !r.id.startsWith("q")), ...Array.from({ length: 21 }, (_, k) => ended(`q${k}`, 3 * k - 63, 60))] };
    await settle();
    expect(effects.buzz).toHaveBeenCalledTimes(2);
    expect(words()).toContain("Your contractions match your 3-1-1 plan for the last hour.");
    expect(b.state.laborAlerts!.baby.rule).toEqual({ apart_min: 3, long_min: 1, hours: 1 });
  });

  it("raises it on the other parent's phone from the same contractions and rule, whichever screen is open, with a toast that opens the timer", async () => {
    const b = term({ details: { labor_rule: { apart_min: 5, long_min: 1, hours: 1 }, expecting_member: "kami", expecting_confirmed: true } });
    (b as any).owner = "leon";
    b.state = { ...b.state, records: almost().slice(0, 3), bootstrap: { ...b.state.bootstrap!, people: { kami: "Kami" } } as DeviceState["bootstrap"] };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    expect(effects.buzz).not.toHaveBeenCalled();
    // Her phone saved the rest; this one reads it on its next sync.
    b.state = { ...b.state, records: [ended("h-1", 0.5, 60), ...almost()] };
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(effects.buzz).toHaveBeenCalledTimes(1);
    expect(effects.lockScreen).toHaveBeenCalledWith("leon", "baby", { name: "Kami" }, expect.any(String));
    expect(b.state.laborAlerts!.baby.rule).toEqual({ apart_min: 5, long_min: 1, hours: 1 });
    const heads = scope.toast.mock.lastCall!;
    expect(heads[0]).toBe("Kami’s contractions match her 5-1-1 plan for the last hour. Call her provider or head in, as planned.");
    await act(async () => heads[1].onPress());
    expect(scope.push).toHaveBeenCalledWith("/contractions");
  });

  it("on the timer for that baby the banner is the signal: a match raises with no Open toast on top of it", async () => {
    const b = term();
    b.state = { ...b.state, records: [ended("h-1", 0.5, 60), ...almost()] };
    scope.path = "/contractions";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(effects.buzz).toHaveBeenCalledTimes(1);
    expect(scope.toast).not.toHaveBeenCalled();
    // On the timer for another baby it still says so.
    b.state = { ...b.state, selectedChild: "other", bootstrap: { ...b.state.bootstrap!, children: [{ id: "other", name: "Noa", revision: 1, due_date: "2027-03-01" } as any, ...b.state.bootstrap!.children] },
      laborAlerts: {}, records: [ended("h-1", 0.5, 60), ...almost()] };
    effects.buzz.mockClear();
    await act(async () => renderer!.unmount());
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(effects.buzz).toHaveBeenCalledTimes(1);
    expect(scope.toast.mock.lastCall![1].label).toBe("Open");
  });

  it("walks a /changes reset through several pages without clearing the alert, cancelling the notice, or bringing back a dismissed banner (#979)", async () => {
    const b = term({ space_id: "f", generation: 2 }), family = { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }, home = { id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 };
    const rows = almost().map((r) => ({ ...r, space_id: "f", generation: 2 })), anchorRow = rows[0];
    b.state = { ...b.state, records: rows, changes: { cursor: { p: 5, f: 8 }, access: { p: 1, f: 1 } },
      bootstrap: { ...b.state.bootstrap!, personal_space_id: "p", spaces: [home, family] } as DeviceState["bootstrap"],
      laborAlerts: { baby: { at: anchorRow.occurred_at, anchorId: anchorRow.id, rule: { apart_min: 5, long_min: 1, hours: 1 }, dismissed: true } } };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    const reconciles = () => effects.reconcile.mock.calls.length;
    expect(effects.reconcile).toHaveBeenLastCalledWith("kami", ["baby"]);
    const first = reconciles(), page = (items: any[], extra: object = {}) => {
      // As the API answers: a space's cursor is the last sequence it emitted, and the answer has more while any space does.
      const space = { id: "f", generation: 2, access_version: 2, cursor: items.reduce((last, item) => Math.max(last, item.seq), 0), has_more: false, reset: false, items, ...extra };
      return { spaces: [space], cursor: { f: space.cursor }, has_more: space.has_more, removed_space_ids: [] };
    };
    const step = async (answer: ReturnType<typeof page>) => {
      const before = b.state, result = applyChanges(b.state, answer, () => "id");
      b.state = sanitizeFamilyAccess(result.state, { previous: before });
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      await act(async () => renderer!.update(<LaborAlertWatcher />));
    };
    const stays = (calls = first) => { expect(b.state.laborAlerts!.baby).toMatchObject({ dismissed: true }); expect(b.state.laborAlerts!.baby.retracted).toBeUndefined(); expect(effects.clearLockScreen).not.toHaveBeenCalled(); expect(effects.buzz).not.toHaveBeenCalled(); expect(reconciles()).toBe(calls); };
    // The reset: the family's babies and rows are gone for now.
    await step(page([], { reset: true, cursor: 0, has_more: true }));
    expect(b.state.bootstrap!.children).toEqual([]);
    expect(b.state.changes!.resync).toEqual(["f"]);
    stays();
    // The baby comes back before its contractions do: not a baby with no contractions.
    await step(page([{ ...b.state.bootstrap!.children[0] ?? { id: "baby", name: "Mia", revision: 1, due_date: "2026-11-20", space_id: "f", generation: 2 }, seq: 1, entity: "child" }], { has_more: true }));
    expect(b.state.bootstrap!.children.map((c) => c.id)).toEqual(["baby"]);
    stays();
    await step(page(rows.slice(5).map((r, n) => ({ ...r, seq: 2 + n, entity: "record" })), { has_more: true }));
    stays();
    // The last page: everything is back, the anchor with it. Nothing was lost, nothing buzzes, and her dismissal stands.
    await step(page(rows.slice(0, 5).map((r, n) => ({ ...r, seq: 20 + n, entity: "record" }))));
    expect(b.state.changes!.resync).toBeUndefined();
    // Reconciling never stopped, and never had cause to act: the baby's alert kept its notice throughout.
    stays();
    expect(effects.reconcile).toHaveBeenLastCalledWith("kami", ["baby"]);
  });

  it("at twice the text size on an iPhone SE keeps Call above the parked row and the long notice, and caps the row's text", async () => {
    scope.fontScale = 2; scope.height = 667;
    const b = term(), people = { entries: [{ id: "c", name: "Dr. Sheih’s clinic", phone: "671-555-0100", call: true }], call_sheet: ["c"] };
    b.state = { ...b.state, records: almost(), bootstrap: { ...b.state.bootstrap!, contacts: {}, care_contacts: { space_id: null, revision: 1, shared: false, people } } as DeviceState["bootstrap"] };
    await mount();
    await timeOne();
    await dismiss();
    expect(alerts()).toHaveLength(0);
    expect(parked()).toHaveLength(1);
    const tree = json(), at = (text: string) => tree.indexOf(text);
    // All three are there before their order means anything (a missing one would be -1, and "before" everything).
    for (const text of ["Rule matched · Show", "Call Dr. Sheih’s clinic", "If you think you’re in labor"]) expect(at(text)).toBeGreaterThanOrEqual(0);
    expect(at("Call Dr. Sheih’s clinic")).toBeLessThan(at("Rule matched · Show"));
    expect(at("Rule matched · Show")).toBeLessThan(at("If you think you’re in labor"));
    expect(parked()[0].findAll((n) => String(n.type) === "Text").every((n) => n.props.maxFontSizeMultiplier <= 1.5)).toBe(true);
    // It's the one Call, in the same place as with no alert or a live one.
    expect(renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Call Dr. Sheih’s clinic")).toHaveLength(1);
    expect(target("Start") ?? target("Stop")).toBeDefined();
  });

  it("keeps Call in one place, straight under the timer and ahead of the notice, with no alert, a live one or a parked one", async () => {
    const b = term(), people = { entries: [{ id: "c", name: "Dr. Sheih’s clinic", phone: "671-555-0100", call: true }], call_sheet: ["c"] };
    b.state = { ...b.state, records: almost(), bootstrap: { ...b.state.bootstrap!, contacts: {}, care_contacts: { space_id: null, revision: 1, shared: false, people } } as DeviceState["bootstrap"] };
    await mount();
    const call = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "Button" && n.props.title === "Call Dr. Sheih’s clinic")[0];
    /** Call comes straight after the timer's target, and before the notice and anything an alert draws. */
    const inPlace = () => {
      const tree = json(), at = (text: string) => tree.indexOf(text);
      expect(renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Call Dr. Sheih’s clinic")).toHaveLength(1);
      expect(at("Call Dr. Sheih’s clinic")).toBeGreaterThan(Math.max(at("\"Start\""), at("\"Stop\"")));
      for (const later of ["If you think you’re in labor", headline, "Rule matched · Show"]) if (at(later) >= 0) expect(at("Call Dr. Sheih’s clinic")).toBeLessThan(at(later));
    };
    inPlace();
    await act(async () => { await target("Start")!.props.onPress(); }); await refresh();
    await act(async () => { vi.advanceTimersByTime(60_000); }); await refresh();
    // The stop that raises the alert, then the dismissal that parks it: nothing above Call changes either time (UI-07).
    // The watcher raises the alert over a few renders, which can't happen inside the helper's one act, so the same
    // comparison by hand: nothing appears or goes above Call.
    const was = drawnAbove(renderer!.root, call(renderer!.root));
    await act(async () => { await target("Stop")!.props.onPress(); }); await settle();
    expect(drawnAbove(renderer!.root, call(renderer!.root))).toEqual(was);
    const redraw = async () => { for (let k = 0; k < 4; k++) { renderer!.update(<Both />); await Promise.resolve(); } };
    expect(alerts()).toHaveLength(1);
    inPlace();
    await expectNothingAboveMoves(renderer!, call, async () => { await button("Dismiss this alert")[0].props.onPress(); await redraw(); });
    expect(parked()).toHaveLength(1);
    inPlace();
    // And back again from the parked row.
    await expectNothingAboveMoves(renderer!, call, async () => { parked()[0].props.onPress(); await redraw(); });
    expect(alerts()).toHaveLength(1);
  });

  it("keeps the notice of an alert this phone still holds, even for a baby that isn't here, when it reconciles", async () => {
    const b = term();
    b.state = { ...b.state, laborAlerts: { ghost: { at: start.toISOString(), anchorId: "x", rule: { apart_min: 5, long_min: 1, hours: 1 } } } };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    expect(effects.reconcile).toHaveBeenLastCalledWith("kami", ["baby", "ghost"]);
    expect(b.state.laborAlerts!.ghost).toBeDefined();
    expect(effects.clearLockScreen).not.toHaveBeenCalled();
  });

  it("clears a born baby's alert even after its session-over notice was already cleared, and keeps the clock for a failed cleanup", async () => {
    const b = term(), old: LaborAlertT = { at: new Date(start.getTime() - 5 * 3600_000).toISOString(), anchorId: "x", rule: { apart_min: 5, long_min: 1, hours: 1 }, dismissed: true };
    b.state = { ...b.state, laborAlerts: { baby: old } };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    // Its session is over (and its contraction long gone): its notice was cleared once already.
    const before = effects.clearLockScreen.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], birth_date: "2026-11-05" }] } };
    let fails = 1;
    b.commit = vi.fn(async (change: (state: DeviceState) => DeviceState) => { if (fails-- > 0) throw Error("disk"); b.state = change(b.state); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(effects.clearLockScreen.mock.calls.length).toBe(before + 1);
    // The save failed: the alert is still there for a born baby, and the clock stays on to try again.
    expect(b.state.laborAlerts!.baby).toBeDefined();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(b.state.laborAlerts).toEqual({});
  });

  it("tries a notice again on a later tick when the phone refused to take it away, and stops once it's gone", async () => {
    const b = term(), old: LaborAlertT = { at: new Date(start.getTime() - 5 * 3600_000).toISOString(), anchorId: "x", rule: { apart_min: 5, long_min: 1, hours: 1 }, dismissed: true };
    b.state = { ...b.state, laborAlerts: { baby: old } };
    scope.path = "/";
    const scoped = () => effects.clearLockScreen.mock.calls.filter((call) => call.length > 2).length;
    effects.clearLockScreen.mockImplementationOnce(async () => false as any);
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    // The first answer was a refusal, so it asked again; the second took, and it's never asked a third time.
    expect(scoped()).toBe(2);
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(scoped()).toBe(2);
  });

  it("clears again when a birth is Undone and recorded again, even for the very same alert", async () => {
    const b = term(), held: LaborAlertT = { at: start.toISOString(), anchorId: "x", rule: { apart_min: 5, long_min: 1, hours: 1 }, notice: start.toISOString() }, child = () => b.state.bootstrap!.children[0];
    b.state = { ...b.state, records: [ended("x", 0.5, 60)], laborAlerts: { baby: held } };
    scope.path = "/";
    const babyWide = () => effects.clearLockScreen.mock.calls.filter((call) => call.length === 2).length;
    const setBirth = async (birth_date?: string) => { b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ ...child(), birth_date } as any] } }; await act(async () => renderer!.update(<LaborAlertWatcher />)); };
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    expect(babyWide()).toBe(0);
    await setBirth("2026-11-05");
    expect(babyWide()).toBe(1);
    await setBirth("2026-11-05");
    expect(babyWide()).toBe(1);
    await setBirth(undefined);
    await setBirth("2026-11-05");
    expect(babyWide()).toBe(2);
  });

  it("moves an alert quietly when no rule applies any more (before 37 weeks, after clearing), without throwing", async () => {
    const b = setup(), rows = Array.from({ length: 13 }, (_, k) => ended(`m${k}`, 1 + 5 * k, 60));
    // Week 35 and nothing saved: no rule in force. The alert (its own rule) was made at the second newest, which is deleted.
    b.state = { ...b.state, records: rows.filter((r) => r.id !== "m1"), laborAlerts: { baby: { at: rows[1].occurred_at, anchorId: "m1", rule: { apart_min: 5, long_min: 1, hours: 1 } } } };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    for (let n = 0; n < 3; n++) await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(b.state.laborAlerts!.baby).toMatchObject({ anchorId: "m0", rule: { apart_min: 5, long_min: 1, hours: 1 } });
    expect(effects.buzz).not.toHaveBeenCalled();
  });

  /** A baby in a family with its pass of `/changes` in progress: `mark` is what the phone holds of it (a reset's `resync`, or a pass with pages left, `more`). */
  function inPass(mark: { resync?: string[]; more?: boolean; moreSpaces?: string[] } | null, rows: BabyRecord[], alert?: LaborAlertT) {
    const b = term({ space_id: "f", generation: 2 }), family = { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }, home = { id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 };
    b.state = { ...b.state, records: rows, changes: { cursor: { f: 0 }, access: { f: 2 }, ...(mark ?? {}) }, ...(alert ? { laborAlerts: { baby: alert } } : {}),
      bootstrap: { ...b.state.bootstrap!, personal_space_id: "p", spaces: [home, family] } as DeviceState["bootstrap"] };
    scope.path = "/";
    return b;
  }
  const refreshWatcher = async () => { await act(async () => renderer!.update(<LaborAlertWatcher />)); await act(async () => renderer!.update(<LaborAlertWatcher />)); };
  describe("a pass of changes that still has pages decides nothing, and the last page decides (#979 round 7)", () => {
    // Sixteen contractions of 60 s every 4 minutes (first page); fifteen of 1 s between them arrive on the last page: 16 of 31 is not 3 in 4.
    const long = Array.from({ length: 16 }, (_, k) => ended(`l${k}`, 0.5 + 4 * k, 60)), short = Array.from({ length: 15 }, (_, k) => ended(`s${k}`, 2.5 + 4 * k, 1));
    it("a reset's pages: a match on the first page is no alert when the last page's rows break it", async () => {
      const b = inPass({ resync: ["f"] }, long);
      await act(async () => { renderer = create(<LaborAlertWatcher />); });
      await refreshWatcher();
      expect(effects.buzz).not.toHaveBeenCalled();
      expect(effects.lockScreen).not.toHaveBeenCalled();
      expect(b.state.laborAlerts).toBeUndefined();
      // The last page lands: the mark goes, and on all the rows the rule isn't met.
      b.state = { ...b.state, records: [...long, ...short], changes: { cursor: { f: 9 }, access: { f: 2 } } };
      await refreshWatcher();
      expect(effects.buzz).not.toHaveBeenCalled();
      expect(b.state.laborAlerts).toBeUndefined();
    });
    // Pages are by each row's current sequence, which an edit or a delete moves to a later page: a half pass is no earlier state of the family (Neon, round 14).
    const marks = (spaces: string[]) => ({ more: true, moreSpaces: spaces });
    const done = { cursor: { f: 9 }, access: { f: 2 } };
    const l = (k: number) => ended(`l${k}`, 0.5 + 5 * k, 60), s5 = (k: number, seconds = 20) => ended(`s${k}`, 3 + 5 * k, seconds);
    it("a short contraction edited onto the last page can't let page one raise: 12 of 17 long never met 5-1-1, and 12 of 16 would", async () => {
      const longs = Array.from({ length: 12 }, (_, k) => l(k)), shorts = [0, 1, 2, 3, 4].map((k) => s5(k)), firstPage = [...longs, ...shorts.slice(0, 4)];
      const b = inPass(marks(["f"]), firstPage);
      await act(async () => { renderer = create(<LaborAlertWatcher />); });
      await refreshWatcher();
      expect(effects.buzz).not.toHaveBeenCalled();
      expect(b.state.laborAlerts).toBeUndefined();
      b.state = { ...b.state, records: [...firstPage, shorts[4]], changes: done };
      await refreshWatcher();
      expect(effects.buzz).not.toHaveBeenCalled();
      expect(b.state.laborAlerts).toBeUndefined();
    });
    it("a partner's later shortening of contractions, on the last page, can't be raised over from the stale copies on page one", async () => {
      const stale = Array.from({ length: 12 }, (_, k) => l(k)), b = inPass(marks(["f"]), stale);
      await act(async () => { renderer = create(<LaborAlertWatcher />); });
      await refreshWatcher();
      expect(effects.buzz).not.toHaveBeenCalled();
      const edited = stale.map((r, k) => k % 3 === 1 ? { ...r, revision: 2, data: { end_at: new Date(new Date(r.occurred_at).getTime() + 20_000).toISOString() } } : r);
      b.state = { ...b.state, records: edited, changes: done };
      await refreshWatcher();
      expect(effects.buzz).not.toHaveBeenCalled();
      expect(b.state.laborAlerts).toBeUndefined();
    });
    it("a stale rule on the baby (its row, with the new rule, is on the last page) can't be raised over from page one", async () => {
      const b = inPass(marks(["f"]), [ended("h-1", 0.5, 60), ...almost()]);
      await act(async () => { renderer = create(<LaborAlertWatcher />); });
      await refreshWatcher();
      expect(effects.buzz).not.toHaveBeenCalled();
      // Her partner changed the rule to 3-1-1: contractions 5 minutes apart don't meet it.
      b.state = { ...b.state, changes: done, bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], revision: 2, details: { labor_rule: { apart_min: 3, long_min: 1, hours: 1 } } } as any] } };
      await refreshWatcher();
      expect(effects.buzz).not.toHaveBeenCalled();
      expect(b.state.laborAlerts).toBeUndefined();
    });
    it("and a match that holds on all the rows raises once its family's last page is in, with another family's stalled pass no hindrance", async () => {
      const b = inPass(marks(["g"]), [ended("h-1", 0.5, 60), ...almost()]);
      await act(async () => { renderer = create(<LaborAlertWatcher />); });
      await refreshWatcher();
      // Its own family ("f") has nothing to come: only "g" is stalled. It raises.
      expect(effects.buzz).toHaveBeenCalledTimes(1);
      expect(b.state.laborAlerts!.baby.anchorId).toBe("h-1");
    });
    it("a baby that has just moved from p to f waits for the family its cached contractions are in too (their deletes may be on p's pages to come)", async () => {
      const cached = [ended("h-1", 0.5, 60), ...almost()].map((r) => ({ ...r, space_id: "p" })), b = inPass(marks(["p"]), cached);
      await act(async () => { renderer = create(<LaborAlertWatcher />); });
      await refreshWatcher();
      expect(effects.buzz).not.toHaveBeenCalled();
      // p's pages are done; f has none to come.
      b.state = { ...b.state, changes: { cursor: { f: 9 }, access: { f: 2 }, more: true, moreSpaces: [] } };
      await refreshWatcher();
      expect(effects.buzz).toHaveBeenCalledTimes(1);
    });
    it("a phone that wrote only the older `more` (no families named) waits for every family", async () => {
      const b = inPass({ more: true }, [ended("h-1", 0.5, 60), ...almost()]);
      await act(async () => { renderer = create(<LaborAlertWatcher />); });
      await refreshWatcher();
      expect(effects.buzz).not.toHaveBeenCalled();
      b.state = { ...b.state, changes: done };
      await refreshWatcher();
      expect(effects.buzz).toHaveBeenCalledTimes(1);
    });
    it("her own timing on the timer waits while her family is mid-pass (pages to come, or its snapshot sent again), and raises once the pass is done", async () => {
      for (const mark of [marks(["f"]), { resync: ["f"], more: true, moreSpaces: [] as string[] }]) {
        effects.buzz.mockClear();
        const b = inPass(mark, almost());
        scope.path = "/contractions";
        await mount();
        await timeOne();
        expect(effects.buzz).not.toHaveBeenCalled();
        expect(alerts()).toHaveLength(0);
        b.state = { ...b.state, changes: done };
        await settle();
        expect(effects.buzz).toHaveBeenCalledTimes(1);
        expect(alerts()).toHaveLength(1);
        await act(async () => renderer!.unmount());
      }
    });
    it("a partial page that drops the held alert's contraction doesn't retract it, so a later page never re-raises it without its dismissal", async () => {
      const full = [ended("h-1", 0.5, 60), ...almost()], held: LaborAlertT = { at: full[0].occurred_at, anchorId: "h-1", rule: { apart_min: 5, long_min: 1, hours: 1 }, dismissed: true, notice: full[0].occurred_at };
      const b = inPass({ more: true }, almost(), held);
      await act(async () => { renderer = create(<LaborAlertWatcher />); });
      await refreshWatcher();
      expect(b.state.laborAlerts!.baby).toEqual(held);
      expect(effects.clearLockScreen).not.toHaveBeenCalled();
      // The next page has it again, and the pass is done: the same alert, still dismissed, nothing buzzes.
      b.state = { ...b.state, records: full, changes: { cursor: { f: 9 }, access: { f: 2 } } };
      await refreshWatcher();
      // The same alert, with how far its session has run kept beside it (#991).
      const { through: _through, ...same } = b.state.laborAlerts!.baby;
      expect(same).toEqual(held);
      expect(effects.buzz).not.toHaveBeenCalled();
      expect(effects.lockScreen).not.toHaveBeenCalled();
    });
    it("the timer keeps a held alert on show while a pass has pages left, instead of judging its session over from some of the rows", async () => {
      // An alert from 3.5 hours ago whose later contractions (an hour and a half after it, and the latest) haven't all arrived: with only the latest, a gap over 2 hours looks like the end.
      const held: LaborAlertT = { at: new Date(start.getTime() - 210 * 60_000).toISOString(), anchorId: "old", rule: { apart_min: 5, long_min: 1, hours: 1 } }, b = inPass({ more: true }, [ended("latest", 30, 60)], held);
      scope.path = "/contractions";
      await mount();
      expect(alerts()).toHaveLength(1);
      // The pass is done and the rows are all there is: its session is over.
      b.state = { ...b.state, changes: { cursor: { f: 9 }, access: { f: 2 } } };
      await settle();
      expect(alerts()).toHaveLength(0);
    });
  });

  describe("with an alert held and its family's snapshot half sent", () => {
    function mid(patch: Record<string, unknown>, rows: BabyRecord[], alert: LaborAlertT) {
      const b = term({ space_id: "f", generation: 2, ...patch }), family = { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }, home = { id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 };
      b.state = { ...b.state, records: rows, changes: { cursor: { f: 0 }, access: { f: 2 }, resync: ["f"] }, laborAlerts: { baby: alert },
        bootstrap: { ...b.state.bootstrap!, personal_space_id: "p", spaces: [home, family] } as DeviceState["bootstrap"] };
      scope.path = "/";
      return b;
    }
    const watch = async () => { await act(async () => { renderer = create(<LaborAlertWatcher />); }); await act(async () => renderer!.update(<LaborAlertWatcher />)); };
    const five = { apart_min: 5, long_min: 1, hours: 1 };
    it("waits for the last page for a different rule that's now met, too", async () => {
      const rows = Array.from({ length: 21 }, (_, k) => ended(`q${k}`, 1 + 3 * k, 60)),
        b = mid({ details: { labor_rule: { apart_min: 3, long_min: 1, hours: 1 } } }, rows, { at: rows[0].occurred_at, anchorId: "q0", rule: five, dismissed: true });
      await watch();
      expect(effects.buzz).not.toHaveBeenCalled();
      expect(b.state.laborAlerts!.baby.rule).toEqual(five);
      b.state = { ...b.state, changes: { cursor: { f: 5 }, access: { f: 2 } } };
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      expect(effects.buzz).toHaveBeenCalledTimes(1);
      expect(b.state.laborAlerts!.baby.rule).toEqual({ apart_min: 3, long_min: 1, hours: 1 });
    });
    it("waits for the last page before a same-rule new session raises: late, never early, and never a re-raise", async () => {
      const rows = [ended("h-1", 0.5, 60), ...almost()], b = mid({}, rows, { at: new Date(start.getTime() - 9 * 3600_000).toISOString(), anchorId: "yesterday", rule: five, dismissed: true });
      await watch();
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      expect(effects.buzz).not.toHaveBeenCalled();
      expect(b.state.laborAlerts!.baby.anchorId).toBe("yesterday");
      // The last page lands: the mark goes, and the match raises.
      b.state = { ...b.state, changes: { cursor: { f: 5 }, access: { f: 2 } } };
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      expect(effects.buzz).toHaveBeenCalledTimes(1);
      expect(b.state.laborAlerts!.baby.anchorId).toBe("h-1");
    });
    it("moves, retracts and re-raises nothing for the same rule in the same session", async () => {
      const rows = [ended("h-1", 0.5, 60), ...almost()], b = mid({}, rows, { at: new Date(start.getTime() - 20 * 60_000).toISOString(), anchorId: "missing", rule: five });
      await watch();
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      expect(effects.buzz).not.toHaveBeenCalled();
      expect(b.state.laborAlerts!.baby).toMatchObject({ anchorId: "missing" });
      expect(b.state.laborAlerts!.baby.retracted).toBeUndefined();
    });
  });

  it("ignores a reset mark that has outlived it: with no spaces listed (the feature off) it never silences anything", async () => {
    const b = term({ space_id: "f" });
    b.state = { ...b.state, records: [], changes: { cursor: {}, access: {}, resync: ["f"] },
      laborAlerts: { baby: { at: start.toISOString(), anchorId: "gone", rule: { apart_min: 5, long_min: 1, hours: 1 } } } };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(b.state.laborAlerts!.baby.retracted).toBe(true);
  });

  it("a move keeps a dismissal as it is when the write applies, even one made after it was decided", async () => {
    const b = term(), all = Array.from({ length: 14 }, (_, k) => ended(`m${k}`, 1 + 5 * k, 60));
    b.state = { ...b.state, records: all.filter((r) => r.id !== "m1"), laborAlerts: { baby: { at: all[1].occurred_at, anchorId: "m1", rule: { apart_min: 5, long_min: 1, hours: 1 } } } };
    // While the move is being written, she dismisses it (stored just before the update applies).
    b.commit = vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = { ...b.state, laborAlerts: { baby: { ...b.state.laborAlerts!.baby, dismissed: true } } }; b.state = change(b.state); });
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(b.state.laborAlerts!.baby).toMatchObject({ anchorId: "m0", dismissed: true });
  });

  describe("after a move, the notice that's cleared is the one that was scheduled (#979 final)", () => {
    const five = { apart_min: 5, long_min: 1, hours: 1 };
    async function moved() {
      const b = term(), rows = Array.from({ length: 13 }, (_, k) => ended(`m${k}`, 1 + 5 * k, 60)), original = rows[1].occurred_at;
      b.state = { ...b.state, records: rows.filter((r) => r.id !== "m1"), laborAlerts: { baby: { at: original, anchorId: "m1", rule: five, notice: original } } };
      await mount();
      await settle();
      expect(b.state.laborAlerts!.baby).toMatchObject({ anchorId: "m0", notice: original });
      expect(b.state.laborAlerts!.baby.at).not.toBe(original);
      return { b, original, rows };
    }
    it("Dismiss clears the original notice, not one named for where the alert moved to", async () => {
      const { original, b } = await moved();
      effects.clearLockScreen.mockClear();
      await dismiss();
      expect(effects.clearLockScreen).toHaveBeenCalledWith("kami", "baby", `${original}:5-1-1`);
      expect(effects.clearLockScreen).not.toHaveBeenCalledWith("kami", "baby", `${b.state.laborAlerts!.baby.at}:5-1-1`);
    });
    it("a retraction clears the original notice too", async () => {
      const { original, b } = await moved();
      effects.clearLockScreen.mockClear();
      b.state = { ...b.state, records: [] };
      await settle(); await settle();
      expect(b.state.laborAlerts!.baby.retracted).toBe(true);
      expect(effects.clearLockScreen).toHaveBeenCalledWith("kami", "baby", `${original}:5-1-1`);
    });
    it("a stale retraction decided for an alert that has since been replaced leaves the replacement alone", async () => {
      const b = term(), only = ended("m0", 1, 60), old = new Date(start.getTime() - 20 * 60_000).toISOString();
      b.state = { ...b.state, records: [only], laborAlerts: { baby: { at: old, anchorId: "gone", rule: five, notice: old } } };
      // Between deciding to withdraw the old alert and writing it, a new one (for a contraction that's still there) takes its place.
      const replacement = { at: only.occurred_at, anchorId: "m0", rule: five, notice: `${only.occurred_at}#new` };
      let swapped = false;
      b.commit = vi.fn(async (change: (state: DeviceState) => DeviceState) => { if (!swapped) { swapped = true; b.state = { ...b.state, laborAlerts: { baby: replacement } }; } b.state = change(b.state); });
      scope.path = "/";
      await act(async () => { renderer = create(<LaborAlertWatcher />); });
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      expect(b.state.laborAlerts!.baby).toEqual(replacement);
    });
  });

  it("a stale write for an alert replaced by one for another rule at the same moment leaves the replacement alone", async () => {
    const b = term(), only = ended("m0", 1, 60), old = new Date(start.getTime() - 20 * 60_000).toISOString(), five = { apart_min: 5, long_min: 1, hours: 1 };
    b.state = { ...b.state, records: [only], laborAlerts: { baby: { at: old, anchorId: "gone", rule: five, notice: old } } };
    // The same notice id, but a different rule, and a contraction that's still there.
    const replacement = { at: only.occurred_at, anchorId: "m0", rule: { apart_min: 3, long_min: 1, hours: 1 }, notice: old };
    let swapped = false;
    b.commit = vi.fn(async (change: (state: DeviceState) => DeviceState) => { if (!swapped) { swapped = true; b.state = { ...b.state, laborAlerts: { baby: replacement } }; } b.state = change(b.state); });
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(b.state.laborAlerts!.baby).toEqual(replacement);
  });

  it("a stale Undo never recreates an alert that was cleared, withdrawn or replaced meanwhile, and otherwise changes only its dismissal", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    await dismiss();
    const undo = scope.toast.mock.lastCall![1].onPress, held = b.state.laborAlerts!.baby;
    // Cleared meanwhile: Undo has nothing to undo.
    b.state = { ...b.state, laborAlerts: {} };
    await act(async () => { await undo(); });
    expect(b.state.laborAlerts).toEqual({});
    // Replaced by another rule's alert: its dismissal is left alone.
    b.state = { ...b.state, laborAlerts: { baby: { ...held, rule: { apart_min: 3, long_min: 1, hours: 1 }, dismissed: true } } };
    await act(async () => { await undo(); });
    expect(b.state.laborAlerts!.baby.dismissed).toBe(true);
    // Withdrawn meanwhile (a tombstone): Undo changes nothing.
    const withdrawn = { ...held, retracted: true, dismissed: true };
    b.state = { ...b.state, laborAlerts: { baby: withdrawn } };
    await act(async () => { await undo(); });
    expect(b.state.laborAlerts!.baby).toEqual(withdrawn);
    // Still there and dismissed: only `dismissed` changes.
    b.state = { ...b.state, laborAlerts: { baby: { ...held, dismissed: true } } };
    await act(async () => { await undo(); });
    expect(b.state.laborAlerts!.baby).toEqual({ ...held, dismissed: false });
  });

  it("the toast's Open never opens another baby's timer: if that baby has been removed by then it says so and stays", async () => {
    const b = term();
    b.state = { ...b.state, records: [ended("h-1", 0.5, 60), ...almost()] };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    const heads = scope.toast.mock.lastCall!;
    b.state = { ...b.state, selectedChild: "other", bootstrap: { ...b.state.bootstrap!, children: [{ id: "other", name: "Noa", revision: 1 } as any] } };
    scope.push.mockClear();
    await act(async () => { await heads[1].onPress(); });
    expect(scope.push).not.toHaveBeenCalled();
    expect(b.state.selectedChild).toBe("other");
    expect(scope.toast.mock.lastCall![0]).toBe("That baby isn’t here any more.");
  });

  describe("a birth that's still queued or can be undone (#979)", () => {
    const five = { apart_min: 5, long_min: 1, hours: 1 };
    const born = (b: any, queued: boolean) => {
      const child = { ...b.state.bootstrap!.children[0], birth_date: "2026-11-05" };
      b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [child] }, outbox: queued ? [{ id: "birth", generation: 2, type: "child_birth", child_id: "baby", birth_date: "2026-11-05", previous: null } as Mutation] : [] };
    };
    it("hides the alert but keeps it, with its dismissal, and brings it back if the birth is undone", async () => {
      const b = term();
      b.state = { ...b.state, records: almost(), laborAlerts: { baby: { at: start.toISOString(), anchorId: "h0", rule: five, dismissed: true, notice: start.toISOString() } } };
      scope.path = "/";
      await act(async () => { renderer = create(<LaborAlertWatcher />); });
      born(b, true);
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      expect(b.state.laborAlerts!.baby).toMatchObject({ dismissed: true });
      // The notice goes (a baby shown as born has none to wait for), once; the alert is kept.
      expect(effects.clearLockScreen.mock.calls.filter(([, id]) => id === "baby")).toEqual([["kami", "baby"]]);
      // Undone: the baby isn't born, the queue is empty, and the alert is just as it was.
      b.state = { ...b.state, outbox: [], bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], birth_date: undefined }] } };
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      expect(b.state.laborAlerts!.baby).toMatchObject({ dismissed: true, anchorId: "h0" });
      expect(effects.buzz).not.toHaveBeenCalled();
    });
    it("keeps the alert, and its dismissal, even once the birth is confirmed, while its session goes on: an Undo that's still showing finds it; it goes once the session is over", async () => {
      const b = term();
      b.state = { ...b.state, records: almost(), laborAlerts: { baby: { at: start.toISOString(), anchorId: "h0", rule: five, dismissed: true } } };
      scope.path = "/";
      born(b, true);
      await act(async () => { renderer = create(<LaborAlertWatcher />); });
      born(b, false);
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      expect(b.state.laborAlerts!.baby).toMatchObject({ dismissed: true });
      // An Undo of the birth after it was confirmed: the baby is unborn again, and the alert is as it was.
      b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], birth_date: undefined }] } };
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      expect(b.state.laborAlerts!.baby).toMatchObject({ dismissed: true });
      born(b, false);
      await act(async () => { vi.advanceTimersByTime(3 * 3600_000); });
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      await act(async () => renderer!.update(<LaborAlertWatcher />));
      expect(b.state.laborAlerts).toEqual({});
    });
  });

  it("the toast's Open only goes to the timer once that baby is selected, and says so if it couldn't be", async () => {
    const b = term();
    b.state = { ...b.state, records: [ended("h-1", 0.5, 60), ...almost()] };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    const heads = scope.toast.mock.lastCall!;
    const commit = b.commit;
    b.commit = vi.fn(async () => { throw Error("disk"); }) as any;
    scope.push.mockClear();
    await act(async () => { await heads[1].onPress(); });
    expect(scope.push).not.toHaveBeenCalled();
    expect(scope.toast.mock.lastCall![0]).toBe("Couldn’t open that baby’s timer. Open it from Today.");
    b.commit = commit;
    await act(async () => { await heads[1].onPress(); });
    expect(scope.push).toHaveBeenCalledWith("/contractions");
  });

  it("clears an expired alert's notice by that alert's own id, in the render where a new session raises its own", async () => {
    const b = term(), oldAt = new Date(start.getTime() - 9 * 3600_000).toISOString();
    b.state = { ...b.state, records: [ended("h-1", 0.5, 60), ...almost()], laborAlerts: { baby: { at: oldAt, anchorId: "yesterday", rule: { apart_min: 5, long_min: 1, hours: 1 }, dismissed: true } } };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(effects.lockScreen).toHaveBeenCalledWith("kami", "baby", "mine", `${b.state.laborAlerts!.baby.at}:5-1-1`);
    expect(b.state.laborAlerts!.baby.at).not.toBe(oldAt);
    expect(effects.clearLockScreen).toHaveBeenCalledWith("kami", "baby", `${oldAt}:5-1-1`);
    expect(effects.clearLockScreen).not.toHaveBeenCalledWith("kami", "baby", `${b.state.laborAlerts!.baby.at}:5-1-1`);
  });

  it("cleans up after a family she's left even while another family's snapshot is coming back", async () => {
    const b = term({ space_id: "f", generation: 2 }), family = { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 }, other = { id: "g", kind: "family", role: "parent", generation: 1, access_version: 1 }, home = { id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 };
    const five = { apart_min: 5, long_min: 1, hours: 1 };
    b.state = { ...b.state, changes: { cursor: { g: 0 }, access: { g: 2 }, resync: ["g"] }, bootstrap: { ...b.state.bootstrap!, personal_space_id: "p", spaces: [home, family, other] } as DeviceState["bootstrap"],
      laborAlerts: { baby: { at: start.toISOString(), anchorId: "x", rule: five }, left: { at: start.toISOString(), anchorId: "y", rule: five } } };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    expect(effects.reconcile).toHaveBeenLastCalledWith("kami", ["baby", "left"]);
    // Leaving the first family removes that baby's alert; the other family is still resyncing.
    b.state = { ...b.state, laborAlerts: { baby: b.state.laborAlerts!.baby } };
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(effects.reconcile).toHaveBeenLastCalledWith("kami", ["baby"]);
  });

  it("buzzes once, and only retries the save, if keeping the alert fails", async () => {
    const b = term();
    b.state = { ...b.state, records: [ended("h-1", 0.5, 60), ...almost()] };
    const tries = vi.fn();
    b.commit = vi.fn(async (change: (state: DeviceState) => DeviceState) => { const next = change(b.state); if (next.laborAlerts) { tries(); throw Error("disk full"); } b.state = next; });
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    for (let n = 0; n < 3; n++) await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(tries.mock.calls.length).toBeGreaterThan(1);
    expect(effects.buzz).toHaveBeenCalledTimes(1);
    expect(effects.lockScreen).toHaveBeenCalledTimes(1);
    expect(effects.announce).toHaveBeenCalledTimes(1);
    expect(scope.toast).toHaveBeenCalledTimes(1);
  });

  it("keeps a dismissed alert's notice and stays quiet when the cache let its own contraction go in a labor still running (#991)", async () => {
    const b = term();
    // The newest 500, every 5 minutes: over 41 hours. The alert came 52 hours ago, and its session was seen running up to now.
    const kept = Array.from({ length: 500 }, (_, k) => ended(`k${k}`, 5 * k, 60)), at = new Date(start.getTime() - 52 * 3600_000).toISOString();
    b.state = { ...b.state, records: kept, laborAlerts: { baby: { at, anchorId: "let-go", rule: { apart_min: 5, long_min: 1, hours: 1 }, notice: at, dismissed: true, through: kept[0].occurred_at } } };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(effects.clearLockScreen).not.toHaveBeenCalled();
    expect(effects.buzz).not.toHaveBeenCalled();
    expect(b.state.laborAlerts!.baby).toMatchObject({ at, dismissed: true });
    expect(b.state.laborAlerts!.baby.retracted).toBeUndefined();
  });

  it("clears the notice at once when the baby is born, and the alert once its session is over", async () => {
    const b = term();
    b.state = { ...b.state, records: almost(), laborAlerts: { baby: { at: start.toISOString(), anchorId: "h0", rule: { apart_min: 5, long_min: 1, hours: 1 } } } };
    scope.path = "/";
    await act(async () => { renderer = create(<LaborAlertWatcher />); });
    expect(effects.clearLockScreen).not.toHaveBeenCalled();
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], birth_date: "2026-11-05" }] } };
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(effects.clearLockScreen).toHaveBeenCalledWith("kami", "baby");
    expect(b.state.laborAlerts!.baby).toBeDefined();
    await act(async () => { vi.advanceTimersByTime(3 * 3600_000); });
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    await act(async () => renderer!.update(<LaborAlertWatcher />));
    expect(b.state.laborAlerts).toEqual({});
  });

  it("uses her doctor's numbers: a 3-1-1 isn't met by 5 minutes apart", async () => {
    const b = term({ details: { labor_rule: { apart_min: 3, long_min: 1, hours: 1 } } });
    b.state = { ...b.state, records: almost() };
    await mount();
    expect(words()).toContain("When to go: 3-1-1");
    await timeOne();
    expect(alerts()).toHaveLength(0);
    expect(effects.buzz).not.toHaveBeenCalled();
  });

  it("never says it's not yet or reassures, while the rule isn't met", async () => {
    const b = term();
    b.state = { ...b.state, records: [ended("a", 20, 60), ended("b", 15, 60), ended("c", 10, 60)] };
    await mount();
    await timeOne();
    await act(async () => { vi.advanceTimersByTime(8 * 60_000); });
    await timeOne(40);
    expect(alerts()).toHaveLength(0);
    expect(parked()).toHaveLength(0);
    expect(effects.buzz).not.toHaveBeenCalled();
    expect(words()).not.toMatch(/not yet|too early|too soon|keep waiting|not time|isn’t time|no need|you are okay|you’re okay|normal|fine/i);
  });

  it("before 37 weeks, or with no week known, uses no default rule and shows no 5-1-1 on the timer, but uses one she saved", async () => {
    const b = setup();
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    expect(alerts()).toHaveLength(0);
    expect(words()).not.toContain("5-1-1");
    expect(words()).toContain("When to go: not set");
    expect(effects.buzz).not.toHaveBeenCalled();
    // No due date: no week, no default either.
    const noWeek = { ...b.state.bootstrap!.children[0], due_date: undefined };
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [noWeek] } };
    await settle();
    expect(alerts()).toHaveLength(0);
    expect(words()).not.toContain("5-1-1");
    const saved = { ...noWeek, details: { labor_rule: { apart_min: 5, long_min: 1, hours: 1 } } };
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [saved] } };
    await settle();
    expect(alerts()).toHaveLength(1);
  });

  it("never shows the rule or an alert once the baby is born", async () => {
    const b = term({ birth_date: "2026-11-01" });
    b.state = { ...b.state, records: almost() };
    await mount();
    await timeOne();
    expect(words()).not.toContain("When to go");
    expect(alerts()).toHaveLength(0);
  });

  it("never moves Start or Stop, or its clock: the banner is under them, and they keep their place and size", async () => {
    const b = term();
    b.state = { ...b.state, records: almost() };
    await mount();
    await act(async () => { await target("Start")!.props.onPress(); }); await refresh();
    await act(async () => { vi.advanceTimersByTime(60_000); }); await refresh();
    const slot = () => { const t = target("Stop")!; return { index: t.parent!.children.indexOf(t), style: JSON.stringify(t.props.style) }; };
    const before = slot();
    await act(async () => { await target("Stop")!.props.onPress(); }); await settle();
    expect(alerts()).toHaveLength(1);
    const t = target("Start")!, after = { index: t.parent!.children.indexOf(t), style: JSON.stringify(t.props.style) };
    expect(after).toEqual(before);
    expect(before.index).toBe(0);
    expect(json().indexOf("Start")).toBeLessThan(json().indexOf(headline));
    expect(t.parent!.children.findIndex((child) => typeof child !== "string" && (child.type as { name?: string }).name === "RuleBanner")).toBe(1);
    // Dismissing leaves the button where it was, too.
    await dismiss();
    expect(target("Start")!.parent!.children.indexOf(target("Start")! as any)).toBe(0);
  });

  it("at twice the text size on an iPhone SE keeps Call straight under Start and the doctor's note short, so Call stays on the first screen", async () => {
    scope.fontScale = 2; scope.height = 667;
    const b = term(), people = { entries: [{ id: "c", name: "Dr. Sheih’s clinic", phone: "671-555-0100", call: true }], call_sheet: ["c"] };
    b.state = { ...b.state, records: [...almost(), { ...optimisticRecord({ id: "note", kind: "journal", title: "What my doctor told me", body: "A long note. ".repeat(40), child_id: "baby",
      occurred_at: start.toISOString(), data: { provenance: "clinician_instruction" } }), revision: 1 }],
      bootstrap: { ...b.state.bootstrap!, contacts: {}, care_contacts: { space_id: null, revision: 1, shared: false, people } } as DeviceState["bootstrap"] };
    await mount();
    await timeOne();
    const banner = alerts()[0];
    // The note is two lines and its words stop growing. Call isn't in it: it stays above it, straight under Start.
    const order = banner.findAll((n) => ["Copy", "Button"].includes(String(n.type))).map((n) => String(n.type) === "Button" ? `button:${n.props.title}` : "copy");
    expect(order).not.toContain("button:Call Dr. Sheih’s clinic");
    expect(banner.findAll((n) => String(n.type) === "Copy" && [n.props.children].flat().join("").includes("A long note.")).map((n) => n.props.lines)).toEqual([2]);
    expect(titled("Dismiss")[0].props.maxFontSizeMultiplier).toBe(2);
    expect(banner.findAll((n) => String(n.type) === "Copy").every((n) => n.props.limit === 1.3 || n.props.limit === undefined)).toBe(true);
    // Start first, then Call, then the banner.
    const first = target("Start")!, slot = (name: string) => first.parent!.children.findIndex((child) => typeof child !== "string" && (child.type as { name?: string }).name === name);
    expect([first.parent!.children.indexOf(first as any), slot("PinnedCall"), slot("RuleBanner")]).toEqual([0, 1, 2]);
  });

  describe("changing the rule", () => {
    const press = (label: string) => act(async () => renderer!.root.findAll((n) => ["Pressable", "Button"].includes(String(n.type)) && n.props.accessibilityLabel === label)[0].props.onPress());
    function api(b: any, keeps = true) {
      b.refresh = vi.fn();
      b.api.child = vi.fn(async (value: any) => keeps ? { ...b.state.bootstrap.children[0], revision: b.state.bootstrap.children[0].revision + 1, details: { ...b.state.bootstrap.children[0].details, ...value.details, ...(value.details.labor_rule === null ? { labor_rule: undefined } : {}) } } : b.state.bootstrap.children[0]);
    }
    it("is named where her doctor's note is, saves with the baby, and the timer follows it", async () => {
      const b = term();
      api(b);
      await mount();
      expect(words()).toContain("When to go: 5-1-1");
      await press("When to go: 5-1-1 (change to what your doctor said). Change it");
      await press("Fewer minutes apart"); await press("Fewer minutes apart");
      expect(words()).toContain("Saves as 3-1-1");
      await act(async () => titled("Save")[0].props.onPress());
      expect((b.api as any).child).toHaveBeenCalledWith({ id: "baby", revision: 1, details: { labor_rule: { apart_min: 3, long_min: 1, hours: 1 } } }, expect.anything());
      await refresh();
      expect(words()).toContain("When to go: 3-1-1");
      expect(words()).toContain("As your doctor said.");
      // Back to the app's own, which applies from 37 weeks.
      await press("When to go: 3-1-1. Change it");
      await act(async () => titled("Use 5-1-1 again")[0].props.onPress());
      expect((b.api as any).child).toHaveBeenLastCalledWith({ id: "baby", revision: 2, details: { labor_rule: null } }, expect.anything());
      expect(scope.toast.mock.lastCall![0]).toBe("Back to 5-1-1.");
    });
    it("holds all three steppers while a save is on its way, so what is shown is what was sent", async () => {
      const b = term();
      api(b);
      const answer = (b.api as any).child;
      let release!: () => void;
      (b.api as any).child = vi.fn((...args: unknown[]) => new Promise((resolve) => { release = () => resolve(answer(...args)); }));
      await mount();
      await press("When to go: 5-1-1 (change to what your doctor said). Change it");
      await press("Fewer minutes apart");
      const steppers = () => renderer!.root.findAll((n) => String(n.type) === "Pressable" && /^(Fewer|More) /.test(String(n.props.accessibilityLabel)));
      expect(steppers().some((n) => n.props.disabled)).toBe(true);   // only the ones at their limit
      expect(steppers().filter((n) => !n.props.disabled).length).toBeGreaterThan(0);
      await act(async () => { void titled("Save")[0].props.onPress(); });
      expect(steppers()).toHaveLength(6);
      expect(steppers().every((n) => n.props.disabled === true)).toBe(true);
      await act(async () => { release(); });
    });
    it("before 37 weeks, or with no week, clearing says no default applies and never offers 5-1-1", async () => {
      const b = setup();
      b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], details: { labor_rule: { apart_min: 4, long_min: 1, hours: 1 } } }] } };
      api(b);
      await mount();
      await press("When to go: 4-1-1. Change it");
      expect(titled("Clear saved rule")).toHaveLength(1);
      expect(titled("Use 5-1-1 again")).toHaveLength(0);
      await act(async () => titled("Clear saved rule")[0].props.onPress());
      expect(scope.toast.mock.lastCall![0]).toBe("Cleared. No default rule applies before 37 weeks.");
      expect(scope.toast.mock.lastCall![0]).not.toContain("Back to 5-1-1");
    });
    it("with no week known, clearing says just that it's cleared", async () => {
      const b = setup();
      b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], due_date: undefined, details: { labor_rule: { apart_min: 4, long_min: 1, hours: 1 } } }] } };
      api(b);
      await mount();
      await press("When to go: 4-1-1. Change it");
      await act(async () => titled("Clear saved rule")[0].props.onPress());
      expect(scope.toast.mock.lastCall![0]).toBe("Cleared.");
    });
    it("an answer this phone already synced in (the same revision, the same rule) is a save, not 'changed again'", async () => {
      const b = term();
      api(b);
      let answer!: (value: unknown) => void;
      (b.api as any).child = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
      await mount();
      await press("When to go: 5-1-1 (change to what your doctor said). Change it");
      await press("Fewer minutes apart");
      let saving!: Promise<unknown>;
      await act(async () => { saving = Promise.resolve(titled("Save")[0].props.onPress()); });
      const saved = { ...b.state.bootstrap!.children[0], revision: 2, details: { labor_rule: { apart_min: 4, long_min: 1, hours: 1 } } };
      b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [saved] } };
      await act(async () => { answer(saved); await saving; });
      expect(scope.toast.mock.lastCall![0]).toBe("Saved. The timer checks for 4-1-1.");
    });
    it("a late answer never overwrites a newer revision that synced first", async () => {
      const b = term();
      api(b);
      let answer!: (value: unknown) => void;
      (b.api as any).child = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
      await mount();
      await press("When to go: 5-1-1 (change to what your doctor said). Change it");
      await press("Fewer minutes apart");
      let saving!: Promise<unknown>;
      await act(async () => { saving = Promise.resolve(titled("Save")[0].props.onPress()); });
      // Another parent's save (revision 3, their own rule) syncs in before this phone's answer (revision 2) comes back.
      const newer = { ...b.state.bootstrap!.children[0], revision: 3, details: { labor_rule: { apart_min: 4, long_min: 2, hours: 1 } } };
      b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [newer] } };
      await act(async () => { answer({ ...b.state.bootstrap!.children[0], revision: 2, details: { labor_rule: { apart_min: 4, long_min: 1, hours: 1 } } }); await saving; });
      expect(b.state.bootstrap!.children[0]).toEqual(newer);
      // And it doesn't say "saved" with the numbers she sent: what's showing is the newer change.
      expect(scope.toast.mock.lastCall![0]).toContain("changed again");
      expect(scope.toast.mock.lastCall![0]).not.toContain("Saved. The timer checks for");
    });
    it("keeps each number inside what the API takes", async () => {
      const b = term();
      api(b);
      await mount();
      await press("When to go: 5-1-1 (change to what your doctor said). Change it");
      for (let n = 0; n < 20; n++) await press("Fewer minutes apart");
      for (let n = 0; n < 20; n++) await press("More hours");
      for (let n = 0; n < 20; n++) await press("Fewer minutes each lasts");
      expect(words()).toContain("Saves as 2-1-4");
    });
    it("opens over the page, so nothing on the timer's screen grows or moves for it (UI-07, #1009)", async () => {
      const b = term();
      api(b);
      await mount();
      const page = () => JSON.stringify(renderer!.toJSON(), (key, value) => key === "action" ? undefined : Array.isArray(value) ? value.filter((one) => one?.type !== "Sheet") : value);
      const before = page();
      await press("When to go: 5-1-1 (change to what your doctor said). Change it");
      expect(renderer!.root.findAll((n) => String(n.type) === "Sheet")).toHaveLength(1);
      expect(words()).toContain("Saves as 5-1-1");
      expect(page()).toBe(before);
      await act(async () => titled("Cancel")[0].props.onPress());
      expect(renderer!.root.findAll((n) => String(n.type) === "Sheet")).toHaveLength(0);
    });
    it("saves once on a double tap", async () => {
      const b = term();
      api(b);
      await mount();
      await press("When to go: 5-1-1 (change to what your doctor said). Change it");
      await press("Fewer minutes apart");
      await act(async () => { const save = titled("Save")[0].props.onPress; void save(); void save(); });
      expect((b.api as any).child).toHaveBeenCalledTimes(1);
    });
    it("stays open when Cancel or a tap above lands in the same moment as Save (#1054)", async () => {
      const b = term();
      api(b);
      let answer!: () => void;
      const reply = (b.api as any).child;
      (b.api as any).child = vi.fn((value: any) => new Promise((done) => { answer = () => done(reply(value)); }));
      await mount();
      await press("When to go: 5-1-1 (change to what your doctor said). Change it");
      await press("Fewer minutes apart");
      // All from the same frame: Cancel and the sheet still have the props they had before Save was tapped.
      const sheet = renderer!.root.findAll((n) => String(n.type) === "Sheet")[0], cancel = titled("Cancel")[0];
      await act(async () => { void titled("Save")[0].props.onPress(); cancel.props.onPress(); sheet.props.onClose(); });
      expect(renderer!.root.findAll((n) => String(n.type) === "Sheet")).toHaveLength(1);
      await act(async () => { answer(); });
      expect(renderer!.root.findAll((n) => String(n.type) === "Sheet")).toHaveLength(0);
    });
    it("says so when the API didn't keep it, and changes nothing", async () => {
      const b = term();
      api(b, false);
      await mount();
      await press("When to go: 5-1-1 (change to what your doctor said). Change it");
      await press("Fewer minutes apart");
      await act(async () => titled("Save")[0].props.onPress());
      // Said in the sheet, which stays open, under its buttons.
      expect(sheetProblem()).toContain("couldn’t be saved yet");
      expect(b.state.bootstrap!.children[0].details?.labor_rule).toBeUndefined();
    });
    it("with no answer it says it couldn't confirm the save, never 'nothing was saved' or 'kept on this phone'", async () => {
      const { ApiError } = await import("./api");
      const b = term();
      api(b);
      (b.api as any).child = vi.fn(async () => { throw new ApiError("Could not connect. You’re offline. Your work is saved on this phone and can retry when you reconnect.", 0); });
      await mount();
      await press("When to go: 5-1-1 (change to what your doctor said). Change it");
      await press("Fewer minutes apart");
      await act(async () => titled("Save")[0].props.onPress());
      expect(sheetProblem()).toBe("Couldn’t confirm the save. Check the rule shown before changing it again.");
    });
    it("is read, not changed, by a caregiver, who is never told to set it", async () => {
      const b = term({ space_id: "family" });
      b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, spaces: [{ id: "family", kind: "family", role: "caregiver", generation: 1 } as any],
        children: [{ ...b.state.bootstrap!.children[0], space_id: "family", details: undefined }] } as DeviceState["bootstrap"] };
      await mount();
      expect(words()).toContain("When to go: 5-1-1");
      expect(titled("Change when to go").concat(titled("Change to what your doctor said"), titled("Set when to go"))).toHaveLength(0);
      const noRule = { ...b.state.bootstrap!.children[0], due_date: undefined };
      b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [noRule] } };
      await refresh();
      expect(words()).toContain("Not set. A parent in the family can set it.");
      expect(words()).not.toContain("set them here");
    });
    it("before 37 weeks says it isn't set, without a number, and lets a parent set it", async () => {
      const b = setup();
      api(b);
      await mount();
      expect(words()).toContain("When to go: not set");
      expect(words()).not.toContain("5-1-1");
      expect(titled("Set when to go")).toHaveLength(1);
    });
    it("on her partner's phone never says 'my doctor' or 'your doctor': it's her doctor, by name", async () => {
      const b = term({ details: { expecting_member: "kami", expecting_confirmed: true } });
      (b as any).owner = "leon";
      b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, people: { kami: "Kami" } } as DeviceState["bootstrap"] };
      api(b);
      await mount();
      const all = words();
      expect(all).toContain("Change it to what Kami’s doctor said. The timer tells you when Kami’s contractions match it.");
      expect(all).not.toMatch(/my doctor|your doctor|your contractions/);
      expect(titled("Change to what Kami’s doctor said")).toHaveLength(1);
    });
  });
});

it("from 37 weeks, offers the birth day's steps under this session, never above the timer (Kami, Dec 9)", async () => {
  const b = setup(), steps = () => renderer!.root.findAll((n) => String(n.type) === "BirthDaySteps");
  await mount();
  expect(steps()).toHaveLength(0);
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], due_date: "2026-11-20" }] } };
  await refresh();
  expect(steps()[0].props.child).toMatchObject({ id: "baby" });
  const text = json();
  expect(text.indexOf("Apart is from the start of one")).toBeLessThan(text.indexOf("BirthDaySteps"));
  steps()[0].props.onEdit({ id: "left" });
  expect(scope.push).toHaveBeenCalledWith({ pathname: "/birth-day", params: { child: "baby", edit: "left" } });
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "QuietRow" && n.props.title === "Add another moment")[0].props.onPress());
  expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/birth-day", params: { child: "baby" } });
});

describe("the water breaking, at any week (TACO, Kami Dec 12)", () => {
  const waterRow = () => renderer!.root.findAll((n) => String(n.type) === "WaterRow");
  const water = (id: string, hoursAgo: number, data: BabyRecord["data"] = { birth_step: "other", water: { amount: "gush", color: "clear" } }): BabyRecord =>
    ({ ...optimisticRecord({ id, kind: "journal", title: "Water broke", body: "", child_id: "baby", occurred_at: new Date(start.getTime() - hoursAgo * 3600_000).toISOString(), data }), revision: 1 });
  it("is offered before 37 weeks, under this session, with the week and her words for its sheet", async () => {
    setup();
    await mount();
    // Due Dec 10, so 35 weeks: the birth day isn't offered yet, and this is.
    expect(renderer!.root.findAll((n) => String(n.type) === "BirthDaySteps")).toHaveLength(0);
    expect(waterRow()[0].props).toMatchObject({ child: { id: "baby" }, week: 35, voice: "mine" });
    const text = json();
    expect(text.indexOf("Apart is from the start of one")).toBeLessThan(text.indexOf("WaterRow"));
    expect(text.indexOf("WaterRow")).toBeLessThan(text.indexOf("Hospital call sheet"));
  });
  it("on her partner's phone gives its sheet her name", async () => {
    const b = setup();
    Object.assign(b.state.bootstrap!, { people: { kami: "Kami", leon: "Leon" }, spaces: [{ id: "fam", kind: "family", role: "parent", generation: 1, access_version: 1 }] });
    Object.assign(b.state.bootstrap!.children[0], { details: { expecting_member: "kami", expecting_confirmed: true }, space_id: "fam" });
    Object.assign(b, { owner: "leon", api: { ...b.api, familyMembers: vi.fn(async () => ({ items: [] })) } });
    await mount();
    expect(waterRow()[0].props.voice).toEqual({ name: "Kami" });
  });
  it("is the parents': never a caregiver's, and gone once the baby is here", async () => {
    const b = setup();
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, spaces: [{ id: "fam", kind: "family", role: "caregiver", generation: 1 } as any],
      children: [{ ...b.state.bootstrap!.children[0], space_id: "fam" }] } as DeviceState["bootstrap"] };
    await mount();
    expect(waterRow()).toHaveLength(0);
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, spaces: [{ id: "fam", kind: "family", role: "parent", generation: 1 } as any] } as DeviceState["bootstrap"] };
    await refresh();
    expect(waterRow()).toHaveLength(1);
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], birth_date: "2026-11-04" }] } as DeviceState["bootstrap"] };
    await refresh();
    expect(waterRow()).toHaveLength(0);
  });
  it("shows when the water broke on screen, starts unchecked on Copy and Share, and includes it when selected for two days", async () => {
    const b = setup();
    b.state = { ...b.state, records: [water("w", 3)] };
    await mount();
    expect(words()).toContain("Water broke: 9:00 AM, gush, clear or pale");
    await openCopyPreview();
    expect(scope.copy).not.toHaveBeenCalled();
    expect(previewChoices().every((choice) => choice.props.selected === false)).toBe(true);
    // Unchecked by default: omitted until explicitly selected.
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).not.toContain("Water broke");
    // Explicitly selecting water adds it to Copy and Share.
    await openCopyPreview();
    await act(async () => previewChoices().find((c) => c.props.label === "Water broke")!.props.onPress());
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).toContain("\nWater broke: 9:00 AM, gush, clear or pale\n");
    await openSharePreview();
    expect(previewChoices().every((choice) => choice.props.selected === false)).toBe(true);
    await act(async () => previewChoices().find((c) => c.props.label === "Water broke")!.props.onPress());
    await act(async () => { await button("Share text")[0].props.onPress(); });
    expect(scope.share.mock.lastCall![0].message).toContain("Water broke: 9:00 AM, gush, clear or pale");
    // Even older than two days, the chronologically latest accessible water event stays on screen and remains opt-in.
    b.state = { ...b.state, records: [water("w", 49)] };
    await refresh();
    expect(words()).toContain("Water broke:");
    await openCopyPreview();
    expect(previewChoices().map((c) => [c.props.label, c.props.selected])).toEqual([["Water broke", false]]);
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).not.toContain("Water broke");
  });
  it("keeps the line for one the other parent's phone, running ahead, logged 'in the future' (Neon, #1085)", async () => {
    const b = setup();
    b.state = { ...b.state, records: [water("ahead", -5 / 60)] };
    await mount();
    expect(words()).toContain("Water broke: 12:05 PM, gush, clear or pale");
    await openCopyPreview();
    await act(async () => previewChoices().find((c) => c.props.label === "Water broke")!.props.onPress());
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).toContain("Water broke: 12:05 PM, gush, clear or pale");
  });
  it("says a false alarm as a possible water break, and the real one once there is one (Leon and Kami, Dec 12)", async () => {
    const b = setup();
    b.state = { ...b.state, records: [water("s", 3, { birth_step: "other", water: { amount: "trickle" }, false_alarm: true })] };
    await mount();
    expect(words()).toContain("Possible water break (false alarm): 9:00 AM, trickle");
    await openCopyPreview();
    await act(async () => previewChoices().find((c) => c.props.label === "Possible water break (false alarm)")!.props.onPress());
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).toContain("\nPossible water break (false alarm): 9:00 AM, trickle\n");
    expect(scope.copy.mock.lastCall![0]).not.toContain("Water broke");
    b.state = { ...b.state, records: [...b.state.records, water("real", 1)] };
    await refresh();
    expect(words()).toContain("Water broke: 11:00 AM, gush, clear or pale");
    await openCopyPreview();
    await act(async () => previewChoices().find((c) => c.props.label === "Water broke")!.props.onPress());
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).toContain("\nWater broke: 11:00 AM, gush, clear or pale\n");
    expect(scope.copy.mock.lastCall![0]).not.toContain("Possible water break");
  });
  it("leaves it off a caregiver's call sheet, as the step is the parents'", async () => {
    const b = setup();
    b.state = { ...b.state, records: [water("w", 1)], bootstrap: { ...b.state.bootstrap!, spaces: [{ id: "fam", kind: "family", role: "caregiver", generation: 1 } as any],
      children: [{ ...b.state.bootstrap!.children[0], space_id: "fam" }] } as DeviceState["bootstrap"] };
    await mount();
    expect(words()).not.toContain("Water broke:");
    await openCopyPreview();
    expect(previewChoices()).toHaveLength(0);
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).not.toContain("Water broke");
  });
  it("gives a caregiver neither the Water broke row nor its false alarm row, and moves nothing above them when a false alarm comes (Leon and Kami, Dec 12)", async () => {
    const b = setup();
    const scare = water("s", 1, { birth_step: "other", water: {}, false_alarm: true });
    await mount();
    // Both rows are WaterRow's: the false alarm's sits under the Water broke row, under the timer and this session's numbers.
    await expectNothingAboveMoves(renderer!, () => waterRow()[0], () => { b.state = { ...b.state, records: [scare] }; renderer!.update(<Both />); });
    const text = json();
    expect(text.indexOf("Start")).toBeLessThan(text.indexOf("WaterRow"));
    expect(text.indexOf("Apart is from the start of one")).toBeLessThan(text.indexOf("WaterRow"));
    await act(async () => renderer!.unmount());
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, spaces: [{ id: "fam", kind: "family", role: "caregiver", generation: 1 } as any],
      children: [{ ...b.state.bootstrap!.children[0], space_id: "fam" }] } as DeviceState["bootstrap"] };
    await mount();
    expect(waterRow()).toHaveLength(0);
    expect(json()).not.toContain("False alarm");
  });
  it("moves nothing above it when one is logged (UI-07)", async () => {
    const b = setup();
    await mount();
    await expectNothingAboveMoves(renderer!, () => waterRow()[0], () => { b.state = { ...b.state, records: [water("w", 0, { birth_step: "other", water: {} })] }; renderer!.update(<Both />); });
  });
});

describe("right now first: Leon's phone, Dec 12 at 8:23 PM (40w 2d)", () => {
  const leon = async () => {
    const { leonNow, leonRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    const b = setup();
    b.state = { ...b.state, records: leonRows() };
    await mount();
    return b;
  };
  const header = (hour: string) => renderer!.root.findAll((n) => ["View", "Pressable"].includes(String(n.type)) && String(n.props.accessibilityLabel).startsWith(`${hour},`))[0];
  const rowsShown = () => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityHint === "Opens its times to fix");
  const copied = async () => { await confirmCopy(); return scope.copy.mock.lastCall![0]; };

  it("leads with the last hour, then the last 30 minutes and the trend, with the whole session below and smaller", async () => {
    await leon();
    expect(now()).toBe("Last hour: 16 timed, about 3 minutes 32 seconds apart, start to start, about 39 seconds long");
    expect(words()).toContain("Last 30 minutes: 10 contractions · about 2 min 50 sec apart · about 40 sec long");
    expect(renderer!.root.findAll((n) => String(n.type) === "View" && n.props.accessibilityLabel === "Last 30 minutes: 10 contractions, about 2 minutes 50 seconds apart, about 40 seconds long")).toHaveLength(1);
    expect(words()).toContain("Closer together than the hour before");
    expect(strip()).toBe("This session: 35 timed, average length 39 seconds, average apart 4 minutes 8 seconds, start to start, 1 break over 20 minutes left out");
    // The session in three rounded numbers, the exact ones in its VoiceOver label above; breaks said once, plainly.
    expect(words()).toContain("This session · since 5:15 PM | 40 weeks 2 days | 35 | timed | ~4 min | apart | ~39 sec | long | Breaks over 20 min aren’t counted");
    expect(words()).not.toMatch(/5:28|5 min 28 sec/);
    const tree = json(), order = ["\"Start\"", "If you think you’re in labor", "Tap Start when it begins and Stop when it fully eases.", "Last hour", "Last 30 min", "Closer together", "This session · since", "Minutes apart, last 2 hours", "By hour", "Started"];
    order.forEach((text) => expect(tree).toContain(text));
    expect(order.map((text) => tree.indexOf(text))).toEqual(order.map((text) => tree.indexOf(text)).sort((x, y) => x - y));
  });
  it("puts her rule beside the same hour of her timing, in the same units, with the line to call if she isn't sure, and no verdict", async () => {
    await leon();
    const text = words();
    expect(text).toContain("When to go: 5-1-1 | Your rule: 5 min apart · 1 min long · for 1 hour. | Last hour: about 3 min 32 sec apart · about 39 sec long · timed for 54 min. | If you think you’re in labor or aren’t sure, call your care team.");
    expect(text).not.toMatch(/not yet|\bmet\b|too early|too soon|keep waiting|no need|you’re okay|normal|fine|✓|✔/i);
  });
  it("uses her own rule when she has one, and shows nothing extra before 37 weeks", async () => {
    const { leonNow, leonRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    const b = setup();
    b.state = { ...b.state, records: leonRows(), bootstrap: { ...b.state.bootstrap!, children: [{ ...b.state.bootstrap!.children[0], details: { labor_rule: { apart_min: 3, long_min: 1, hours: 2 } } } as any] } };
    await mount();
    expect(words()).toContain("Your rule: 3 min apart · 1 min long · for 2 hours.");
    expect(words()).toMatch(/Last 2 hours: about \d+ min( \d+ sec)? apart · about \d+ sec long · timed for \d+ min\./);
    await act(async () => renderer!.unmount());
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, children: [{ id: "baby", name: "Mia", revision: 1, due_date: "2027-01-20" }] } };
    await mount();
    expect(words()).not.toMatch(/Your rule|When to go: \d/);
    expect(now()).toMatch(/^Last hour: 16 timed/);
  });
  it("draws the spacing of the last 2 hours, and says which way it went", async () => {
    await leon();
    const chart = renderer!.root.findAll((n) => String(n.type) === "View" && n.props.accessibilityRole === "image")[0];
    expect(chart.props.accessibilityLabel).toMatch(/^Spacing over the last 2 hours, getting closer: from about 4 minutes 43 seconds to about 2 minutes 31 seconds apart$/);
  });
  it("groups the list by hour, the newest open and the rest closed, each with its count and averages", async () => {
    await leon();
    expect(header("8 to 9 PM").props).toMatchObject({ accessibilityRole: "header" });
    expect(header("8 to 9 PM").props.accessibilityLabel).toBe("8 to 9 PM, 8 contractions, about 2 minutes 41 seconds apart, about 40 seconds long");
    expect(headings()[0]).toBe("8 PM · 8 · every ~2½ min · ~40 sec each");
    for (const hour of ["7 to 8 PM", "6 to 7 PM", "5 to 6 PM"]) expect(header(hour).props).toMatchObject({ accessibilityRole: "button", accessibilityState: { expanded: false } });
    // Only the newest hour's 8 rows are drawn: never the newest hidden, never 35 rows to scroll past.
    expect(rowsShown()).toHaveLength(8);
    expect(rowsShown()[0].props.accessibilityLabel).toMatch(/^8:21 PM, 34 seconds long, 2 minutes apart$/);
    // Plain views in the page's own scroll, with no list nested inside it (Neon on #1095).
    expect(renderer!.root.findAll((n) => ["SectionList", "FlatList"].includes(String(n.type)))).toHaveLength(0);
  });
  it("opens an older hour in place below its header, with the break as a divider, and closes it again; each visit starts closed", async () => {
    await leon();
    const six = () => header("6 to 7 PM");
    expect(words()).not.toContain("Break of 50 minutes");
    await expectNothingAboveMoves(renderer!, () => six(), async () => { six().props.onPress(); });
    expect(six().props.accessibilityState).toEqual({ expanded: true });
    expect(rowsShown()).toHaveLength(12);
    expect(words()).toContain("— Break of 50 minutes —");
    expect(words()).not.toMatch(/49:50 apart|49 min 50 sec apart|49 minutes 50 seconds apart/);
    expect(renderer!.root.findAll((n) => n.props.accessibilityLabel === "Break of 50 minutes")).not.toHaveLength(0);
    await act(async () => { six().props.onPress(); });
    expect(rowsShown()).toHaveLength(8);
    await act(async () => { six().props.onPress(); });
    await act(async () => renderer!.unmount());
    await mount();
    expect(six().props.accessibilityState).toEqual({ expanded: false });
    expect(rowsShown()).toHaveLength(8);
  });
  it("marks a length under 20 seconds as short?, still counted, and opens any row's times in one tap", async () => {
    await leon();
    await act(async () => { header("5 to 6 PM").props.onPress(); });
    const short = rowsShown().filter((row) => String(row.props.accessibilityLabel).includes("short, worth checking"));
    expect(short.map((row) => row.props.accessibilityLabel)).toEqual([expect.stringMatching(/^5:33 PM, 14 seconds long, short, worth checking, 4 minutes 30 seconds apart$/)]);
    expect(words().split(" | ").filter((line) => line === "short")).toHaveLength(1);
    expect(strip()).toContain("35 timed");
    await act(async () => { rowsShown()[0].props.onPress(); });
    expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { id: "dec12-34", kind: "contraction" } });
    // Tap to fix is said by each row (its VoiceOver hint) and in Help, not as a floating sentence over the list.
    expect(words()).not.toContain("Tap one to fix its times.");
    expect(rowsShown()[0].props.accessibilityHint).toBe("Opens its times to fix");
  });
  it("gives the call sheet the last hour, the last 30 minutes and the trend, the session after, the same on Copy and Share, and never 5:28", async () => {
    await leon();
    expect(words()).toContain("Last hour: 16 contractions, about 3 minutes 32 seconds apart, about 39 seconds long | Last 30 minutes: 10 contractions, about 2 minutes 50 seconds apart, about 40 seconds long | Closer together than the hour before");
    expect(words()).toContain("Whole session: 35 contractions, average apart 4 minutes 8 seconds (1 break over 20 minutes left out), average length 39 seconds");
    const text = await copied();
    await confirmShare();
    expect(scope.share.mock.lastCall![0]).toEqual({ message: text });
    expect(text).toBe([
      "Contraction timing",
      "Pregnancy: 40 weeks 2 days",
      "Last hour: 16 contractions, about 3 minutes 32 seconds apart, about 39 seconds long",
      "Last 30 minutes: 10 contractions, about 2 minutes 50 seconds apart, about 40 seconds long",
      "Closer together than the hour before",
      "Spacing is measured start to start.",
      "First contraction today: 5:15 PM",
      "Timed since 5:15 PM",
      "Since then: 35 contractions, average apart 4 minutes 8 seconds (1 break over 20 minutes left out), average length 39 seconds",
      "Last 5, newest first:",
      "8:21 PM, 34 seconds long, 2 minutes apart",
      "8:19 PM, 41 seconds long, 2 minutes apart",
      "8:17 PM, 44 seconds long, 2 minutes apart",
      "8:15 PM, 36 seconds long, 2 minutes apart",
      "8:13 PM, 42 seconds long, 2 minutes apart",
    ].join("\n"));
    expect(text).not.toMatch(/5:28|5 min 28 sec|5 minutes 28 seconds|5-1-1|hospital|labor|normal|should|\bmet\b|not yet/i);
    // Read out on the phone at any text size: its lines stop growing at 1.5×, so no word splits on an SE.
    const card = renderer!.root.findAll((n) => String(n.type) === "Section" && n.props.title === "Hospital call sheet")[0];
    expect(card.findAll((n) => String(n.type) === "Copy").every((n) => n.props.limit === 1.5)).toBe(true);
  });
  it("keeps Start where it was and its size, with Call straight under it, whatever the hint and numbers below", async () => {
    const b = setup();
    const { leonNow, leonRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    b.state = { ...b.state, records: leonRows(), bootstrap: { ...b.state.bootstrap!, contacts: {}, care_contacts: { space_id: null, revision: 1, shared: false,
      people: { entries: [{ id: "c", name: "Dr. Sheih’s clinic", phone: "671-555-0100", call: true }], call_sheet: ["c"] } } } as DeviceState["bootstrap"] };
    scope.height = 667; scope.fontScale = 3;
    await mount();
    const first = target("Start")!, slot = (name: string) => first.parent!.children.findIndex((child) => typeof child !== "string" && (child.type as { name?: string }).name === name);
    expect([first.parent!.children.indexOf(first as any), slot("PinnedCall")]).toEqual([0, 1]);
    expect(first.props.style.minHeight).toBeGreaterThanOrEqual(140);
    // Every line of the top card stops growing at 1.5×, so it stays glanceable at the largest text on an SE.
    const card = renderer!.root.findAll((n) => String(n.type) === "View" && String(n.props.accessibilityLabel).startsWith("Last hour:"))[0].parent!;
    expect(card.findAll((n) => String(n.type) === "Copy").every((n) => n.props.limit === 1.5)).toBe(true);
  });
});

describe("her notes after Stop: how strong, and where she was (item 7)", () => {
  const chips = (label: string) => renderer!.root.findAll((n) => String(n.type) === "Chips" && n.props.label === label)[0];
  /** Whether a set of chips can be seen and tapped: its row is kept unseen and untouchable until it has something to say. */
  const shown = (label: string) => {
    for (let node = chips(label).parent; node; node = node.parent) if (node.props.accessibilityElementsHidden || node.props.pointerEvents === "none") return false;
    return true;
  };
  const savedData = () => saves().map((m) => m.record.data);
  const pick = (label: string, value: string) => act(async () => { chips(label).props.onChange(value); });

  it("keeps the room for How strong? from the start, shows it after Stop, and moves nothing above it or Start", async () => {
    setup();
    await mount();
    expect(chips("How strong")).toBeDefined();
    // Glanceable at the largest text on an SE: the chips stop growing at 1.5×, as the top card does.
    expect([chips("How strong").props.limit, chips("Where you were").props.limit]).toEqual([1.5, 1.5]);
    expect(shown("How strong")).toBe(false);
    expect(shown("Where you were")).toBe(false);
    await act(async () => target("Start")!.props.onPress()); await refresh();
    // While it's timing: where she is, not yet how strong.
    expect(shown("Where you were")).toBe(true);
    expect(shown("How strong")).toBe(false);
    await act(async () => { vi.advanceTimersByTime(45_000); });
    const slot = () => { const t = target("Start") ?? target("Stop")!; return { index: t.parent!.children.indexOf(t as any), style: JSON.stringify(t.props.style) }; };
    const before = slot();
    await expectNothingAboveMoves(renderer!, () => chips("How strong"), async () => { await target("Stop")!.props.onPress(); });
    await refresh();
    expect(slot()).toEqual(before);
    expect(shown("How strong")).toBe(true);
    expect(chips("How strong").props.options.map((o: { label: string }) => o.label)).toEqual(["Mild", "Medium", "Strong"]);
    expect(chips("Where you were").props.options.map((o: { label: string }) => o.label)).toEqual(["Up and moving", "Lying down"]);
    // Nothing chosen is fine, and Start is right there for the next one.
    expect(chips("How strong").props.value).toBe("");
    expect(target("Start")).toBeDefined();
  });
  it("sets, changes and clears strength in one tap each, on that contraction, with no toast in the way", async () => {
    setup();
    await mount();
    await act(async () => target("Start")!.props.onPress()); await refresh();
    await act(async () => { vi.advanceTimersByTime(45_000); });
    await act(async () => target("Stop")!.props.onPress()); await refresh();
    const toasts = scope.toast.mock.calls.length;
    await pick("How strong", "strong"); await refresh();
    expect(pendingRecords(scope.account.state)[0].data.strength).toBe("strong");
    expect(chips("How strong").props.value).toBe("strong");
    expect(listed()[0].props.accessibilityLabel).toContain("45 seconds long, marked strong");
    expect(words()).toContain("Strong");
    await pick("How strong", "medium"); await refresh();
    expect(pendingRecords(scope.account.state)[0].data.strength).toBe("medium");
    // The chosen one again clears it.
    await pick("How strong", "medium"); await refresh();
    expect(pendingRecords(scope.account.state)[0].data.strength).toBeNull();
    expect(chips("How strong").props.value).toBe("");
    expect(scope.toast.mock.calls.length).toBe(toasts);
    // Its stop stayed its own change, and the end it gave stands.
    expect(stops()).toHaveLength(1);
    expect(pendingRecords(scope.account.state)[0].data.end_at).toBe(new Date(start.getTime() + 45_000).toISOString());
    expect(savedData().at(-1)).toMatchObject({ strength: null });
  });
  it("starts the next one where she last said she was, so she isn't asked each time", async () => {
    setup();
    await mount();
    await act(async () => target("Start")!.props.onPress()); await refresh();
    await pick("Where you were", "lying"); await refresh();
    await act(async () => { vi.advanceTimersByTime(45_000); });
    await act(async () => target("Stop")!.props.onPress()); await refresh();
    await act(async () => { vi.advanceTimersByTime(4 * 60_000); });
    await act(async () => target("Start")!.props.onPress()); await refresh();
    const newest = pendingRecords(scope.account.state)[0];
    expect(newest.data).toMatchObject({ position: "lying" });
    expect(chips("Where you were").props.value).toBe("lying");
    // Changed: the one after follows the change.
    await pick("Where you were", "up"); await refresh();
    await act(async () => target("Stop")!.props.onPress()); await refresh();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    await act(async () => target("Start")!.props.onPress()); await refresh();
    expect(pendingRecords(scope.account.state)[0].data.position).toBe("up");
  });
  it("shows her marks as counts in the last hour, the hour's header and the call sheet, and nothing extra without them", async () => {
    const { leonLaterNow, leonLaterRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonLaterNow);
    const b = setup();
    b.state = { ...b.state, records: leonLaterRows() };
    await mount();
    expect(words()).toContain("Strong: 2 of 13");
    expect(headings()[0]).toMatch(/^8 PM · 13 · every ~\d+(½)? min · ~\d+ sec each · 2 strong$/);
    expect(words()).toContain("Last hour notes: 2 of 13 marked strong");
    await confirmCopy();
    const text = scope.copy.mock.lastCall![0];
    expect(text).toContain("\nLast hour notes: 2 of 13 marked strong\n");
    expect(rowsShown().filter((row) => String(row.props.accessibilityLabel).includes("marked strong"))).toHaveLength(2);
    expect(words()).not.toMatch(/not yet|\bmet\b|worse|normal|fine/i);
    expect(text).not.toMatch(/severe|worse/i);
    await act(async () => renderer!.unmount());
    b.state = { ...b.state, records: leonRows() };
    vi.setSystemTime(leonNow);
    await mount();
    expect(words()).not.toMatch(/Strong: |marked strong|Last hour notes/);
  });
  const rowsShown = () => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityHint === "Opens its times to fix");
  let leonRows: typeof import("./contraction-fixtures").leonRows, leonNow: Date;
  beforeEach(async () => { ({ leonRows, leonNow } = await import("./contraction-fixtures")); });
});

describe("every contraction on the timer, earlier ones included (item 8)", () => {
  const fold = (summary: string) => renderer!.root.findAll((n) => ["View", "Pressable"].includes(String(n.type)) && n.props.accessibilityRole && String(n.props.accessibilityLabel).startsWith(summary))[0];
  const rowsShown = () => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityHint === "Opens its times to fix");
  const dayLines = () => headings().filter((line) => /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), /.test(line));
  beforeEach(() => { scope.older = () => []; scope.olderOptions = null; });

  it("shows Leon's 4:21 AM one under Earlier today, closed to one line, right after this session, and opens it in place", async () => {
    const { leonNow, leonDayRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    const b = setup();
    b.state = { ...b.state, records: leonDayRows() };
    await mount();
    expect(headings()).toContain("4:21 AM · 1 contraction · 52 sec");
    expect(fold("4:21 AM, 1 contraction, 52 seconds long")).toBeDefined();
    const early = () => fold("4:21 AM, 1 contraction");
    expect(early().props).toMatchObject({ accessibilityRole: "button", accessibilityState: { expanded: false } });
    // Its row isn't drawn until it's opened; the current hour's 8 are.
    expect(rowsShown()).toHaveLength(8);
    const tree = json();
    expect(tree.indexOf("Earlier today")).toBeGreaterThan(tree.indexOf("8:21 PM"));
    expect(tree.indexOf("Earlier today")).toBeLessThan(tree.indexOf("Hospital call sheet"));
    // The now numbers are the same with it as without it.
    expect(now()).toBe("Last hour: 16 timed, about 3 minutes 32 seconds apart, start to start, about 39 seconds long");
    expect(strip()).toMatch(/^This session: 35 timed,/);
    await expectNothingAboveMoves(renderer!, () => early(), async () => { early().props.onPress(); });
    expect(rowsShown()).toHaveLength(9);
    // The same one tap to fix it, and its strength in Edit, as any row.
    const row = rowsShown().find((one) => String(one.props.accessibilityLabel).startsWith("4:21 AM"))!;
    expect(row.props.accessibilityLabel).toBe("4:21 AM, 52 seconds long");
    await act(async () => { row.props.onPress(); });
    expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { id: "dec12-early", kind: "contraction" } });
  });
  it("puts the first contraction today and since when this stretch is timed on the call sheet, and on Copy", async () => {
    const { leonNow, leonDayRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    const b = setup();
    b.state = { ...b.state, records: leonDayRows() };
    await mount();
    expect(words()).toContain("First contraction today: 4:21 AM | Timed since 5:15 PM");
    await confirmCopy();
    expect(scope.copy.mock.lastCall![0]).toContain("\nFirst contraction today: 4:21 AM\nTimed since 5:15 PM\nSince then: 35 contractions");
    expect(scope.copy.mock.lastCall![0]).toContain("Last hour: 16 contractions");
  });
  it("lists earlier days closed, 7 at a time, then reads the next page from the API when what's loaded runs out", async () => {
    const { leonNow, leonRows, earlierDayRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    const b = setup(), loaded = earlierDayRows(9), older = earlierDayRows(3, 3, "baby", 10);
    b.state = { ...b.state, records: [...leonRows(), ...loaded, ...older] };
    scope.careAll = [...leonRows(), ...loaded];
    scope.incomplete = true;
    scope.older = (before) => older.filter((row) => row.occurred_at < before);
    await mount();
    expect(json()).toContain("Earlier days");
    // Nothing read until she asks.
    expect(scope.olderOptions).toMatchObject({ skip: true });
    expect(dayLines()).toEqual(["Fri, Dec 11 · 3 contractions · 1 stretch", "Thu, Dec 10 · 6 contractions · 2 stretches", "Wed, Dec 9 · 3 contractions · 1 stretch",
      "Tue, Dec 8 · 3 contractions · 1 stretch", "Mon, Dec 7 · 3 contractions · 1 stretch", "Sun, Dec 6 · 3 contractions · 1 stretch", "Sat, Dec 5 · 3 contractions · 1 stretch"]);
    // Closed: none of their rows are drawn.
    expect(rowsShown()).toHaveLength(8);
    await act(async () => { button("Show earlier days")[0].props.onPress(); });
    expect(dayLines()).toHaveLength(9);
    expect(scope.olderOptions).toMatchObject({ skip: true });
    // All 9 loaded days shown and the API has more: the next press reads the page before the oldest one loaded.
    await act(async () => { button("Show earlier days")[0].props.onPress(); });
    await refresh();
    expect(scope.olderOptions).toMatchObject({ occurred_to: loaded.at(-1)!.occurred_at, poll: false, limit: 500, kinds: ["contraction"] });
    expect(dayLines().slice(-3)).toEqual(["Wed, Dec 2 · 3 contractions · 1 stretch", "Tue, Dec 1 · 3 contractions · 1 stretch", "Mon, Nov 30 · 3 contractions · 1 stretch"]);
    // An earlier day opens in place: each stretch's line, then its rows.
    const thu = () => fold("Thu, Dec 10");
    await act(async () => { thu().props.onPress(); });
    expect(thu().props.accessibilityState).toEqual({ expanded: true });
    expect(words()).toContain("11:50 PM · 3 · every ~6 min · ~45 sec each");
    expect(rowsShown()).toHaveLength(8 + 6);
  });
});

/** Render time with a long labor and a long history (Neon on #1095). Run with CONTRACTION_BENCH=1; the numbers go in the PR. */
/** The real clock, taken before the fake timers replace it. */
const realMs = (() => { const read = process.hrtime.bigint.bind(process.hrtime); return () => Number(read()) / 1e6; })();
describe.runIf(!!process.env.CONTRACTION_BENCH)("render time with 150 + 350 rows", () => {
  const minute = 60_000, at = (ms: number) => new Date(ms).toISOString();
  const rows = () => {
    const now = start.getTime(), list: BabyRecord[] = [];
    // This session: 150, 3 minutes apart, the newest a minute ago.
    for (let k = 0; k < 150; k++) {
      const begin = now - minute - k * 3 * minute;
      list.push({ ...optimisticRecord({ id: `s${k}`, kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: at(begin), data: { end_at: at(begin + 45_000) } }), revision: 1 });
    }
    // Earlier days: 35 days of 10, 6 minutes apart, from 3 days back.
    for (let day = 3; day < 38; day++) for (let k = 0; k < 10; k++) {
      const begin = now - day * 24 * 60 * minute - k * 6 * minute;
      list.push({ ...optimisticRecord({ id: `e${day}-${k}`, kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: at(begin), data: { end_at: at(begin + 45_000) } }), revision: 1 });
    }
    return list;
  };
  it.each(["hours", "one"] as const)("mounts, then ticks every second (%s)", async (mode) => {
    const b = setup(), all = rows();
    b.state = { ...b.state, records: all, contractionList: mode };
    const mounts: number[] = [], ticks: number[] = [];
    for (let run = 0; run < 5; run++) {
      const t0 = realMs();
      await mount();
      mounts.push(realMs() - t0);
      if (run < 4) { await act(async () => renderer!.unmount()); renderer = undefined; }
    }
    for (let tick = 0; tick < 30; tick++) {
      const t0 = realMs();
      await act(async () => { vi.advanceTimersByTime(1000); });
      await refresh();
      ticks.push(realMs() - t0);
    }
    const median = (list: number[]) => [...list].sort((x, y) => x - y)[Math.floor(list.length / 2)];
    process.stdout.write(`\nBENCH ${mode} rows=${all.length} mount median ${median(mounts).toFixed(1)} ms (runs ${mounts.map((m) => m.toFixed(0)).join(", ")}); 1 s tick median ${median(ticks).toFixed(1)} ms\n`);
  });
});

describe("Neon's review of #1095: speed, honesty and reading it at any age", () => {
  /** A component by name, memo'd or not (the test renderer shows a memo'd one as its inner function). */
  const named = (name: string) => renderer!.root.findAll((n) => (n.type as { name?: string })?.name === name || (n.type as { type?: { name?: string } })?.type?.name === name);
  const hourList = () => named("HourList")[0], foldLists = () => named("FoldList"), sessionRows = () => named("SessionRow");
  const leonDay = async () => {
    const { leonNow, leonDayRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    const b = setup();
    b.state = { ...b.state, records: leonDayRows() };
    await mount();
    return b;
  };

  it("works out the hours, the earlier days and the first one today once a minute: a 1-second tick changes only the clock and the now numbers", async () => {
    await leonDay();
    const hours = hourList().props.hours, folds = foldLists().map((list) => list.props.folds), render = hourList().props.render;
    const rowProps = sessionRows().map((row) => row.props);
    expect(rowProps).toHaveLength(8);
    expect(foldLists()).toHaveLength(1);
    for (let tick = 0; tick < 5; tick++) { await act(async () => { vi.advanceTimersByTime(1000); }); await refresh(); }
    expect(hourList().props.hours).toBe(hours);
    expect(hourList().props.render).toBe(render);
    expect(foldLists().map((list) => list.props.folds)).toEqual(folds);
    foldLists().forEach((list, index) => expect(list.props.folds).toBe(folds[index]));
    // A stopped row gets no clock at all, and the very same props, so it isn't drawn again.
    expect(sessionRows().every((row) => row.props.now === undefined)).toBe(true);
    sessionRows().forEach((row, index) => expect(row.props.gap).toBe(rowProps[index].gap));
    // A new minute works them out again.
    await act(async () => { vi.advanceTimersByTime(60_000); }); await refresh();
    expect(hourList().props.render).not.toBe(render);
  });
  it("gives a row with no end the minute's clock, for whether it's still timing", async () => {
    const b = setup();
    b.state = { ...b.state, records: [running("open", 1), ended("a", 5, 40)] };
    await mount();
    const open = sessionRows().find((row) => row.props.gap.record.id === "open")!, done = sessionRows().find((row) => row.props.gap.record.id === "a")!;
    expect(open.props.now).toBeInstanceOf(Date);
    expect(done.props.now).toBeUndefined();
    expect(words()).toContain("Timing now");
  });
  it("says the first one today is 'or earlier' when the newest 500 may not reach the start of today", async () => {
    scope.incomplete = true;
    await leonDay();
    expect(words()).toContain("First contraction today: 4:21 AM or earlier");
    await confirmCopy();
    expect(scope.copy.mock.lastCall![0]).toContain("First contraction today: 4:21 AM or earlier");
    await act(async () => renderer!.unmount());
    scope.incomplete = false;
    await mount();
    expect(words()).toContain("First contraction today: 4:21 AM | ");
    expect(words()).not.toContain("or earlier");
  });
  it("shows the care team's guidance as a short lead and a list of signs, always there, its text capped at 1.5×", async () => {
    setup();
    await mount();
    const notice = renderer!.root.findAll((n) => (n.type as { name?: string })?.name === "GuidanceNotice")[0];
    const lines = notice.findAll((n) => String(n.type) === "Copy");
    expect(lines.map((n) => [n.props.children].flat().join(""))).toEqual([
      "Before 37 weeks, don’t wait if you have any signs of preterm labor. Call your care team right away or go to the hospital.", "Signs include:",
      "•", "Regular or frequent contractions or tightening, often painless", "•", "Mild abdominal cramps with or without diarrhea", "•", "Watery, bloody or mucus discharge, or more discharge",
      "•", "Pelvic or lower belly pressure", "•", "A constant low, dull backache", "•", "Your water breaking with a gush or trickle"]);
    expect(lines.every((n) => n.props.limit === 1.5)).toBe(true);
    // Never behind a tap: nothing in it opens or closes.
    expect(notice.findAll((n) => String(n.type) === "Pressable")).toHaveLength(0);
    // Straight under Start (and Call), ahead of everything else, as before.
    expect(json().indexOf("Before 37 weeks")).toBeGreaterThan(json().indexOf("\"Start\""));
    expect(json().indexOf("Before 37 weeks")).toBeLessThan(json().indexOf("Last hour"));
  });
  it("reads plainly: the biggest numbers are the last hour's, each with its unit in words, every tap target at least 44 points", async () => {
    await leonDay();
    const card = renderer!.root.findAll((n) => String(n.type) === "View" && String(n.props.accessibilityLabel).startsWith("Last hour:"))[0];
    const big = card.findAll((n) => String(n.type) === "Text");
    // The spacing as "3:32" with its label "min:sec apart": "3 min 32 sec" doesn't fit a third of an SE at this size,
    // and no decimal minutes anywhere (Leon, Dec 13).
    expect(big.map((n) => n.props.children)).toEqual(["16", "3:32", "39"]);
    // Each stays one line at any size, shrinking to its column ("4:3 / 3" on an SE at the largest text, before).
    expect(big.map((n) => [n.props.numberOfLines, n.props.adjustsFontSizeToFit])).toEqual([[1, true], [1, true], [1, true]]);
    expect(card.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).toEqual(["contractions", "min:sec apart", "seconds long"]);
    // "contractions" is one word in a narrow column: it shrinks to fit rather than breaking mid-word; the two-word labels wrap.
    expect(card.findAll((n) => String(n.type) === "Copy").map((n) => !!n.props.fit)).toEqual([true, false, false]);
    const sizes = renderer!.root.findAll((n) => String(n.type) === "Text" && n.props.style?.fontSize).map((n) => n.props.style.fontSize);
    // Only Start and Stop's own word is bigger.
    expect(big.every((n) => n.props.style.fontSize >= 36)).toBe(true);
    expect(sizes.filter((size: number) => size > 36)).toEqual([48]);
    // Nothing a grandparent could misread: no "3:56" or "0:44" for a length or spacing (a time of day is "11:30 PM"), and
    // no "40w 2d". The list says "3 min 56" and "44 sec"; the now card and call sheet spell everything out.
    const start = target("Start")!, inStart = new Set(start.findAll(() => true));
    // The now card's "3:32" is the one m:ss on screen, labelled "min:sec apart" right under it.
    const inTiles = new Set(card.findAll(() => true));
    const lines = renderer!.root.findAll((n) => ["Copy", "Text", "Notice"].includes(String(n.type)) && !inStart.has(n) && !inTiles.has(n)).map((n) => [n.props.children].flat().join("").replace(/\u00A0/g, " "));
    expect(lines.filter((line) => /\d\.\d minutes?/.test(line))).toEqual([]);
    expect(lines.filter((line) => /^\d+:\d\d$|\b\d+:\d\d (apart|long)\b|\d+w \d+d/.test(line))).toEqual([]);
    // Every number keeps its unit: "7 min 3 sec", never "7 min 3", so a narrow column that wraps never leaves a lone "3".
    expect(lines.filter((line) => /\bmin \d+(?! sec)\b/.test(line))).toEqual([]);
    expect(lines.filter((line) => /\b(min|sec)\b/.test(line)).length).toBeGreaterThan(10);
    expect(words()).toContain("40 weeks 2 days");
    const targets = renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.style && typeof n.props.style === "object" && "minHeight" in n.props.style);
    expect(targets.length).toBeGreaterThan(5);
    expect(targets.every((n) => n.props.style.minHeight >= 44)).toBe(true);
  });
});

describe("By hour or One list (Leon on build 82)", () => {
  const segment = (label: string) => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityRole === "radio" && n.props.accessibilityLabel === label)[0];
  const rowIds = () => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityHint === "Opens its times to fix").map((n) => String(n.props.accessibilityLabel));
  const leonList = async (mode?: "hours" | "one") => {
    const { leonNow, leonRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    const b = setup();
    b.state = { ...b.state, records: leonRows(), ...(mode ? { contractionList: mode } : {}) };
    await mount();
    return b;
  };

  it("starts By hour, with a control of fixed height and two full-size targets under the session card", async () => {
    const b = await leonList();
    expect(b.state.contractionList).toBeUndefined();
    expect(segment("By hour").props.accessibilityState).toEqual({ selected: true, checked: true });
    expect(segment("One list").props.accessibilityState).toEqual({ selected: false, checked: false });
    const control = segment("By hour").parent!;
    expect(control.props.style.height).toBe(44);
    expect([segment("By hour"), segment("One list")].every((one) => one.props.style.height >= 40 && control.props.style.height >= 44)).toBe(true);
    // Its words stay one line that never grows past its room, at any text size.
    expect(segment("One list").findAll((n) => String(n.type) === "Text").map((n) => [n.props.numberOfLines, n.props.maxFontSizeMultiplier])).toEqual([[1, 1.3]]);
    const tree = json();
    expect(tree.indexOf("This session · since")).toBeLessThan(tree.indexOf("By hour"));
    expect(tree.indexOf("By hour")).toBeLessThan(tree.indexOf("\"Started\""));
  });
  it("switches to One list without moving anything above it, and remembers it on this phone", async () => {
    const b = await leonList();
    await expectNothingAboveMoves(renderer!, () => segment("One list"), async () => { await segment("One list").props.onPress(); });
    expect(b.state.contractionList).toBe("one");
    await refresh();
    expect(segment("One list").props.accessibilityState).toEqual({ selected: true, checked: true });
    // Start, the now card and the session card are where they were.
    expect(target("Start")!.parent!.children.indexOf(target("Start") as any)).toBe(0);
    await act(async () => renderer!.unmount());
    await mount();
    expect(segment("One list").props.accessibilityState.selected).toBe(true);
    // And back.
    await act(async () => { await segment("By hour").props.onPress(); }); await refresh();
    expect(b.state.contractionList).toBe("hours");
  });
  it("shows the whole session as one list: column labels once, hour dividers with no numbers, breaks, tags and tap to fix", async () => {
    await leonList("one");
    expect(renderer!.root.findAll((n) => (n.type as { name?: string })?.name === "ColumnLabels")).toHaveLength(1);
    const dividers = renderer!.root.findAll((n) => (n.type as { name?: string })?.name === "HourDivider");
    expect(dividers.map((n) => n.props.label)).toEqual(["8 PM", "7 PM", "6 PM", "5 PM"]);
    expect(dividers.map((n) => n.props.spoken)).toEqual(["8 to 9 PM", "7 to 8 PM", "6 to 7 PM", "5 to 6 PM"]);
    // No hour headers or summaries in this view; the earlier sections keep theirs.
    expect(headings().filter((line) => /^\d+ (AM|PM) ·/.test(line))).toEqual([]);
    expect(words()).toContain("— Break of 50 minutes —");
    expect(words().split(" | ").filter((line) => line === "short")).toHaveLength(1);
    expect(rowIds()).toHaveLength(35);
    // Each row's start time stays one line at any size: it shrinks to its column rather than breaking inside "PM".
    const startedTimes = renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityHint === "Opens its times to fix").map((row) => row.findAll((n) => String(n.type) === "Copy")[0]);
    expect(startedTimes.every((copy) => copy.props.fit === true && copy.props.limit === 1.5)).toBe(true);
    await act(async () => { renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityHint === "Opens its times to fix")[0].props.onPress(); });
    expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { id: "dec12-34", kind: "contraction" } });
  });
  it("lists the same contractions either way", async () => {
    await leonList("one");
    const one = rowIds().sort();
    await act(async () => renderer!.unmount());
    scope.account.state = { ...scope.account.state, contractionList: "hours" };
    await mount();
    // Open every closed hour.
    for (const hour of ["7 to 8 PM", "6 to 7 PM", "5 to 6 PM"]) await act(async () => {
      renderer!.root.findAll((n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel).startsWith(`${hour},`))[0].props.onPress();
    });
    expect(rowIds().sort()).toEqual(one);
  });
  it("keeps the earlier sections' day and stretch summaries in One list", async () => {
    const { leonNow, leonDayRows, earlierDayRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    const b = setup();
    b.state = { ...b.state, records: [...leonDayRows(), ...earlierDayRows(2)], contractionList: "one" };
    await mount();
    expect(headings()).toEqual(["4:21 AM · 1 contraction · 52 sec", "Fri, Dec 11 · 3 contractions · 1 stretch", "Thu, Dec 10 · 6 contractions · 2 stretches"]);
  });
});

describe("Neon's review of #1096", () => {
  const segment = (label: string) => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityRole === "radio" && n.props.accessibilityLabel === label)[0];
  const showMore = () => button("Show earlier days")[0] ?? button("Loading…")[0] ?? button("Try again")[0];
  const history = async () => {
    const { leonNow, leonRows, earlierDayRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    const b = setup(), loaded = earlierDayRows(3);
    b.state = { ...b.state, records: [...leonRows(), ...loaded] };
    scope.incomplete = true;
    await mount();
    return { b, loaded };
  };

  it("keeps Show earlier days while the next page is on its way, says it's loading, and stays after it", async () => {
    await history();
    // 3 days loaded, 7 a page, more on the API: the first press reads the next page straight away.
    scope.olderState = { read: false, loading: true };
    await act(async () => { showMore().props.onPress(); }); await refresh();
    expect(scope.olderOptions).toMatchObject({ occurred_to: expect.any(String), poll: false });
    expect(showMore().props).toMatchObject({ title: "Loading…", disabled: true });
    // The page arrives with more still on the API: the button stays.
    scope.olderState = { read: true, incomplete: true };
    await refresh();
    expect(showMore().props).toMatchObject({ title: "Show earlier days" });
  });
  it("says when earlier days couldn't load, and a tap tries the same page again", async () => {
    await history();
    scope.olderState = { read: false, error: "Could not connect." };
    await act(async () => { showMore().props.onPress(); }); await refresh();
    expect(words()).toContain("Earlier days couldn’t load. Could not connect.");
    expect(showMore().props.title).toBe("Try again");
    await act(async () => { showMore().props.onPress(); });
    expect(scope.olderRefresh).toHaveBeenCalledTimes(1);
  });
  it("steps the days shown from the days there are, not past them", async () => {
    const { leonNow, leonRows, earlierDayRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    const b = setup(), loaded = earlierDayRows(3), older = earlierDayRows(10, 3, "baby", 4);
    b.state = { ...b.state, records: [...leonRows(), ...loaded, ...older] };
    scope.careAll = [...leonRows(), ...loaded];
    scope.incomplete = true;
    scope.older = (before) => older.filter((row) => row.occurred_at < before);
    await mount();
    const days = () => headings().filter((line) => /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), /.test(line));
    expect(days()).toHaveLength(3);
    // The first press reads 10 more days: 3 shown + 7, not 7 + 7.
    await act(async () => { showMore().props.onPress(); }); await refresh(); await refresh();
    expect(days()).toHaveLength(10);
  });
  it("gives each list mode segment a full 44-point target", async () => {
    await history();
    for (const label of ["By hour", "One list"]) {
      const one = segment(label);
      expect(one.props.style.height + one.props.hitSlop.top + one.props.hitSlop.bottom).toBe(44);
    }
  });
  it("gives Apart more room than Started, so '17 min 57 sec' fits on an SE", async () => {
    await history();
    const row = renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityHint === "Opens its times to fix")[0];
    const flexes = row.findAll((n) => String(n.type) === "View" && n.parent === row).map((n) => [n.props.style].flat()[0].flex);
    expect(flexes[1]).toBeGreaterThan(flexes[0]);
  });
  it("keeps the chart's props the same across a 1-second tick, so it isn't drawn again", async () => {
    await history();
    const chart = () => renderer!.root.findAll((n) => (n.type as { type?: { name?: string } })?.type?.name === "SpacingChart" || (n.type as { name?: string })?.name === "SpacingChart")[0];
    const before = chart().props;
    await act(async () => { vi.advanceTimersByTime(1000); }); await refresh();
    expect(chart().props.points).toBe(before.points);
    expect(chart().props.summary).toBe(before.summary);
    expect(chart().props.now).toBe(before.now);
  });
});

describe("CodeRabbit on #1096", () => {
  const rowIds = () => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityHint === "Opens its times to fix").map((n) => String(n.props.accessibilityLabel));
  const showMore = () => button("Show earlier days")[0];

  it("lists a general contraction once it's given to the baby offline, though its revision didn't change", async () => {
    const b = setup(), general = { ...ended("general", 4, 40), child_id: null };
    b.state = { ...b.state, records: [ended("a", 1, 40), general, ended("b", 8, 40)] };
    await mount();
    expect(rowIds()).toHaveLength(2);
    // The same row, the same revision, now for the baby.
    b.state = { ...b.state, records: b.state.records.map((row) => row.id === "general" ? { ...row, child_id: "baby" } : row) };
    await refresh();
    expect(rowIds()).toHaveLength(3);
  });
  it("starts earlier days over for another baby: no cursor, no pages, 7 days", async () => {
    const { leonNow, leonRows, earlierDayRows } = await import("./contraction-fixtures");
    vi.setSystemTime(leonNow);
    const b = setup();
    b.state = { ...b.state, records: [...leonRows(), ...earlierDayRows(3)],
      bootstrap: { ...b.state.bootstrap!, children: [...b.state.bootstrap!.children, { id: "twin", name: "Noa", revision: 1, due_date: "2026-12-10" }] }, selectedChild: "baby" };
    scope.incomplete = true;
    await mount();
    await act(async () => { showMore().props.onPress(); }); await refresh();
    expect(scope.olderOptions).toMatchObject({ child: "baby", occurred_to: expect.any(String) });
    b.state = { ...b.state, selectedChild: "twin" };
    await refresh();
    // The other baby's read is skipped, with no cursor carried over.
    expect(scope.olderOptions).toMatchObject({ child: "twin", skip: true });
    expect((scope.olderOptions as { occurred_to?: string }).occurred_to).toBeUndefined();
  });
  it("offers Show earlier days when the newest 500 are all this session and the API has more", async () => {
    const b = setup(), now = start.getTime(), at = (ms: number) => new Date(ms).toISOString();
    const session = Array.from({ length: 500 }, (_, k) => ({ ...optimisticRecord({ id: `s${k}`, kind: "contraction", title: "Contraction", body: "", child_id: "baby",
      // 90 seconds apart: a minute or less apart would be one contraction timed twice (`onceEach`).
      occurred_at: at(now - 60_000 - k * 90_000), data: { end_at: at(now - 60_000 - k * 90_000 + 30_000) } }), revision: 1 }));
    b.state = { ...b.state, records: session };
    scope.incomplete = true;
    scope.older = (before) => before ? [{ ...optimisticRecord({ id: "old", kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: at(now - 3 * 86_400_000), data: { end_at: at(now - 3 * 86_400_000 + 40_000) } }), revision: 1 }] : [];
    await mount();
    expect(json()).toContain("Earlier days");
    expect(showMore()).toBeDefined();
    await act(async () => { showMore().props.onPress(); }); await refresh();
    expect(scope.olderOptions).toMatchObject({ occurred_to: session.at(-1)!.occurred_at, skip: false });
  });
});

it("shows each row's time alone just after midnight, as its hour header says which hour it is", async () => {
  // 12:05 AM in Guam: one at 11:58 PM last night and one at 12:02 AM.
  vi.setSystemTime(new Date("2026-11-05T14:05:00.000Z"));
  const b = setup(), row = (id: string, iso: string) => ({ ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: iso,
    data: { end_at: new Date(Date.parse(iso) + 40_000).toISOString() } }), revision: 1 });
  b.state = { ...b.state, records: [row("after", "2026-11-05T14:02:00.000Z"), row("before", "2026-11-05T13:58:00.000Z")] };
  await mount();
  const labels = renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityHint === "Opens its times to fix").map((n) => String(n.props.accessibilityLabel));
  expect(labels).toEqual([expect.stringMatching(/^12:02 AM, /), expect.stringMatching(/^11:58 PM, /)]);
  expect(labels.join(" ")).not.toContain("Yesterday");
  // Each number keeps its unit on screen: a wrap can fall between "7 min" and "3 sec", never inside either.
  const shown = renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityHint === "Opens its times to fix")[0].findAll((n) => String(n.type) === "Copy").map((n) => String(n.props.children));
  expect(shown.slice(1).filter(Boolean).every((text) => !/\d (min|sec)/.test(text) && /\d\u00A0(min|sec)/.test(text))).toBe(true);
});

it("works out the call sheet's hospital lines once a minute, not every second (#1097)", async () => {
  const b = setup();
  b.state = { ...b.state, records: [ended("a", 2, 40), ended("b", 7, 40), ended("c", 12, 40)] };
  await mount();
  const card = () => renderer!.root.findAll((n) => (n.type as { name?: string })?.name === "CallSheetCard")[0];
  const before = card().props.hospital;
  expect(Array.isArray(before)).toBe(true);
  for (let tick = 0; tick < 3; tick++) { await act(async () => { vi.advanceTimersByTime(1000); }); await refresh(); }
  expect(card().props.hospital).toBe(before);
});

describe("hospital call sheet preview (#1113)", () => {
  const familySetup = () => {
    const b = setup();
    b.owner = "parent-a";
    b.state = {
      ...b.state,
      bootstrap: {
        ...b.state.bootstrap!,
        personal_space_id: "pers-a",
        spaces: [
          { id: "pers-a", kind: "personal", role: "parent", generation: 1, access_version: 1 },
          { id: "fam-1", kind: "family", role: "parent", generation: 2, access_version: 1 },
        ],
        children: [{ ...b.state.bootstrap!.children[0], space_id: "fam-1" }],
      },
    };
    return b;
  };
  const stepRow = (id: string, hoursAgo: number, title: string, data: BabyRecord["data"], extra: Partial<BabyRecord> = {}): BabyRecord => ({
    ...optimisticRecord({
      id,
      kind: "journal",
      title,
      body: "",
      child_id: "baby",
      occurred_at: new Date(start.getTime() - hoursAgo * 3600_000).toISOString(),
      data,
      space_id: "fam-1",
      generation: 2,
    }),
    revision: 1,
    created_by: "parent-a",
    ...extra,
  });

  it("shows authorized checks, visits and own private water on screen, hides partner private entries, and starts Copy/Share with all details unchecked", async () => {
    const b = familySetup();
    b.state = {
      ...b.state,
      records: [
        ended("c1", 5, 50),
        stepRow("arr", 4, "Checked in", { birth_step: "checked_in" }, { created_by: "parent-b" }),
        stepRow("chk", 3, "Check", {
          birth_step: "check",
          check: { dilation_cm: 2, dilation_to_cm: 3, effacement_pct: 60, station: -1, weight: 185, weight_unit: "lb" },
        }, { created_by: "parent-b" }),
        stepRow("sent", 2, "Sent home", {
          birth_step: "sent_home",
          sent_home: { reasons: ["not_dilated_enough"], instructions: "Return when 5 min apart" },
        }, { created_by: "parent-b" }),
        stepRow("water-own", 1, "Water broke", {
          birth_step: "other",
          water: { amount: "gush", color: "clear" },
          just_me: true,
        }, { space_id: "pers-a", generation: 1, created_by: "parent-a" }),
        // Partner's private entries — must never appear on screen or in preview
        stepRow("water-partner", 0.5, "Water broke", {
          birth_step: "other",
          water: { amount: "trickle", color: "green" },
          just_me: true,
        }, { space_id: "pers-b", generation: 1, created_by: "parent-b" }),
        stepRow("chk-partner", 0.5, "Check", {
          birth_step: "check",
          check: { dilation_cm: 8, weight: 210, weight_unit: "lb" },
          just_me: true,
        }, { space_id: "fam-1", generation: 2, created_by: "parent-b" }),
      ],
    };
    await mount();
    // On screen: authorized check, visit, discharge, and own private water; never partner private
    const screenText = words();
    expect(screenText).toContain("Water broke: 11:00 AM, gush, clear or pale");
    expect(screenText).toContain("Last check: 2–3 cm at 9:00 AM (60% effaced, -1 station, 185.0 lb)");
    expect(screenText).toContain("Hospital visit 1:");
    expect(screenText).not.toContain("green");
    expect(screenText).not.toContain("8 cm");
    expect(screenText).not.toContain("210.0 lb");

    // Opening Copy preview starts every detail unchecked and never copies until explicitly confirmed
    await expectNothingAboveMoves(renderer!, () => button("Copy")[0], async () => { button("Copy")[0].props.onPress(); });
    expect(scope.copy).not.toHaveBeenCalled();
    expect(previewChoices().map((c) => [c.props.label, c.props.selected])).toEqual([
      ["Water broke", false],
      ["Check", false],
      ["Maternal weight", false],
      ["Hospital visit 1", false],
      ["Discharge instructions", false],
    ]);

    // Preview box matches exact outgoing text online and offline
    const previewBox = () => previewSheet()!.findAll((n) => String(n.type) === "View" && String(n.props.accessibilityLabel).startsWith("Outgoing text preview."))[0];
    const defaultPreview = String(previewBox().props.accessibilityLabel).replace(/^Outgoing text preview\. /, "");
    expect(defaultPreview).not.toContain("Water broke");
    expect(defaultPreview).not.toContain("Last check");
    expect(defaultPreview).not.toContain("185.0 lb");
    expect(defaultPreview).not.toContain("Hospital visit 1");
    expect(defaultPreview).not.toContain("Return when 5 min apart");

    // Select own private water + check (without weight) -> exact preview updates and matches confirmed Copy
    await act(async () => previewChoices().find((c) => c.props.label === "Water broke")!.props.onPress());
    await act(async () => previewChoices().find((c) => c.props.label === "Check")!.props.onPress());
    const selectedPreview = String(previewBox().props.accessibilityLabel).replace(/^Outgoing text preview\. /, "");
    expect(selectedPreview).toContain("Water broke: 11:00 AM, gush, clear or pale");
    expect(selectedPreview).toContain("Check: 2–3 cm at 9:00 AM (60% effaced, -1 station)");
    expect(selectedPreview).not.toContain("185.0 lb");

    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).toBe(selectedPreview);
    expect(scope.toast).toHaveBeenCalledWith("Copied.");
    expect(effects.lockScreen).not.toHaveBeenCalled();

    // Re-opening Share offline starts all checkboxes unchecked again and matches exact outgoing Share text
    (b as any).online = false;
    await refresh();
    await openSharePreview();
    expect(previewChoices().every((c) => c.props.selected === false)).toBe(true);
    const offlinePreview = String(previewBox().props.accessibilityLabel).replace(/^Outgoing text preview\. /, "");
    await act(async () => { await button("Share text")[0].props.onPress(); });
    expect(scope.share.mock.lastCall![0]).toEqual({ message: offlinePreview });
  });

  it("invalidates stale previews when content or access changes and keeps valid choices stable across refresh", async () => {
    const b = familySetup();
    const waterOwn = stepRow("w-own", 1, "Water broke", { birth_step: "other", water: { amount: "gush" }, just_me: true }, { space_id: "pers-a", generation: 1 });
    const chkShared = stepRow("chk-1", 2, "Check", { birth_step: "check", check: { dilation_cm: 2 } }, { created_by: "parent-b" });
    b.state = { ...b.state, records: [waterOwn, chkShared] };
    await mount();

    await openCopyPreview();
    await act(async () => previewChoices().find((c) => c.props.label === "Water broke")!.props.onPress());
    await act(async () => previewChoices().find((c) => c.props.label === "Check")!.props.onPress());

    // 1) Content change while preview is open: invalidates preview, hides stale content, and disables Copy text
    b.state = {
      ...b.state,
      records: [waterOwn, { ...chkShared, revision: 2, data: { birth_step: "check", check: { dilation_cm: 4 } } }],
    };
    await refresh();
    expect(button("Copy text")[0].props.disabled).toBe(true);
    expect(words()).toContain("Details updated while this preview was open.");
    expect(previewChoices()).toHaveLength(0);

    // Updating preview refreshes content: unchanged water stays checked, changed check is unchecked for re-confirmation
    await act(async () => { button("Update preview")[0].props.onPress(); });
    expect(button("Copy text")[0].props.disabled).toBe(false);
    expect(previewChoices().map((c) => [c.props.label, c.props.selected])).toEqual([
      ["Water broke", true],
      ["Check", false],
      ["Hospital visit 1", false],
    ]);
    expect(words()).toContain("4 cm");

    // 1b) Adding a private check to a selected shared visit (same visit key) unchecks the visit on refresh
    await act(async () => previewChoices().find((c) => c.props.label === "Hospital visit 1")!.props.onPress());
    const privateCheck = stepRow("chk-priv", 1.5, "Check", { birth_step: "check", check: { dilation_cm: 5 }, just_me: true }, { space_id: "pers-a", generation: 1 });
    b.state = {
      ...b.state,
      records: [waterOwn, { ...chkShared, revision: 2, data: { birth_step: "check", check: { dilation_cm: 4 } } }, privateCheck],
    };
    await refresh();
    await act(async () => { button("Update preview")[0].props.onPress(); });
    expect(previewChoices().find((c) => c.props.label === "Hospital visit 1")!.props.selected).toBe(false);
    expect(previewChoices().find((c) => c.props.label === "Water broke")!.props.selected).toBe(true);

    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, spaces: [
      ...b.state.bootstrap!.spaces!, { id: "other", kind: "family", role: "parent", generation: 1, access_version: 2 },
    ] } };
    await refresh();
    await act(async () => { button("Update preview")[0].props.onPress(); });
    expect(previewChoices().find((c) => c.props.label === "Water broke")!.props.selected).toBe(true);

    // 2) Access change (demoted to caregiver) while preview is open: invalidates preview, hides revoked details immediately, and clears selections on refresh
    b.state = {
      ...b.state,
      bootstrap: {
        ...b.state.bootstrap!,
        spaces: [
          { id: "pers-a", kind: "personal", role: "parent", generation: 1, access_version: 1 },
          { id: "fam-1", kind: "family", role: "caregiver", generation: 2, access_version: 2 },
        ],
      },
    };
    await refresh();
    expect(button("Copy text")[0].props.disabled).toBe(true);
    expect(words()).toContain("Access changed while this preview was open.");
    // Revoked information must be unavailable even in the stale open preview
    expect(previewChoices()).toHaveLength(0);
    expect(previewSheet()!.findAll((n) => String(n.props.accessibilityLabel).startsWith("Outgoing text preview."))).toHaveLength(0);
    const staleSheetText = previewSheet()!.findAll((n) => ["Copy", "Text", "Notice", "Choice", "SheetProblem"].includes(String(n.type)))
      .map((n) => [n.props.label, n.props.detail, n.props.children].flat().filter(Boolean).join(" "))
      .join(" | ");
    expect(staleSheetText).not.toContain("Water broke");
    expect(staleSheetText).not.toContain("5 cm");

    await act(async () => { button("Update preview")[0].props.onPress(); });
    expect(previewChoices()).toHaveLength(0);
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).not.toContain("Water broke");
    expect(scope.copy.mock.lastCall![0]).not.toContain("Last check");
  });

  it("waits for the first online read before offering an empty sheet", async () => {
    familySetup();
    scope.read = false;
    await mount();
    expect(words()).toContain("Loading contractions");
    expect(words()).not.toContain("Nothing timed in this session yet");
    expect(button("Copy")[0].props.disabled).toBe(true);
    expect(button("Share")[0].props.disabled).toBe(true);
    await act(async () => button("Retry loading contractions")[0].props.onPress());
    expect(scope.retryCare).toHaveBeenCalledOnce();
    scope.read = true;
    await refresh();
    expect(words()).toContain("Nothing timed in this session yet");
    expect(button("Copy")[0].props.disabled).toBe(false);
  });

  it("offers a retry inside a loading preview and ignores a double confirmation", async () => {
    familySetup();
    await mount();
    await openSharePreview();
    scope.read = false;
    await refresh();
    expect(button("Update preview")).toHaveLength(0);
    expect(previewSheet()!.findAll((n) => n.props.title === "Retry loading contractions").length).toBeGreaterThan(0);
    scope.read = true;
    await refresh();
    const confirm = button("Share text")[0].props.onPress;
    await act(async () => { await Promise.all([confirm(), confirm()]); });
    expect(scope.share).toHaveBeenCalledOnce();
  });

  it("retries a failed symptoms save without losing the text", async () => {
    const b = familySetup();
    await mount();
    b.commit.mockRejectedValueOnce(new Error("vault unavailable"));
    const field = () => renderer!.root.findAll((n) => String(n.type) === "Field" && n.props.label === "Other symptoms")[0];
    await act(async () => field().props.onChange("Draft"));
    expect(field().props.value).toBe("Draft");
    await act(async () => button("Retry saving symptoms")[0].props.onPress());
    expect(b.state.callSheetSymptoms?.["parent-a:baby"]?.text).toBe("Draft");
    expect(button("Retry saving symptoms")).toHaveLength(0);
  });

  it.each([30, 120, "midnight"] as const)("refreshes and toggles immediately across %s without another clock tick", async (boundary) => {
    const age = boundary === "midnight" ? 15 : boundary;
    const offset = boundary === "midnight" ? 12 * 3600_000 - 500 : 0;
    vi.setSystemTime(new Date(start.getTime() + offset));
    const b = familySetup();
    const check = stepRow("chk", 2, "Check", { birth_step: "check", check: { dilation_cm: 3 } });
    const contraction = ended("c", age, 40);
    if (offset) {
      contraction.occurred_at = new Date(start.getTime() + offset - age * 60_000).toISOString();
      contraction.data.end_at = new Date(Date.parse(contraction.occurred_at) + 40_000).toISOString();
    }
    b.state = { ...b.state, records: [contraction, check] };
    await mount();
    await openCopyPreview();
    vi.setSystemTime(new Date(start.getTime() + offset + 1000));
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy).not.toHaveBeenCalled();
    await act(async () => button("Update preview")[0].props.onPress());
    expect(button("Copy text")[0].props.disabled).toBe(false);
    await act(async () => previewChoices().find((c) => c.props.label === "Check")!.props.onPress());
    const shown = previewSheet()!.findAll((n) => String(n.props.accessibilityLabel).startsWith("Outgoing text preview."))[0].props.accessibilityLabel;
    expect(shown).toContain("3 cm");
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy).toHaveBeenCalledOnce();
    expect(shown).toBe("Outgoing text preview. " + scope.copy.mock.lastCall![0]);
  });

  it.each(["due date", "window", "pending history"])("blocks stale %s at confirmation before redraw", async (change) => {
    const b = familySetup();
    b.state = { ...b.state, records: [ended("c", 30, 40)] };
    scope.incomplete = true;
    await mount();
    await openCopyPreview();
    if (change === "window") vi.setSystemTime(new Date(start.getTime() + 1000));
    else if (change === "due date") b.latest = () => ({ ...b.state, bootstrap: { ...b.state.bootstrap!,
      children: [{ ...b.state.bootstrap!.children[0], due_date: "2026-12-24" }] } });
    else b.latest = () => ({ ...b.state, records: [ended("new", 5, 45), ...b.state.records] });
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy).not.toHaveBeenCalled();
    expect(button("Update preview")).toHaveLength(1);
    if (change === "pending history") {
      await act(async () => button("Update preview")[0].props.onPress());
      expect(button("Copy text")[0].props.disabled).toBe(true);
    }
  });

  it("confirms against b.latest() before copying/sharing even when access revocation or content commits before React re-renders", async () => {
    const b = familySetup();
    const chkShared = stepRow("chk-1", 2, "Check", { birth_step: "check", check: { dilation_cm: 2 } }, { created_by: "parent-b" });
    b.state = { ...b.state, records: [ended("c1", 5, 50), chkShared] };
    await mount();

    await openCopyPreview();
    await act(async () => previewChoices().find((c) => c.props.label === "Check")!.props.onPress());

    // 1) Content commits to b.latest() BEFORE React re-renders: confirm must refuse to copy stale text
    const updatedState: DeviceState = {
      ...b.state,
      records: [ended("c1", 5, 50), { ...chkShared, revision: 2, data: { birth_step: "check", check: { dilation_cm: 6 } } }],
    };
    b.latest = () => updatedState;
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy).not.toHaveBeenCalled();
    expect(previewSheet()!.findAll((n) => String(n.type) === "SheetProblem")[0].props.children).toContain("Details updated, so nothing was sent.");

    // Refresh picks up b.latest()
    b.state = updatedState;
    await act(async () => { button("Update preview")[0].props.onPress(); });
    await refresh();

    // 2) Access revocation commits to b.latest() BEFORE React re-renders: confirm must refuse to share and hide revoked preview
    await act(async () => { button("Close")[0].props.onPress(); });
    await openSharePreview();
    await act(async () => previewChoices().find((c) => c.props.label === "Check")!.props.onPress());
    const revokedState: DeviceState = {
      ...b.state,
      bootstrap: {
        ...b.state.bootstrap!,
        spaces: [
          { id: "pers-a", kind: "personal", role: "parent", generation: 1, access_version: 1 },
          { id: "fam-1", kind: "family", role: "caregiver", generation: 2, access_version: 2 },
        ],
      },
    };
    b.latest = () => revokedState;
    await act(async () => { await button("Share text")[0].props.onPress(); });
    expect(scope.share).not.toHaveBeenCalled();
    expect(previewSheet()!.findAll((n) => String(n.type) === "SheetProblem")[0].props.children).toContain("Access changed, so nothing was sent.");
    expect(previewChoices()).toHaveLength(0);
    const revokedSheetText = previewSheet()!.findAll((n) => ["Copy", "Text", "Notice", "Choice", "SheetProblem"].includes(String(n.type)))
      .map((n) => [n.props.label, n.props.detail, n.props.children].flat().filter(Boolean).join(" "))
      .join(" | ");
    expect(revokedSheetText).not.toContain("6 cm");
  });

  it("preserves Other symptoms draft across navigation back/reload, purges on erase/demotion/owner switch, supports large text, and offers next steps on errors", async () => {
    const b = familySetup();
    scope.fontScale = 2;
    scope.careError = "Could not connect.";
    await mount();
    // Error state offers Try again next step
    expect(button("Try again").length).toBeGreaterThan(0);

    // Type symptoms draft, unmount (navigate back/reload), remount -> draft preserved for same authorized owner/child/space
    const symptomsField = () => renderer!.root.findAll((n) => String(n.type) === "Field").find((n) => n.props.label === "Other symptoms")!;
    await act(async () => symptomsField().props.onChange("Mild cramping"));
    await act(async () => renderer!.unmount());
    await mount();
    expect(symptomsField().props.value).toBe("Mild cramping");

    // Different owner does not see previous owner's draft
    b.owner = "parent-b";
    await refresh();
    expect(symptomsField().props.value).toBe("");
    b.owner = "parent-a";
    await refresh();
    expect(symptomsField().props.value).toBe("Mild cramping");

    // Erase clears draft completely
    b.state = { ...emptyState(), bootstrap: b.state.bootstrap };
    await act(async () => renderer!.unmount());
    await mount();
    expect(symptomsField().props.value).toBe("");

    // Copy failure keeps preview open with SheetProblem so the parent can retry or close
    scope.toast.mockClear();
    scope.copy.mockRejectedValueOnce(new Error("clipboard busy")).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await openCopyPreview();
    for (let attempt = 0; attempt < 2; attempt++) {
      await act(async () => { await button("Copy text")[0].props.onPress(); });
      expect(previewSheet()).toBeDefined();
      expect(previewSheet()!.findAll((n) => String(n.type) === "SheetProblem")[0].props.children).toBe("That couldn’t be copied. Try again.");
      expect(scope.toast).not.toHaveBeenCalledWith("Copied.");
    }
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.toast).toHaveBeenCalledWith("Copied.");
    expect(previewSheet()).toBeUndefined();
    scope.careError = "";
  });
});

describe("her private checks on the call sheet (#1114)", () => {
  // Synthetic family: the shared arrival is the other parent's; her check lives in her personal space with no child_id.
  const linkedSetup = () => {
    const b = setup();
    b.owner = "parent-a";
    b.state = { ...b.state, bootstrap: { ...b.state.bootstrap!, personal_space_id: "pers-a",
      spaces: [{ id: "pers-a", kind: "personal", role: "parent", generation: 2, access_version: 1 }, { id: "fam-1", kind: "family", role: "parent", generation: 2, access_version: 3 }],
      children: [{ ...b.state.bootstrap!.children[0], space_id: "fam-1" }] } };
    return b;
  };
  const row = (id: string, hoursAgo: number, title: string, data: BabyRecord["data"], extra: Partial<BabyRecord> = {}): BabyRecord => ({
    ...optimisticRecord({ id, kind: "journal", title, body: "", child_id: "baby", occurred_at: new Date(start.getTime() - hoursAgo * 3600_000).toISOString(), data, space_id: "fam-1", generation: 2 }),
    revision: 1, created_by: "parent-b", ...extra,
  });
  const check = (id: string, hoursAgo: number, visit: string | null, extra: Partial<BabyRecord> = {}) => row(id, hoursAgo, "Check", { birth_step: "check", check: { dilation_cm: 7, weight: 190, weight_unit: "lb" } }, {
    child_id: null, space_id: "pers-a", created_by: "parent-a",
    labor_association: { access_version: 3, revision: 1, child_id: "baby", child_space_id: "fam-1", child_generation: 2, visit_id: visit, phase: "pre_delivery", time_precision: "exact" }, ...extra,
  });

  it.each(["unknown", "range", "approximate"] as const)("labels a private %s time without declaring it last", async precision => {
    const b = linkedSetup(), mine = check("mine", 2, null);
    mine.labor_association = { ...mine.labor_association!, time_precision: precision };
    b.state = { ...b.state, records: [row("old", 3, "Check", { birth_step: "check", check: { dilation_cm: 2 } }), mine] };
    await mount();
    expect(words()).toContain("Last check: 2 cm");
    expect(words()).toContain(precision === "approximate" ? "Around 10:00 AM" : precision === "range" ? "Time range recorded" : "Time unknown");
    expect(words()).not.toMatch(/Last check: 7 cm|7 cm at 10:00 AM/);
  });

  it("keeps the last visible reading when the newest private check has only weight", async () => {
    const b = linkedSetup();
    b.state = { ...b.state, records: [
      row("old", 3, "Check", { birth_step: "check", check: { dilation_cm: 2 } }),
      check("weight", 2, null, { data: { birth_step: "check", check: { weight: 190, weight_unit: "lb" } } }),
    ] };
    await mount();
    expect(words()).toContain("Last check: 2 cm");
    expect(words()).not.toMatch(/Last check: 10:00 AM|190\.0 lb/);
  });

  it("keeps a newer visible shared weight ahead of older private dilation", async () => {
    const b = linkedSetup();
    b.state = { ...b.state, records: [
      check("older", 3, null),
      row("weight", 2, "Check", { birth_step: "check", check: { weight: 175, weight_unit: "lb" } }),
    ] };
    await mount();
    expect(words()).not.toContain("Last check: 7 cm");
    expect(words()).toMatch(/Last check: [^\n]*175\.0 lb/);
    expect(words()).toContain("7 cm at 9:00 AM · Only you");
  });

  it("keeps a selected shared reading when a private reading arrives", async () => {
    const b = linkedSetup();
    b.state = { ...b.state, records: [row("old", 3, "Check", { birth_step: "check", check: { dilation_cm: 2 } })] };
    await mount();
    await openCopyPreview();
    await act(async () => previewChoices()[0].props.onPress());
    b.state = { ...b.state, records: [...b.state.records, check("mine", 2, null)] };
    await refresh();
    expect(previewChoices()[0]?.props.selected).toBe(true);
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).toContain("Check: 2 cm");
    expect(scope.copy.mock.lastCall![0]).not.toContain("7 cm");
  });

  it("keeps the latest private reading on screen only, without weight", async () => {
    const b = linkedSetup();
    b.state = { ...b.state, records: [
      row("arr", 4, "Checked in", { birth_step: "checked_in" }),
      row("old", 3, "Check", { birth_step: "check", check: { dilation_cm: 2 } }),
      check("mine", 2, "arr"),
    ] };
    await mount();
    expect(words()).toContain("Last check: 7 cm at 10:00 AM · Only you");
    expect(words()).not.toMatch(/Last check: 2 cm|190\.0 lb/);
    await openCopyPreview();
    const earlier = previewChoices().find(c => c.props.label === "Check");
    expect(earlier).toBeDefined();
    await act(async () => earlier!.props.onPress());
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).toContain("Check: 2 cm");
    expect(scope.copy.mock.lastCall![0]).not.toMatch(/Last check|7 cm|190\.0 lb|Only you/);
  });

  it("shows hers on screen under its visit, never the other parent's, and leaves both out of Copy and Share", async () => {
    const b = linkedSetup();
    b.state = { ...b.state, records: [
      row("arr", 3, "Checked in", { birth_step: "checked_in" }),
      check("mine", 2, "arr"), check("none", 1, null),
      check("theirs", 1.5, "arr", { created_by: "parent-b", data: { birth_step: "check", check: { dilation_cm: 9 } } }),
    ] };
    await mount();
    const screen = words();
    expect(screen).toContain("Check (visit 1): 7 cm at 10:00 AM · Only you");
    expect(screen).toContain("Check: 7 cm at 11:00 AM · Only you");
    expect(screen).toContain("Hospital visit 1: checked in 9:00 AM");
    expect(screen).not.toMatch(/9 cm|190\.0 lb/);

    await openCopyPreview();
    expect(previewChoices().map((c) => c.props.label)).toEqual(["Hospital visit 1"]);
    for (const choice of previewChoices()) await act(async () => choice.props.onPress());
    await act(async () => { await button("Copy text")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).toContain("Hospital visit 1: checked in 9:00 AM");
    expect(scope.copy.mock.lastCall![0]).not.toMatch(/7 cm|9 cm|190\.0 lb|Only you/);
  });

  it("says when hers are hidden for a sync, and shows nothing private to a caregiver", async () => {
    const b = linkedSetup(), saved = check("mine", 2, "arr", { revision: 2 });
    b.state = { ...b.state, records: [row("arr", 3, "Checked in", { birth_step: "checked_in" }), saved],
      outbox: [{ id: "del", type: "delete", generation: 2, space_id: "pers-a", record: { ...saved, revision: 1 } }] };
    await mount();
    expect(words()).toContain("Some of your private checks are hidden until this phone syncs.");
    expect(words()).not.toContain("7 cm");
    await act(async () => renderer!.unmount());
    b.state = { ...b.state, outbox: [], bootstrap: { ...b.state.bootstrap!, spaces: b.state.bootstrap!.spaces!.map((one) => one.id === "fam-1" ? { ...one, role: "caregiver" } : one) } };
    await mount();
    expect(words()).not.toMatch(/7 cm|Only you|Hospital visit/);
  });
});
