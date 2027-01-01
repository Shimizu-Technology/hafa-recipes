import React from "react";
import { expectNothingAboveMoves } from "./expect-ui07";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));
import { emptyState, type BabyRecord, type ChildDetails, type DeviceState } from "./models";

const m = vi.hoisted(() => ({ seq: 0, focus: [] as (() => void)[], account: null as any, rows: [] as unknown[], push: vi.fn(), params: {} as { child?: string }, now: new Date("2027-02-10T02:00:00.000Z"), fontScale: 1 }));
vi.mock("react-native", () => ({ View: "View", useWindowDimensions: () => ({ fontScale: m.fontScale }) }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Line: "Line", Path: "Path", Text: "SvgText" }));
vi.mock("expo-router", () => ({ Stack: { Screen: "StackScreen" }, router: { push: m.push, setParams: vi.fn() }, useLocalSearchParams: () => m.params, useFocusEffect: (effect: () => void) => { m.focus.push(effect); } }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: (element: unknown) => ({ headerRight: () => element }) }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.account }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: (options: unknown) => ({ all: m.rows, answer: { seq: m.seq }, rows: [], error: "", options }) }));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/growth-chart", () => import("./growth-chart"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/trackers", () => import("./trackers"));
const ui = vi.hoisted(() => ({ undoSettle: 0, Button: "Button", Chips: "Chips", Copy: "Copy", Empty: "Empty", PressTarget: "PressTarget", Grouped: "Grouped", Notice: "Notice", Row: "Row", Screen: "Screen", Section: "Section", fonts: {}, tap: () => undefined, useColors: () => ({ muted: "m", accent: "a", outline: "o", surface: "s" }) }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("@/components/child-filter", () => ({ ChildFilter: "ChildFilter", everyBaby: "all" }));
vi.mock("@/components/care-glance", () => ({ useMinuteClock: () => m.now }));
vi.mock("@/components/medical-source", () => ({ MedicalSource: "MedicalSource" }));
import Growth from "../app/growth";

const row = (data: Record<string, unknown>, at: string) => ({ id: at, kind: "growth", title: "Growth", body: "", child_id: "kid", occurred_at: at, data, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
let renderer: ReactTestRenderer | undefined;
function setup(sex?: string | null) {
  const state: DeviceState = { ...emptyState(), selectedChild: "kid",
    bootstrap: { generation: 1, active: true, ai_available: false, children: [{ id: "kid", name: "Juniper", birth_date: "2026-12-10", revision: 1, ...(sex === undefined ? {} : { details: { sex } as ChildDetails }) }], profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } };
  m.account = { state, commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { m.account.state = change(m.account.state); }) };
}
const mount = async () => { vi.useFakeTimers({ toFake: ["Date"], now: m.now }); await act(async () => { renderer = create(<Growth />); }); };
const otherRows = () => renderer!.root.findAllByProps({ title: "Other saved measurements" })
  .flatMap(section => section.findAll(node => String(node.type) === "Row")).map(node => node.props);
const rows = () => {
  const others = new Set(otherRows());
  return renderer!.root.findAll(node => String(node.type) === "Row").map(node => node.props).filter(props => !others.has(props));
};
const words = () => JSON.stringify(renderer!.toJSON());
const chart = () => renderer!.root.findByProps({ accessibilityRole: "image" });
const ageRange = () => renderer!.root.findByProps({ label: "Age range" });
const chooseMeasure = async (label: string) => {
  const choice = renderer!.root.findAllByProps({ accessibilityRole: "radio" }).find(node => node.props.accessibilityLabel.startsWith(`${label},`));
  expect(choice).toBeDefined();
  await act(async () => choice!.props.onPress());
};
const openOther = async (title: string, id: string) => {
  const reading = otherRows().find(props => props.title.includes(title));
  expect(reading).toBeDefined();
  await act(async () => reading!.onPress());
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/record/[id]", params: { id } });
};

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.rows = []; m.push.mockReset(); m.focus = []; m.params = {}; m.fontScale = 1; m.now = new Date("2027-02-10T02:00:00Z"); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("draws no chart and gives no percentile until a chart is chosen, and still lists what was measured", async () => {
  setup();
  m.rows = [row({ weight: 7.5, weight_unit: "lb" }, "2026-12-10T02:00:00.000Z")];
  await mount();
  expect(renderer!.root.findAll((n) => String(n.type) === "Svg")).toEqual([]);
  expect(rows()[0].title).toBe("7 lb 8 oz");
  expect(rows()[0].detail).not.toContain("percentile");
});

it("shows the last known value per measure before choosing a chart and keeps siblings and future rows out", async () => {
  setup();
  m.rows = [
    row({ length: 48, length_unit: "cm" }, "2026-12-17T02:00:00Z"),
    row({ weight: 2.87, weight_unit: "kg" }, "2027-01-10T02:00:00Z"),
    { ...row({ length: 80, length_unit: "cm" }, "2027-01-11T02:00:00Z"), child_id: "other" },
    row({ weight: 6, weight_unit: "kg" }, "2027-04-10T02:00:00Z"),
  ];
  await mount();
  const choices = renderer!.root.findAllByProps({ accessibilityRole: "radio" });
  expect(choices.map(n => n.props.accessibilityLabel)).toEqual([
    expect.stringMatching(/^Weight, 2.87 kg, .*2027/), expect.stringMatching(/^Length, 48 cm, .*2026/), "Head circumference, Not recorded",
  ]);
  expect(rows().map(r => r.title)).not.toContain("6 kg");
  await act(async () => choices[1].props.onPress());
  expect(rows().map(r => r.title)).toEqual(["48 cm"]);
  expect(choices[1].props.accessibilityState.checked).toBe(true);
});

it("opens the baby a growth log or record names, whoever Today shows", async () => {
  setup();
  m.account.state.bootstrap.children.push({ id: "twin", name: "Rae", birth_date: "2026-12-10", revision: 1 });
  await mount();
  expect(renderer!.root.findByType("Screen" as never).props.subtitle).toBe("Juniper");
  await act(async () => renderer!.unmount());
  m.params = { child: "twin" };
  await mount();
  expect(renderer!.root.findByType("Screen" as never).props.subtitle).toBe("Rae");
  expect(renderer!.root.findByType("ChildFilter" as never).props.only).toBe("twin");
});

it("opened for a baby this account no longer sees, says so and never shows a sibling's chart (#1206)", async () => {
  setup();
  m.account.state.bootstrap.children.push({ id: "twin", name: "Rae", birth_date: "2026-12-10", revision: 1 });
  m.params = { child: "gone" };
  await mount();
  expect(renderer!.root.findAll((n) => String(n.type) === "Notice").map((n) => n.props.children).join("")).toContain("no longer available");
  expect(words()).not.toContain("Juniper");
  expect(words()).not.toContain("Rae");
  expect(renderer!.root.findAll((n) => String(n.type) === "ChildFilter")).toEqual([]);
});

it("shows the hand-checked percentile for a baby's measurement, and says it to VoiceOver", async () => {
  setup("girl");
  // Born today in this row's own terms: a girl of 7 lb 8 oz at birth is the 64th.
  m.rows = [row({ weight: 7.5, weight_unit: "lb" }, "2026-12-10T02:00:00.000Z")];
  await mount();
  expect(rows()[0]).toMatchObject({ title: "7 lb 8 oz" });
  expect(rows()[0].detail).toContain("64th percentile");
  expect(renderer!.root.findByProps({ accessibilityRole: "image" }).props.accessibilityLabel).toBe("Weight chart. 1 measurement. The latest is 7 lb 8 oz, 64th percentile.");
});

it("compares the latest of the chosen measure with the one before, in one unit, and names a newer entry that left it out", async () => {
  setup("girl");
  m.rows = [row({ weight: 7.5, weight_unit: "lb", head: 35, head_unit: "cm" }, "2026-12-20T02:00:00.000Z"), row({ weight: 3.9, weight_unit: "kg", head: 14, head_unit: "in" }, "2027-01-10T02:00:00.000Z"),
    row({ weight: 4.2, weight_unit: "kg" }, "2027-01-24T02:00:00.000Z")];
  await mount();
  const compared = () => renderer!.root.findAll((n) => String(n.type) === "Section" && n.props.title === "Change since last measurement").flatMap((n) => n.findAll((c) => String(c.type) === "Copy").map((c) => c.props.children));
  const day = (key: string) => new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  expect(compared()).toEqual([`Latest: 4.2 kg (${day("2027-01-24")}, Logged)`, `Before: 3.9 kg (${day("2027-01-10")}, Logged)`, "Up 0.3 kg over 14 days"]);
  await act(async () => renderer!.root.findByProps({ accessibilityLabel: `Head circumference, 14 in, ${day("2027-01-10")}` }).props.onPress());
  expect(compared()).toEqual([`Latest: 14 in (${day("2027-01-10")}, Logged)`, `Before: 13.78 in, saved as 35 cm (${day("2026-12-20")}, Logged)`, "Up 0.22 in over 21 days",
    `The ${day("2027-01-24")} entry has no head circumference, so it isn’t compared.`]);
});

it("reads nothing into a measurement, even far off the chart: no alarm, no judgement, no colour of its own", async () => {
  setup("boy");
  m.rows = [row({ weight: 1, weight_unit: "kg", length: 20, length_unit: "cm" }, "2027-01-10T02:00:00.000Z")];
  await mount();
  expect(rows()[0].detail).toContain("Below the 2nd percentile line");
  const text = words().replace(/“[^”]*”/g, "");
  expect(text).not.toMatch(/normal|healthy|underweight|overweight|too (small|big|low|high)|worr|concern|risk|alarm|warning|should|see a doctor|call/i);
  await act(async () => renderer!.root.findByProps({ accessibilityRole: "image" }).props.onLayout({ nativeEvent: { layout: { width: 340 } } }));
  const colors = new Set(renderer!.root.findAll((n) => String(n.type) === "Circle").map((n) => n.props.fill));
  expect([...colors]).toEqual(["a"]);
});

it("shows reviewed context with CDC attribution and non-endorsement", async () => {
  setup("girl");
  await mount();
  const text = words();
  expect(text).toContain("Source: CDC");
  expect(text).toContain("does not imply endorsement");
  expect(text).toContain("Percentile curves show the distribution of selected body measurements in children.");
  expect(text).toContain("born early");
  expect(text).toContain("says less than");
});

it("shows an older child's CDC weight, height and BMI while keeping infant history available", async () => {
  setup("girl");
  Object.assign(m.account.state.bootstrap.children[0], { name: "Juniper", birth_date: "2019-12-10" });
  m.rows = [
    row({ weight: 23, weight_unit: "kg", length: 122, length_unit: "cm" }, "2026-12-10T02:00:00.000Z"),
    row({ weight: 3.4, weight_unit: "kg" }, "2019-12-10T02:00:00.000Z"),
  ];
  await mount();
  expect(rows()).toHaveLength(1);
  expect(rows()[0].detail).toMatch(/7 years old.*percentile/);
  expect(rows()[0].detail).not.toContain("Outside this chart");
  const chart = () => renderer!.root.findByProps({ accessibilityRole: "image" });
  await act(async () => chart().props.onLayout({ nativeEvent: { layout: { width: 340 } } }));
  expect(words()).toContain("Age in years");
  expect(words()).toContain("National Center for Health Statistics");
  expect(renderer!.root.findAll((node) => String(node.type) === "Circle")).toHaveLength(1);

  const choices = renderer!.root.findAllByProps({ accessibilityRole: "radio" });
  expect(choices.map(node => node.props.accessibilityLabel)).toEqual([
    expect.stringMatching(/^Weight, 23 kg/), expect.stringMatching(/^Height, 122 cm/), expect.stringMatching(/^BMI, 15.5 kg\/m²/),
  ]);
  await act(async () => choices[1].props.onPress());
  expect(chart().props.accessibilityLabel).toMatch(/^Height chart.*percentile/);
  await act(async () => choices[2].props.onPress());
  expect(chart().props.accessibilityLabel).toMatch(/^BMI chart.*percentile/);
  await act(async () => renderer!.root.findByProps({ label: "Age range", value: "cdc" }).props.onChange("who"));
  expect(rows()).toHaveLength(1);
  expect(rows()[0].detail).toMatch(/At birth.*percentile/);
  expect(words()).toContain("Age in months");
});

it("labels other saved readings Height or Length by age on the measurement date", async () => {
  setup("girl");
  m.account.state.bootstrap.children[0].birth_date = "2019-12-10";
  m.rows = [
    row({ length: 122, length_unit: "cm" }, "2026-12-10T02:00:00Z"),
    row({ length: 52, length_unit: "cm" }, "2019-12-11T02:00:00Z"),
  ];
  await mount();
  expect(otherRows().map(row => row.title)).toEqual(["Height 122 cm", "Length 52 cm"]);
  await act(async () => ageRange().props.onChange("who"));
  expect(otherRows().map(row => row.title)).toEqual(["Height 122 cm", "Length 52 cm"]);
});

it("plots head circumference on the second birthday and keeps later head readings editable from either age range", async () => {
  setup("girl");
  m.account.state.bootstrap.children[0].birth_date = "2024-12-10";
  const birthday = row({ head: 48.5, head_unit: "cm" }, "2026-12-10T02:00:00Z"),
    later = row({ head: 49, head_unit: "cm" }, "2027-01-10T02:00:00Z");
  m.rows = [birthday, later];
  await mount();
  await act(async () => ageRange().props.onChange("who"));
  await chooseMeasure("Head circumference");
  expect(chart().props.accessibilityLabel).toMatch(/^Head circumference chart\. 1 measurement\. The latest is 48.5 cm, .*percentile/);
  await act(async () => rows()[0].onPress());
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/record/[id]", params: { id: birthday.id } });
  await openOther("49 cm", later.id);
  await act(async () => ageRange().props.onChange("cdc"));
  await openOther("48.5 cm", birthday.id);
  await openOther("49 cm", later.id);
});

it.each([true, false])("charts a Guam second-birthday checkup before Los Angeles midnight (cached %s)", async cached => {
  setup("girl");
  m.now = new Date("2026-12-09T20:00:00Z");
  m.account.state.bootstrap.profile.timezone = "America/Los_Angeles";
  m.account.state.bootstrap.children[0].birth_date = "2024-12-10";
  const visit = { id: "visit", kind: "event", title: "2-year checkup", child_id: "kid", occurred_at: "2026-12-09T18:00:00Z",
    data: { completed_test: true, timezone: "Pacific/Guam" } };
  let finishLookup: (event: typeof visit) => void = () => undefined;
  m.account.records = cached ? [visit] : [];
  m.account.api = { record: () => new Promise<typeof visit>(resolve => { finishLookup = resolve; }) };
  m.rows = [row({ weight: 12, weight_unit: "kg", event_id: visit.id }, visit.occurred_at)];
  await mount();
  expect(ageRange().props.options).toContainEqual(expect.objectContaining({ value: "cdc" }));
  if (!cached) {
    expect(ageRange().props.value).toBe("who");
    expect(rows()[0].detail).toContain("Dec 9, 2026");
    await expectNothingAboveMoves(renderer!, ageRange, () => finishLookup(visit));
  }
  expect(ageRange().props.value).toBe("cdc");
  expect(chart().props.accessibilityLabel).toMatch(/1 measurement.*percentile/);
  expect(rows()[0].detail).toMatch(/Dec 10, 2026.*2-year checkup/);
  await expectNothingAboveMoves(renderer!, ageRange, () => ageRange().props.onChange("who"));
  expect(chart().props.accessibilityLabel).toMatch(/1 measurement.*percentile/);
  expect(rows()[0].detail).not.toContain("Outside this chart");
});

it("calls the comparison height on the CDC chart", async () => {
  setup("girl");
  m.account.state.bootstrap.children[0].birth_date = "2019-12-10";
  m.rows = [row({ length: 122, length_unit: "cm" }, "2026-12-10T02:00:00Z"),
    row({ weight: 23, weight_unit: "kg" }, "2027-01-10T02:00:00Z")];
  await mount();
  await chooseMeasure("Height");
  expect(words()).toContain("No earlier height to compare with.");
  expect(words()).toContain("entry has no height, so it isn’t compared.");
});

it("scrolls the age range chips at large Dynamic Type", async () => {
  setup("girl");
  m.account.state.bootstrap.children[0].birth_date = "2019-12-10";
  m.fontScale = 1.29;
  await mount();
  expect(ageRange().props.scroll).not.toBe(true);
  m.fontScale = 1.3;
  await act(async () => renderer!.update(<Growth />));
  expect(ageRange().props.scroll).toBe(true);
});

it("keeps the end labels on the CDC stature curves separated at standard and large text sizes", async () => {
  setup("girl");
  m.account.state.bootstrap.children[0].birth_date = "2019-12-10";
  await mount();
  await chooseMeasure("Height");
  await act(async () => chart().props.onLayout({ nativeEvent: { layout: { width: 340 } } }));
  for (const fontScale of [1, 1.6]) {
    m.fontScale = fontScale;
    await act(async () => renderer!.update(<Growth />));
    const [p90, p97] = renderer!.root.findAll(node => String(node.type) === "SvgText" && node.props.textAnchor === undefined
      && ["90", "97"].includes(node.props.children)).map(node => node.props);
    expect.soft(p90.y - p97.y, `fontScale ${fontScale}`).toBeGreaterThanOrEqual(p97.fontSize);
  }
});

it("offers a pre-birth reading for correction from the default CDC chart without comparing it", async () => {
  setup("girl");
  m.account.state.bootstrap.children[0].birth_date = "2019-12-10";
  const early = row({ weight: 3.3, weight_unit: "kg" }, "2019-12-09T02:00:00Z");
  m.rows = [early];
  await mount();
  expect(ageRange().props.value).toBe("cdc");
  expect(chart().props.accessibilityLabel).toBe("Weight chart, with no measurements yet.");
  expect(rows()).toHaveLength(0);
  await openOther("3.3 kg", early.id);
});

it("asks which chart when the profile has no answer, shows it for this visit, and stores nothing about the baby", async () => {
  setup("not_sure");
  await mount();
  expect(renderer!.root.findAll((n) => n.props.accessibilityRole === "image")).toEqual([]);
  expect(words()).toContain("CDC’s charts are separate for boys and girls.");
  const before = JSON.stringify(m.account.state);
  await act(async () => renderer!.root.findByProps({ label: "Which chart", value: "" }).props.onChange("girls"));
  expect(renderer!.root.findAll((n) => n.props.accessibilityRole === "image")).toHaveLength(1);
  expect(JSON.stringify(m.account.state)).toBe(before);
  expect(m.account.commit).not.toHaveBeenCalled();
});

it("keeps the chooser where she tapped it: the chart opens under it, and nothing above it moves (UI-07, #1009)", async () => {
  setup("not_sure");
  await mount();
  const chooser = () => renderer!.root.findAll((n) => n.props.label === "Which chart" && typeof n.type === "string")[0];
  await expectNothingAboveMoves(renderer!, chooser, () => chooser().props.onChange("girls"));
  const order = renderer!.root.findAll((n) => typeof n.type === "string" && (n.props.label === "Which chart" || n.props.accessibilityRole === "image"));
  expect(order.map((n) => n.props.label ?? n.props.accessibilityRole)).toEqual(["Which chart", "image"]);
});
it("doesn't carry a chart she picked for one baby over to another", async () => {
  setup("not_sure");
  const bootstrap = m.account.state.bootstrap;
  m.account.state = { ...m.account.state, bootstrap: { ...bootstrap, children: [...bootstrap.children, { id: "sister", name: "Mia", birth_date: "2026-12-10", revision: 1 }] } };
  await mount();
  await act(async () => renderer!.root.findByProps({ label: "Which chart", value: "" }).props.onChange("boys"));
  expect(renderer!.root.findAll((n) => n.props.accessibilityRole === "image")).toHaveLength(1);
  m.account.state = { ...m.account.state, selectedChild: "sister" };
  await act(async () => renderer!.update(<Growth />));
  expect(renderer!.root.findAll((n) => n.props.accessibilityRole === "image")).toEqual([]);
  expect(renderer!.root.findByProps({ label: "Which chart" }).props.value).toBe("");
});
it("goes straight to the chart when the profile has an answer, and can still show the other one", async () => {
  setup("boy");
  m.rows = [row({ weight: 7.5, weight_unit: "lb" }, "2026-12-10T02:00:00.000Z")];
  await mount();
  const boys = rows()[0].detail;
  await act(async () => renderer!.root.findByProps({ label: "Which chart", value: "boys" }).props.onChange("girls"));
  expect(rows()[0].detail).toContain("64th percentile");
  expect(rows()[0].detail).not.toBe(boys);
});

describe("Add a measurement (UI-07)", () => {
  const add = () => renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Add a measurement")!;
  /** What sits above the button, in order, and the chart's size: a save can change the dots, never these. */
  const above = () => {
    const shown = renderer!.root.findByType("Screen" as React.ElementType).children.filter((n): n is NonNullable<typeof n> & object => typeof n === "object");
    const at = shown.findIndex((n) => n.props.title === "Add a measurement");
    return { order: shown.slice(0, at).map((n) => (typeof n.type === "string" ? n.type : n.type.name)), chart: renderer!.root.findAll((n) => String(n.type) === "View" && n.props.accessibilityRole === "image").map((n) => n.props.style) };
  };
  it("opens the same growth form Tracker does, in its sheet, with nothing on the page opening, moving or scrolling", async () => {
    setup("girl");
    await mount();
    const before = words();
    expect(renderer!.root.findByType("Screen" as React.ElementType).props.scrollRef).toBeUndefined();
    await act(async () => add().props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/log/[tracker]", params: { tracker: "growth", child: "kid" } });
    expect(words()).toBe(before);
    // Back from the sheet, the page is as it was, and the button opens it again.
    await act(async () => m.focus.forEach((focused) => focused()));
    expect(words()).toBe(before);
    await act(async () => add().props.onPress());
    expect(m.push).toHaveBeenCalledTimes(2);
  });

  it("opens one sheet from a double tap", async () => {
    setup("girl");
    await mount();
    await act(async () => { add().props.onPress(); add().props.onPress(); });
    expect(m.push).toHaveBeenCalledOnce();
  });

  it("after a save, keeps the chart and everything above the button the same size and place; the new entry joins the list below", async () => {
    setup("girl");
    m.rows = [row({ weight: 4.2, weight_unit: "kg" }, "2027-01-20T00:00:00Z")];
    await mount();
    const before = above(), listed = rows().length;
    expect(before.chart).toHaveLength(1);
    m.rows = [...m.rows, row({ weight: 4.6, weight_unit: "kg" }, "2027-02-05T00:00:00Z")];
    await act(async () => renderer!.update(<Growth />));
    expect(rows()).toHaveLength(listed + 1);
    expect(above()).toEqual(before);
  });
});

it("charts a fresh save before the next clock tick while keeping a future reading available for correction", async () => {
  setup("girl");
  m.rows = [row({ weight: 4.2, weight_unit: "kg" }, "2027-01-20T00:00:00Z")];
  await mount();
  // Closing the sheet updates the rows, but the mounted screen's clock hasn't ticked.
  vi.setSystemTime(m.now.getTime() + 5000);
  m.rows.push(row({ weight: 4.6, weight_unit: "kg" }, new Date().toISOString()),
    row({ weight: 6.1, weight_unit: "kg" }, new Date(Date.now() + 1000).toISOString()));
  await act(async () => renderer!.update(<Growth />));
  expect(rows().map(r => r.title)).toEqual(["4.6 kg", "4.2 kg"]);
  expect(words()).toContain("Weight, 4.6 kg");
  expect(words()).toContain("Latest: 4.6 kg");
  expect(otherRows()[0]).toMatchObject({ title: "Weight 6.1 kg", detail: expect.stringContaining("Future measurement") });
  await act(async () => renderer!.root.findByProps({ accessibilityRole: "image" }).props.onLayout({ nativeEvent: { layout: { width: 340 } } }));
  expect(renderer!.root.findAll(n => String(n.type) === "Circle")).toHaveLength(2);
});

it("plots every dot in the chart's unit, whichever unit it was saved in", async () => {
  setup("girl");
  // 7.5 lb at birth is 3.4 kg, well under 5.5 kg at two months: its dot must sit lower, not at "7.5".
  m.rows = [row({ weight: 7.5, weight_unit: "lb" }, "2026-12-10T02:00:00.000Z"), row({ weight: 5.5, weight_unit: "kg" }, "2027-02-05T02:00:00.000Z")];
  await mount();
  await act(async () => renderer!.root.findByProps({ accessibilityRole: "image" }).props.onLayout({ nativeEvent: { layout: { width: 340 } } }));
  const [birth, later] = renderer!.root.findAll((n) => String(n.type) === "Circle").map((n) => n.props.cy as number);
  expect(birth).toBeGreaterThan(later);
});

it("marks the birth measurement on the chart and the list, and its row opens the profile that holds it", async () => {
  setup("girl");
  m.account.state.bootstrap.children[0].details = { sex: "girl", weight_at_birth_g: 3345 };
  await mount();
  const row = rows().find((one) => one.title === "7 lb 6 oz")!;
  expect(row.detail).toContain("At birth");
  await act(async () => row.onPress());
  // Setup's answer is changed in Edit details, not on the baby's page (D7).
  expect(m.push).toHaveBeenCalledWith({ pathname: "/child", params: { id: "kid", edit: "1" } });
  const chart = renderer!.root.findAll((n) => n.props.accessibilityRole === "image")[0];
  await act(async () => chart.props.onLayout({ nativeEvent: { layout: { width: 340 } } }));
  const labels = renderer!.root.findAll((n) => String(n.type) === "SvgText").map((n) => n.props.children);
  expect(labels).toContain("Birth");
  expect(chart.props.accessibilityLabel).toContain("7 lb 6 oz");
});

it("reads the birth and every checkup as one timeline, by age, naming the visit each came from (#978)", async () => {
  setup("girl");
  m.account.records = [{ id: "two-week", kind: "event", title: "2-week checkup", data: {} }];
  // One this phone no longer holds is read by its id; one that's gone says only that it was at a visit.
  m.account.api = { record: vi.fn(async (id: string) => { if (id === "one-month") return { id, kind: "event", title: "1-month checkup", data: {} }; throw Error("Item unavailable"); }) };
  m.rows = [
    row({ weight: 7.5, weight_unit: "lb", length: 20, length_unit: "in", head: 13.5, head_unit: "in" }, "2026-12-09T23:00:00.000Z"),
    { ...row({ weight: 8.25, weight_unit: "lb", event_id: "two-week" }, "2026-12-24T23:00:00.000Z"), id: "visit-a" },
    { ...row({ weight: 9.5, weight_unit: "lb", event_id: "one-month" }, "2027-01-09T23:00:00.000Z"), id: "visit-b" },
    { ...row({ weight: 10.5, weight_unit: "lb", event_id: "gone" }, "2027-01-20T23:00:00.000Z"), id: "visit-c" },
  ];
  await mount();
  await act(async () => { await Promise.resolve(); });
  expect(m.account.api.record.mock.calls.map(([id]: [string]) => id).sort()).toEqual(["gone", "one-month"]);
  expect(rows().map((props) => props.detail.split(" · ").slice(0, 3))).toEqual([
    ["Jan 21, 2027", "6 weeks old", "At a visit"],
    ["Jan 10, 2027", "4 weeks old", "1-month checkup"],
    ["Dec 25, 2026", "2 weeks old", "2-week checkup"],
    ["Dec 10, 2026", "At birth", "64th percentile"],
  ]);
});

it("retries a transient visit lookup on the next care refresh", async () => {
  setup("girl");
  m.account.records = [];
  m.account.api = { record: vi.fn().mockRejectedValueOnce(Error("offline")).mockResolvedValue({
    id: "visit", kind: "event", title: "Recovered checkup", data: {},
  }) };
  m.rows = [row({ weight: 7.25, weight_unit: "lb", event_id: "visit" }, "2026-12-10T16:00:00Z")];
  await mount();
  expect(m.account.api.record).toHaveBeenCalledOnce();
  m.seq++;
  await act(async () => renderer!.update(<Growth />));
  expect(rows()[0].detail).toContain("Recovered checkup");
});

it("sends a caregiver to the baby's page from setup's At birth row, since they can't edit it (D7)", async () => {
  setup("girl");
  const bootstrap = m.account.state.bootstrap;
  m.account.state.bootstrap = { ...bootstrap, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "f", kind: "family", role: "caregiver", generation: 1, access_version: 1 }],
    children: [{ ...bootstrap.children[0], space_id: "f", details: { sex: "girl", weight_at_birth_g: 3345 } }] };
  await mount();
  await act(async () => rows().find((one) => one.title === "7 lb 6 oz")!.onPress());
  expect(m.push).toHaveBeenCalledWith({ pathname: "/child", params: { id: "kid" } });
});

it("keeps setup's birth weight beside a checkup on the birth day, and names the checkup, not At birth (D7)", async () => {
  setup("girl");
  m.account.state.bootstrap.children[0].details = { sex: "girl", weight_at_birth_g: 3402 };
  m.account.records = [{ id: "hospital", kind: "event", title: "Hospital checkup", data: {} }];
  m.rows = [{ ...row({ weight: 7.25, weight_unit: "lb", event_id: "hospital" }, "2026-12-10T05:00:00.000Z"), id: "check" }];
  await mount();
  expect(rows().find((one) => one.title === "7 lb 8 oz")?.detail).toContain("At birth");
  const visit = rows().find((one) => one.title === "7 lb 4 oz")!;
  expect(visit.detail).toContain("Hospital checkup");
  expect(visit.detail).not.toContain("At birth");
});

it.each([true, false])("charts a Guam birth-day checkup in Los Angeles with a cached or fetched visit (cached %s)", async cached => {
  setup("girl");
  m.account.state.bootstrap.profile.timezone = "America/Los_Angeles";
  const visit = { id: "visit", kind: "event", title: "Newborn checkup", child_id: "kid", occurred_at: "2026-12-09T16:00:00Z", data: { completed_test: true, timezone: "Pacific/Guam" } };
  m.account.records = cached ? [visit] : [];
  m.account.api = { record: vi.fn(async () => visit) };
  m.rows = [row({ weight: 7.25, weight_unit: "lb", event_id: "visit" }, visit.occurred_at)];
  m.rows.push({ ...row({ weight: 8.25, weight_unit: "lb", event_id: "visit" }, "2026-12-15T20:00:00Z"), id: "corrected" });
  await mount();
  expect(rows().find(one => one.title === "8 lb 4 oz")!.detail).toContain("Dec 15, 2026");
  const detail = rows().find(one => one.title === "7 lb 4 oz")!.detail;
  expect(detail).toContain("Dec 10, 2026");
  expect(detail).toContain("Newborn checkup");
  expect(detail).not.toContain("Outside this chart");
});

it.each(["2027-03-08", "2027-03-10"])("plots a completed Guam measurement before LA midnight for birth date %s", async birth => {
  setup("girl");
  const previous = m.now;
  try {
    m.now = new Date("2027-03-09T19:00:00Z");
    m.account.state.bootstrap.children[0].birth_date = birth;
    m.account.state.bootstrap.profile.timezone = "America/Los_Angeles";
    const visit = { id: "visit", kind: "event", title: "Checkup", child_id: "kid", occurred_at: "2027-03-09T16:30:00Z", data: { completed_test: true, timezone: "Pacific/Guam" } };
    m.account.records = [visit];
    m.rows = [row({ weight: 7.25, weight_unit: "lb", event_id: "visit" }, visit.occurred_at)];
    if (birth === "2027-03-08") m.rows.push({ ...row({ weight: 8.25, weight_unit: "lb", event_id: "visit", visit_time_edited: true }, "2027-03-09T18:00:00Z"), id: "edited" });
    await mount();
    if (birth === "2027-03-08") expect(rows().find(one => one.title === "8 lb 4 oz")!.detail).toContain("Mar 9, 2027");
    const detail = rows().find(one => one.title === "7 lb 4 oz")!.detail;
    expect(detail).toContain("Mar 10, 2027");
    expect(detail).not.toContain("Outside this chart");
  } finally { m.now = previous; }
});

it("refreshes an uncached checkup after a successful lookup when the clinician date changes", async () => {
  setup("girl");
  m.account.records = [];
  m.account.state.bootstrap.profile.timezone = "Pacific/Honolulu";
  const visit = { id: "visit", kind: "event", title: "Checkup", child_id: "kid", occurred_at: "2026-12-19T22:00:00Z",
    data: { completed_test: true, timezone: "Pacific/Kiritimati" } };
  m.account.api = { record: vi.fn().mockResolvedValueOnce(visit).mockResolvedValue({ ...visit, occurred_at: "2026-12-20T22:00:00Z" }) };
  m.rows = [row({ weight: 7.25, weight_unit: "lb", event_id: "visit" }, visit.occurred_at)];
  await mount();
  expect(rows()[0].detail).toContain("Dec 20, 2026");
  m.seq++;
  await act(async () => renderer!.update(<Growth />));
  expect(rows()[0].detail).toContain("Dec 19, 2026");
});

it("keeps a pre-birth reading available to correct without treating it as the latest weight", async () => {
  setup();
  m.account.state.bootstrap.children[0].details = { weight_at_birth_g: 3400 };
  const early = row({ weight: 3.3, weight_unit: "kg" }, "2026-12-09T02:00:00Z");
  m.rows = [early];
  await mount();
  expect(rows().map(r => r.title)).toEqual(["3.4 kg", "3.3 kg"]);
  expect(rows()[1].detail).toContain("Outside this chart");
  expect(words()).toContain("Weight, 3.4 kg");
  expect(words()).toContain("No earlier weight to compare with.");
  await act(async () => rows()[1].onPress());
  expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: early.id } });
});
