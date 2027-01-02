import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type DeviceState } from "./models";

const mock = vi.hoisted(() => ({ more: [] as any[], events: { items: [], byDay: new Map(), failed: false, complete: true } as any, summaries: [] as unknown[][], otherAsks: [] as unknown[][], others: undefined as ReadonlyMap<string, string[]> | undefined, gone: new Set<string>(), baby: null as any, care: [] as any[], requests: [] as any[], params: {} as Record<string, string>, push: vi.fn(), fontScale: 1, quick: [] as any[], error: "", unread: false, summary: undefined as any, statsAsks: [] as unknown[][], statsRefresh: vi.fn() }));
vi.mock("react-native", () => ({ AccessibilityInfo: { announceForAccessibility: () => undefined }, Platform: { OS: "ios" },
  View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView",
  useWindowDimensions: () => ({ width: 390, fontScale: mock.fontScale }),
}));
vi.mock("expo-router", async () => {
  const { useEffect } = await import("react");
  return { Stack: { Screen: ({ options }: any) => options?.headerRight?.() ?? null }, router: { push: mock.push, setParams: (next: { child: string }) => { mock.params = { ...mock.params, ...next }; } }, useLocalSearchParams: () => mock.params, useFocusEffect: (fn: () => void) => useEffect(fn, [fn]) };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));
vi.mock("@/lib/ask-sources", async () => await import("./ask-sources"));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/feed-reducer", () => import("./feed-reducer"));
vi.mock("@/lib/contractions", () => import("./contractions"));
vi.mock("@/lib/kicks", () => import("./kicks"));
vi.mock("@/lib/care-summary", () => import("./care-summary"));
vi.mock("@/lib/care-stats", () => import("./care-stats"));
vi.mock("@/lib/doctor-summary", () => ({ summaryMaxDays: 31 }));
vi.mock("@/lib/care-days", () => import("./care-days"));
vi.mock("@/lib/use-care-summary", () => ({ useCareSummary: (...args: unknown[]) => { mock.summaries.push(args); return { days: mock.summary }; },
  useOtherDays: (...args: unknown[]) => { mock.otherAsks.push(args); return mock.others; }, useDeleted: () => mock.gone }));
vi.mock("@/lib/events", () => import("./events"));
vi.mock("@/lib/use-events", () => ({ useEvents: () => mock.events }));
vi.mock("@/components/event-row", () => ({ ComingUp: "ComingUp", EventRow: "EventRow", UpcomingChildVisit: "UpcomingChildVisit" }));
vi.mock("../components/event-row", () => ({ EventRow: "EventRow", ComingUp: "ComingUp" }));
vi.mock("@/components/feed-timer", () => ({ LegacyTimer: "LegacyTimer" }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: (options: any = {}) => {
  mock.requests.push(options);
  return { all: mock.care, rows: mock.care, read: !mock.unread, loading: false, error: options.occurred_from ? mock.error : "", refresh: vi.fn() };
} }));
const ui = vi.hoisted(() => ({ undoSettle: 0, 
  Button: "Button", Card: "Card", FilterChips: "FilterChips", HeaderAction: "HeaderAction", Segmented: "Segmented", QuietRow: "QuietRow", PressTarget: "Pressable", Icon: "Icon", Copy: "Copy", Grouped: "Grouped", Notice: "Notice", Row: "Row", Screen: "Screen", Empty: "Empty",
  fonts: {}, radii: {}, tap: vi.fn(), space: { gutter: 16, card: 22 }, typeScale: { caption: {}, headline: { lineHeight: 23 }, footnote: { lineHeight: 19 } }, useColors: () => ({}), sectionHeadingLimit: 2.2,
}));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("../components/record-row", () => ({ kindIcon: {}, recordIcon: () => "ellipse" }));
const tabStack = vi.hoisted(() => ({ HeaderPill: "HeaderPill", HeaderIconButton: "HeaderIconButton", CareActions: "CareActions", SearchButton: "SearchButton", TabActions: "TabActions", headerActions: (element: unknown) => ({ headerRight: () => element }) }));
vi.mock("@/components/tab-stack", () => tabStack);
vi.mock("../components/tab-stack", () => tabStack);
vi.mock("@/components/child-filter", () => ({ ChildFilter: "ChildFilter", everyBaby: "all" }));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus", SyncMark: "SyncMark" }));
vi.mock("../components/record-menu", () => ({ DeleteQuestions: "DeleteQuestions" }));
vi.mock("@/components/care-glance", () => ({ useMinuteClock: () => now }));
vi.mock("@/components/more-logs", () => ({ MoreLogs: (props: any) => { mock.more.push(props); return "more-logs"; } }));
vi.mock("@/components/quick-log", () => ({ QuickLog: (props: any) => { mock.quick.push(props); return "quick-log"; } }));
vi.mock("@/components/tracker-day", () => import("../components/tracker-day"));
// The long-press menu has its own tests (row-menu.test.tsx); here a row with one draws the plain row inside it.
vi.mock("../components/row-menu", async () => {
  const { TimelineRow } = await import("../components/tracker-day");
  return { TrackerLogRow: function TrackerLogRow(props: React.ComponentProps<typeof TimelineRow>) { return React.createElement(TimelineRow, props); } };
});
vi.mock("@/components/tracker-month", () => ({ TrackerMonth: "TrackerMonth" }));
vi.mock("@/components/calendar-day", () => import("../components/calendar-day"));
vi.mock("@/components/tracker-stats", () => import("../components/tracker-stats"));
vi.mock("../components/stat-bars", () => ({ useSeriesColors: () => [] }));
vi.mock("../components/date-field", () => ({ DateField: "DateField" }));
vi.mock("@/lib/use-care-stats", () => ({ useCareStats: (choice: unknown, child: unknown) => { mock.statsAsks.push([choice, child]); return { loading: false, refresh: mock.statsRefresh }; } }));
import Tracker, { TrackerContent } from "../app/(tabs)/tracker/index";
import Day from "../app/day";
import { TimelineRow, timelineDetail } from "../components/tracker-day";
import { TrackerStats } from "../components/tracker-stats";
import { timelineKinds, dayTotals } from "./tracker";
import { otherDays } from "./care-days";
import { setStatsChoice } from "./stats-choice";
import { ChildFilter } from "@/components/child-filter";

const now = new Date("2026-11-04T03:00:00.000Z"); // Wednesday Nov 4, 1 PM in Guam
let renderer: ReactTestRenderer | undefined;
const row = (id: string, kind: "feeding" | "diaper" | "sleep" | "journal" | "spit_up", occurred_at: string, data: BabyRecord["data"] = {}, body = "") =>
  optimisticRecord({ id, kind, title: kind === "journal" ? "First night" : "", body, child_id: kind === "journal" ? null : "baby", occurred_at, data });
