import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord } from "./models";
import { expectNothingAboveMoves } from "./expect-ui07";
import { answer, day } from "./care-stats-fixtures";
import type { CareStats } from "./care-stats";
import type { StatsView } from "./stats-choice";

const mock = vi.hoisted(() => ({ baby: null as any, width: 390, fontScale: 1, push: vi.fn(), said: vi.fn() }));
vi.mock("../components/tab-stack", () => ({ HeaderPill: "HeaderPill" }));
vi.mock("expo-router", () => ({ router: { push: mock.push }, useFocusEffect: () => undefined }));
vi.mock("@/lib/doctor-summary", () => ({ summaryMaxDays: 31 }));
vi.mock("react-native", () => ({ AccessibilityInfo: { announceForAccessibility: mock.said }, Platform: { OS: "ios" }, View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", useWindowDimensions: () => ({ width: mock.width, fontScale: mock.fontScale }), useColorScheme: () => "dark" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Path: "Path" }));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/care-stats", () => import("./care-stats"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/contractions", () => import("./contractions"));
vi.mock("@/lib/tracker", () => import("./tracker"));
const ui = vi.hoisted(() => ({ QuietRow: "QuietRow", Button: "Button", Card: "Card", Copy: "Copy", Empty: "Empty", FilterChips: "FilterChips", Icon: "Icon", Notice: "Notice", PressTarget: "PressTarget", Section: "Section", fonts: {}, tap: vi.fn(), space: { gutter: 16, card: 22 }, typeScale: { headline: { lineHeight: 23 }, footnote: { lineHeight: 19 } }, useColors: () => ({ progressFill: "#E0A894", muted: "#B5A39A", text: "#F3E9E2" }) }));
vi.mock("../components/ui", () => ui);
vi.mock("../components/date-field", () => ({ DateField: "DateField", DatePicker: "DatePicker" }));
vi.mock("../components/disclosure", () => ({ Disclosure: "Disclosure" }));
type Patterns = { all: unknown[]; read: boolean; error: string; incomplete: boolean; stale: boolean; refresh?: () => Promise<void> };
const patterns = vi.hoisted(() => ({ read: vi.fn(), care: { all: [], read: false, error: "", incomplete: false, stale: false } as Patterns }));
vi.mock("../lib/pattern-records", () => ({ usePatternRecords: (...args: unknown[]) => { patterns.read(...args); return patterns.care; } }));
import { TrackerStats } from "../components/tracker-stats";
import { clearStatsChoice } from "./stats-choice";
import { StatBars } from "../components/stat-bars";
import { StatsRangePicker } from "../components/stats-range";

type Lately = { stats?: CareStats; fetchedAt?: Date; error?: string; loading: boolean; reading?: boolean; refresh?: () => void };
const onOpen = vi.fn(), onDay = vi.fn(), now = new Date("2026-11-04T10:00:00Z"), today = "2026-11-04";
let renderer: ReactTestRenderer | undefined;
const refresh = vi.fn(), fetchedAt = new Date("2026-11-04T04:14:00Z"); // 2:14 PM in Guam.
const week7: StatsView = { unit: "week", day: null }, todayView: StatsView = { unit: "day", day: null }, month30: StatsView = { unit: "month", day: null };
async function mount(stats?: CareStats, { view = week7 as StatsView, lately = undefined as Lately | undefined, expecting = false, error = undefined as string | undefined, on = undefined as string[] | undefined, growth = false, rows = [] as never[] } = {}) {
  on ??= expecting ? ["kicks", "contractions", "feeling", "my_weight", "blood_pressure", "vitamins"] : ["breast", "bottle", "diaper", "sleep"];
  await act(async () => { renderer = create(<TrackerStats onDay={onDay} on={on} answer={{ stats, fetchedAt, error, loading: !stats && !error, refresh }} view={view} lately={lately} today={today} childId="baby" now={now} growth={growth} rows={rows} />); });
}
const flat = () => JSON.stringify(renderer!.toJSON()).replace(/\u00A0/g, " ");
const bars = () => renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityHint === "Shows this day's totals" || n.props.accessibilityHint === "Opens this day");
const feeds = (count: number) => ({ feeding: { ...day("x").feeding, count } });
const week = () => [...["10-29", "10-30", "10-31", "11-01", "11-02", "11-03"].map((d) => day(`2026-${d}`)), day(today, true)];

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); clearStatsChoice(); vi.spyOn(console, "error").mockImplementation(() => undefined);
  mock.push.mockClear(); onOpen.mockClear(); onDay.mockClear(); refresh.mockClear(); mock.width = 390; mock.fontScale = 1; patterns.read.mockClear();
  patterns.care = { all: [], read: false, error: "", incomplete: false, stale: false };
  mock.baby = { state: { ...emptyState(), bootstrap: { generation: 1, active: true, ai_available: false, children: [], profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false } } } };
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Diaper colors", () => {
  it("sums every color on one line, with the ones to tell a pediatrician about first", async () => {
    await mount(answer([
      day("2026-11-02", false, { diapers: { count: 20, pee: 0, poo: 20, dry: 0, color_counts: { yellow: 15, green: 4, brown: 1 } } }),
      day("2026-11-03", false, { diapers: { count: 5, pee: 0, poo: 5, dry: 0, color_counts: { yellow: 3, green: 1, white: 1 } } }),
    ]));
    const title = renderer!.root.find((n) => String(n.type) === "Copy" && n.props.children === "Diaper colors");
    expect(title.parent!.children.map((n) => (typeof n === "string" ? n : n.props.children)).slice(1, 2)).toEqual(["White 1 · Yellow 18 · Green 5 · Brown 1"]);
    // Each day's marks wait behind "By day", and the colors aren't said twice under the poo link.
    expect(renderer!.root.find((n) => String(n.type) === "Disclosure").props.title).toBe("By day");
    expect(flat()).not.toContain("Color · ");
  });
  it("shows one row per day with one mark per counted color, spoken counts, and the static note", async () => {
    await mount(answer([
      day("2026-11-02", false, { diapers: { count: 0, pee: 0, poo: 0, dry: 0, color_counts: {} } }),
      day("2026-11-03", false, { diapers: { count: 4, pee: 0, poo: 4, dry: 0, color_counts: { yellow: 2, green: 1 } } }),
      day(today, true, { diapers: { count: 1, pee: 0, poo: 1, dry: 0, color_counts: { black: 1 } } }),
    ]));
    const title = renderer!.root.find((n) => String(n.type) === "Copy" && n.props.children === "Diaper colors");
    const history = renderer!.root.find((n) => String(n.type) === "Disclosure");
    const rows = history.findAll((n) => String(n.type) === "View" && n.props.accessible);
    const monday = new Date(2026, 10, 2).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    const tuesday = new Date(2026, 10, 3).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    const wednesday = new Date(2026, 10, 4).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    expect(rows.map((row) => row.props.accessibilityLabel)).toEqual([
      `${monday}: No colors logged`, `${tuesday}: 1 green, 2 yellow`, `${wednesday}: 1 black`,
    ]);
    const marks = (row: typeof rows[number]) => row.findAll((n) => String(n.type) === "View" && n.props.style?.backgroundColor);
    expect(marks(rows[0])).toHaveLength(0);
    expect(marks(rows[1]).map((mark) => mark.props.style.backgroundColor)).toEqual(["#5E6B38", "#D8AE3F", "#D8AE3F"]);
    expect(marks(rows[2]).map((mark) => mark.props.style)).toEqual([
      expect.objectContaining({ backgroundColor: "#1A1512", borderColor: "#B5A39A", borderWidth: 1 }),
    ]);
    expect(title.parent!.children[2]).toMatchObject({ props: {
      children: "Tell your pediatrician about white or very pale stools (log as White), red stools, or stools still black after the first few days.",
    } });
  });
});

describe("with little or nothing logged", () => {
  it("says nothing's there, with no charts, when nothing was logged", async () => {
    await mount(answer(week()));
    expect(renderer!.root.findAll((n) => String(n.type) === "Empty")).toHaveLength(1);
    expect(renderer!.root.findAll((n) => String(n.type) === "Svg")).toHaveLength(0);
  });
  it("one feed today gives the count, no average, and a dash on the days with nothing", async () => {
    const days = week(); days[6] = day(today, true, feeds(1));
    const stats = answer(days); stats.feeding.average_per_day = null; stats.feeding.days_logged = 0; stats.feeding.days_total = 6;
    await mount(stats);
    expect(flat()).toContain("starts after a full day is logged");
    const labels = bars().map((bar) => bar.props.accessibilityLabel);
    expect(labels[0]).toContain("Nothing logged");
    expect(labels[6]).toContain("1 feed.");
    expect(flat()).toContain("–");
  });
  it("offline with no numbers yet, says so plainly instead of drawing any, and can try again", async () => {
    await mount(undefined, { error: "You're offline." });
    const empty = renderer!.root.findAll((n) => String(n.type) === "Empty");
    expect(empty).toHaveLength(1);
    expect(empty[0].props.body).toContain("You're offline.");
    expect(renderer!.root.findAll((n) => String(n.type) === "Svg")).toHaveLength(0);
    await act(async () => empty[0].props.action.props.onPress());
    expect(refresh).toHaveBeenCalled();
  });
  it("keeps an earlier read's numbers when a new one fails, and says when they're from", async () => {
    const days = week(); days[5] = day("2026-11-03", false, feeds(9));
    await mount(answer(days), { error: "You're offline." });
    expect(flat()).toMatch(/Showing numbers from 2:14\sPM\./);
    expect(flat()).toContain("9 feeds");
    expect(flat()).not.toContain("You're offline.");
  });
});

describe("the doctor summary, one tap away", () => {
  const pill = () => renderer!.root.findAll((n) => String(n.type) === "QuietRow").find((n) => n.props.title === "Doctor summary")!;
  it("opens on the same days and baby", async () => {
    mock.push.mockClear();
    await mount(answer(week()));
    await act(async () => pill().props.onPress());
    expect(mock.push).toHaveBeenCalledWith({ pathname: "/doctor-summary", params: { child: "baby", from: "2026-10-29", to: today } });
  });
  it("leaves the dates to her when the range won't fit a page", async () => {
    mock.push.mockClear();
    await mount(answer(Array.from({ length: 40 }, (_, n) => day(`2026-09-${String(n % 30 + 1).padStart(2, "0")}`))));
    await act(async () => pill().props.onPress());
    expect(mock.push).toHaveBeenCalledWith({ pathname: "/doctor-summary", params: { child: "baby" } });
  });
});

