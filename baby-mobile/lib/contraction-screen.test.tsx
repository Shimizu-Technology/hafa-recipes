import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { pendingRecords } from "./outbox";

const scope = vi.hoisted(() => ({ height: 0, fontScale: 1, careError: "", account: null as any, toast: vi.fn(), open: vi.fn(async () => undefined), push: vi.fn(),
  careOptions: null as unknown, incomplete: false, copy: vi.fn(async (_: string) => true), share: vi.fn(async (_: { message: string }) => ({ action: "sharedAction" })) }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", TextInput: "TextInput", Pressable: "Pressable", useWindowDimensions: () => ({ fontScale: scope.fontScale, height: scope.height }), Linking: { openURL: scope.open },
  Share: { share: scope.share },
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) } }));
vi.mock("expo-router", () => ({ router: { push: scope.push }, useFocusEffect: () => undefined }));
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
vi.mock("@/lib/today-care", () => ({ useTodayCare: (options: unknown) => (scope.careOptions = options, { all: pendingRecords(scope.account.state), rows: [], loading: false, error: scope.careError ?? "", incomplete: scope.incomplete, refresh: vi.fn() }) }));
const ui = vi.hoisted(() => ({ Button: "Button", Card: "Card", Copy: "Copy", Field: "Field", Grouped: "Grouped", HeaderAction: "HeaderAction", Icon: "Icon", Notice: "Notice", PressTarget: "Pressable", QuietRow: "QuietRow", Row: "Row", Screen: "Screen", Section: "Section",
  fonts: {}, radii: {}, tap: () => undefined, typeScale: {}, useColors: () => ({ addFill: "clay", onAdd: "white", action: "cocoa" }), useToast: () => scope.toast }));
vi.mock("@/components/ui", () => ui);
vi.mock("@/components/tab-stack", () => ({ HelpButton: "HelpButton" }));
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
import Contractions from "../app/contractions";

const start = new Date("2026-11-05T02:00:00.000Z");
let renderer: ReactTestRenderer | undefined;
function setup() {
  const b = {
    owner: "kami",
    get records() { return pendingRecords(b.state); },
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
const mount = () => act(async () => { renderer = create(<Contractions />); });
const refresh = () => act(async () => renderer!.update(<Contractions />));
const target = (label: string) => renderer!.root.findAll((n) => String(n.type) === "Pressable").find((n) => String(n.props.accessibilityLabel).startsWith(label));
const words = () => renderer!.root.findAll((n) => ["Copy", "Text", "Notice"].includes(String(n.type))).map((n) => [n.props.children].flat().join("")).join(" | ");
const saves = () => scope.account.state.outbox.filter((m: Mutation) => m.type === "save") as Extract<Mutation, { type: "save" }>[];
const stops = () => scope.account.state.outbox.filter((m: Mutation) => m.type === "session_action") as Extract<Mutation, { type: "session_action" }>[];
const running = (id: string, minutes = 0): BabyRecord => ({ ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: new Date(start.getTime() - minutes * 60_000).toISOString(), data: {} }), revision: 1 });
const button = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Button").filter((n) => (n.props.accessibilityLabel ?? n.props.title) === title);