const screen = () => renderer!.root.findAll((n) => String(n.type) === "Screen")[0];
const targets = () => renderer!.root.findAll((n) => String(n.type) === "Pressable");
const target = (label: string) => targets().find((n) => n.props.accessibilityLabel === label || n.props.accessibilityLabel?.startsWith(label));
const copy = () => renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children);
const titles = () => renderer!.root.findAll((n) => String(n.type) === "Text").map((n) => [n.props.children].flat().join(""));
async function mount() { mock.baby.state.records = mock.care; await act(async () => { renderer = create(<Tracker />); }); }
async function press(label: string) {
  const node = target(label);
  expect(node, label).toBeDefined();
  await act(async () => node!.props.onPress());
}
const lastQuick = () => screen().props.footer.props;
beforeEach(() => {
  setStatsChoice({ view: { unit: "day", day: null }, custom: null });
  vi.useFakeTimers({ now });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mock.summaries = []; mock.otherAsks = []; mock.others = undefined; mock.gone = new Set(); mock.care = []; mock.requests = []; mock.params = {}; mock.push.mockClear(); mock.fontScale = 1; mock.quick = []; mock.error = ""; mock.summary = undefined; mock.statsAsks = []; mock.statsRefresh = vi.fn();
  mock.baby = { state: { ...emptyState(), bootstrap: { generation: 1, active: true, ai_available: false,
    children: [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-10-25" }],
    profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState };
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("one baby at a time", () => {
  const two = () => {
    mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-10-25" }, { id: "sister", name: "Noa", revision: 1, birth_date: "2026-10-25" }];
    mock.baby.commit = vi.fn(async () => undefined);
  };
  it("keeps no empty line over the day: the sync mark sits beside its logs, or last on a page without any (UI-07)", async () => {
    mock.care = [row("new", "feeding", "2026-11-04T02:00:00.000Z", { method: "breast", side: "left" })];
    await mount();
    const named = (name: string) => renderer!.root.findAll((n) => String(n.type) === name);
    // Only what needs her comes above the views.
    expect(named("SyncStatus").map((n) => n.props)).toEqual([{ only: "alerts" }]);
    // Beside the name of the list, not the toggle, which can go under it.
    expect(named("SyncMark")).toHaveLength(1);
    expect(named("SyncMark")[0].parent!.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).toEqual(["Logs for this day"]);
    for (const view of ["month", "stats", "empty day"]) {
      if (view === "empty day") { mock.care = []; await act(async () => renderer!.unmount()); await mount(); expect(copy()).not.toContain("Logs for this day"); }
      else await act(async () => named("Segmented")[0].props.onChange(view));
      expect(named("SyncMark")).toHaveLength(0);
      // A phone can't draw loose text on a page: even a stray space between two parts closes the app.
      expect(screen().children.filter((child) => typeof child === "string")).toEqual([]);
      const line = named("SyncStatus").find((n) => n.props.only === "line")!;
      // Nothing is under it to move as it comes and goes.
      const page = line.parent!.children;
      expect(page[page.length - 1]).toBe(line);
    }
  });
  it("uses the same baby for the timeline, totals, dots and logging when nothing is selected", async () => {
    two();
    await mount();
    expect(mock.requests.length).toBeGreaterThan(0);
    const child = mock.summaries[0][0];
    expect(child).toBe("baby");
    expect(mock.requests.every((request) => request.child === child)).toBe(true);
    expect(mock.otherAsks[0][0]).toBe(child);
    expect(lastQuick().child.id).toBe(child);
    // It names that baby. "Everything" would say something the screen isn't showing.
    expect(renderer!.root.findByType(ChildFilter as never).props.only).toBe(child);
  });
  it("follows a selected baby everywhere", async () => {
    two();
    mock.baby.state.selectedChild = "sister";
    await mount();
    expect(mock.summaries[0][0]).toBe("sister");
    expect(mock.requests.every((request) => request.child === "sister")).toBe(true);
    expect(lastQuick().child.id).toBe("sister");
  });
  it("shows older-child places, keeps old logs, and restores each sibling's quick actions", async () => {
    mock.baby.state.bootstrap.children.push({ id: "older", name: "Juniper", revision: 1, birth_date: "2019-11-01", details: {} });
    await mount();
    const newbornTiles = ["breast", "bottle", "diaper", "sleep"];
    expect(lastQuick().tiles.map((tracker: { id: string }) => tracker.id)).toEqual(newbornTiles);

    const juniper = mock.baby.state.bootstrap.children[1];
    mock.baby.state.selectedChild = juniper.id;
    mock.care = [{ ...row("past", "diaper", "2026-11-03T02:30:00Z", { type: "wet" }), child_id: juniper.id }];
    await act(async () => renderer!.update(<Tracker />));
    const places = () => renderer!.root.findAll(node => String(node.type) === "Row").slice(0, 3);
    expect(places().map(node => node.props.title)).toEqual(["Visits & results", "Photos & papers", "Measurements & growth"]);
    const upcoming = () => renderer!.root.findByType("UpcomingChildVisit" as never).props;
    expect(upcoming().child.id).toBe(juniper.id);
    expect(upcoming().refreshKey).toBe(0);
    await act(async () => screen().props.onRefresh());
    expect(upcoming().refreshKey).toBe(1);
    expect(screen().props.footer).toBeUndefined();
    expect(mock.quick.at(-1)).toMatchObject({ child: { id: juniper.id }, tiles: [], rows: mock.care });
    await act(async () => places()[1].props.onPress());
    expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/photos", params: { child: juniper.id } });
    await press("Day before");
    const past = targets().find(node => node.props.accessibilityHint === "Opens this entry to change it");
    expect(past?.props.accessibilityLabel).toContain("Diaper");
    await act(async () => past!.props.onPress());
    expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/record/[id]", params: { id: "past" } });

    juniper.details = { tracking: { sleep: true } };
    await press("Day after");
    expect(mock.quick.at(-1).tiles.map((tracker: { id: string }) => tracker.id)).toEqual(["sleep"]);
    mock.baby.state.selectedChild = "baby";
    await act(async () => renderer!.update(<Tracker />));
    expect(lastQuick().tiles.map((tracker: { id: string }) => tracker.id)).toEqual(newbornTiles);
  });
});

describe("one search (D6)", () => {
  it("puts Search everything in the header, beside Help and the account, and opens its own page", async () => {
    await mount();
    const actions = renderer!.root.findAll((n) => String(n.type) === "TabActions");
    expect(actions).toHaveLength(1);
    const search = actions[0].props.action;
    // On the baby this Tracker shows, so Search's places open on them (#1206).
    expect(search).toMatchObject({ type: "SearchButton", props: { child: "baby" } });
  });
  it("keeps it on a Tracker pushed for one day, after Help", async () => {
    mock.params = { day: "2026-11-03" };
    await act(async () => { renderer = create(<TrackerContent pushed />); });
    const care = renderer!.root.findAll((n) => String(n.type) === "CareActions");
    expect(care.map((n) => n.props.action.type)).toEqual(["SearchButton"]);
  });
});

describe("opened on top of an entry, for its baby and day", () => {
  const two = () => {
    mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-10-25" }, { id: "sister", name: "Noa", revision: 1, birth_date: "2026-10-25" }];
    mock.baby.commit = vi.fn(async () => undefined);
    mock.baby.state.selectedChild = "baby";
    mock.params = { day: "2026-10-26", child: "sister", at: "1" };
  };
  const open = async () => { mock.baby.state.records = mock.care; await act(async () => { renderer = create(<TrackerContent pushed />); }); };
  it("stops the linked day and Search when the linked baby disappears", async () => {
    two();
    await open();
    mock.baby.state.bootstrap.children = mock.baby.state.bootstrap.children.slice(0, 1);
    await act(async () => renderer!.update(<TrackerContent pushed />));
    expect(renderer!.root.findAll((n) => String(n.type) === "Notice")[0].props.children).toMatch(/no longer available/);
    expect(renderer!.root.findAll((n) => String(n.type) === "CareActions")).toHaveLength(0);
    expect(mock.requests.every((request) => request.child === "sister")).toBe(true);
  });
  it("shows that baby's day straight away, not the selected baby's, and has a Back", async () => {
    two();
    await open();
    expect(screen().props.back).toBe(true);
    // Help in the header, once, as on every pushed care page. The Tracker tab gets its Help from the tab header instead.
    expect(renderer!.root.findAll((n) => String(n.type) === "CareActions")).toHaveLength(1);
    expect(copy().join(" ")).toContain("Oct 26");
    expect(mock.summaries.every((args) => args[0] === "sister")).toBe(true);
    expect(mock.requests.every((request) => request.child === "sister")).toBe(true);
    expect(mock.baby.commit).not.toHaveBeenCalled();
  });
  it("changes baby on this page only, leaving the one selected everywhere else", async () => {
    two();
    await open();
    await act(async () => renderer!.root.findByType("ChildFilter" as never).props.onChoose("baby"));
    expect(mock.params.child).toBe("baby");
    await act(async () => renderer!.update(<TrackerContent pushed />));
    expect(mock.summaries.at(-1)![0]).toBe("baby");
    await act(async () => renderer!.unmount());
    await open();
    expect(mock.summaries.at(-1)![0]).toBe("baby");
    expect(mock.baby.commit).not.toHaveBeenCalled();
  });
  it("doesn't offer Ask about this day for a baby Ask wouldn't be asked about", async () => {
    two();
    Object.assign(mock.baby.state.bootstrap, { ask_consent_version: 1, profile: { ...mock.baby.state.bootstrap.profile, ai_consent: true, ai_consent_version: 1 } });
    await open();
    const ask = () => renderer!.root.findAll((n) => String(n.type) === "QuietRow" && n.props.title === "Ask about this day");
    expect(ask()).toEqual([]);
    await act(async () => renderer?.unmount());
    mock.params = { ...mock.params, child: "baby" };
    await open();
    expect(ask()).toHaveLength(1);
  });
  it("reads no sibling data when the link's baby has gone", async () => {
    two();
    mock.params = { day: "2026-10-26", child: "removed", at: "1" };
    await open();
    expect(mock.summaries).toEqual([]);
    expect(mock.requests).toEqual([]);
  });
  it("won't open a screen that goes by the selected baby from another baby's day, and offers to switch", async () => {
    two();
    await open();
    expect(mock.more.at(-1).shown.every((tracker: any) => tracker.opens === "panel")).toBe(true);
    const row = () => renderer!.root.findAll((n) => String(n.type) === "QuietRow").find((n) => /^Switch to/.test(n.props.title));
    expect(row()).toBeDefined();
    await act(async () => row()!.props.onPress());
    expect(mock.baby.commit).toHaveBeenCalledTimes(1);
    expect(mock.baby.commit.mock.calls[0][0]({ selectedChild: "baby" }).selectedChild).toBe("sister");
  });
  it("has nothing to switch when the link's baby is the selected one", async () => {
    two();
    mock.params = { ...mock.params, child: "baby" };
    await open();
    expect(renderer!.root.findAll((n) => String(n.type) === "QuietRow").some((n) => /^Switch to/.test(n.props.title))).toBe(false);
  });
  it("says a link's baby has gone, rather than showing and logging for another", async () => {
    two();
    mock.params = { day: "2026-10-26", child: "removed", at: "1" };
    await act(async () => { renderer = create(<Day />); });
    expect(JSON.stringify(renderer!.toJSON())).toMatch(/isn’t on this account now/);
    expect(mock.summaries).toEqual([]);
  });
  it("still opens a linked day with no baby named", async () => {
    two();
    mock.params = { day: "2026-10-26", at: "1" };
    await act(async () => { renderer = create(<Day />); });
    expect(mock.summaries.at(-1)![0]).toBe("baby");
  });
  it("leaves the tab itself on the selected baby, whatever a link says", async () => {
    two();
    await mount();
    expect(mock.summaries.at(-1)![0]).toBe("baby");
    expect(screen().props.back).toBe(false);
  });
});

describe("Stats", () => {
  const stats = () => renderer!.root.findByType(TrackerStats);
  const views = () => renderer!.root.findAll((n) => String(n.type) === "Segmented").find((n) => n.props.label === "Tracker view")!;
  it("is one tap from Day, and asks for nothing until it's open", async () => {
    await mount();
    expect(mock.statsAsks.at(-1)![0]).toBeNull();
    expect(mock.requests.find(request => request.kinds?.includes("growth") && !request.occurred_from)).toMatchObject({ skip: true });
    await act(async () => views().props.onChange("stats"));
    expect(mock.statsAsks.at(-1)).toEqual([{ range: "custom", from: "2026-11-04", to: "2026-11-04" }, "baby"]);
    // Today opens with the last 24 hours read beside it.
    expect(mock.statsAsks.at(-2)).toEqual([{ range: "24h" }, "baby"]);
    expect(stats().props.childId).toBe("baby");
    expect(mock.requests.at(-1)).toEqual({ kinds: ["growth"], child: "baby", pages: 5, limit: 500, poll: false, skip: false });
  });
  it("shows a fresh growth save before the next clock tick and still excludes future readings", async () => {
    mock.params = { view: "stats" };
    mock.baby.units = "us";
    await mount();
    expect(copy()).toContain("No measurements yet.");
    const add = renderer!.root.findByProps({ title: "Add a measurement" });
    await act(async () => add.props.onPress());
    expect(mock.push).toHaveBeenCalledWith({ pathname: "/log/[tracker]", params: { tracker: "growth", child: "baby" } });

    // The sheet closes and local care updates while the mounted Tracker clock is still on `now`.
    vi.setSystemTime(now.getTime() + 5000);
    const reading = (id: string, at: Date, weight: number) => optimisticRecord({ id, kind: "growth", title: "", body: "",
      child_id: "baby", occurred_at: at.toISOString(), data: { weight, weight_unit: "lb" } });
    mock.care = [reading("saved", new Date(), 8.25), reading("future", new Date(Date.now() + 1000), 9)];
    await act(async () => renderer!.update(<Tracker />));
    expect(target("Weight, 8 lb 4 oz, Nov 4")).toBeDefined();
    expect(target("Weight, 9 lb")).toBeUndefined();
  });
  it("opens on Stats from a link, from Today or a baby's page, and again from the next one (#11)", async () => {
    mock.params = { view: "stats", at: "1" };
    await mount();
    expect(views().props.value).toBe("stats");
    expect(mock.statsAsks.at(-1)).toEqual([{ range: "custom", from: "2026-11-04", to: "2026-11-04" }, "baby"]);
    await act(async () => views().props.onChange("day"));
    await act(async () => { mock.params = { view: "stats", at: "2" }; renderer!.update(<Tracker />); });
    expect(views().props.value).toBe("stats");
    // A day in the link still opens that day; a view it doesn't know changes nothing.
    await act(async () => { mock.params = { view: "nonsense", at: "3" }; renderer!.update(<Tracker />); });
    expect(views().props.value).toBe("stats");
    await act(async () => { mock.params = { day: "2026-11-03", view: "stats", at: "4" }; renderer!.update(<Tracker />); });
    expect(views().props.value).toBe("day");
  });
  it("opens a baby's Stats over their page, for that baby", async () => {
    mock.baby.state.bootstrap.children.push({ id: "sister", name: "Noa", revision: 1, birth_date: "2026-10-25" });
    mock.baby.state.selectedChild = "baby";
    mock.baby.commit = vi.fn(async () => undefined);
    mock.params = { child: "sister", view: "stats" };
    mock.baby.state.records = mock.care;
    await act(async () => { renderer = create(<Day />); });
    expect(views().props.value).toBe("stats");
    expect(stats().props.childId).toBe("sister");
    expect(mock.requests.at(-1)).toMatchObject({ kinds: ["growth"], child: "sister", skip: false });
    // Over the baby's page, so Back returns there, and the selected baby stays who it was.
    expect(screen().props.back).toBe(true);
    expect(mock.baby.commit).not.toHaveBeenCalled();
    expect(mock.baby.state.selectedChild).toBe("baby");
  });
  it("leaving Stats and coming back finds the same day", async () => {
    await mount();
    await act(async () => views().props.onChange("stats"));
    // The range is shared, so one chosen on the logs page Stats opens is the one Stats reads.
    await act(async () => setStatsChoice({ view: { unit: "day", day: "2026-11-03" } }));
    expect(mock.statsAsks.at(-1)![0]).toEqual({ range: "custom", from: "2026-11-03", to: "2026-11-03" });
    expect(stats().props.view).toEqual({ unit: "day", day: "2026-11-03" });
    // The last 24 hours go beside today only.
    expect(mock.statsAsks.at(-2)![0]).toBeNull();
    await act(async () => views().props.onChange("day"));
    expect(views().props.value).toBe("day");
    await act(async () => views().props.onChange("stats"));
    expect(mock.statsAsks.at(-1)![0]).toEqual({ range: "custom", from: "2026-11-03", to: "2026-11-03" });
  });
  it("a day tapped on a chart becomes the day shown, and Week goes back to the same week", async () => {
    mock.params = { view: "stats" };
    await mount();
    await act(async () => setStatsChoice({ view: { unit: "week", day: null } }));
    await act(async () => stats().props.onDay("2026-10-31", null));
    expect(mock.statsAsks.at(-1)![0]).toEqual({ range: "custom", from: "2026-10-31", to: "2026-10-31" });
    await act(async () => renderer!.root.findAll((n) => String(n.type) === "FilterChips" && n.props.label === "Stats range")[0].props.onChange("week"));
    expect(mock.statsAsks.at(-1)![0]).toEqual({ range: "custom", from: "2026-10-29", to: "2026-11-04" });
  });
  it("shows a tapped day from its name down, under the title bar", async () => {
    mock.params = { view: "stats" };
    await mount();
    const scrollTo = vi.fn();
    screen().props.scrollRef.current = { scrollTo };
    await act(async () => screen().props.onScrollY(900));
    const picker = { measureInWindow: (told: (x: number, y: number) => void) => told(0, -300) };
    await act(async () => stats().props.onDay("2026-11-03", picker));
    // 900 down, less the 300 it sits above the window and the 103 of status bar, title bar and gap.
    expect(scrollTo).toHaveBeenCalledWith({ y: 497, animated: false });
  });
  it("leaves the page where it is when a tapped day's name is already in view, as under a large title that hasn't been scrolled", async () => {
    mock.params = { view: "stats" };
    await mount();
    const scrollTo = vi.fn();
    screen().props.scrollRef.current = { scrollTo };
    // iOS rests a tab's page below 0 and says nothing until it's dragged, so there's no scroll to go by.
    const picker = { measureInWindow: (told: (x: number, y: number) => void) => told(0, 258) };
    await act(async () => stats().props.onDay("2026-11-03", picker));
    expect(mock.statsAsks.at(-1)![0]).toEqual({ range: "custom", from: "2026-11-03", to: "2026-11-03" });
    expect(scrollTo).not.toHaveBeenCalled();
  });
  it("pull to refresh reads the numbers again", async () => {
    await mount();
    await act(async () => views().props.onChange("stats"));
    await act(async () => { await screen().props.onRefresh(); });
    expect(mock.statsRefresh).toHaveBeenCalled();
    expect(stats().props.growthCare.refresh).toHaveBeenCalled();
  });
  it("doesn't read growth for an expected baby", async () => {
    mock.baby.state.bootstrap.children = [{ id: "baby", name: "Juniper", revision: 1, due_date: "2026-11-20" }];
    mock.params = { view: "stats" };
    await mount();
    expect(mock.requests.at(-1)).toMatchObject({ kinds: ["growth"], child: "baby", skip: true });
    expect(stats().props.growth).toBe(false);
  });
  it("an older child's Stats step through days too, and read only that child beside a newborn", async () => {
    mock.baby.state.bootstrap.children.push({ id: "older", name: "Juniper", revision: 1, birth_date: "2019-11-01", details: {} });
    mock.params = { child: "older", view: "stats" };
    await act(async () => { renderer = create(<Day />); });
    expect(stats().props.childId).toBe("older");
    expect(mock.statsAsks.slice(-2)).toEqual([[{ range: "24h" }, "older"], [{ range: "custom", from: "2026-11-04", to: "2026-11-04" }, "older"]]);
    await act(async () => renderer!.root.findByProps({ accessibilityLabel: "Previous day" }).props.onPress());
    expect(mock.statsAsks.slice(-2)).toEqual([[null, "older"], [{ range: "custom", from: "2026-11-03", to: "2026-11-03" }, "older"]]);
    expect(mock.statsAsks.some(([, child]) => child === "baby")).toBe(false);
  });
});

describe("the week strip's dots", () => {
  const marked = () => renderer!.root.findAll((n) => String(n.type) === "Pressable").filter((n) => String(n.props.accessibilityLabel).includes("has entries")).map((n) => String(n.props.accessibilityLabel));
  it("shows days with only a note, question, contraction or kick session", async () => {
    mock.others = new Map([["2026-11-02", ["kick"]]]);
    await mount();
    expect(marked().join()).toContain("November 2");
    expect(marked().join()).not.toContain("November 3");
  });
  it("takes a queued delete off, and keeps it off once it has left the queue", async () => {
    mock.others = new Map([["2026-11-02", ["kick"]]]);
    mock.baby.state.outbox = [{ id: "d", generation: 1, type: "delete", record: { ...optimisticRecord({ id: "kick", kind: "kick_session", title: "", body: "", child_id: "baby", occurred_at: "2026-11-02T02:00:00.000Z", data: {} }), revision: 1 } }];
    await mount();
    expect(marked()).toEqual([]);
    mock.baby.state.outbox = [];
    mock.gone = new Set(["kick"]);
    await act(async () => renderer!.update(<Tracker />));
    expect(marked()).toEqual([]);
  });
});

it("opens on today with a summary, the quick log and everything in order, newest first", async () => {
  mock.care = [
    row("old", "diaper", "2026-11-03T22:00:00.000Z", { type: "wet" }), row("new", "feeding", "2026-11-04T02:00:00.000Z", { method: "breast", side: "left" }),
    row("note", "journal", "2026-11-04T01:00:00.000Z"), row("yesterday", "diaper", "2026-11-03T10:00:00.000Z", { type: "dry" }),
  ];
  await mount();
  // The tab's Help is the tab header's, so the page adds none of its own.
  expect(renderer!.root.findAll((n) => String(n.type) === "CareActions")).toHaveLength(0);
  expect(copy()).toContain("Today");
  expect(copy()).toContain("1 feed · 1 pee · 0 poo · 0\u00A0min sleep");
  // One day's list, named so it isn't read as Care logs, the page of every day (#909).
  expect(copy()).toContain("Logs for this day");
  expect(copy()).not.toContain("Everything, in order");
  expect(screen().props.footer).toBeTruthy();
  const rows = targets().filter((n) => n.props.accessibilityHint === "Opens this entry to change it").map((n) => n.props.accessibilityLabel);
  expect(rows.map((l) => l.split(", ").slice(1).join(", ").split(". ")[0])).toEqual(["Breastfeeding · Left side", "Journal entry", "Diaper · Pee"]);
  await press("Newest first");
  const flipped = targets().filter((n) => n.props.accessibilityHint === "Opens this entry to change it").map((n) => n.props.accessibilityLabel);
  expect(flipped[0]).toContain("Diaper · Pee");
  expect(target("Oldest first")).toBeDefined();
});

it("asks the API for the day and the one before, for a sleep over midnight", async () => {
  await mount();
  const day = mock.requests.find((r) => r.occurred_from);
  expect(day).toMatchObject({ occurred_from: "2026-11-02T14:00:00.000Z", occurred_to: "2026-11-04T14:00:00.000Z", poll: true, kinds: timelineKinds });
});

it("reaches any recent day in one tap, and steps by day, with a way back to today", async () => {
  mock.care = [row("d", "diaper", "2026-11-02T00:00:00.000Z", { type: "wet" })];
  await mount();
  expect(target("Back to today")).toBeUndefined();
  const monday = targets().find((n) => String(n.props.accessibilityLabel).includes("November 2"))!;
  expect(monday.props.accessibilityLabel).toContain("has entries");
  await act(async () => monday.props.onPress());
  expect(copy()).toContain("0 feeds · 1 pee · 0 poo · 0\u00A0min sleep");
  expect(titles().join(" ")).toContain("Diaper\u00A0· Pee");
  expect(mock.requests.filter((r) => r.occurred_from).at(-1)).toMatchObject({ poll: false });
  await act(async () => target("Day before")!.props.onPress());
  expect(copy().join(" ")).toContain("Nov 1");
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "HeaderPill")[0].props.onPress());
  expect(copy()).toContain("Today");
});

it("logs into the day on screen: past days ask for the time, future days have no quick log", async () => {
  await mount();
  expect(lastQuick().pastDay).toBeUndefined();
  await press("Day before");
  expect(lastQuick().pastDay).toEqual({ key: "2026-11-03", timezone: "Pacific/Guam" });
  expect(lastQuick().dayRows).toBe(mock.care);
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "HeaderPill")[0].props.onPress());
  await press("Day after");
  expect(screen().props.footer).toBeFalsy();
  const empty = renderer!.root.findAll((n) => String(n.type) === "Empty")[0];
  expect(empty.props.title).toBe("Nothing planned yet");
});

it("reads the next day's spit-ups for a past day with a vomit, so a third after midnight marks it on first opening", async () => {
  const after = () => mock.requests.filter((r) => r.kinds?.join() === "spit_up").at(-1);
  mock.params = { day: "2026-10-26" };
  mock.care = [row("vomit", "spit_up", "2026-10-26T13:30:00.000Z", { type: "vomit", size: "most" })];
  await mount();
  expect(after()).toMatchObject({ occurred_from: "2026-10-26T14:00:00.000Z", occurred_to: "2026-10-27T14:00:00.000Z", poll: false, child: "baby", skip: false });
  await act(async () => renderer!.unmount());
  // Nothing to read for a day without one, or for today.
  mock.care = [row("little", "spit_up", "2026-10-26T13:30:00.000Z", { type: "spit_up", size: "small" })];
  await mount();
  expect(after()).toMatchObject({ skip: true });
  await act(async () => renderer!.unmount());
  mock.params = {};
  mock.care = [row("vomit", "spit_up", "2026-11-04T01:30:00.000Z", { type: "vomit", size: "most" })];
  await mount();
  expect(after()).toMatchObject({ skip: true });
});

it("opens a day from a link, and ignores anything that isn't a date", async () => {
  mock.params = { day: "2026-10-26", at: "1" };
  await mount();
  expect(copy().join(" ")).toContain("Oct 26");
  await act(async () => { mock.params = { day: "../../secrets", at: "2" }; renderer!.update(<Tracker />); });
  expect(copy().join(" ")).toContain("Oct 26");
});

it("offers Ask about this day only with the new Ask accepted, and never for a day ahead", async () => {
  const askRow = () => renderer!.root.findAll((n) => String(n.type) === "QuietRow" && n.props.title === "Ask about this day");
  await mount();
  expect(askRow()).toEqual([]);
  Object.assign(mock.baby.state.bootstrap, { ask_consent_version: 1, profile: { ...mock.baby.state.bootstrap.profile, ai_consent: true, ai_consent_version: 1 } });
  await act(async () => renderer?.unmount());
  await mount();
  await act(async () => askRow()[0].props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/ask-entry", params: { date: "2026-11-04" } });
  await act(async () => renderer?.unmount());
  mock.params = { day: "2026-11-10" };
  await mount();
  expect(askRow()).toEqual([]);
});

it("opens an entry from the timeline, to change it", async () => {
  mock.care = [row("feed", "feeding", "2026-11-04T02:00:00.000Z", { method: "bottle", amount: 3, unit: "oz" })];
  await mount();
  await act(async () => targets().find((n) => n.props.accessibilityHint === "Opens this entry to change it")!.props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "feed" } });
});