describe("the rules for honest numbers", () => {
  const filled = () => { const days = week(); days[5] = day("2026-11-03", false, { ...feeds(9), diapers: { count: 6, pee: 5, poo: 2, dry: 0 } }); const stats = answer(days);
    stats.feeding.average_per_day = 9; stats.feeding.days_logged = 6; stats.feeding.days_total = 7; return stats; };
  it("says how many logged days an average rests on", async () => {
    await mount(filled());
    expect(flat()).toContain("avg without today (6 of 7 days)");
    expect(flat()).toContain("The paler bar is today so far");
  });
  it("names each per-day tile for VoiceOver, and keeps section titles headings beside their View all button", async () => {
    const stats = filled();
    stats.diapers.average_per_day = 6; stats.diapers.days_logged = 6; stats.diapers.days_total = 7;
    stats.sleep = { ...stats.sleep, total_minutes: 600, average_minutes_per_day: 600, days_logged: 1, days_total: 7 };
    await mount(stats);
    const labels = renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityRole === "button")
      .map((n) => String(n.props.accessibilityLabel).replace(/\u00A0/g, " "));
    expect(labels.filter((l) => l.startsWith("Per day"))).toEqual([]);
    expect(labels).toContain("Feeds per day: 9. 9 in all with today, average without today (6 of 7 days)");
    expect(labels).toContain("All diapers per day: 6, average without today (6 of 7 days)");
    expect(labels.find((l) => l.startsWith("Sleep per day: "))).toMatch(/^Sleep per day: 10/);
    // Visible text stays short. Diapers say "All per day", apart from At a glance's wet diapers.
    expect(renderer!.root.findAll((n) => String(n.type) === "Copy" && n.props.children === "Per day").length).toBe(1);
    expect(renderer!.root.findAll((n) => String(n.type) === "Copy" && n.props.children === "All per day").length).toBe(1);
    for (const title of ["Feeding", "Diapers", "Sleep"]) {
      const heading = renderer!.root.find((n) => String(n.type) === "Copy" && n.props.kind === "heading" && n.props.children === title);
      const row = heading.parent!;
      // The row isn't one accessibility element, so the title (a header in Copy) is announced as a heading.
      expect(row.props.accessible).toBe(false);
      expect(row.props.focusable).toBe(false);
      expect(row.props.importantForAccessibility).toBe("no");
      expect(row.props.accessibilityRole).toBeUndefined();
      const button = row.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === `View all ${title}`);
      expect(button).toHaveLength(1);
      expect(button[0].props.accessibilityRole).toBe("button");
      mock.push.mockClear(); row.props.onPress();
      expect(mock.push).toHaveBeenCalledTimes(1);
      mock.push.mockClear(); button[0].props.onPress();
      expect(mock.push).toHaveBeenCalledTimes(1);
    }
  });
  it("on one day, names the sleep total for VoiceOver while it shows Total", async () => {
    const stats = answer([day("2026-11-03", true, feeds(2)), day(today, true, feeds(3))], "24h");
    stats.sleep = { ...stats.sleep, total_minutes: 300 };
    await mount(stats, { view: todayView });
    const tile = renderer!.root.find((n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel).startsWith("Total sleep: "));
    expect(tile.props.accessibilityLabel.replace(/\u00A0/g, " ")).toBe("Total sleep: 5 h");
    expect(tile.findAll((n) => String(n.type) === "Copy" && n.props.children === "Total")).toHaveLength(1);
  });
  it("one day shows no daily averages", async () => {
    const stats = answer([day("2026-11-03", true, feeds(2)), day(today, true, feeds(3))], "24h");
    await mount(stats, { view: todayView });
    expect(flat()).not.toContain("based on");
    expect(flat()).not.toContain("paler");
    expect(flat()).toContain("Today so far");
  });
  it("never passes judgment on anything it shows", async () => {
    await mount(filled());
    expect(flat().toLowerCase()).not.toMatch(/normal|abnormal|too (few|many|low|high)|healthy|concern/);
  });
  it("draws each diaper bar as tall as its count, and says how a diaper with both is drawn", async () => {
    const days = week();
    days[4] = day("2026-11-02", false, { diapers: { count: 8, pee: 8, poo: 3, dry: 0 } });
    days[5] = day("2026-11-03", false, { diapers: { count: 8, pee: 6, poo: 4, dry: 0 } });
    await mount(answer(days));
    const chart = renderer!.root.findAllByType(StatBars).find((n) => n.props.bars.some((bar: { spoken: string }) => bar.spoken.includes("diaper")))!;
    const heights = chart.props.bars.filter((bar: { cap: string }) => bar.cap === "8").map((bar: { values: number[] }) => bar.values.reduce((a, b) => a + b, 0));
    expect(heights).toEqual([8, 8]);
    expect(flat()).toContain("A diaper with both is drawn as poo, so each bar matches its number.");
    expect(flat()).not.toContain("counts it once");
  });
  const queued = (id: string, occurred_at: string, changes = {}) => ({ id: `m${id}`, generation: 1, type: "save", files: [], record: { id, kind: "feeding", title: "", body: "", child_id: "baby", occurred_at, data: {}, ...changes } });
  const line = () => flat().match(/Showing numbers[^"]*/)?.[0];
  const barFor = (date: string) => bars().find((bar) => String(bar.props.accessibilityLabel).includes(date))!.props.accessibilityLabel;
  const range = (stats: CareStats) => { stats.range.start = "2026-10-28T14:00:00.000Z"; return stats; }; // Midnight on Oct 29 in Guam.
  it("shows only the API's numbers with a queued feed, and how many are waiting", async () => {
    mock.baby.state.outbox = [queued("f", "2026-11-03T02:00:00Z"), queued("g", "2026-11-03T03:00:00Z"), queued("h", "2026-11-02T03:00:00Z")];
    await mount(range(filled()));
    expect(barFor("November 3")).toContain("9 feeds");
    expect(line()).toMatch(/^Showing numbers from 2:14\sPM\. 3 entries are still waiting to sync\.$/);
  });
  it("a saved feed whose answer was lost, still queued, isn't counted twice", async () => {
    // The API has it among the nine; this phone hasn't heard.
    mock.baby.state.outbox = [queued("f", "2026-11-03T02:00:00Z")];
    mock.baby.state.records = [];
    await mount(range(filled()));
    expect(barFor("November 3")).toContain("9 feeds");
    expect(line()).toContain("1 entry is still waiting");
  });
  it("a queued correction leaves the API's number standing until it arrives", async () => {
    const held = { id: "d", kind: "diaper", title: "", body: "", child_id: "baby", occurred_at: "2026-11-03T02:00:00Z", data: { type: "wet" }, revision: 1, created_at: "", updated_at: "" };
    mock.baby.state.records = [held];
    mock.baby.state.outbox = [queued("d", held.occurred_at, { kind: "diaper", data: { type: "dirty" }, revision: 1 })];
    await mount(range(filled()));
    expect(bars().some((bar) => String(bar.props.accessibilityLabel).includes("November 3. 6 diapers: 4 pee only, 1 poo only, 1 with both, 0 dry"))).toBe(true);
    expect(line()).toContain("1 entry is still waiting");
  });
  it("says nothing about a queued entry outside the stated days", async () => {
    mock.baby.state.outbox = [queued("f", "2026-10-01T02:00:00Z")];
    await mount(range(filled()));
    expect(line()).toBeUndefined();
  });
  it("has no line when it's fresh and nothing is waiting", async () => {
    await mount(range(filled()));
    expect(line()).toBeUndefined();
  });
  it("won't say nothing was logged while her first logs are still on the phone", async () => {
    mock.baby.state.outbox = [queued("f", "2026-11-03T02:00:00Z")];
    await mount(range(answer(week())));
    const empty = renderer!.root.findAll((n) => String(n.type) === "Empty");
    expect(empty[0].props.title).not.toContain("Nothing logged");
    expect(line()).toContain("1 entry is still waiting");
  });
});

describe("what the charts do", () => {
  it("opens the day of the bar tapped", async () => {
    const days = week(); days[2] = day("2026-10-31", false, feeds(4));
    const result = answer(days); result.range.start = "2026-10-29T00:00:00+10:00";
    await mount(result);
    await act(async () => bars().find((bar) => String(bar.props.accessibilityLabel).includes("October 31"))!.props.onPress());
    // That day's totals, not a list to count up.
    expect(onDay).toHaveBeenCalledWith("2026-10-31", null);
    expect(mock.push).not.toHaveBeenCalled();
    expect(flat()).toContain("Feeds by day · tap a day for its totals");
  });
  it("speaks each diaper day in words", async () => {
    const days = week(); days[5] = day("2026-11-03", false, { diapers: { count: 4, pee: 3, poo: 2, dry: 0 } });
    await mount(answer(days));
    expect(bars().some((bar) => String(bar.props.accessibilityLabel).includes("4 diapers: 2 pee only, 1 poo only, 1 with both, 0 dry"))).toBe(true);
  });
  it("gives contractions and kicks their own sections before the birth, and leaves empty care out", async () => {
    const days = week(); days[5] = day("2026-11-03", false, { contractions: { count: 2, timed: 2, average_seconds: 45 }, kicks: { sessions: 1, movements: 7 } });
    const stats = answer(days); stats.contractions = { count: 2, timed: 2, average_seconds: 45 }; stats.kicks = { sessions: 1, movements: 7 };
    await mount(stats, { expecting: true });
    const titles = renderer!.root.findAll((n) => n.props.accessibilityLabel?.startsWith?.("View all ")).map((n) => n.props.accessibilityLabel.slice(9));
    expect(titles).toEqual(["Contractions", "Kicks"]);
    expect(flat()).toContain("45 sec");
  });
  const slotWidth = async (fontScale: number) => {
    mock.fontScale = fontScale;
    const data = [{ key: "2026-11-03", labels: ["Tue", "Nov 3"] as [string, string], values: [3], cap: "3", spoken: "x", partial: false }];
    await act(async () => { renderer = create(<StatBars bars={data} colors={["#000"]} onOpen={onOpen} />); });
    const width = bars()[0].props.style({ pressed: false }).width;
    await act(async () => renderer!.unmount());
    return width;
  };
  it("keeps every bar a 44pt target, and widens its slot so large text never collides", async () => {
    expect(await slotWidth(1)).toBe(44);
    expect(await slotWidth(1.8)).toBe(79);
    // Chart labels stop growing at twice their size, and so does the slot.
    expect(await slotWidth(3)).toBe(88);
  });
});