const strip = () => renderer!.root.findAll((n) => String(n.type) === "View" && String(n.props.accessibilityLabel).startsWith("This session:"))[0].props.accessibilityLabel;
const listed = () => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityRole === "button" && /(AM|PM)/.test(String(n.props.accessibilityLabel)) && !String(n.props.accessibilityLabel).startsWith("St"));
// The header's Help is an element, not text: left out so the tree can be read as words in order.
const json = () => JSON.stringify(renderer!.toJSON(), (key, value) => key === "action" ? undefined : value);
const help = () => renderer!.root.findAll((n) => String(n.type) === "Screen")[0].props.action;
const ended = (id: string, startMinutes: number, seconds: number): BabyRecord => ({ ...optimisticRecord({ id, kind: "contraction", title: "Contraction", body: "", child_id: "baby",
  occurred_at: new Date(start.getTime() - startMinutes * 60_000).toISOString(), data: { end_at: new Date(start.getTime() - startMinutes * 60_000 + seconds * 1000).toISOString() } }), revision: 1 });

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  scope.incomplete = false; scope.height = 0; scope.fontScale = 1;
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
  await act(async () => target("Start")!.props.onPress());
  await refresh();
  expect(quiet()).toHaveLength(0);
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
  expect(strip()).toBe("This session: 1 timed, average length 45 sec");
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
  expect(strip()).toBe("This session: 0 timed");
  expect(json()).toContain("Earlier");
  // Past sessions sit under the call sheet, so the call button never moves down as they pile up.
  for (const heading of ["L&D call sheet", "When to call"]) {
    expect(json().indexOf(heading)).toBeGreaterThanOrEqual(0);
    expect(json().indexOf("Earlier")).toBeGreaterThan(json().indexOf(heading));
  }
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
    expect(strip()).toBe("This session: 3 timed, average length 1 min, average apart 5 min, start to start");
    const tree = json(), order = ["Start", "right away", "Timed", "Spacing is measured start to start", "Timing began", "1:02", "What my doctor told me", "L&D call sheet", "When to call", "CDC, Hear Her"];
    order.forEach((text) => expect(tree).toContain(text));
    expect(order.map((text) => tree.indexOf(text))).toEqual(order.map((text) => tree.indexOf(text)).sort((x, y) => x - y));
    expect(words()).toContain("5:00 apart | 1:02");
  });
  it("shows how far along in weeks and days, and when timing began", async () => {
    const b = setup();
    b.state = { ...b.state, records: [ended("b", 7, 58), ended("a", 12, 60)] };
    await mount();
    // Counted on the profile's calendar (Guam), as the screen does, not the test machine's.
    const { pregnancyProgress, profileToday } = await import("./timing");
    const progress = pregnancyProgress("2026-12-10", profileToday(new Date(start), "Pacific/Guam"))!;
    expect(words()).toContain(`${progress.week}w ${progress.day}d`);
    expect(words()).toMatch(/Timing began \d{1,2}:\d{2}/);
  });
  it("keeps rest time off the list: spacing there is start to start", async () => {
    const b = setup();
    b.state = { ...b.state, records: [ended("b", 7, 58), ended("a", 12, 60)] };
    await mount();
    expect(listed().map((row) => row.props.accessibilityLabel)).toEqual([expect.stringMatching(/58 sec long, 5 min apart$/), expect.stringMatching(/1 min long$/)]);
    expect(json()).not.toMatch(/rest/i);
  });
  it("keeps Help one tap away in the header", async () => {
    setup();
    await mount();
    // The shared Help button, the same word pill as every other header (its own tests are in ui-primitives.test.tsx).
    expect(String(help().type)).toBe("HelpButton");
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
    await act(async () => { button("Copy")[0].props.onPress(); });
    expect(scope.copy.mock.lastCall![0]).toContain("Summary covers the last 500 contractions");
    expect(scope.copy.mock.lastCall![0]).not.toMatch(/Timing began|Since then/);
  });
  it("says when timing began when the whole session is loaded, even at exactly 500", async () => {
    const b = setup();
    b.state = { ...b.state, records: many(500) };
    await mount();
    expect(words()).toContain("Timing began");
    expect(words()).not.toContain("Summary covers");
  });
  it("says when timing began when there's more, but this session started within what's loaded", async () => {
    const b = setup();
    b.state = { ...b.state, records: [ended("now", 2, 50), ended("then", 3 * 60, 50)] };
    scope.incomplete = true;
    await mount();
    expect(words()).toContain("Timing began");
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
  expect(line.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).toEqual(["Also timing · 2:00"]);
  expect(line.findAll((n) => String(n.props.accessibilityLabel).startsWith("Another one is still timing, started"))).toHaveLength(1);
  expect(renderer!.root.findAll((n) => String(n.type) === "Card" && n.findAll((m) => m === stopOne).length > 0)).toEqual([]);
  const tree = json();
  expect(tree.indexOf("Also timing")).toBeLessThan(tree.indexOf("Spacing is measured"));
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

describe("the L&D call sheet", () => {
  it("copies and shares the same plain summary, with what she typed about other symptoms", async () => {
    const b = setup();
    b.state = { ...b.state, records: [ended("c", 2, 62), ended("b", 7, 58), ended("a", 12, 60)] };
    await mount();
    const field = renderer!.root.findAll((n) => String(n.type) === "Field").find((n) => n.props.label === "Other symptoms")!;
    await act(async () => field.props.onChange("Some fluid"));
    await act(async () => { button("Copy")[0].props.onPress(); });
    await act(async () => { button("Share")[0].props.onPress(); });
    const copied = scope.copy.mock.lastCall![0];
    expect(scope.share.mock.lastCall![0]).toEqual({ message: copied });
    expect(copied).toMatch(/^Contraction timing\nPregnancy: \d+ weeks/);
    expect(copied).toContain("Since then: 3 contractions");
    expect(copied).toContain("Average apart, start to start: 5 min");
    expect(copied).toContain("Other symptoms: Some fluid");
    expect(copied).not.toMatch(/5-1-1|hospital|labor|normal|should/i);
    expect(scope.toast).toHaveBeenCalledWith("Copied.");
  });
  it("still shows what to do first with nothing timed, since some calls come before any math", async () => {
    setup();
    await mount();
    expect(strip()).toBe("This session: 0 timed");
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
  expect(text.indexOf("Before 37 weeks")).toBeLessThan(text.indexOf("Spacing is measured"));
  for (const phrase of ["Before 37 weeks", "don’t wait", "cramps with or without diarrhea", "watery, bloody or mucus discharge", "more discharge", "pelvic or lower belly pressure", "constant low, dull backache", "water breaking with a gush or trickle", "right away or go to the hospital"])
    expect(text).toContain(phrase);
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

  it("calls the first person on the call sheet, under the warning notice, and dials as Help does", async () => {
    const b = setup();
    withPeople(b, [clinic, sheih], ["c", "s"]);
    await mount();
    expect(pinned()).toHaveLength(1);
    expect(pinned()[0].props).toMatchObject({ title: "Call Dr. Sheih’s clinic", accessibilityLabel: "Call Dr. Sheih’s clinic, 671-555-0100", size: "lg" });
    // The warning notice first, then the call, what needs her about sync, then the rest of the first screen.
    const tree = json(), order = ["Start", "right away", "Call Dr. Sheih’s clinic", "SyncStatus", "Timed"];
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
  it("keeps Start at least 140pt on an SE, with the call one line under the notice at every text size", async () => {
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
    expect(tree.indexOf("SyncStatus")).toBeLessThan(tree.indexOf("Spacing is measured"));
    expect(tree.lastIndexOf("SyncStatus")).toBeGreaterThan(tree.indexOf("Spacing is measured"));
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