describe("who logged each row", () => {
  const family = () => Object.assign(mock.baby, { owner: "me" }, { state: { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, personal_space_id: "p", people: { me: "Kami", them: "Leon" },
    spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 1, access_version: 1 }] } } });
  const logged = () => targets().filter((n) => n.props.accessibilityHint === "Opens this entry to change it").map((n) => n.props.accessibilityLabel.split(". ").slice(1).join(". "));
  const shared = (id: string, at: string, created_by?: string, space_id = "f") => ({ ...row(id, "diaper", at, { type: "wet" }), space_id, ...(created_by ? { created_by } : {}) });
  it("names the other parent and her own, queued ones too, in a family", async () => {
    family();
    mock.care = [shared("theirs", "2026-11-04T02:00:00.000Z", "them"), shared("mine", "2026-11-04T00:00:00.000Z", "me"), shared("queued", "2026-11-03T22:00:00.000Z")];
    await mount();
    expect(logged()).toEqual(["Leon", "You", "You"]);
  });
  it("puts the name ahead of a long note, so the two-line clamp can't cut it off", async () => {
    family();
    mock.care = [{ ...shared("theirs", "2026-11-04T02:00:00.000Z", "them"), body: "Blowout all the way up the back, changed the onesie and the sheet too, then a bath before bed" }];
    await mount();
    expect(logged()[0]).toMatch(/^Leon · Blowout/);
  });
  it("names nobody in her own space", async () => {
    family();
    mock.care = [shared("mine", "2026-11-04T02:00:00.000Z", "me", "p")];
    await mount();
    expect(logged()).toEqual([""]);
  });
});