it("leaves being offline to the one calm line above, and says only where the numbers come from", async () => {
  await mount(undefined, { error: "Something else went wrong." });
  expect(renderer!.root.findAll((n) => String(n.type) === "Empty")[0].props.body).toContain("Something else went wrong.");
  await act(async () => renderer!.unmount());
  mock.baby.unreachable = true;
  await mount(undefined, { error: "Could not connect. You're offline." });
  const empty = renderer!.root.findAll((n) => String(n.type) === "Empty")[0];
  expect(empty.props.body).toBe("Stats come from Håfa, so they’ll show here once it can be reached.");
  mock.baby.unreachable = false;
});

it("has one Doctor summary, reachable before any numbers have loaded", async () => {
  await mount(undefined, { error: "You're offline." });
  expect(renderer!.root.findAll((n) => String(n.type) === "QuietRow").filter((n) => n.props.title === "Doctor summary")).toHaveLength(1);
  await act(async () => renderer!.root.findAll((n) => String(n.type) === "QuietRow")[0].props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/doctor-summary", params: { child: "baby" } });
});

describe("following the stage", () => {
  const sections = () => renderer!.root.findAll((n) => n.props.accessibilityLabel?.startsWith?.("View all ")).map((n) => n.props.accessibilityLabel.slice(9));
  const empty = () => renderer!.root.findAll((n) => String(n.type) === "Empty")[0];
  const logged = (over: Partial<ReturnType<typeof day>> = {}) => { const days = week(); days[5] = day("2026-11-03", false, over); return days; };
  const kicked = () => { const stats = answer(logged({ kicks: { sessions: 2, movements: 21 } } as never)); stats.kicks = { sessions: 2, movements: 21 }; return stats; };
  const own = (stats: CareStats) => { stats.days = stats.days.map((one) => ({ ...one, own: { count: one.date === "2026-11-03" ? 3 : 0 } }));
    stats.own = { count: 3, logs: [{ label: "My weight", count: 2, latest_title: "My weight", latest_value: 152, latest_unit: "lb", latest_at: "2026-11-03T10:00:00+10:00" }, { label: "Blood pressure", count: 1, latest_title: "118/76", latest_at: "2026-11-03T09:00:00+10:00" }] };
    return stats; };

  it("expecting, a blank range talks about what she can log now", async () => {
    await mount(answer(week()), { expecting: true });
    expect(empty().props.body).toMatch(/kicks, contractions and your own logs/i);
    expect(empty().props.body).not.toMatch(/feeds|diapers|sleep/i);
  });
  it("expecting, with kicks switched off, doesn't promise them", async () => {
    await mount(answer(week()), { expecting: true, on: ["contractions", "my_weight"] });
    expect(empty().props.body).not.toMatch(/kicks/i);
    expect(empty().props.body).toMatch(/contractions and your own logs/i);
  });
  it("after the birth, a blank range follows Buttons & cards", async () => {
    await mount(answer(week()), { on: ["breast", "sleep"] });
    expect(empty().props.body).toMatch(/feeds and sleep/i);
    expect(empty().props.body).not.toMatch(/diapers/i);
  });
  it("with nothing switched on, a blank range still reads well", async () => {
    await mount(answer(week()), { on: [] });
    expect(empty().props.body).toBe("What you log will add up here.");
  });
  it("says it of today when that's the day shown", async () => {
    await mount(answer(week()), { view: todayView });
    expect(empty().props.title).toBe("Nothing logged today yet");
  });
  it("expecting, shows what's logged and names what isn't, with no empty charts", async () => {
    await mount(kicked(), { expecting: true });
    expect(sections()).toEqual(["Kicks"]);
    const words = renderer!.root.findAll((n) => String(n.type) === "Copy").flatMap((n) => n.children).join(" ");
    expect(words).toContain("Nothing logged in these days: contractions and your own logs.");
  });
  it("after the birth, a tracker she's switched off with no logs is gone, and one with logs stays", async () => {
    const days = logged({ ...feeds(2) }), stats = answer(days); stats.feeding.count = 2;
    await mount(stats, { on: ["breast", "sleep"] });
    expect(sections()).toEqual(["Feeding"]);
    const words = renderer!.root.findAll((n) => String(n.type) === "Copy").flatMap((n) => n.children).join(" ");
    expect(words).toContain("Nothing logged in these days: sleep.");
    expect(words).not.toContain("diapers");
    await act(async () => renderer!.unmount());
    await mount(stats, { on: ["sleep"] });
    expect(sections()).toEqual(["Feeding"]);
  });
  it("shows her own logs: how many, and the newest exactly as she typed it", async () => {
    await mount(own(answer(logged())), { expecting: true });
    expect(sections()).toEqual(["Your logs"]);
    const words = renderer!.root.findAll((n) => String(n.type) === "Copy" || String(n.type) === "Text").flatMap((n) => n.children).join(" ");
    expect(words).toContain("152 lb");
    expect(words).toContain("118/76");
    expect(words).toContain("My weight");
    expect(words).toContain("2 entries");
  });
  it("lists her logs in the app's own order, and a bar still opens its day", async () => {
    const stats = own(answer(logged()));
    await mount(stats, { expecting: true });
    const labels = renderer!.root.findAll((n) => n.props.accessibilityLabel?.startsWith?.("My weight") || n.props.accessibilityLabel?.startsWith?.("Blood pressure")).map((n) => n.props.accessibilityLabel);
    expect(labels[0]).toContain("My weight");
    const bar = bars().find((n) => String(n.props.accessibilityLabel).includes("3 entries"))!;
    await act(async () => bar.props.onPress());
    expect(onDay).toHaveBeenCalledWith("2026-11-03", null);
  });
  it("never reads a number she typed", async () => {
    const stats = own(answer(logged())); stats.own!.logs[1].latest_title = "190/120";
    await mount(stats, { expecting: true });
    const words = renderer!.root.findAll((n) => String(n.type) === "Copy" || String(n.type) === "Text").flatMap((n) => n.children).join(" ").toLowerCase();
    expect(words).toContain("190/120");
    for (const word of ["high", "low", "normal", "range", "elevated", "healthy", "concern"]) expect(words).not.toContain(word);
  });
  it("shows nothing of hers from an API that hasn't sent any, and doesn't crash", async () => {
    await mount(kicked(), { expecting: true });
    expect(sections()).not.toContain("Your logs");
  });
  it("counts her queued log as waiting, whichever baby is on screen", async () => {
    mock.baby.state.outbox = [{ id: "m", generation: 1, type: "save", files: [], record: { id: "w", kind: "custom", title: "152 lb", body: "", child_id: null, occurred_at: "2026-11-03T12:00:00.000Z", data: { label: "My weight" } } }];
    await mount(answer(week()), { expecting: true });
    expect(empty().props.title).toBe("Nothing has reached Håfa yet");
  });
});

describe("Bottles", () => {
  const legends = () => renderer!.root.findAll((n) => n.props.items !== undefined && typeof n.type === "function" && n.type.name === "Legend").map((n) => n.props.items);
  it("splits formula from breast milk beside the sides, in any range", async () => {
    for (const view of [todayView, week7, month30]) {
      const stats = answer(week()); Object.assign(stats.feeding, { count: 4, left: 1, bottle_count: 3, bottle_oz: 5, bottle_ml: 60,
        bottle_contents: { formula: { count: 2, ml: 0, oz: 5 }, breast_milk: { count: 1, ml: 60, oz: 0 } } });
      await mount(stats, { view });
      // Most of the milk was in oz, so every amount is in oz, with the mL as logged in brackets.
      expect(legends().map((items) => items.map((item: string) => item.replace(/\u00A0/g, " ")))).toContainEqual(["Formula 2 · 5 oz", "Breast milk 1 · about 2 oz (60 mL)"]);
      expect(renderer!.root.findAll((n) => n.props.label === "Formula 2 bottles, 5 ounces; Breast milk 1 bottle, about 2 ounces, or 60 milliliters")).not.toHaveLength(0);
      expect(flat()).toContain("3 bottles: about 7 oz (210 mL)");
      expect(flat()).not.toMatch(/\d oz and \d|\d mL and \d/);
      expect(renderer!.root.findAll((n) => typeof n.type === "string" && n.props.accessibilityLabel === "3 bottles: about 7 ounces, or 210 milliliters")).toHaveLength(1);
      expect(flat().split("so totals count 1 oz as about 30 mL").length - 1).toBe(1);
      await act(async () => renderer?.unmount()); renderer = undefined;
    }
  });
  it("draws milk by day in one unit, beside the feed counts, and says which days had no bottle", async () => {
    const days = week(), fed = (ml: number, oz = 0) => ({ feeding: { ...day("x").feeding, count: 6, bottle_ml: ml, bottle_oz: oz } });
    days[4] = day("2026-11-02", false, fed(1120)); days[5] = day("2026-11-03", false, fed(560, 2)); days[6] = day(today, true, feeds(1));
    const stats = answer(days); Object.assign(stats.feeding, { bottle_count: 9, bottle_ml: 1680, bottle_oz: 2 });
    await mount(stats);
    const [milk, counts] = renderer!.root.findAllByType(StatBars).map((chart) => chart.props.bars);
    expect(milk.slice(4).map((bar: { cap: string; values: number[] }) => [bar.cap, bar.values[0]])).toEqual([["1,120", 1120], ["620", 620], ["–", 0]]);
    expect(milk[4].spoken).toContain("1,120 milliliters in bottles");
    expect(milk[6].spoken).toContain("No bottle amounts");
    expect(counts.slice(4).map((bar: { cap: string }) => bar.cap)).toEqual(["6", "6", "1"]);
    expect(flat()).toContain("Milk in bottles, mL, by day · tap a day for its totals");
  });
  it("leaves it out for an older API, and for bottles that never said", async () => {
    const stats = answer(week()); Object.assign(stats.feeding, { count: 2, bottle_count: 2, bottle_oz: 4 });
    await mount(stats);
    expect(flat()).not.toContain("Formula");
    expect(flat()).toContain("2 bottles: 4 oz");
    expect(flat()).not.toContain("so totals count");
  });
});

it("opens all diapers or just poo for this baby and the exact rolling window, with readable color and texture counts", async () => {
  const stats = answer([day(today, true, { diapers: { count: 3, poo: 2, pee: 2, dry: 0, color_counts: { yellow: 2 }, texture_counts: { seedy: 1 } } })], "24h");
  await mount(stats, { view: todayView });
  expect(flat()).toContain("Yellow 2");
  expect(flat()).toContain("Seedy 1");
  const buttons = renderer!.root.findAll(n => String(n.type) === "Pressable");
  buttons.find(n => n.props.accessibilityLabel === "View all Diapers")!.props.onPress();
  const params = { kind: "diaper", child: "baby", start: "2026-11-03T10:00:00.000Z", end: "2026-11-04T10:00:00.000Z" };
  expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/stat-details", params });
  const total = buttons.find(n => n.props.accessibilityLabel === "Diapers: 3")!;
  expect(total.props.accessibilityRole).toBe("button");
  mock.push.mockClear();
  total.props.onPress();
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/stat-details", params });
  renderer!.root.find(n => String(n.type) === "Copy" && n.props.children === "View poo entries (2) ›").parent!.props.onPress();
  expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/stat-details", params: { ...params, filter: "Poo" } });
});

it("opens comparisons and growth for the child on Stats even before totals arrive", async () => {
  await act(async () => {
    renderer = create(<TrackerStats onDay={onDay} growth on={["diaper"]} answer={{ loading: true, refresh }} view={week7}
      today={today} childId="shown" now={now} />);
  });
  const links = renderer!.root.findAll(n => String(n.type) === "QuietRow");
  for (const [title, pathname] of [["Daily patterns", "/daily-patterns"], ["Compare days", "/care-trends"], ["Measurements & growth", "/growth"]]) {
    links.find(n => n.props.title === title)!.props.onPress();
    expect(mock.push).toHaveBeenLastCalledWith({ pathname, params: { child: "shown" } });
  }
});

describe("Growth in Stats, after the day's numbers", () => {
  const child = { id: "baby", name: "Juniper", birth_date: "2026-10-15", revision: 1 };
  const stats = answer([{ ...day(today), ...feeds(2) }]);
  function reading(id: string, date: string, data: BabyRecord["data"], child_id = child.id): BabyRecord {
    const at = `${date}T03:00:00Z`;
    return { id, kind: "growth", title: "Growth", body: "", child_id, occurred_at: at, data, revision: 1, created_at: at, updated_at: at };
  }
  const previous = reading("previous", "2026-10-28", { weight: 8, weight_unit: "lb", length: 50, length_unit: "cm", head: 35.56, head_unit: "cm" });
  const latest = reading("latest", "2026-11-03", { weight: 8.375, weight_unit: "lb", length: 53.34, length_unit: "cm", head: 13.9, head_unit: "in" });
  const care = (all: BabyRecord[] = [], read = true) => ({ all, read, answer: null, error: "", incomplete: false, stale: false });
  const screen = (growthCare = care(), growth = true) => <TrackerStats onDay={onDay} answer={{ stats, loading: false, refresh }} view={week7}
    today={today} childId={child.id} on={[]} now={now} growth={growth} growthCare={growthCare} />;
  const render = async (growthCare = care(), growth = true) => {
    await act(async () => { renderer = create(screen(growthCare, growth)); });
  };
  const add = () => renderer!.root.find((node) => String(node.type) === "Button" && node.props.title === "Add a measurement");
  const openGrowth = () => renderer!.root.findByProps({ accessibilityLabel: "View all Growth" });

  beforeEach(() => {
    mock.baby.state.bootstrap.children = [child];
    mock.baby.records = [];
    mock.baby.units = "us";
  });

  it.each([
    ["us", "8 lb 6 oz", "+6 oz", "21 in", "+1.3 in", "13.9 in", "−0.1 in"],
    ["metric", "3,799 g", "+170 g", "53.3 cm", "+3.3 cm", "35.3 cm", "−0.3 cm"],
  ])("reads the latest two of each measure in %s even outside the care range", async (units, weight, weightChange, length, lengthChange, head, headChange) => {
    mock.baby.units = units;
    const newerWeightOnly = reading("weight only", today, { weight: 8.375, weight_unit: "lb" });
    await render(care([latest, newerWeightOnly, previous]));
    expect(flat()).toContain(`Weight, ${weight}, Nov 4 · No change since Nov 3`);
    expect(flat()).toContain(`Length, ${length}, Nov 3 · ${lengthChange} since Oct 28`);
    expect(flat()).toContain(`Head circumference, ${head}, Nov 3 · ${headChange} since Oct 28`);
    await act(async () => renderer!.update(screen(care([latest, previous]))));
    expect(flat()).toContain(`Weight, ${weight}, Nov 3 · ${weightChange} since Oct 28`);
  });

  it("uses profile birth readings once, and leaves the comparison off for single readings", async () => {
    mock.baby.state.bootstrap.children = [{ ...child, details: { weight_at_birth_g: 3500, length_at_birth_cm: 50 } }];
    mock.baby.units = "metric";
    await render();
    expect(flat()).toContain("Weight, 3,500 g, Oct 15");
    expect(flat()).toContain("Length, 50 cm, Oct 15");
    expect(flat()).not.toContain("since Oct 15");
    await act(async () => renderer!.update(screen(care([latest]))));
    expect(flat()).toContain("Weight, 3,799 g, Nov 3 · +299 g since Oct 15");
    expect(flat()).toContain('"accessibilityLabel":"Head circumference, 35.3 cm, Nov 3"');
    const loggedBirth = reading("birth", child.birth_date, { weight: 3.55, weight_unit: "kg" });
    await act(async () => renderer!.update(screen(care([loggedBirth]))));
    expect(flat()).toContain('"accessibilityLabel":"Weight, 3,550 g, Oct 15"');
    expect(flat()).not.toContain("since Oct 15");
  });

  it.each([[8.25, "Up 2 oz"], [8.375, "No change"]])("compares two readings on the same day with %s lb first", async (weight, change) => {
    const morning = reading("morning", "2026-11-03", { weight, weight_unit: "lb" });
    const evening = { ...latest, occurred_at: "2026-11-03T08:00:00Z" };
    await render(care([morning, evening]));
    expect(flat()).toContain(`Weight, 8 lb 6 oz, Nov 3 · ${change} on the same day`);
  });

  it.each([[8.374, "Up"], [8.376, "Down"]])("describes a sub-precision change from %s lb", async (weight, direction) => {
    await render(care([latest, { ...previous, data: { weight, weight_unit: "lb" } }]));
    expect(flat()).toContain(`Nov 3 · ${direction} less than 0.1 oz since Oct 28`);
    expect(flat()).not.toMatch(/[+−-]0 oz/);
  });

  it("keeps available readings through a partial result and shows unavailable when there are none", async () => {
    const weightOnly = { ...latest, data: { weight: 8.375, weight_unit: "lb" } };
    await render({ ...care([weightOnly]), incomplete: true });
    expect(flat()).toContain("Weight, 8 lb 6 oz, Nov 3");
    expect(flat()).toContain("Length, Not recorded");
    expect(flat()).toContain("Head circumference, Not recorded");
    expect(flat()).toContain("Some measurements may be missing.");
    await act(async () => renderer!.update(screen({ ...care([], false), error: "offline" })));
    expect(flat()).toContain("Measurements are unavailable right now.");
    expect(flat()).not.toMatch(/Loading measurements|No measurements yet/);
    expect(add()).toBeDefined();
  });

  it("recalculates after editing and deleting the latest reading", async () => {
    await render(care([previous, latest]));
    expect(flat()).toContain("Weight, 8 lb 6 oz, Nov 3 · +6 oz since Oct 28");
    const edited = { ...latest, revision: 2, data: { weight: 8.5, weight_unit: "lb" } };
    await act(async () => renderer!.update(screen(care([previous, edited]))));
    expect(flat()).toContain("Weight, 8 lb 8 oz, Nov 3 · +8 oz since Oct 28");
    expect(flat()).toContain('"accessibilityLabel":"Length, 19.7 in, Oct 28"');
    await act(async () => renderer!.update(screen(care([previous]))));
    expect(flat()).toContain('"accessibilityLabel":"Weight, 8 lb 0 oz, Oct 28"');
    expect(flat()).not.toContain("Nov 3 ·");
  });

  it("opens a caregiver's Growth and existing add sheet for the child on Stats", async () => {
    mock.baby.state.bootstrap.spaces = [{ id: "family", kind: "family", role: "caregiver", generation: 1, access_version: 1 }];
    mock.baby.state.bootstrap.children = [{ ...child, space_id: "family" }, { ...child, id: "sibling", space_id: "family" }];
    mock.baby.state.selectedChild = "sibling";
    const other = reading("sibling reading", today, { weight: 19, weight_unit: "lb" }, "sibling");
    const future = reading("future", "2026-11-09", { weight: 21, weight_unit: "lb" });
    await render(care([other, future, latest]));
    expect(flat()).toContain("Weight, 8 lb 6 oz, Nov 3");
    expect(flat()).not.toMatch(/19 lb|21 lb/);
    openGrowth().props.onPress();
    const readingButton = renderer!.root.findByProps({ accessibilityLabel: "Weight, 8 lb 6 oz, Nov 3" });
    readingButton.props.onPress();
    expect(mock.push.mock.calls).toEqual(Array(2).fill([{ pathname: "/growth", params: { child: child.id } }]));
    add().props.onPress();
    expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/log/[tracker]", params: { tracker: "growth", child: child.id } });
  });

  it("shows a calm empty line and Add a measurement, and hides Growth before birth", async () => {
    await render();
    expect(flat()).toContain("No measurements yet.");
    expect(add()).toBeDefined();
    mock.baby.state.bootstrap.children = [{ ...child, birth_date: null, due_date: "2026-12-15" }];
    await act(async () => renderer!.update(screen(care(), false)));
    expect(flat()).not.toMatch(/View all Growth|Add a measurement|growth-readings/);
  });

  it.each([[375, 1.05], [390, 1.1], [320, 2], [1280, 1]])("holds controls and allows wrapping at width %s and font scale %s", async (width, fontScale) => {
    mock.width = width;
    mock.fontScale = fontScale;
    await render(care([], false));
    expect(flat()).toContain("Loading measurements…");
    const panel = () => renderer!.root.findByProps({ testID: "growth-readings" });
    const rows = () => panel().findAllByProps({ accessibilityHint: "Opens Growth" });
    expect(rows()[0].props.style({ pressed: true }).opacity).toBe(0.6);
    const fixed = (node: ReactTestInstance) => node.props.testID === "growth-readings";
    const feeding = (root: ReactTestInstance) => root.findByProps({ accessibilityLabel: "View all Feeding" });
    const lastYear = reading("last year", "2025-12-28", { weight: 7.09375, weight_unit: "lb" });
    const secondYear = { ...child, birth_date: "2025-10-15" };
    mock.baby.state.bootstrap.children = [secondYear];
    await expectNothingAboveMoves(renderer!, add, () => renderer!.update(screen({ ...care([latest, lastYear]), incomplete: true })), { fixed });
    expect(flat()).toContain("Nov 3 · +1 lb 4.5 oz since Dec 28, 2025");
    expect(rows().every(row => row.props.style({ pressed: true }).opacity === 0.6)).toBe(true);
    expect(panel().findAllByType("Copy" as never).every(node => node.props.lines === undefined)).toBe(true);
    await expectNothingAboveMoves(renderer!, feeding, () => renderer!.update(screen()), { fixed });
    // The day picker steers the numbers under it, so they come first; growth isn't by day.
    expect(flat().indexOf("View all Feeding")).toBeLessThan(flat().indexOf("View all Growth"));
    expect(flat().indexOf("View all Growth")).toBeLessThan(flat().indexOf("More reports"));
  });
});

describe("At a glance first", () => {
  const glance = () => renderer!.root.findAll((n) => typeof n.type === "function" && n.type.name === "StatsGlance");
  const filled = () => { const days = week(); days[4] = day("2026-11-02", false, { ...feeds(8), diapers: { count: 7, pee: 6, poo: 2, dry: 0 } });
    days[5] = day("2026-11-03", false, { ...feeds(10), diapers: { count: 9, pee: 8, poo: 3, dry: 0 } }); const stats = answer(days);
    Object.assign(stats.feeding, { average_per_day: 9, days_logged: 2, days_total: 6 }); Object.assign(stats.diapers, { average_per_day: 8, days_logged: 2, days_total: 6 }); return stats; };
  it("leads with per-day numbers, and puts the reports after the numbers", async () => {
    await mount(filled(), { growth: true });
    const labels = renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityRole === "button").map((n) => String(n.props.accessibilityLabel));
    expect(labels).toContain("Feeds per day: 9. 18 in all with today, average without today (2 of 6 days)");
    // Wet diapers per logged day: (6 + 8) / 2. Every diaper: (7 + 9) / 2.
    expect(labels).toContain("Wet diapers per day: 7. 8 diapers a day in all, average without today (2 of 6 days)");
    const order = flat();
    expect(order.indexOf("At a glance")).toBeLessThan(order.indexOf("View all Feeding"));
    expect(order.indexOf("View all Diapers")).toBeLessThan(order.indexOf("More reports"));
    expect(renderer!.root.findAll((n) => String(n.type) === "QuietRow").map((n) => n.props.title))
      .toEqual(["Daily patterns", "Doctor summary", "Daily patterns", "Compare days", "Measurements & growth"]);
  });
  it("tells wet diapers from all diapers, with the same all-diapers rate as the Diapers tile", async () => {
    // 10 logged days: 39 diapers, 28 of them wet (pee or both).
    const days = Array.from({ length: 10 }, (_, n) => day(`2026-10-${String(n + 10).padStart(2, "0")}`, false,
      { diapers: n < 8 ? { count: 4, pee: 3, poo: 2, dry: 0 } : n === 8 ? { count: 4, pee: 2, poo: 2, dry: 0 } : { count: 3, pee: 2, poo: 1, dry: 0 } }));
    const stats = answer(days);
    expect([stats.diapers.count, stats.diapers.pee]).toEqual([39, 28]);
    Object.assign(stats.diapers, { average_per_day: 3.9, days_logged: 10, days_total: 29 });
    await mount(stats, { view: month30 });
    const glance = renderer!.root.find((n) => typeof n.type === "function" && n.type.name === "StatsGlance"),
      copies = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join(""));
    const shown = copies(glance);
    expect(shown).toContain("Wet diapers");
    expect(shown).toContain(`${28 / 10} a day`);
    expect(shown).toContain(`${39 / 10} diapers a day in all · based on 10 logged days of 29`);
    expect(glance.find((n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel).startsWith("Wet diapers")).props.accessibilityLabel)
      .toBe("Wet diapers per day: 2.8. 3.9 diapers a day in all, based on 10 logged days of 29");
    // The Diapers section's tile gives the same all-diapers rate, under a label that says so (short, so it stays on one line beside "Diapers").
    const tile = renderer!.root.find((n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel).startsWith("All diapers per day"));
    expect(tile.props.accessibilityLabel).toBe("All diapers per day: 3.9, based on 10 logged days of 29");
    expect(copies(tile)).toContain("All per day");
    expect(tile.findAll((n) => String(n.type) === "Text").map((n) => n.props.children)).toEqual([`${39 / 10}`]);
  });
  const wetRow = () => renderer!.root.find((n) => typeof n.type === "function" && n.type.name === "StatsGlance")
    .find((n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel).startsWith("Wet diapers")).props.accessibilityLabel;
  it("rounds wet diapers as the API rounds all diapers, so every diaper wet never reads more wet than in all", async () => {
    // 25 diapers, all wet, over 4 days: 6.25, which the API (Python's round) gives as 6.2.
    const days = [7, 6, 6, 6].map((count, n) => day(`2026-10-${10 + n}`, false, { diapers: { count, pee: count, poo: 0, dry: 0 } }));
    const stats = answer(days); Object.assign(stats.diapers, { average_per_day: 6.2, days_logged: 4, days_total: 4 });
    await mount(stats, { view: month30 });
    expect(wetRow()).toBe("Wet diapers per day: 6.2. 6.2 diapers a day in all, based on 4 logged days of 4");
  });
  it("says one diaper, and leaves out the all-diapers rate before a full day of diapers", async () => {
    const one = answer([day("2026-11-03", false, { diapers: { count: 1, pee: 1, poo: 0, dry: 0 } }), day(today, true)]);
    Object.assign(one.diapers, { average_per_day: 1, days_logged: 1, days_total: 1 });
    await mount(one);
    expect(wetRow()).toBe("Wet diapers per day: 1. 1 diaper a day in all, average without today (1 day)");
    await act(async () => renderer!.unmount());
    await mount(answer([day("2026-11-03", true), day(today, true, { diapers: { count: 1, pee: 1, poo: 0, dry: 0 } })], "custom"));
    expect(wetRow()).toBe("Wet diapers: 1. 1 diaper in all");
    await act(async () => renderer!.unmount());
    // A finished day without diapers, and one today so far: an average, but none for diapers yet.
    const none = answer([day("2026-11-03", false, feeds(4)), day(today, true, { diapers: { count: 2, pee: 2, poo: 0, dry: 0 } })]);
    Object.assign(none.diapers, { average_per_day: null, days_logged: 0, days_total: 1 });
    await mount(none);
    expect(wetRow()).toBe("Wet diapers per day: –. starts after a full day is logged");
  });
  it("over days still going, gives wet diapers and every diaper as totals", async () => {
    await mount(answer([day("2026-11-03", true, { diapers: { count: 5, pee: 4, poo: 2, dry: 0 } }), day(today, true, { diapers: { count: 2, pee: 1, poo: 1, dry: 0 } })], "custom"));
    const glance = renderer!.root.find((n) => typeof n.type === "function" && n.type.name === "StatsGlance");
    expect(glance.find((n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel).startsWith("Wet diapers")).props.accessibilityLabel)
      .toBe("Wet diapers: 5. 7 diapers in all");
  });
  it("today, gives counts and how long ago, and draws no day bars", async () => {
    const stats = answer([day("2026-11-03", true, { ...feeds(3), diapers: { count: 2, pee: 2, poo: 0, dry: 0 } }), day(today, true, { ...feeds(5), diapers: { count: 4, pee: 3, poo: 1, dry: 0 } })], "24h");
    const row = (id: string, kind: string, at: string, data = {}) => ({ id, kind, child_id: "baby", occurred_at: at, data });
    await mount(stats, { view: todayView, rows: [row("f", "feeding", "2026-11-04T08:00:00Z"), row("w", "diaper", "2026-11-04T09:48:00Z", { type: "wet" }),
      row("p", "diaper", "2026-11-04T09:58:00Z", { type: "dirty" }), { ...row("o", "feeding", "2026-11-04T09:59:00Z"), child_id: "other" }] as never[] });
    expect(renderer!.root.findAllByType(StatBars)).toHaveLength(0);
    const labels = renderer!.root.findAll((n) => String(n.type) === "Pressable").map((n) => String(n.props.accessibilityLabel).replace(/\u00A0/g, " "));
    // Another baby's feed a minute ago isn't this baby's last.
    expect(labels).toContain("Feeds: 8. Last feed 2 h ago");
    expect(labels).toContain("Diapers: 6. 5 pee, 1 poo, Last wet diaper 12 min ago");
    expect(glance()).toHaveLength(1);
    expect(patterns.read).not.toHaveBeenCalled();
  });
});