it("shows what's on the phone when it can't reach the service", async () => {
  mock.error = "Could not connect.";
  mock.care = [row("d", "diaper", "2026-11-04T01:00:00.000Z", { type: "wet" })];
  await mount();
  expect(renderer!.root.findAll((n) => String(n.type) === "Notice")).toHaveLength(1);
  expect(titles().join(" ")).toContain("Diaper\u00A0· Pee");
});

it.each([[true, 1], [false, 0]])("says an empty past day may only be missing from this phone while offline (not read: %s)", async (unread, shown) => {
  mock.params = { day: "2026-11-01", at: "1" }; mock.unread = unread; mock.baby.online = false;
  try {
    await mount();
    const said = () => renderer!.root.findAll((n) => String(n.type) === "Notice").map((n) => n.props.children);
    expect(said()).toEqual(shown ? ["Showing what’s on this phone. Older logs will come back when you reconnect."] : []);
    // Right above the empty day's words, so under the log buttons: it goes with her first log, and mustn't move them.
    const at = (type: string) => renderer!.root.findAll((n) => String(n.type) === type)[0];
    if (shown) expect(at("Notice").parent!.children).toEqual([at("Notice"), at("Empty")]);
    // Its error, arriving after, changes nothing.
    mock.error = "Could not connect.";
    await act(async () => renderer!.unmount());
    await mount();
    expect(said()).toHaveLength(shown);
  } finally { mock.unread = false; mock.error = ""; }
});

describe("each view has its own things, once", () => {
  const expecting = () => { mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10" }]; };
  const quiet = () => renderer!.root.findAll((n) => String(n.type) === "QuietRow").map((n) => n.props.title);
  const buttons = () => renderer!.root.findAll((n) => String(n.type) === "Button").map((n) => n.props.title);
  const empties = () => renderer!.root.findAll((n) => String(n.type) === "Empty");
  const view = () => renderer!.root.findAll((n) => String(n.type) === "Segmented")[0];
  const show = (name: string) => act(async () => view().props.onChange(name));

  it("is one tidy control", async () => {
    await mount();
    expect(view().props.options.map((o: any) => o.label)).toEqual(["Day", "Calendar", "Stats"]);
    expect(view().props.label).toBe("Tracker view");
  });
  it("puts Measurements and Doctor summary below the day's logs, and opens each for this baby in one tap (#11)", async () => {
    await mount();
    expect(quiet()).toEqual(["Measurements & growth", "Doctor summary", "Mia", "Care logs", "Buttons & cards"]);
    const order = renderer!.root.findAll((n) => ["Empty", "QuietRow"].includes(String(n.type))).map((n) => String(n.type) === "QuietRow" ? n.props.title : "Empty");
    expect(order.slice(0, 3)).toEqual(["Empty", "Measurements & growth", "Doctor summary"]);
    const [growth, summary, overview] = renderer!.root.findAll((n) => String(n.type) === "QuietRow");
    await act(async () => growth.props.onPress());
    expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/growth", params: { child: "baby" } });
    await act(async () => summary.props.onPress());
    expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/doctor-summary", params: { child: "baby" } });
    await act(async () => overview.props.onPress());
    expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/child", params: { id: "baby" } });
    expect(buttons()).not.toContain("Add event");
    expect(renderer!.root.findAll((n) => String(n.type) === "Row")).toHaveLength(0);
  });
  it("Calendar has Doctor summary and adds on the selected day with a small +", async () => {
    await mount();
    await show("month");
    expect(quiet().filter((title) => ["Doctor summary", "Care logs", "Buttons & cards"].includes(title))).toEqual(["Doctor summary"]);
    expect(buttons()).not.toContain("Add event");
    const plus = () => renderer!.root.findAll((n) => String(n.type) === "HeaderIconButton")[0];
    expect(plus().props.label).toContain("November 4");
    await act(async () => renderer!.root.findAll((n) => String(n.type) === "TrackerMonth")[0].props.onPick("2026-12-24"));
    expect(plus().props.label).toContain("December 24");
    await act(async () => plus().props.onPress());
    expect(mock.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "event", day: "2026-12-24" } });
  });
  it("uses standing-height language in Calendar from Juniper’s second birthday", async () => {
    const juniper = { id: "older", name: "Juniper", revision: 1, birth_date: "2024-11-05" };
    mock.baby.state.bootstrap.children = [juniper];
    await mount();
    await show("month");
    const detail = () => renderer!.root.findAll((n) => String(n.type) === "QuietRow" && n.props.title === "Measurements & growth")[0].props.detail;
    expect(detail()).toBe("Latest weight, length and head circumference");
    juniper.birth_date = "2024-11-04";
    await act(async () => renderer!.update(<Tracker />));
    expect(detail()).toBe("Height, weight and BMI");
  });
  it("tapping a date stays on Calendar and shows that day's events", async () => {
    const item = { event_id: "e", original_start: "2026-11-20T00:00:00Z", occurrence_start: "2026-11-20T00:00:00Z", title: "Baptism" };
    mock.events = { items: [item], byDay: new Map([["2026-11-20", [item]]]), failed: false, complete: true };
    await mount();
    await show("month");
    expect(renderer!.root.findAll((n) => String(n.type) === "EventRow")).toHaveLength(0);
    await act(async () => renderer!.root.findAll((n) => String(n.type) === "TrackerMonth")[0].props.onPick("2026-11-20"));
    expect(view().props.value).toBe("month");
    expect(renderer!.root.findAll((n) => String(n.type) === "EventRow").map((n) => n.props.item.title)).toEqual(["Baptism"]);
    mock.events = { items: [], byDay: new Map(), failed: false, complete: true };
  });
  it("leaves out of Coming up what the selected day already shows", async () => {
    const item = { event_id: "e", original_start: "2026-11-04T00:00:00Z", occurrence_start: "2026-11-04T00:00:00Z", title: "Today's" };
    mock.events = { items: [item], byDay: new Map([["2026-11-04", [item]]]), failed: false, complete: true };
    await mount();
    await show("month");
    expect(renderer!.root.findAll((n) => String(n.type) === "ComingUp")[0].props.except).toEqual([item]);
    mock.events = { items: [], byDay: new Map(), failed: false, complete: true };
  });
  it("a past date can still be opened for its logs, and a date ahead has no such thing", async () => {
    await mount();
    await show("month");
    const month = () => renderer!.root.findAll((n) => String(n.type) === "TrackerMonth")[0];
    await act(async () => month().props.onPick("2026-10-26"));
    expect(quiet()).toContain("Open this day");
    await act(async () => renderer!.root.findAll((n) => String(n.type) === "QuietRow").find((n) => n.props.title === "Open this day")!.props.onPress());
    expect(view().props.value).toBe("day");
    expect(lastQuick().pastDay).toEqual({ key: "2026-10-26", timezone: "Pacific/Guam" });
    await show("month");
    await act(async () => month().props.onPick("2026-12-01"));
    expect(quiet()).not.toContain("Open this day");
  });
  describe("a date's logs, under its events", () => {
    const logs = (count: number) => Array.from({ length: count }, (_, index) => row(`d${index}`, "diaper", new Date(Date.UTC(2026, 9, 26, 2 + index)).toISOString(), { type: "wet" }));
    const timeline = () => renderer!.root.findAllByType(TimelineRow);
    const onCalendar = async (rows: BabyRecord[], day = "2026-10-26") => {
      mock.care = rows;
      await mount();
      await show("month");
      await act(async () => renderer!.root.findAll((n) => String(n.type) === "TrackerMonth")[0].props.onPick(day));
    };
    it("shows them inline, newest first, with the + and Open this day still there", async () => {
      await onCalendar(logs(2));
      expect(view().props.value).toBe("month");
      expect(timeline().map((n) => n.props.record.id)).toEqual(["d1", "d0"]);
      // Each with the long-press menu Day's own rows have.
      expect(renderer!.root.findAll((n) => (n.type as { name?: string }).name === "TrackerLogRow").map((n) => n.props.record.id)).toEqual(["d1", "d0"]);
      expect(quiet()).toContain("Open this day");
      expect(renderer!.root.findAll((n) => String(n.type) === "HeaderIconButton")).toHaveLength(1);
    });
    it("keeps a long day short, and See all opens the rest right there", async () => {
      await onCalendar(logs(6));
      expect(timeline()).toHaveLength(4);
      expect(quiet()).toContain("See all 6");
      await act(async () => renderer!.root.findAll((n) => String(n.type) === "QuietRow").find((n) => n.props.title === "See all 6")!.props.onPress());
      expect(timeline()).toHaveLength(6);
      expect(view().props.value).toBe("month");
      expect(quiet()).not.toContain("See all 6");
    });
    it("has no See all for a short day, and folds again on another date", async () => {
      await onCalendar(logs(6));
      await act(async () => renderer!.root.findAll((n) => String(n.type) === "QuietRow").find((n) => n.props.title === "See all 6")!.props.onPress());
      await act(async () => renderer!.root.findAll((n) => String(n.type) === "TrackerMonth")[0].props.onPick("2026-10-27"));
      expect(timeline()).toHaveLength(0);
      expect(quiet().some((title) => String(title).startsWith("See all"))).toBe(false);
    });
    it("shows only that day's, and each still opens to change", async () => {
      await onCalendar([...logs(1), row("other", "diaper", "2026-10-28T02:00:00.000Z", { type: "wet" })]);
      expect(timeline().map((n) => n.props.record.id)).toEqual(["d0"]);
    });
  });
  it("First log and Born still open the day", async () => {
    await mount();
    await show("month");
    await act(async () => renderer!.root.findAll((n) => String(n.type) === "TrackerMonth")[0].props.onOpen("2026-10-26"));
    expect(view().props.value).toBe("day");
  });
  it("Stats keeps its numbers to itself, and tells Stats whether Growth belongs", async () => {
    await mount();
    await show("stats");
    const stats = renderer!.root.findByType(TrackerStats);
    expect(renderer!.root.findAllByType("QuietRow" as never)).toEqual(stats.findAllByType("QuietRow" as never));
    expect(stats.props.growth).toBe(true);
  });
  it("before the birth, lands on the calendar with no tools in the way", async () => {
    expecting();
    mock.more = [];
    await mount();
    expect(screen().props.footer).toBeFalsy();
    expect(view().props.value).toBe("month");
    expect(renderer!.root.findAll((n) => String(n.type) === "TrackerMonth")).toHaveLength(1);
    expect(renderer!.root.findAll((n) => String(n.type) === "Row")).toHaveLength(0);
    expect(mock.more).toEqual([]);
  });
  it("expecting Day talks about what she can log now, and offers it, timers too", async () => {
    expecting();
    await mount();
    await show("day");
    const [empty] = empties();
    expect(empty.props.title).toBe("Nothing logged today");
    expect(empty.props.body).toContain("kicks, contractions, how you’re feeling and more");
    expect(empty.props.body).not.toMatch(/feeds|diapers|baby’s here/i);
    expect(mock.more.at(-1).shown.map((tracker: any) => tracker.id)).toEqual(["kicks", "contractions", "feeling", "my_weight", "blood_pressure", "vitamins"]);
    expect(mock.more.at(-1).title).toBe("Log now");
  });
  it("expecting, its words and buttons follow what she's switched off", async () => {
    mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10", details: { tracking: { expecting_kicks: false, expecting_contractions: false, expecting_feeling: false, expecting_my_weight: false } } }];
    await mount();
    await show("day");
    expect(empties()[0].props.body).toContain("blood pressure and vitamins and medicine");
    expect(mock.more.at(-1).shown.map((tracker: any) => tracker.id)).toEqual(["blood_pressure", "vitamins"]);
  });
  it("expecting, with everything off, points at Buttons & cards", async () => {
    const off = Object.fromEntries(["kicks", "contractions", "feeling", "my_weight", "blood_pressure", "vitamins"].map((id) => [`expecting_${id}`, false]));
    mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10", details: { tracking: off } }];
    await mount();
    await show("day");
    expect(empties()[0].props.body).toContain("Buttons & cards");
  });
  it("expecting, a past day still takes logs, and leaves out the live timers", async () => {
    expecting();
    await mount();
    await show("day");
    await press("Day before");
    expect(mock.more.at(-1).pastDay).toEqual({ key: "2026-11-03", timezone: "Pacific/Guam" });
    expect(mock.more.at(-1).shown.map((tracker: any) => tracker.id)).toEqual(["feeling", "my_weight", "blood_pressure", "vitamins"]);
    expect(empties()[0].props.title).toBe("Nothing logged this day");
    expect(mock.more.at(-1).title).toBe("Add to this day");
  });
  it("a day ahead points to the one place that adds to it", async () => {
    await mount();
    await press("Day after");
    const [empty] = empties();
    expect(empty.props.title).toBe("Nothing planned yet");
    await act(async () => empty.props.action.props.onPress());
    expect(view().props.value).toBe("month");
  });
  it("with no baby yet, says the one thing to do", async () => {
    mock.baby.state.bootstrap.children = [];
    await mount();
    const [empty] = empties();
    expect(empty.props.body).not.toMatch(/once the baby/);
    await act(async () => empty.props.action.props.onPress());
    expect(mock.push).toHaveBeenCalledWith("/child");
  });
  it("with a baby and no dates, asks for a date", async () => {
    mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1 }];
    await mount();
    const [empty] = empties();
    await act(async () => empty.props.action.props.onPress());
    expect(mock.push).toHaveBeenCalledWith({ pathname: "/child", params: { id: "baby" } });
  });
  it("after the birth, with everything off, a blank day doesn't point at buttons that aren't there", async () => {
    const off = Object.fromEntries(["breast", "bottle", "diaper", "sleep", "spit_up", "growth", "milestone"].map((id) => [id, false]));
    mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-10-25", details: { tracking: off } }];
    await mount();
    expect(empties()[0].props.body).toContain("Buttons & cards");
    expect(empties()[0].props.body).not.toContain("below");
  });
  it("doesn't call a day empty when it couldn't read the calendar", async () => {
    expecting();
    mock.events = { items: [], byDay: new Map(), failed: true, complete: true };
    await mount();
    expect(copy().join(" ")).not.toContain("Nothing on the calendar");
    mock.events = { items: [], byDay: new Map(), failed: false, complete: false };
    await act(async () => renderer!.update(<Tracker />));
    expect(copy().join(" ")).not.toContain("Nothing on the calendar");
    mock.events = { items: [], byDay: new Map(), failed: false, complete: true };
    await act(async () => renderer!.update(<Tracker />));
    expect(copy().join(" ")).toContain("Nothing on the calendar");
  });
  it("after the birth, a blank day points at the buttons below", async () => {
    await mount();
    expect(empties()[0].props.body).toBe("Tap one of the log buttons to add one.");
  });
});