describe("Feeding mix", () => {
  const mixStats = (changes = {}) => { const days = week(); days[5] = day("2026-11-03", false, { feeding: { ...day("x").feeding, count: 10, bottle_ml: 600, bottle_oz: 0 } }); const stats = answer(days);
    Object.assign(stats.feeding, { count: 10, bottle_count: 6, bottle_ml: 600, breast_count: 4, breast_milk_count: 2, formula_count: 3, other_count: 0,
      bottle_contents: { formula: { count: 3, ml: 300, oz: 0 }, breast_milk: { count: 2, ml: 200, oz: 0 } } }, changes); return stats; };
  const split = () => renderer!.root.findAll((n) => typeof n.type === "function" && n.type.name === "SplitBar");
  it("splits every feed by kind, by count, with bottles a day under it, and a full spoken label", async () => {
    await mount(mixStats());
    const bar = split()[0];
    expect(bar.props.values).toEqual([4, 2, 3, 1]);
    expect(bar.props.label).toBe("Feeding mix, by number of feeds: Nursing, 4 feeds, 40%; Breast milk, 2 feeds, 20%; Formula, 3 feeds, 30%; Bottle not marked, 1 feed, 10%");
    expect(flat()).toContain("Nursing 4 (40%)");
    expect(flat()).toContain("By number of feeds");
    // How much was in the bottles has a row of its own, per day, with the range's whole amount.
    expect(renderer!.root.findAll((n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "Bottles per day: 600 milliliters. 6 bottles, 600 milliliters in all with today, average without today")).toHaveLength(1);
    // The old by-bottle split isn't shown as well.
    expect(flat()).not.toContain("By bottle count");
  });
  it("leaves the fourth part out when every feed says what it was", async () => {
    await mount(mixStats({ formula_count: 4, other_count: 0 }));
    expect(split()[0].props.values).toEqual([4, 2, 4, 0]);
    expect(flat()).not.toContain("not marked");
  });
  it("falls back to the bottle split on an API that doesn't count nursing", async () => {
    await mount(mixStats({ breast_count: undefined }));
    expect(flat()).not.toContain("Feeding mix");
    expect(flat()).toContain("By bottle count");
  });
});

describe("Busiest times on Stats", () => {
  const filled = () => { const days = week(); days[5] = day("2026-11-03", false, feeds(4)); return answer(days); };
  const feed = (id: string, at: string) => ({ id, kind: "feeding", child_id: "baby", occurred_at: at, data: { method: "breast" } });
  it("reads the full days after the numbers show, holds each line's place while it loads, then answers", async () => {
    await mount(filled(), { growth: true });
    expect(patterns.read).toHaveBeenCalledWith("baby", "2026-10-28T14:00:00.000Z", "2026-11-03T14:00:00.000Z");
    const lines = () => renderer!.root.findAll((n) => String(n.type) === "View" && n.props.accessible && /^(Feeds|Poo diapers|Sleep starts),/.test(n.props.accessibilityLabel)).map((n) => n.props.accessibilityLabel);
    expect(lines()).toEqual(["Feeds, loading", "Poo diapers, loading", "Sleep starts, loading"]);
    await act(async () => renderer!.unmount());
    // 9 pm in Guam on two days.
    patterns.care = { ...patterns.care, read: true, all: [feed("a", "2026-11-01T11:00:00Z"), feed("b", "2026-11-02T11:00:00Z"), feed("c", "2026-11-02T01:00:00Z")] };
    await mount(filled(), { growth: true });
    expect(lines()).toEqual(["Feeds, busiest 8 pm to midnight", "Poo diapers, None logged", "Sleep starts, None logged"]);
  });
  it("says plainly when its logs couldn't all be read", async () => {
    patterns.care = { ...patterns.care, read: true, incomplete: true };
    await mount(filled(), { growth: true });
    expect(flat()).toContain("Busiest times couldn’t be worked out for these days.");
  });
  it("isn't there without two full days, or before the birth", async () => {
    await mount(answer([day("2026-11-03", false, feeds(2)), day(today, true)]), { growth: true });
    expect(patterns.read).not.toHaveBeenCalled();
    await act(async () => renderer!.unmount());
    await mount(filled());
    expect(patterns.read).not.toHaveBeenCalled();
  });
});

it("at large text, a tile is one row, so a number doesn't fill the screen", async () => {
  mock.fontScale = 2;
  const stats = answer(week()); Object.assign(stats.diapers, { count: 3, pee: 3 }); stats.days[5] = day("2026-11-03", false, { diapers: { count: 3, pee: 3, poo: 0, dry: 0 } });
  await mount(stats);
  const tile = renderer!.root.find((n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "Diapers: 3");
  expect(tile.props.style({ pressed: false })).toMatchObject({ flexBasis: "100%" });
  expect(tile.findAll((n) => String(n.type) === "View")[0].props.style).toMatchObject({ flexDirection: "row" });
});

describe("At a glance is a baby's care", () => {
  const busiestOn = (stats: CareStats) => mount(stats, { growth: true });
  it("isn't there for an expecting parent, and Busiest times reads nothing", async () => {
    const days = week(); days[5] = day("2026-11-03", false, { contractions: { count: 2, timed: 2, average_seconds: 45 }, kicks: { sessions: 1, movements: 7 } });
    const stats = answer(days); stats.contractions = { count: 2, timed: 2, average_seconds: 45 }; stats.kicks = { sessions: 1, movements: 7 };
    await mount(stats, { expecting: true, growth: true });
    expect(flat()).not.toContain("At a glance");
    expect(flat()).not.toContain("Busiest times");
    expect(patterns.read).not.toHaveBeenCalled();
    expect(flat()).toContain("View all Contractions");
  });
  it("isn't there over days with only her own logs", async () => {
    const stats = answer(week()); stats.days = stats.days.map((one) => ({ ...one, own: { count: one.date === "2026-11-03" ? 2 : 0 } }));
    stats.own = { count: 2, logs: [{ label: "My weight", count: 2, latest_title: "My weight", latest_value: 152, latest_unit: "lb", latest_at: "2026-11-03T10:00:00+10:00" }] };
    await busiestOn(stats);
    expect(flat()).not.toContain("At a glance");
    expect(patterns.read).not.toHaveBeenCalled();
    expect(flat()).toContain("View all Your logs");
  });
  it("opens the sleep list from its Sleep row, and wet diapers with the Pee filter", async () => {
    const days = week(); days[5] = day("2026-11-03", false, { diapers: { count: 3, pee: 3, poo: 0, dry: 0 }, sleep: { total_minutes: 600, longest_minutes: 240, spans: [] } });
    const stats = answer(days); Object.assign(stats.sleep, { longest_minutes: 240, average_minutes_per_day: 600, days_logged: 1, days_total: 6 });
    await mount(stats);
    // The Sleep section's tile below says "Sleep per day" too: these are At a glance's rows.
    const glance = renderer!.root.find((n) => typeof n.type === "function" && n.type.name === "StatsGlance"),
      row = (start: string) => glance.find((n) => String(n.type) === "Pressable" && String(n.props.accessibilityLabel).startsWith(start));
    await act(async () => row("Sleep per day: ").props.onPress());
    expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/stat-details", params: expect.objectContaining({ kind: "sleep", child: "baby" }) });
    expect(mock.push.mock.lastCall![0].params.filter).toBeUndefined();
    await act(async () => row("Wet diapers per day: ").props.onPress());
    expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/stat-details", params: expect.objectContaining({ kind: "diaper", filter: "Pee" }) });
  });
});

describe("how long ago, today", () => {
  const row = (id: string, kind: string, at: string, data = {}) => ({ id, kind, child_id: "baby", occurred_at: at, data });
  const labels = () => renderer!.root.findAll((n) => String(n.type) === "Pressable").map((n) => String(n.props.accessibilityLabel).replace(/\u00A0/g, " "));
  const notes = () => renderer!.root.findAll((n) => String(n.type) === "Copy" && n.props.kind === "small" && n.props.numeric).map((n) => String(n.props.children).replace(/\u00A0/g, " "));
  const stats = (diapers = { count: 0, pee: 0, poo: 0, dry: 0 }) => answer([day(today, true, { ...feeds(2), diapers })], "24h");
  it("ignores a log stamped in the future, and one with no usable time", async () => {
    await mount(stats(), { view: todayView, rows: [row("a", "feeding", "2026-11-04T08:00:00Z"), row("b", "feeding", "2026-11-04T10:20:00Z"), row("c", "feeding", "not a time")] as never[] });
    expect(labels()).toContain("Feeds: 2. Last feed 2 h ago");
  });
  it("says just now, not last just now, and allows another phone's clock a minute ahead", async () => {
    await mount(stats(), { view: todayView, rows: [row("a", "feeding", "2026-11-04T08:00:00Z"), row("b", "feeding", "2026-11-04T10:00:40Z")] as never[] });
    expect(labels()).toContain("Feeds: 2. Last feed just now");
    expect(notes()).toContain("just now");
    expect(notes()).not.toContain("last just now");
  });
  it("with only a poo diaper today, gives the older wet one's time as it is", async () => {
    await mount(stats({ count: 1, pee: 0, poo: 1, dry: 0 }), { view: todayView, rows: [row("p", "diaper", "2026-11-04T09:00:00Z", { type: "dirty" }), row("w", "diaper", "2026-11-01T09:00:00Z", { type: "wet" })] as never[] });
    expect(labels()).toContain("Diapers: 1. 0 pee, 1 poo, Last wet diaper 3 days ago");
    expect(notes()).toContain("0 pee, 1 poo · last pee 3 days ago");
  });
});

describe("the Feeding section", () => {
  it("on one day, one feed with nothing more to say has no empty card", async () => {
    await mount(answer([day(today, true, feeds(1))], "24h"), { view: todayView });
    expect(flat()).toContain("Today so far");
    expect(flat()).not.toContain("View all Feeding");
  });
  it("draws its tiles only when there's a gap to show", async () => {
    const tiles = () => renderer!.root.findAll((n) => typeof n.type === "function" && n.type.name === "Tiles");
    const one = answer([day(today, true, feeds(1))], "24h"); one.feeding.left = 1;
    await mount(one, { view: todayView });
    expect(flat()).toContain("View all Feeding");
    expect(tiles()).toHaveLength(0);
    await act(async () => renderer!.unmount());
    const two = answer([day(today, true, feeds(2))], "24h"); two.feeding.average_gap_minutes = 150;
    await mount(two, { view: todayView });
    expect(tiles()).toHaveLength(1);
    expect(flat()).toContain("Average gap");
  });
});

describe("Busiest times, read with care", () => {
  const month = (n = 30) => Array.from({ length: n }, (_, i) => {
    const date = new Date(Date.UTC(2026, 10, 4 - (n - 1) + i)).toISOString().slice(0, 10);
    return day(date, date === today, date === "2026-11-03" ? feeds(4) : {});
  });
  it("waits for Stats' numbers before reading anything", async () => {
    await mount(undefined, { growth: true });
    expect(patterns.read).not.toHaveBeenCalled();
    expect(flat()).not.toContain("Busiest times");
  });
  it("over 30 days reads the latest 14 full days only, and says so", async () => {
    await mount(answer(month(), "30d"), { view: month30, growth: true });
    // Oct 21 to Nov 3 in Guam.
    expect(patterns.read).toHaveBeenLastCalledWith("baby", "2026-10-20T14:00:00.000Z", "2026-11-03T14:00:00.000Z");
    expect(flat()).toContain("Busiest times · last 14 days");
  });
  it("over an earlier custom range names the days it read, not \"last 14 days\"", async () => {
    const september = Array.from({ length: 30 }, (_, i) => day(`2026-09-${String(i + 1).padStart(2, "0")}`, false, i === 20 ? feeds(4) : {}));
    await mount(answer(september, "custom"), { view: { unit: "custom", from: "2026-09-01", to: "2026-09-30" }, growth: true });
    expect(patterns.read).toHaveBeenLastCalledWith("baby", "2026-09-16T14:00:00.000Z", "2026-09-30T14:00:00.000Z");
    expect(flat()).toContain("Busiest times · Sep 17–Sep 30");
    expect(flat()).not.toContain("last 14 days");
  });
  it("reads nothing when Stats couldn't add up every log", async () => {
    const stats = answer(month(), "30d"); stats.complete = false;
    await mount(stats, { view: month30, growth: true });
    expect(patterns.read).not.toHaveBeenCalled();
  });
  it("can try again after a failed read, or a later look that failed, and joins pull-to-refresh", async () => {
    const again = vi.fn(async () => undefined), refresher = { current: null as (() => Promise<void>) | null };
    const button = () => renderer!.root.findAll((n) => String(n.type) === "Button" && n.props.title === "Try again");
    for (const failure of [{ error: "Couldn't connect." }, { stale: true }]) {
      patterns.care = { all: [], read: true, error: "", incomplete: false, stale: false, ...failure, refresh: again };
      await act(async () => { renderer = create(<TrackerStats onDay={onDay} on={["breast"]} answer={{ stats: answer(month(7)), fetchedAt, loading: false, refresh }} view={week7} today={today} childId="baby" now={now} growth busiestRefresh={refresher} />); });
      expect(flat()).toContain("Busiest times couldn’t be read just now.");
      await act(async () => button()[0].props.onPress());
      await act(async () => refresher.current!());
      await act(async () => renderer!.unmount());
      expect(refresher.current).toBeNull();
    }
    expect(again).toHaveBeenCalledTimes(4);
  });
  it("has no Try again when there were just too many logs", async () => {
    patterns.care = { ...patterns.care, read: true, incomplete: true };
    await mount(answer(month(7)), { growth: true });
    expect(flat()).toContain("Daily patterns can show them for fewer days.");
    expect(flat()).not.toContain("Try again");
  });
});

it("at large text, a long tile value can shrink in its row rather than run off screen", async () => {
  mock.fontScale = 1.5;
  const stats = answer(week()); Object.assign(stats.diapers, { count: 3, pee: 3 }); stats.days[5] = day("2026-11-03", false, { diapers: { count: 3, pee: 3, poo: 0, dry: 0 } });
  await mount(stats);
  const tile = renderer!.root.find((n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "Diapers: 3");
  expect(tile.findAll((n) => String(n.type) === "Text")[0].props.style).toMatchObject({ flexShrink: 1 });
  await act(async () => renderer!.unmount());
  mock.fontScale = 1;
  await mount(stats);
  expect(renderer!.root.find((n) => String(n.type) === "Pressable" && n.props.accessibilityLabel === "Diapers: 3").findAll((n) => String(n.type) === "Text")[0].props.style.flexShrink).toBeUndefined();
});

it("shows separate spit-up stats and day bars when the API supplies them", async () => {
  const stats = answer(week());
  await mount(stats);
  expect(flat()).not.toContain("Spit-ups");
  const spit_ups = { count: 4, vomits: 1, most: 1, flagged: 0 };
  await mount({ ...stats, spit_ups, days: stats.days.map(d => d.date === today ? { ...d, spit_ups } : d) });
  expect(flat()).toContain("3 spit-ups · 1 vomit · 1 most of a feed");
  const bar = bars().find(node => node.props.accessibilityLabel.includes("3 spit-ups"))!;
  const chart = flat();
  const caption = chart.indexOf("Spit-ups by day · tap a day for its totals");
  expect.soft(caption).toBeGreaterThan(-1);
  expect.soft(caption).toBeLessThan(chart.indexOf(bar.props.accessibilityLabel));
  expect.soft(bar.props.accessibilityLabel).toContain("3 spit-ups, 1 vomit, 1 most of a feed");
  await act(async () => bar.props.onPress());
  expect(onDay).toHaveBeenCalledWith(today, null);
  const open = renderer!.root.find((node) => String(node.type) === "Pressable" && node.props.accessibilityLabel === "View all Spit-ups");
  await act(async () => open.props.onPress());
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/stat-details", params: expect.objectContaining({ kind: "spit_up", child: "baby" }) });
});

describe("one day at a time", () => {
  const labels = () => renderer!.root.findAll((n) => String(n.type) === "Pressable").map((n) => String(n.props.accessibilityLabel).replace(/\u00A0/g, " "));
  const arrow = (name: string) => renderer!.root.find((n) => String(n.type) === "PressTarget" && n.props.accessibilityLabel === name);
  const copies = () => renderer!.root.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join("").replace(/\u00A0/g, " "));
  const back = () => renderer!.root.findAll((n) => String(n.type) === "HeaderPill");
  const fed = (date: string, partial = false) => { const stats = answer([day(date, partial, { feeding: { ...day("x").feeding, count: 8, bottle_ml: 620, breast_minutes: 45 }, diapers: { count: 7, pee: 6, poo: 2, dry: 1 },
    sleep: { total_minutes: 840, longest_minutes: 300, spans: [] } })], "custom"); // Six feeds from five bottles: one was finished later.
    Object.assign(stats.feeding, { bottle_count: 6, bottles: 5, bottle_ml: 620, breast_minutes: 45, timed_breast_feeds: 3 });
    Object.assign(stats.sleep, { longest_minutes: 300, sleeps: 4 }); return stats; };
  const last = (changes: Partial<CareStats["feeding"]> = {}) => { const stats = answer([day("2026-11-03", true), day(today, true)], "24h"); Object.assign(stats.feeding, { count: 3, bottle_count: 2, bottle_ml: 275, ...changes });
    Object.assign(stats.diapers, { count: 5, pee: 5, poo: 2 }); Object.assign(stats.sleep, { total_minutes: 660, longest_minutes: 480, sleeps: 3 }); return stats; };

  it("answers yesterday's milk, diapers and sleep with plain totals", async () => {
    await mount(fed("2026-11-03"), { view: { unit: "day", day: "2026-11-03" } });
    expect(copies()).toContain("Yesterday");
    expect(labels()).toEqual(expect.arrayContaining(["Feeds: 8", "Bottles: 620 milliliters. 5 bottles", "Nursing: 45 min. 3 timed feeds", "Diapers: 7. 6 pee, 2 poo, 1 dry", "Sleep: 14 h. longest 5 h"]));
    expect(flat()).not.toMatch(/so far|based on|Last 24 hours| a day"/);
    expect(renderer!.root.findAllByType(StatBars)).toHaveLength(0);
  });
  it("keeps the last 24 hours beside today, a night's sleep whole in it, and shows both at once", async () => {
    await mount(fed(today, true), { view: todayView, lately: { loading: true } });
    // Today's numbers wait for it, so it never lands under her finger.
    expect(flat()).toContain("Adding it up");
    expect(labels()).not.toContain("Feeds: 8");
    await act(async () => renderer!.unmount());
    await mount(fed(today, true), { view: todayView, lately: { stats: last(), loading: false } });
    expect(copies()).toContain("Today so far");
    expect(copies()).toContain("275 mL in bottles · 3 feeds · 5 pee · 2 poo · 11 h of sleep, longest 8 h");
    expect(flat()).toMatch(/Yesterday 8:00\sPM to 8:00\sPM/);
    expect(renderer!.root.findAll((n) => String(n.type) === "View" && String(n.props.accessibilityLabel).startsWith("Last 24 hours. 275 milliliters in bottles, 3 feeds"))).toHaveLength(1);
  });
  it("still gives the last 24 hours just after midnight, when today has nothing yet", async () => {
    await mount(answer([day(today, true)], "custom"), { view: todayView, lately: { stats: last(), loading: false } });
    expect(renderer!.root.findAll((n) => String(n.type) === "Empty")[0].props.title).toBe("Nothing logged today yet");
    expect(flat()).toContain("275 mL in bottles");
  });
  it.each([false, true])("shows spit-ups in Last 24 hours (with intake: %s)", async withIntake => {
    const rolling = withIntake ? last() : answer([day("2026-11-03", true), day(today, true)], "24h");
    rolling.spit_ups = { count: 2, vomits: 1, most: 1, flagged: 0 };
    await mount(answer([day(today, true)], "custom"), { view: todayView, lately: { stats: rolling, loading: false } });
    const card = renderer!.root.findAll(n => String(n.type) === "View" && String(n.props.accessibilityLabel).startsWith("Last 24 hours."))[0];
    const counts = "1 spit-up · 1 vomit · 1 most of a feed";
    expect(card?.props.accessibilityLabel ?? "").toContain("1 spit-up, 1 vomit, 1 most of a feed");
    expect(copies().some(text => text.includes(counts) && (!withIntake || text.includes("275 mL in bottles")))).toBe(true);
  });
  it("says when the last 24 hours are partial, or older than a refresh that failed", async () => {
    const partial = last(); partial.complete = false;
    await mount(fed(today, true), { view: todayView, lately: { stats: partial, loading: false } });
    expect(flat()).toContain("275 mL in bottles");
    expect(flat()).toContain("Not every log is counted here");
    await act(async () => renderer!.unmount());
    await mount(fed(today, true), { view: todayView, lately: { stats: last(), error: "You're offline.", loading: false } });
    expect(flat()).toContain("275 mL in bottles");
    expect(flat()).toContain("Couldn’t be refreshed just now, so these may be behind.");
    await act(async () => renderer!.unmount());
    await mount(fed(today, true), { view: todayView, lately: { stats: last(), loading: false } });
    expect(flat()).not.toMatch(/Not every log is counted|may be behind/);
  });
  it("shows today when the last 24 hours couldn't be read, and says so", async () => {
    await mount(fed(today, true), { view: todayView, lately: { loading: false } });
    expect(labels()).toContain("Feeds: 8");
    expect(flat()).toContain("Couldn’t be read just now.");
  });
  describe("coming back to today", () => {
    const read = (minute: number) => new Date(Date.UTC(2026, 10, 4, 9, minute));
    const page = (view: StatsView, stats: CareStats | undefined, at: number, lately: Lately) => <TrackerStats onDay={onDay} on={["breast", "bottle", "diaper", "sleep"]} answer={{ stats, fetchedAt: stats && read(at), loading: !stats, refresh }} view={view} lately={lately} today={today} childId="baby" now={now} />;
    const show = (...args: Parameters<typeof page>) => act(async () => { if (renderer) renderer.update(page(...args)); else renderer = create(page(...args)); });
    const yesterday: StatsView = { unit: "day", day: "2026-11-03" }, quiet = () => answer([day("2026-11-03", true), day(today, true)], "24h");
    it("waits for new last 24 hours rather than showing today over the ones kept from before", async () => {
      await show(todayView, fed(today, true), 0, { stats: quiet(), fetchedAt: read(0), loading: false, reading: false });
      await show(yesterday, fed("2026-11-03"), 5, { loading: false, reading: false });
      // The hook still has the old answer. Today's own numbers come back first.
      await show(todayView, undefined, 5, { stats: quiet(), fetchedAt: read(0), loading: false, reading: true });
      await show(todayView, fed(today, true), 6, { stats: quiet(), fetchedAt: read(0), loading: false, reading: true });
      expect(flat()).toContain("Adding it up");
      expect(labels()).not.toContain("Feeds: 8");
      await show(todayView, fed(today, true), 6, { stats: last(), fetchedAt: read(6), loading: false, reading: false });
      expect(labels()).toContain("Feeds: 8");
      expect(copies()).toContain("Last 24 hours");
    });
    it("waits while a failed last 24 hours is read again", async () => {
      await show(todayView, fed(today, true), 6, { error: "You're offline.", loading: false, reading: true });
      expect(flat()).toContain("Adding it up");
      await show(todayView, fed(today, true), 6, { error: "You're offline.", loading: false, reading: false });
      expect(labels()).toContain("Feeds: 8");
      expect(flat()).toContain("Couldn’t be read just now.");
    });
    it("keeps the numbers already on screen while both are read again", async () => {
      await show(todayView, fed(today, true), 0, { stats: last(), fetchedAt: read(0), loading: false, reading: false });
      await show(todayView, fed(today, true), 1, { stats: last(), fetchedAt: read(0), loading: false, reading: true });
      expect(labels()).toContain("Feeds: 8");
      expect(flat()).not.toContain("Adding it up");
    });
    it("tries both again after neither could be read", async () => {
      const again = vi.fn();
      await act(async () => { renderer = create(<TrackerStats onDay={onDay} on={["breast"]} answer={{ error: "You're offline.", loading: false, refresh }} view={todayView} lately={{ error: "You're offline.", loading: false, reading: false, refresh: again }} today={today} childId="baby" now={now} />); });
      await act(async () => renderer!.root.find((n) => String(n.type) === "Empty").props.action.props.onPress());
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(again).toHaveBeenCalledTimes(1);
    });
  });
  it("shows nothing rather than breaking when the answer has no days", async () => {
    const stats = fed("2026-11-03"); stats.days = [];
    await mount(stats, { view: { unit: "day", day: "2026-11-03" } });
    expect(labels()).toContain("Sleep: 14 h. longest 5 h");
    expect(flat()).not.toContain("split at midnight");
  });
  it("counts a dry diaper in the last 24 hours, even when it's the only one", async () => {
    const stats = answer([day("2026-11-03", true), day(today, true)], "24h");
    Object.assign(stats.diapers, { count: 1, pee: 0, poo: 0, dry: 1 });
    await mount(fed(today, true), { view: todayView, lately: { stats, loading: false } });
    expect(copies()).toContain("0 pee · 0 poo · 1 dry");
  });
  it("stops the date growing before it would be cut off between the arrows", async () => {
    mock.width = 320; mock.fontScale = 3;
    await act(async () => { renderer = create(<StatsRangePicker today="2026-01-05" />); });
    const chips = renderer!.root.find((n) => String(n.type) === "FilterChips"), room = mock.width - 2 * ui.space.gutter - 2 * 52;
    for (const unit of ["week", "month", "day"]) {
      await act(async () => chips.props.onChange(unit));
      for (let back = 0; back < 3; back++) {
        for (const line of renderer!.root.findAll((n) => String(n.type) === "Copy" && n.props.fit)) {
          // About 9.5pt a character at 17pt, and `fit` shrinks to no less than 0.4 of it.
          const grown = Math.min(mock.fontScale, line.props.limit || Infinity);
          expect(String(line.props.children).length * 9.5 * grown * 0.4, line.props.children).toBeLessThanOrEqual(room);
        }
        await act(async () => renderer!.root.find((n) => String(n.type) === "PressTarget" && String(n.props.accessibilityLabel).startsWith("Previous")).props.onPress());
      }
    }
  });
  it("counts an entry from last night that's still waiting, without calling today unsynced", async () => {
    mock.baby.state.outbox = [{ id: "m", generation: 1, type: "save", files: [], record: { id: "f", kind: "feeding", title: "", body: "", child_id: "baby", occurred_at: "2026-11-03T12:00:00Z", data: {} } }];
    const stats = answer([day(today, true)], "custom"), rolling = last();
    stats.range.start = "2026-11-04T00:00:00+10:00"; rolling.range.start = "2026-11-03T20:00:00+10:00";
    await mount(stats, { view: todayView, lately: { stats: rolling, loading: false } });
    expect(flat()).toContain("1 entry is still waiting to sync.");
    expect(flat()).toContain("Nothing logged today yet");
  });
  it("says when a day's sleep was cut at midnight", async () => {
    const stats = fed("2026-11-03");
    stats.days[0].sleep.spans = [{ record_id: "night", from: "2026-11-03T10:00:00+00:00", to: "2026-11-03T14:00:00+00:00" }];
    await mount(stats, { view: { unit: "day", day: "2026-11-03" } });
    expect(flat()).toContain("split at midnight");
    await act(async () => renderer!.unmount());
    stats.days[0].sleep.spans = [{ record_id: "nap", from: "2026-11-03T02:00:00+00:00", to: "2026-11-03T04:00:00+00:00" }];
    await mount(stats, { view: { unit: "day", day: "2026-11-03" } });
    expect(flat()).not.toContain("split at midnight");
  });
  it("steps back and forward, says the date, stops at today, and nothing above or in the arrows moves", async () => {
    await act(async () => { renderer = create(<StatsRangePicker today={today} />); });
    expect(copies()).toEqual(["Today", expect.stringContaining("Nov 4"), "So far, since midnight"]);
    expect(arrow("Next day").props.disabled).toBe(true);
    // It looks off, too: muted would pass for the working arrow's ink in light mode.
    const ink = (label: string) => String(arrow(label).findAll((n) => String(n.type) === "Icon")[0].props.color);
    expect([ink("Previous day"), ink("Next day")]).toEqual(["#F3E9E2", "#B5A39A73"]);
    expect(back()).toHaveLength(0);
    const previous = (root: ReactTestInstance) => root.find((n) => String(n.type) === "PressTarget" && n.props.accessibilityLabel === "Previous day");
    await expectNothingAboveMoves(renderer!, previous, () => arrow("Previous day").props.onPress());
    expect(copies()[0]).toBe("Yesterday");
    expect(mock.said).toHaveBeenLastCalledWith("Yesterday, Tuesday, November 3");
    await expectNothingAboveMoves(renderer!, previous, () => arrow("Previous day").props.onPress());
    expect(copies().slice(0, 2)).toEqual(["Mon, Nov 2", "2 days ago"]);
    await act(async () => arrow("Next day").props.onPress());
    expect(copies()[0]).toBe("Yesterday");
    await act(async () => back()[0].props.onPress());
    expect(copies()[0]).toBe("Today");
  });
  it("goes to any day from the date itself, and keeps it through Week and back", async () => {
    await act(async () => { renderer = create(<StatsRangePicker today={today} />); });
    await act(async () => arrow("Today, Wednesday, November 4").props.onPress());
    const picker = renderer!.root.find((n) => String(n.type) === "DatePicker");
    expect(picker.props.maximumDate).toEqual(new Date(2026, 10, 4));
    await act(async () => { picker.props.onPick(new Date(2026, 9, 20)); picker.props.onClose(); });
    expect(copies()[0]).toBe("Tue, Oct 20");
    const chips = () => renderer!.root.find((n) => String(n.type) === "FilterChips");
    await act(async () => chips().props.onChange("week"));
    expect(copies().slice(0, 2)).toEqual(["Oct 15 – Oct 21", "7 days"]);
    await act(async () => chips().props.onChange("day"));
    expect(copies()[0]).toBe("Tue, Oct 20");
  });
  it("in a 7-day view, states that totals include today while averages leave today out", async () => {
    const days = week().map((one) => one.partial
      ? day(one.date, true, { feeding: { ...day("x").feeding, count: 6, bottle_oz: 7.5 }, diapers: { count: 2, pee: 2, poo: 0, dry: 0 }, sleep: { total_minutes: 120, longest_minutes: 90, spans: [] } })
      : day(one.date, false, { feeding: { ...day("x").feeding, count: 8, bottle_oz: 12.5 }, diapers: { count: 7, pee: 6, poo: 2, dry: 0 }, sleep: { total_minutes: 600, longest_minutes: 240, spans: [] } }));
    const stats = answer(days);
    Object.assign(stats.feeding, { count: 56, average_per_day: 8.3, bottle_count: 24, bottles: 24, bottle_oz: 82.5, days_logged: 6, days_total: 6 });
    Object.assign(stats.diapers, { average_per_day: 7, days_logged: 6, days_total: 6 });
    Object.assign(stats.sleep, { average_minutes_per_day: 600, longest_minutes: 240, days_logged: 6, days_total: 6 });
    await mount(stats);
    const glance = renderer!.root.find((n) => typeof n.type === "function" && n.type.name === "StatsGlance"),
      shown = glance.findAll((n) => String(n.type) === "Copy").map((n) => [n.props.children].flat().join("").replace(/\u00A0/g, " ")),
      spoken = glance.findAll((n) => String(n.type) === "Pressable").map((n) => String(n.props.accessibilityLabel).replace(/\u00A0/g, " "));
    expect(shown).toContain("56 with today · avg without today (6 days)");
    expect(shown).toContain("24 bottles, 82.5 oz with today · avg without today");
    expect(spoken).toContain("Feeds per day: 8.3. 56 in all with today, average without today (6 days)");
    expect(spoken).toContain("Bottles per day: 12.5 ounces. 24 bottles, 82.5 ounces in all with today, average without today");
  });
  it("shows the whole length of a midnight-crossing sleep on Today when held on the phone, and says longest today otherwise", async () => {
    const midnight = day(today, true, { sleep: { total_minutes: 26, longest_minutes: 26, spans: [{ record_id: "juniper-sleep", from: "2026-11-03T14:00:00Z", to: "2026-11-03T14:26:00Z" }] } });
    const stats = answer([midnight], "custom");
    Object.assign(stats.sleep, { total_minutes: 26, longest_minutes: 26, sleeps: 1 });
    const whole = { id: "juniper-sleep", kind: "sleep", child_id: "baby", occurred_at: "2026-11-03T13:06:00Z", data: { end_at: "2026-11-03T14:26:00Z" } };
    await mount(stats, { view: todayView, rows: [whole] as never[] });
    const glanceLabels = () => renderer!.root.find((n) => typeof n.type === "function" && n.type.name === "StatsGlance")
      .findAll((n) => String(n.type) === "Pressable").map((n) => String(n.props.accessibilityLabel).replace(/\u00A0/g, " "));
    expect(glanceLabels()).toContain("Sleep: 26 min. longest 1 h 20 min, across midnight");
    expect(labels().map((text) => text.replace(/\u00A0/g, " "))).toContain("Longest stretch: 1 h 20 min");
    await act(async () => renderer!.unmount());
    await mount(stats, { view: todayView, rows: [] });
    expect(glanceLabels()).toContain("Sleep: 26 min. longest today 26 min");
    expect(labels().map((text) => text.replace(/\u00A0/g, " "))).toContain("Longest today: 26 min");
  });
});