it("goes straight to the day and the log once she's born, with nothing else to choose", async () => {
  mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10" }];
  await mount();
  mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, children: [{ id: "baby", name: "Mia", revision: 2, due_date: "2026-12-10", birth_date: "2026-11-04" }] } };
  await act(async () => renderer!.update(<Tracker />));
  expect(renderer!.root.findAll((n) => String(n.type) === "TrackerMonth")).toHaveLength(0);
  expect(screen().props.footer).toBeTruthy();
  expect(renderer!.root.findAll((n) => String(n.type) === "QuietRow").map((n) => n.props.title)).toEqual(["Measurements & growth", "Doctor summary", "Mia", "Care logs", "Buttons & cards"]);
});

describe("Tracker follows the trackers", () => {
  const baby = (details: object) => { mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-10-01", details }]; };
  const ids = (list: { id: string }[]) => list.map((tracker) => tracker.id);
  it("shows the four quick logs, Spit-up, Growth, and Milestones by default for a newborn", async () => {
    baby({});
    await mount();
    expect(ids(screen().props.footer.props.tiles)).toEqual(["breast", "bottle", "diaper", "sleep"]);
    expect(ids(mock.more.at(-1).shown)).toEqual(["spit_up", "growth", "milestone"]);
  });
  it("turning diapers off takes the button away and leaves the day's diapers on it", async () => {
    baby({ tracking: { diaper: false } });
    mock.care = [optimisticRecord({ id: "d", kind: "diaper", title: "Diaper", body: "", child_id: "baby", occurred_at: new Date().toISOString(), data: { type: "wet" } } as never)] as never;
    await mount();
    expect(ids(screen().props.footer.props.tiles)).toEqual(["breast", "bottle", "sleep"]);
    expect(titles().join(" ")).toContain("Diaper");
  });
  it("has what's pinned, whatever it is", async () => {
    baby({ tracking: { temperature: true, kicks: true, growth: false, milestone: false } });
    await mount();
    expect(ids(mock.more.at(-1).shown)).toEqual(["spit_up", "kicks", "temperature"]);
  });
  it("on another day, offers what she hasn't turned off, because Add only logs today", async () => {
    baby({ tracking: { medicine: false } });
    mock.params = { day: "2026-11-01", at: "1" };
    await mount();
    const shown = ids(mock.more.at(-1).shown);
    expect(shown).toContain("pumping");
    expect(shown).not.toContain("medicine");
  });
  it("holds a past day's tiles until its logs are here, so they can't move from under her finger (UI-07)", async () => {
    baby({});
    mock.params = { day: "2026-11-01", at: "1" };
    mock.unread = true;
    const tiles = () => renderer!.root.findAll((n) => n.children.includes("more-logs")).length > 0;
    try {
      await mount();
      expect(tiles()).toBe(false);
      // It couldn't be read: she can still log on it.
      mock.error = "Not now";
      await mount();
      expect(tiles()).toBe(true);
      mock.error = "";
      mock.unread = false;
      await mount();
      expect(tiles()).toBe(true);
    } finally { mock.unread = false; mock.error = ""; }
  });
  it("before the birth, its tiles follow the switches too", async () => {
    mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10", details: { tracking: { expecting_kicks: false, expecting_blood_pressure: false } } }];
    await mount();
    await act(async () => renderer!.root.findAll((n) => String(n.type) === "Segmented")[0].props.onChange("day"));
    const shown = ids(mock.more.at(-1).shown);
    expect(shown).toContain("contractions");
    expect(shown).not.toContain("kicks");
  });
});

it("moves the quick log into the page at the largest text sizes", async () => {
  mock.fontScale = 2;
  await mount();
  expect(screen().props.footer).toBeFalsy();
  expect(mock.quick.length).toBeGreaterThan(0);
});

it("describes a timeline row with what the title doesn't say", () => {
  const started = "2026-11-04T02:45:00.000Z", actions = [{ id: "s", action: "start" as const, at: started, side: "left" as const }];
  expect(timelineDetail(row("x", "feeding", started, { method: "breast", actions: [...actions,
    { id: "p", action: "pause", at: "2026-11-04T02:48:00.000Z" }] }), { now })).toBe("Feed paused");
  expect(timelineDetail(row("x", "feeding", started, { method: "breast", actions }), { now })).toBe("Feeding now");
  expect(timelineDetail(row("x", "feeding", "2026-11-03T02:45:00.000Z", { method: "breast", actions: [{ ...actions[0], at: "2026-11-03T02:45:00.000Z" }] }), { now })).toBe("Still feeding? Add when it ended");
  expect(timelineDetail(row("x", "diaper", started, { type: "dirty" }, "First black one\nsecond line"), { now })).toBe("First black one");
  expect(timelineDetail(row("x", "sleep", started, { end_at: "2026-11-04T03:45:00.000Z" }), { now })).toMatch(/to/);
});

it("says a one-line note or question once, and keeps a title that adds something", async () => {
  const label = async (record: BabyRecord) => {
    let view: ReactTestRenderer;
    await act(async () => { view = create(React.createElement(TimelineRow, { record, now })); });
    const text = view!.root.findAll((n) => String(n.type) === "Pressable")[0].props.accessibilityLabel as string;
    await act(async () => view!.unmount());
    return text;
  };
  const line = "Felt the first real hiccups today.", at = "2026-11-04T02:45:00.000Z";
  expect((await label(optimisticRecord({ id: "j", kind: "journal", title: line, body: line, child_id: null, occurred_at: at, data: {} }))).split(line)).toHaveLength(2);
  expect(await label(optimisticRecord({ id: "q", kind: "question", title: "Head down yet?", body: "Head down yet?", child_id: null, occurred_at: at, data: {} }))).not.toContain("· Head down yet?");
  expect(await label(optimisticRecord({ id: "n", kind: "journal", title: "What my doctor told me", body: "Call at 5-1-1", child_id: null, occurred_at: at, data: {} }))).toContain("What my doctor told me · Call at 5-1-1");
});

it("opens a day from the calendar, back in the Day view with its quick log", async () => {
  await mount();
  const chips = () => renderer!.root.findAll((n) => String(n.type) === "Segmented")[0];
  expect(chips().props.options.map((o: any) => o.label)).toEqual(["Day", "Calendar", "Stats"]);
  await act(async () => chips().props.onChange("month"));
  expect(screen().props.footer).toBeFalsy();
  const month = renderer!.root.findAll((n) => String(n.type) === "TrackerMonth")[0];
  expect(month.props).toMatchObject({ today: "2026-11-04", childId: "baby", birthDate: "2026-10-25" });
  await act(async () => month.props.onOpen("2026-10-26"));
  expect(chips().props.value).toBe("day");
  expect(copy().join(" ")).toContain("Oct 26");
  expect(lastQuick().pastDay).toEqual({ key: "2026-10-26", timezone: "Pacific/Guam" });
});

it("counts on the day's line only what has a button, and says nothing before the birth", async () => {
  mock.summary = { "2026-11-04": { date: "2026-11-04", feeding: { count: 4 }, diapers: { count: 3, pee: 2, poo: 1, dry: 0 }, sleep: { total_minutes: 300 }, dots: ["feeding"] } };
  mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, birth_date: "2026-10-25", details: { tracking: { diaper: false } } }];
  await mount();
  expect(copy()).toContain("4 feeds · 5\u00A0h sleep");
  expect(copy()).not.toContain("2 pee");
  await act(async () => renderer!.unmount()); renderer = undefined;
  mock.baby.state.bootstrap.children = [{ id: "baby", name: "Mia", revision: 1, due_date: "2026-12-10" }];
  await mount();
  await act(async () => target("Day")?.props.onPress());
  expect(copy()).not.toContain("feeds");
  expect(copy()).not.toContain("0\u00A0min sleep");
});

it("takes the day's line from the API, so a sleep still going adds nothing and one over midnight counts", async () => {
  mock.care = [row("open", "sleep", "2026-11-03T20:00:00.000Z")];
  mock.summary = { "2026-11-04": { date: "2026-11-04", feeding: { count: 4 }, diapers: { count: 3, pee: 2, poo: 1, dry: 0 }, sleep: { total_minutes: 300 }, dots: ["feeding"] }, "2026-11-02": { date: "2026-11-02", feeding: { count: 0 }, diapers: { count: 0, pee: 0, poo: 0, dry: 0 }, sleep: { total_minutes: 60 }, dots: ["sleep"] } };
  await mount();
  expect(copy()).toContain("4 feeds · 2 pee · 1 poo · 5\u00A0h sleep");
  expect(targets().find((n) => String(n.props.accessibilityLabel).includes("November 2"))!.props.accessibilityLabel).toContain("has entries");
});

it("lists a sleep that ran over midnight on the second day too, to change it from there", async () => {
  mock.care = [row("night", "sleep", "2026-11-03T12:00:00.000Z", { end_at: "2026-11-03T16:00:00.000Z" }), row("before", "sleep", "2026-11-03T02:00:00.000Z", { end_at: "2026-11-03T03:00:00.000Z" })];
  mock.summary = {};
  await mount();
  const rows = targets().filter((n) => n.props.accessibilityHint === "Opens this entry to change it");
  expect(rows).toHaveLength(1);
  expect(rows[0].props.accessibilityLabel).toContain("Began the day before");
  await press("Day before");
  expect(targets().filter((n) => n.props.accessibilityHint === "Opens this entry to change it")).toHaveLength(2);
});

it("shows a timer from an older build on Tracker, today only", async () => {
  await mount();
  const timers = () => renderer!.root.findAll((n) => String(n.type) === "LegacyTimer");
  expect(timers()).toHaveLength(1);
  await press("Day before");
  expect(timers()).toHaveLength(0);
});

it("only says Feeding now for the newest feed, offline too", () => {
  const started = "2026-11-04T02:30:00.000Z", older = row("old", "feeding", started, { method: "breast", state: "running", actions: [{ id: "s", action: "start", at: started, side: "left" }] }),
    newer = row("new", "feeding", "2026-11-04T02:50:00.000Z", { method: "breast", state: "running", actions: [{ id: "t", action: "start", at: "2026-11-04T02:50:00.000Z", side: "right" }] });
  expect(timelineDetail(older, { rows: [older, newer], now })).toBe("No end time");
  expect(timelineDetail(newer, { rows: [older, newer], now })).toBe("Feeding now");
});

it("writes a row's clock on the family's clock", () => {
  expect(timelineDetail(row("x", "sleep", "2026-11-04T01:00:00.000Z", { end_at: "2026-11-04T02:00:00.000Z" }), { now, timeZone: "Asia/Tokyo" })).toMatch(/^10:00.AM to 11:00.AM$/);
});

it("lists a contraction on its day, saying how long it lasted", () => {
  const started = "2026-11-04T02:45:00.000Z";
  expect(timelineDetail(optimisticRecord({ id: "c", kind: "contraction", title: "Contraction", body: "", child_id: "baby", occurred_at: started, data: { end_at: "2026-11-04T02:45:45.000Z" } }), { now })).toBe("45 sec");
});

describe("the extra logs on the timeline", () => {
  const label = (record: never) => { let view: ReactTestRenderer; act(() => { view = create(<TimelineRow record={record} timeZone="Pacific/Guam" now={new Date("2026-11-04T04:00:00.000Z")} />); }); return view!.root.findByProps({ accessibilityRole: "button" }).props.accessibilityLabel; };
  const at = "2026-11-04T02:30:00.000Z", entry = row as unknown as (id: string, kind: string, at: string, data: object, body?: string) => object;
  it("gives a log its time and says what it was", () => {
    expect(label(entry("x", "medicine", at, { name: "Vitamin D", dose: "1 mL" }) as never)).toBe("12:30 PM, Medicine · Vitamin D · 1 mL");
    expect(label({ ...entry("x", "custom", at, { label: "Note" }, "Spit up"), title: "Note" } as never)).toBe("12:30 PM, Note. Spit up");
    expect(label({ ...entry("x", "custom", at, { label: "Bath" }), title: "Bath" } as never)).toBe("12:30 PM, Bath");
  });
  it("shows what she typed about herself, with no reading of it", () => {
    expect(label({ ...entry("x", "custom", at, { label: "Blood pressure" }), title: "118/76", child_id: null } as never)).toBe("12:30 PM, Blood pressure. 118/76 · For you");
    expect(label(entry("x", "custom", at, { label: "My weight", value: 145.5, unit: "lb" }) as never)).toBe("12:30 PM, My weight · 145.5 lb");
  });
  it("6: shows the reading and her note together", () => {
    expect(label({ ...entry("x", "custom", at, { label: "Blood pressure" }, "left arm"), title: "118/76", child_id: null } as never)).toBe("12:30 PM, Blood pressure. 118/76 · left arm · For you");
    expect(label({ ...entry("x", "custom", at, { label: "Vitamins and medicine" }, "with food"), title: "Prenatal", child_id: null } as never)).toBe("12:30 PM, Vitamins and medicine. Prenatal · with food · For you");
    expect(label({ ...entry("x", "custom", at, { label: "Note" }, "Spit up"), title: "Note" } as never)).toBe("12:30 PM, Note. Spit up");
    expect(label({ ...entry("x", "medicine", at, { name: "Tylenol" }, "after a feed"), title: "Tylenol" } as never)).toBe("12:30 PM, Medicine · Tylenol. after a feed");
  });
  it("keeps a custom entry's own title beside its numbers", () => {
    expect(label({ ...entry("x", "custom", at, { label: "Bath", value: 2, unit: "min" }), title: "First bath with Dad" } as never)).toBe("12:30 PM, Bath · 2 min. First bath with Dad");
  });
  it("11, 13: says whose it is when that isn't the baby on screen", () => {
    expect(label({ ...entry("x", "custom", at, { label: "Blood pressure" }), title: "118/76", child_id: null } as never)).toBe("12:30 PM, Blood pressure. 118/76 · For you");
    expect(label({ ...entry("x", "medicine", at, { name: "Tylenol" }), title: "Tylenol", child_id: null } as never)).toBe("12:30 PM, Medicine · Tylenol. From a removed profile");
    expect(label({ ...entry("x", "custom", at, { label: "Shot" }), title: "Hep B", child_id: null } as never)).toBe("Shot. Hep B · From a removed profile");
  });
  it("still gives a shot only its name, on its date", () => {
    expect(label({ ...entry("x", "custom", at, { label: "Shot" }), title: "Hep B" } as never)).toBe("Shot. Hep B");
  });
});

describe("photos on the timeline (#977)", () => {
  const at = "2026-11-04T02:30:00.000Z",
    diaper = (data: BabyRecord["data"]) => optimisticRecord({ id: "d", kind: "diaper", title: "Diaper", body: "", child_id: "baby", occurred_at: at, data }),
    mount = (element: React.ReactElement) => { let view: ReactTestRenderer; act(() => { view = create(element); }); return view!; },
    slot = (view: ReactTestRenderer) => view.root.findAll((n) => String(n.type) === "View" && n.props.style?.width === 16),
    camera = (view: ReactTestRenderer) => view.root.findAll((n) => n.props.name === "camera-outline");
  it("keeps a diaper's camera slot whether or not it has a photo, so adding one can't rewrap the row", () => {
    const bare = mount(<TimelineRow record={diaper({ type: "dirty" }) as never} now={now} />),
      shot = mount(<TimelineRow record={diaper({ type: "dirty", attachment_ids: ["p"] }) as never} now={now} />);
    expect(slot(bare)).toHaveLength(1);
    expect(camera(bare)).toHaveLength(0);
    expect(slot(shot)).toHaveLength(1);
    expect(camera(shot)).toHaveLength(1);
    expect(shot.root.findByProps({ accessibilityRole: "button" }).props.accessibilityLabel).toContain("1 photo");
    // A feed has no photos to show, and no slot for them.
    expect(slot(mount(<TimelineRow record={optimisticRecord({ id: "f", kind: "sleep", title: "Sleep", body: "", child_id: "baby", occurred_at: at, data: {} }) as never} now={now} />))).toHaveLength(0);
  });
  it("says who logged it first, then the photos, then the note, so neither is pushed past two lines", () => {
    const view = mount(<TimelineRow record={{ ...diaper({ type: "dirty", attachment_ids: ["p"] }), body: "Seedy and a bit green, more than yesterday" } as never} now={now} logged="Leon" />);
    expect(view.root.findByProps({ accessibilityRole: "button" }).props.accessibilityLabel)
      .toMatch(/Diaper · Poo\. Leon · 1 photo · Seedy and a bit green/);
  });
  it("counts a photo still waiting to upload", () => {
    const waiting = mount(<TimelineRow record={diaper({ type: "dirty" }) as never} now={now} waiting={[{ mime_type: "image/jpeg" }]} />);
    expect(waiting.root.findByProps({ accessibilityRole: "button" }).props.accessibilityLabel).toContain("1 photo");
    expect(camera(waiting)).toHaveLength(1);
  });
});

it("marks a spit-up-only day from the server and from offline care totals", async () => {
  const at = "2026-11-02T02:00:00Z", only = row("only", "spit_up", at, { type: "spit_up", size: "small" });
  mock.baby.api = { records: vi.fn(async ({ kinds }: { kinds: string[] }) => ({ items: kinds.includes("spit_up") ? [only] : [], has_more: false })) };
  mock.others = await otherDays(mock.baby, "baby", "2026-11-01", "2026-11-07", "Pacific/Guam");
  await mount();
  expect(target("Monday, November 2")?.props.accessibilityLabel).toContain("has entries");
  expect(dayTotals([only], "2026-11-02", "Pacific/Guam", now).dots).toContain("spit_up");
});

it("shows both the linked feed and the note in the timeline", () => {
  const bottle = row("bottle", "feeding", "2026-11-02T02:00:00Z");
  const spit = row("spit", "spit_up", "2026-11-02T02:10:00Z", { feed_id: bottle.id }, "After burping\nA second line");
  expect(timelineDetail(spit, { rows: [spit, bottle], timeZone: "Pacific/Guam" })).toMatch(/^After feed at .* · After burping$/);
});
