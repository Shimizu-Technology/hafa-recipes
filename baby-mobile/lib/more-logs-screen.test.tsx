import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));
import { emptyState, type BabyRecord, type DeviceState, type Mutation } from "./models";
import { pendingRecords } from "./outbox";

const scope = vi.hoisted(() => ({ asked: [] as string[], answer: "Log another dose", effects: new Set<() => (() => void) | void>(), focus: (() => () => undefined) as () => unknown, account: null as any, toast: vi.fn(), push: vi.fn(), rows: [] as unknown[], care: {} as Record<string, unknown>, options: [] as any[] }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }));
vi.mock("react-native", () => ({
  View: "View", Text: "Text", Pressable: "Pressable", TextInput: "TextInput", ScrollView: "ScrollView", useWindowDimensions: () => ({ fontScale: 1 }),
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) }, Platform: { OS: "ios" },
  Alert: { alert: (title: string, question: string, buttons: { text: string; onPress: () => void }[]) => { scope.asked.push(`${title} ${question}`); buttons.find((one) => one.text === scope.answer)?.onPress(); } },
  AccessibilityInfo: { isScreenReaderEnabled: async () => false, announceForAccessibility() {} },
  Animated: { View: "AnimatedView", Value: class { setValue() {} stopAnimation() {} }, timing: () => ({ start(done?: (result: { finished: boolean }) => void) { done?.({ finished: true }); } }) },
}));
// Every mounted screen effect, run together as one focus, with their blurs together as its cleanup.
vi.mock("expo-router", async () => {
  const React = await import("react");
  scope.focus = () => { const blurs = [...scope.effects].map((effect) => effect()); return () => blurs.forEach((blur) => blur?.()); };
  return { router: { push: scope.push, navigate: scope.push }, useFocusEffect: (effect: () => () => void) => React.useEffect(() => {
    scope.effects.add(effect);
    return () => { scope.effects.delete(effect); };
  }, [effect]) };
});
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: (options: unknown) => { scope.options.push(options); return { all: [...pendingRecords(scope.account.state), ...scope.rows], rows: [], loading: false, error: "", stale: false, refresh: vi.fn(), ...scope.care }; } }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/care-glance", () => import("./care-glance"));
vi.mock("@/lib/feed-timer", () => import("./feed-timer"));
vi.mock("@/lib/running-feed", () => import("./running-feed"));
vi.mock("@/lib/feed-reducer", () => import("./feed-reducer"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/more-logs", () => import("./more-logs"));
vi.mock("@/lib/trackers", () => import("./trackers"));
vi.mock("../components/date-field", () => ({ DateField: "DateField" }));
vi.mock("../components/motion", () => ({ useReducedMotion: () => false }));
vi.mock("../components/feed-timer", () => ({ useSecondClock: () => new Date() }));
const ui = vi.hoisted(() => ({ undoSettle: 0, Copy: "Copy", KeyboardDone: "KeyboardDone", PressTarget: "Pressable", Icon: "Icon", Chips: "Chips", easeOut: () => 0, fonts: {}, radii: {}, typeScale: { footnote: {}, caption: {} },
  useColors: () => ({}), useClosingToast: () => scope.toast, useToast: () => scope.toast, tap: () => undefined, Button: "Button", Field: "Field", OnSurface: "OnSurface", KeyboardSave: { Provider: "KeyboardSave" } }));
vi.mock("../components/ui", () => ui);
vi.mock("@/components/ui", () => ui);
import { useEffect, useRef } from "react";
import { Pressable, View } from "react-native";
import { MoreLogs } from "../components/more-logs";
import { SavedLog, TrackerPanel } from "../components/tracker-panel";
import { SavedRow, useLogFlow } from "../components/quick-log";
import type { PastDay } from "../components/quick-time";
import type { Child } from "./models";
import { amendCare } from "./quick-care";
import { panelTrackers, trackerById, type Tracker } from "./trackers";

/**
 * The panels, one open at a time beside what just saved, as the log sheet holds them. Tiles here only open them, so a
 * panel's own behaviour (switching baby, a fever, another day) is tested apart from where it opens.
 */
function Inline({ child, now, pastDay, shown }: { child: Child; now: Date; pastDay?: PastDay; shown: readonly Tracker[] }) {
  const flow = useLogFlow<string>(pastDay), open = shown.find((tracker) => tracker.id === flow.panel), shownFor = useRef(child.id);
  useEffect(() => {
    if (shownFor.current === child.id) return;
    shownFor.current = child.id;
    flow.setNotice(null);
    if (open?.about !== "her") flow.close();
  }, [child.id]);
  return <View>
    <SavedLog flow={flow} now={now} day={pastDay} timeZone="Pacific/Guam" />
    {open && <TrackerPanel tracker={open} child={child} now={now} pastDay={pastDay} flow={flow} />}
    {shown.map((tracker) => <Pressable key={tracker.id} accessibilityLabel={tracker.label} onPress={() => flow.toggle(tracker.id)} />)}
  </View>;
}

const child = { id: "baby", name: "Mia", revision: 1, birth_date: "2026-11-01" };
let renderer: ReactTestRenderer | undefined;
function setup(change: (state: DeviceState) => DeviceState = (state) => state) {
  const b = {
    units: "us" as const, get records() { return pendingRecords(b.state); },
    state: change({ ...emptyState(), bootstrap: { generation: 2, active: true, ai_available: false, children: [child], profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } }) as DeviceState,
    commit: vi.fn(async (next: (state: DeviceState) => DeviceState) => { b.state = next(b.state); }),
    queue: vi.fn(async (m: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; }),
    sync: vi.fn(async () => undefined),
  };
  scope.account = b;
  return b;
}
const mount = async (pastDay?: { key: string; timezone?: string | null }, stage: "born" | "expecting" = "born") => { await act(async () => { renderer = create(<Inline child={child} now={new Date("2026-11-04T17:00:00.000Z")} pastDay={pastDay} shown={panelTrackers(stage)} />); }); };
const press = async (label: string) => { await act(async () => { renderer!.root.findAll((n) => String(n.type) === "Pressable").find((n) => n.props.accessibilityLabel === label || n.props.accessibilityLabel?.startsWith(`${label},`))!.props.onPress(); }); };
const labels = () => renderer!.root.findAll((n) => String(n.type) === "Pressable").map((n) => n.props.accessibilityLabel);
const type = async (label: string, text: string) => { await act(async () => renderer!.root.findAll((n) => String(n.type) === "Field").find((n) => n.props.label === label)!.props.onChange(text)); };
const save = async (label: string) => { await act(async () => { renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.accessibilityLabel === label)!.props.onPress(); }); };
const saved = () => scope.account.state.outbox.filter((m: Mutation) => m.type === "save").map((m: any) => m.record as BabyRecord);

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); scope.toast.mockReset(); scope.push.mockReset(); scope.rows = []; scope.care = {}; scope.options = []; scope.effects.clear(); scope.asked = []; scope.answer = "Log another dose"; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

describe("the saved row beside tiles that don't move", () => {
  const row = () => renderer!.root.findAll((n) => String(n.type) === "AnimatedView")[0];
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const logged = async () => {
    setup();
    await mount();
    await press("Pumping");
    await press("Save left");
    expect(row().props.pointerEvents).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(9100); });
  };
  it("fades but keeps its place, so the tiles stay under her thumb, and can't be pressed or heard", async () => {
    await logged();
    expect(row()).toBeDefined();
    expect(row().props.pointerEvents).toBe("none");
    expect(row().props.accessibilityElementsHidden).toBe(true);
    expect(row().props.importantForAccessibility).toBe("no-hide-descendants");
  });
  it("gives its place back when she opens the next tile, which moves them anyway", async () => {
    await logged();
    await press("Temperature");
    expect(labels().some((label) => label?.startsWith("Undo"))).toBe(false);
    expect(renderer!.root.findAll((n) => String(n.type) === "AnimatedView")).toHaveLength(0);
  });
  it("gives its place back when she leaves the screen, so she doesn't come back to a gap", async () => {
    await logged();
    await act(async () => { (scope.focus() as () => void)(); });
    expect(renderer!.root.findAll((n) => String(n.type) === "AnimatedView")).toHaveLength(0);
  });
  it("leaves a row still showing alone when she leaves the screen", async () => {
    setup();
    await mount();
    await press("Pumping");
    await press("Save left");
    await act(async () => { (scope.focus() as () => void)(); });
    expect(row()).toBeDefined();
    expect(labels().some((label) => label?.startsWith("Undo"))).toBe(true);
  });
});

it("hands a form's Save to the bar above the keyboard, doing what its own Save does", async () => {
  setup();
  await mount();
  await press("Temperature");
  const bar = renderer!.root.findAll((n) => String(n.type) === "KeyboardSave")[0], save = renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.accessibilityLabel === "Save temperature")!;
  expect(bar.props.value.label).toBe(save.props.accessibilityLabel);
  await act(async () => bar.props.value.onPress());
  // Nothing typed: it says so in the panel, as its own Save does.
  expect(saved()).toHaveLength(0);
  expect(renderer!.root.findAll((n) => n.props.accessibilityLiveRegion === "polite")).toHaveLength(1);
  await press("Note");
  const note = renderer!.root.findAll((n) => String(n.type) === "KeyboardSave")[0];
  expect(note.props.value.label).toBe("Save note");
});
it("wraps five feelings rather than squeezing them until 'Rough' splits", async () => {
  setup();
  await mount();
  await press("How I’m feeling");
  const rough = renderer!.root.findAll((n) => String(n.type) === "Pressable").find((n) => n.props.accessibilityLabel === "Rough")!;
  expect(Object.assign({}, ...[rough.props.style].flat()).flexBasis).toBe("30%");
});
it("offers each stage its own trackers, from the list", async () => {
  setup();
  await mount();
  // Hers stay available after the birth, after the baby's.
  expect(labels()).toEqual(["Spit-up", "Pumping", "Medicine", "Temperature", "Growth", "Note", "Custom", "How I’m feeling", "My weight", "Blood pressure", "My vitamins & medicine"]);
  await act(async () => renderer!.unmount());
  setup();
  await mount(undefined, "expecting");
  expect(labels()).toEqual(["How I’m feeling", "My weight", "Blood pressure", "My vitamins & medicine"]);
});
it("shows nothing with nothing to show, opens a form in its sheet, and sends a tile with no form where it goes", async () => {
  setup();
  await act(async () => { renderer = create(<MoreLogs child={child} shown={[]} />); });
  expect(renderer!.toJSON()).toBeNull();
  await act(async () => renderer!.unmount());
  setup();
  await act(async () => { renderer = create(<MoreLogs child={child} pastDay={{ key: "2026-11-02" }} shown={[trackerById("kicks")!, trackerById("diaper")!, trackerById("medicine")!]} />); });
  const back = () => act(async () => { scope.focus(); });
  await press("Kick counter");
  expect(scope.push).toHaveBeenLastCalledWith("/kicks");
  await back();
  await press("Diaper");
  expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/add", params: { open: "diaper" } });
  await back();
  // The form is in a sheet over the page, for this baby and this day, so nothing on the page opens or moves.
  await press("Medicine");
  expect(scope.push).toHaveBeenLastCalledWith({ pathname: "/log/[tracker]", params: { tracker: "medicine", child: "baby", day: "2026-11-02" } });
  expect(renderer!.root.findAll((n) => String(n.type) === "Field")).toHaveLength(0);
});

it("opens the same panel away from Today: a host needs only the flow, and it saves with Undo", async () => {
  const b = setup();
  function Add() {
    const flow = useLogFlow<string>();
    return <><SavedLog flow={flow} now={new Date()} /><TrackerPanel tracker={trackerById("pumping")!} child={child} now={new Date()} flow={flow} /></>;
  }
  await act(async () => { renderer = create(<Add />); });
  await press("Save right");
  expect(saved()[0]).toMatchObject({ kind: "pumping", child_id: "baby", data: { side: "right", amount: 3, unit: "oz" } });
  await press("Undo Pumping, Right, 3 oz");
  expect(pendingRecords(b.state).filter((row) => row.kind === "pumping")).toEqual([]);
});

it("logs what she says about herself with no baby on it, and adds nothing to her numbers", async () => {
  setup();
  await mount(undefined, "expecting");
  await press("How I’m feeling");
  await press("Tired");
  expect(saved()[0]).toMatchObject({ kind: "custom", child_id: null, title: "Tired", data: { label: "How I'm feeling" } });
  await press("My weight");
  await type("Weight (lb)", "145.5");
  await save("Save my weight");
  expect(saved()[1]).toMatchObject({ kind: "custom", child_id: null, title: "My weight", data: { label: "My weight", value: 145.5, unit: "lb" } });
  await press("Blood pressure");
  await type("Top number", "190");
  await type("Bottom number", "120");
  await save("Save blood pressure");
  expect(saved()[2]).toMatchObject({ kind: "custom", child_id: null, title: "190/120", data: { label: "Blood pressure" } });
  expect(JSON.stringify(renderer!.toJSON())).not.toMatch(/high|normal|low\b|call|doctor|worry|range|hospital/i);
  await press("My vitamins & medicine");
  await type("What you took", "Prenatal");
  await save("Save my vitamins & medicine");
  expect(saved()[3]).toMatchObject({ kind: "custom", child_id: null, title: "Prenatal", data: { label: "Vitamins and medicine" } });
  await press("My vitamins & medicine");
  await press("Prenatal");
  // It can hold a medicine, so the chip only fills the form, and a second one so soon asks first.
  expect(saved()).toHaveLength(4);
  await save("Save my vitamins & medicine");
  expect(scope.asked.at(-1)).toBe("Logged just now. Log another dose of Prenatal?");
  expect(saved()[4]).toMatchObject({ title: "Prenatal", child_id: null });
});

it("logs pumping in two taps, at now, with its baby, and Undo takes it back", async () => {
  const b = setup();
  await mount();
  const before = Date.now();
  await press("Pumping");
  await press("Save left");
  const [record] = saved();
  expect(record).toMatchObject({ kind: "pumping", child_id: "baby", title: "Pumping", data: { side: "left", amount: 3, unit: "oz" } });
  expect(new Date(record.occurred_at).getTime()).toBeGreaterThanOrEqual(before);
  expect(b.queue).toHaveBeenCalledTimes(1);
  // Still here, ready for the next one: no save-and-go-back.
  expect(labels()).toContain("Medicine");
  expect(scope.push).not.toHaveBeenCalled();
  await press("Undo Pumping, Left, 3 oz");
  expect(pendingRecords(b.state).filter((row) => row.kind === "pumping")).toEqual([]);
});

it("fills the form from a medicine she has given before, and only Save records the dose", async () => {
  const field = (label: string) => renderer!.root.findAll((n) => String(n.type) === "Field").find((n) => n.props.label === label)!.props;
  setup();
  await mount();
  await press("Medicine");
  await type("Name", "Vitamin D");
  await type("Dose (optional)", "1 mL");
  await save("Save medicine");
  expect(saved()).toHaveLength(1);
  expect(saved()[0]).toMatchObject({ kind: "medicine", title: "Vitamin D", data: { name: "Vitamin D", dose: "1 mL" } });
  await press("Medicine");
  await press("Vitamin D");
  // A half-asleep tap can't be a second dose.
  expect(saved()).toHaveLength(1);
  expect(field("Name").value).toBe("Vitamin D");
  expect(field("Dose (optional)").value).toBe("");
  const words = JSON.stringify(renderer!.toJSON());
  expect(words).toContain("1 mL · Last");
  // As Today's card asks: a second dose this soon is likelier a second parent than a plan.
  scope.asked = []; scope.answer = "Don’t log";
  await save("Save medicine");
  expect(scope.asked).toEqual(["Logged just now. Log another dose of Vitamin D?"]);
  expect(saved()).toHaveLength(1);
  // What she filled in is still there.
  expect(field("Name").value).toBe("Vitamin D");
  scope.answer = "Log another dose";
  await save("Save medicine");
  expect(saved()).toHaveLength(2);
  expect(saved()[1]).toMatchObject({ kind: "medicine", title: "Vitamin D", data: { name: "Vitamin D" } });
  expect(saved()[1].data.dose).toBeUndefined();
});
it("lets her change the dose a chip filled in, and a typed name replaced by another chip keeps nothing of the first", async () => {
  const field = (label: string) => renderer!.root.findAll((n) => String(n.type) === "Field").find((n) => n.props.label === label)!.props;
  setup();
  scope.rows = [
    { id: "a", kind: "medicine", title: "Vitamin D", body: "", child_id: "baby", occurred_at: "2026-11-04T01:00:00.000Z", revision: 1, data: { name: "Vitamin D", dose: "1 mL" } },
    { id: "b", kind: "medicine", title: "Tylenol", body: "", child_id: "baby", occurred_at: "2026-11-03T01:00:00.000Z", revision: 1, data: { name: "Tylenol" } },
  ] as any;
  await mount();
  await press("Medicine");
  await press("Vitamin D");
  await type("Dose (optional)", "2 mL");
  await save("Save medicine");
  expect(saved()[0]).toMatchObject({ title: "Vitamin D", data: { name: "Vitamin D", dose: "2 mL" } });
  await press("Medicine");
  await press("Vitamin D");
  await press("Tylenol");
  expect(field("Name").value).toBe("Tylenol");
  expect(field("Dose (optional)").value).toBe("");
});

describe("typing a pumping amount", () => {
  const amount = (unit = "oz") => renderer!.root.findAll((n) => String(n.type) === "TextInput").find((n) => n.props.accessibilityLabel === `Amount in ${unit}`)!;
  const typeAmount = async (text: string, unit?: string) => { await act(async () => amount(unit).props.onChangeText(text)); };
  it("saves exactly what she typed, in the unit she chose, with no steps to get there", async () => {
    setup();
    await mount();
    await press("Pumping");
    await press("Milliliters");
    await typeAmount("7", "mL");
    await press("Save left");
    expect(saved()[0]).toMatchObject({ kind: "pumping", data: { side: "left", amount: 7, unit: "ml" } });
    expect(scope.toast).not.toHaveBeenCalled();
  });
  it("gives back a typed amount after switching there and back, and saves only the amount and unit", async () => {
    setup();
    await mount();
    await press("Pumping");
    await press("Milliliters");
    await typeAmount("7", "mL");
    await press("Ounces");
    expect(amount().props.value).toBe("0.25");
    await press("Milliliters");
    expect(amount("mL").props.value).toBe("7");
    await press("Save left");
    expect(saved()[0].data).toEqual({ side: "left", amount: 7, unit: "ml" });
  });
  it("keeps a decimal in ounces, and the buttons carry on from what she typed", async () => {
    setup();
    await mount();
    await press("Pumping");
    await typeAmount("1.5");
    expect(amount().props.value).toBe("1.5");
    await press("More");
    expect(amount().props.value).toBe("1.75");
    await press("Save both");
    expect(saved()[0]).toMatchObject({ data: { side: "both", amount: 1.75, unit: "oz" } });
  });
  it("won't save with no amount, and says so", async () => {
    setup();
    await mount();
    await press("Pumping");
    for (const nothing of ["", "0", "."]) {
      await typeAmount(nothing);
      await press("Save left");
      expect(saved()).toHaveLength(0);
    }
    expect(JSON.stringify(renderer!.toJSON())).toContain("Enter the amount first.");
    await typeAmount("2");
    expect(JSON.stringify(renderer!.toJSON())).not.toContain("Enter the amount first.");
    await press("Save left");
    expect(saved()).toHaveLength(1);
  });
  it("won't save more than the service can hold", async () => {
    setup();
    await mount();
    await press("Pumping");
    await typeAmount("10001");
    await press("Save left");
    expect(saved()).toHaveLength(0);
  });
});

it("says what's wrong with a temperature, saves nothing, and adds no reading of it", async () => {
  setup();
  await mount();
  await press("Temperature");
  await type("Temperature", "37");
  await save("Save temperature");
  expect(saved()).toEqual([]);
  expect(JSON.stringify(renderer!.toJSON())).toContain("Check the number and whether it’s °F or °C.");
  await type("Temperature", "100.3");
  await save("Save temperature");
  expect(saved()[0]).toMatchObject({ kind: "temperature", data: { value: 100.3, unit: "f" } });
  expect(JSON.stringify(renderer!.toJSON())).not.toMatch(/fever|high|normal|call|doctor|worry/i);
});

describe("a fever logged for a baby under 12 weeks", () => {
  const doctor = { name: "Dr. Cruz", phone: "671-555-0100" },
    withDoctor = (state: DeviceState) => ({ ...state, bootstrap: { ...state.bootstrap!, contacts: {}, children: [{ ...child, details: { doctor } }] } }) as DeviceState,
    logTemperature = async (value: string, scale?: string) => {
      await press("Temperature");
      if (scale) await act(async () => renderer!.root.findAll((n) => String(n.type) === "Chips").find((n) => n.props.label === "Scale")!.props.onChange(scale));
      await type("Temperature", value);
      await save("Save temperature");
    },
    text = () => JSON.stringify(renderer!.toJSON()),
    callButton = () => renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.accessibilityLabel === "Call Dr. Cruz, 671-555-0100");
  // Mia was born November 1, so December 6 is day 35 and January 24 is day 84.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-06T02:00:00Z")); });
  afterEach(() => { vi.useRealTimers(); });

  it("says to call the pediatrician now, with the baby's doctor to call and AAP as the source", async () => {
    setup(withDoctor); await mount();
    await logTemperature("100.4");
    expect(saved()[0]).toMatchObject({ kind: "temperature", data: { value: 100.4, unit: "f" } });
    expect(text()).toContain("Call your pediatrician now");
    expect(text()).toContain("younger than 3 months (12 weeks) and has a temperature of 100.4°F (38.0°C) or higher");
    expect(callButton()).toBeDefined();
    expect(renderer!.root.findAll((n) => n.props.accessibilityLabel === "Source: AAP, when to call the pediatrician")).not.toHaveLength(0);
  });
  it("goes by the scale she logged, so 38.0 °C counts and 37.9 °C doesn't", async () => {
    setup(withDoctor); await mount();
    await logTemperature("37.9", "c");
    expect(saved()[0]).toMatchObject({ data: { value: 37.9, unit: "c" } });
    expect(text()).not.toContain("Call your pediatrician now");
    await logTemperature("38.0", "c");
    expect(saved()[1]).toMatchObject({ data: { value: 38, unit: "c" } });
    expect(text()).toContain("Call your pediatrician now");
  });
  it("offers Help when no doctor's number is saved", async () => {
    setup(); await mount();
    await logTemperature("101");
    expect(text()).toContain("Call your pediatrician now");
    expect(callButton()).toBeUndefined();
    await act(async () => renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Open Help")!.props.onPress());
    expect(scope.push).toHaveBeenCalledWith("/help");
  });
  it("stays after the saved row fades, until she leaves", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-06T02:00:00Z"));
    setup(withDoctor); await mount();
    await logTemperature("100.4");
    await act(async () => { await vi.advanceTimersByTimeAsync(9100); });
    expect(renderer!.root.findAll((n) => String(n.type) === "AnimatedView")[0].props.pointerEvents).toBe("none");
    expect(text()).toContain("Call your pediatrician now");
    expect(callButton()).toBeDefined();
    await act(async () => { (scope.focus() as () => void)(); });
    expect(text()).not.toContain("Call your pediatrician now");
  });
  it("calls the baby's doctor on the birth date, even when the phone's own clock is still on the day before", async () => {
    const zone = process.env.TZ, born = { ...child, birth_date: "2026-12-06", details: { doctor } };
    process.env.TZ = "Pacific/Honolulu";
    try {
      // 1 a.m. on December 6 in Guam is still December 5 on a phone set to Hawaii time.
      vi.setSystemTime(new Date("2026-12-05T15:00:00Z"));
      expect(new Date().getDate()).toBe(5);
      setup((state) => ({ ...state, bootstrap: { ...state.bootstrap!, contacts: { doctor: { name: "Dr. Mom", phone: "671-555-0199" } }, children: [born] } }) as DeviceState);
      await act(async () => { renderer = create(<Inline child={born} now={new Date()} shown={panelTrackers("born")} />); });
      await logTemperature("100.4");
      expect(text()).toContain("Call your pediatrician now");
      expect(callButton()).toBeDefined();
      expect(text()).not.toContain("Dr. Mom");
    } finally { process.env.TZ = zone; }
  });
  it("with no baby's doctor saved, offers Help and nobody from the people to call, even ones she added herself", async () => {
    const people = { entries: [{ id: "doctor", name: "Dr. Mom", phone: "671-555-0199", call: true, role: "doctor" }, { id: "l", name: "Dr. Cruz", phone: "671-555-0100", note: "Pediatrician", call: true }], call_sheet: [] };
    setup((state) => ({ ...state, bootstrap: { ...state.bootstrap!, contacts: { doctor: { name: "Dr. Mom", phone: "671-555-0199" } },
      care_contacts: { space_id: null, revision: 2, shared: false, people } } }) as DeviceState);
    await mount();
    await logTemperature("100.4");
    expect(text()).toContain("Call your pediatrician now");
    expect(callButton()).toBeUndefined();
    expect(text()).not.toMatch(/Dr\. Mom|671-555-0199|Pediatrician|671-555-0100/);
    expect(renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Open Help")).toBeDefined();
  });
  it("never offers the parent's own doctor: with no baby's doctor saved, it's Help", async () => {
    setup((state) => ({ ...state, bootstrap: { ...state.bootstrap!, contacts: { doctor: { name: "Dr. Mom", phone: "671-555-0199" } } } }) as DeviceState);
    await mount();
    await logTemperature("100.4");
    expect(text()).toContain("Call your pediatrician now");
    expect(text()).not.toMatch(/Dr\. Mom|671-555-0199/);
    expect(renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Open Help")).toBeDefined();
  });
  it("calls this baby's own doctor when two babies' doctors share a clinic number", async () => {
    const second = { ...child, id: "baby-2", name: "Ana", details: { doctor: { name: "Dr. Lee", phone: "671-555-0100" } } };
    setup((state) => ({ ...state, bootstrap: { ...state.bootstrap!, contacts: {}, children: [{ ...child, details: { doctor } }, second] } }) as DeviceState);
    await act(async () => { renderer = create(<Inline child={second} now={new Date("2026-11-04T17:00:00.000Z")} shown={panelTrackers("born")} />); });
    await logTemperature("100.4");
    expect(renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => String(n.props.accessibilityLabel ?? "").startsWith("Call Dr. Lee"))).toBeDefined();
    expect(text()).toContain("Dr. Lee");
    expect(text()).not.toContain("Dr. Cruz");
  });
  it("calls a saved number that only differs from another baby's by a leading plus", async () => {
    const second = { ...child, id: "baby-2", name: "Ana", details: { doctor: { name: "Dr. Lee", phone: "+1 671-555-0100" } } };
    setup((state) => ({ ...state, bootstrap: { ...state.bootstrap!, contacts: {}, children: [{ ...child, details: { doctor: { name: "Dr. Cruz", phone: "1 671-555-0100" } } }, second] } }) as DeviceState);
    await act(async () => { renderer = create(<Inline child={second} now={new Date("2026-11-04T17:00:00.000Z")} shown={panelTrackers("born")} />); });
    await logTemperature("100.4");
    expect(renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => String(n.props.accessibilityLabel ?? "").startsWith("Call Dr. Lee"))).toBeDefined();
    expect(renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Open Help")).toBeUndefined();
  });
  it("decides again when the saved reading's time moves before the birth", async () => {
    setup(withDoctor); await mount();
    await logTemperature("100.4");
    expect(text()).toContain("Call your pediatrician now");
    await act(async () => renderer!.root.findByType(SavedRow).props.onMove("2026-10-30T00:00:00.000Z"));
    expect(saved().at(-1)).toMatchObject({ occurred_at: "2026-10-30T00:00:00.000Z" });
    expect(text()).not.toContain("Call your pediatrician now");
  });
  it("decides again when the saved reading's value or scale changes", async () => {
    const b = setup(withDoctor); await mount();
    await logTemperature("100.4");
    const id = saved()[0].id, again = () => act(async () => renderer!.update(<Inline child={child} now={new Date("2026-11-04T17:00:00.000Z")} shown={panelTrackers("born")} />));
    await act(async () => amendCare(b as any, id, () => ({ data: { value: 99.5, unit: "f" } as unknown as BabyRecord["data"] })));
    await again();
    expect(text()).not.toContain("Call your pediatrician now");
    await act(async () => amendCare(b as any, id, () => ({ data: { value: 99.5, unit: "c" } as unknown as BabyRecord["data"] })));
    await again();
    expect(text()).toContain("Call your pediatrician now");
  });
  it("ends when she leaves before the row fades, so a fade while she's away can't bring it back", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-06T02:00:00Z"));
    setup(withDoctor); await mount();
    await logTemperature("100.4");
    expect(text()).toContain("Call your pediatrician now");
    await act(async () => { (scope.focus() as () => void)(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(9100); });
    expect(text()).not.toContain("Call your pediatrician now");
    // Back on the screen: the focus effect runs again, and the line stays gone.
    await act(async () => { scope.focus(); });
    expect(text()).not.toContain("Call your pediatrician now");
  });
  it("stays when another tracker opens after the row fades, until she leaves", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-06T02:00:00Z"));
    setup(withDoctor); await mount();
    await logTemperature("100.4");
    await act(async () => { await vi.advanceTimersByTimeAsync(9100); });
    await press("Pumping");
    expect(renderer!.root.findAll((n) => String(n.type) === "AnimatedView")).toHaveLength(0);
    expect(text()).toContain("Call your pediatrician now");
    expect(callButton()).toBeDefined();
    await press("Pumping");
    expect(text()).toContain("Call your pediatrician now");
    await act(async () => { (scope.focus() as () => void)(); });
    expect(text()).not.toContain("Call your pediatrician now");
  });
  it("is gone once she undoes the reading", async () => {
    setup(withDoctor); await mount();
    await logTemperature("100.4");
    await press("Undo 100.4 °F");
    expect(text()).not.toContain("Call your pediatrician now");
  });
  it("isn't shown once the baby is 12 weeks old", async () => {
    vi.setSystemTime(new Date("2027-01-24T02:00:00Z"));
    setup(withDoctor); await mount();
    await logTemperature("102");
    expect(saved()[0]).toMatchObject({ data: { value: 102, unit: "f" } });
    expect(text()).not.toMatch(/Call your pediatrician now|Dr\. Cruz/);
  });
});

it("keeps a note in the body of a custom entry labelled Note, and a custom log under her own words", async () => {
  setup();
  await mount();
  await press("Note");
  await save("Save note");
  expect(saved()).toEqual([]);
  expect(JSON.stringify(renderer!.toJSON())).toContain("Write the note first.");
  await type("What to remember", "Spit up after the morning feed");
  await save("Save note");
  expect(saved()[0]).toMatchObject({ kind: "custom", title: "Note", body: "Spit up after the morning feed", data: { label: "Note" } });
  await press("Custom");
  await type("What is it?", "Tummy time");
  await save("Save custom");
  expect(saved()[1]).toMatchObject({ kind: "custom", title: "Tummy time", data: { label: "Tummy time" } });
  expect(renderer!.root.findAll((n) => n.props.accessibilityLabel === "Medicine").length).toBeGreaterThan(0);
});

it("on another day asks when before saving anything", async () => {
  setup();
  await mount({ key: "2026-11-02", timezone: "Pacific/Guam" });
  await press("Pumping");
  await press("Save right");
  expect(saved()).toEqual([]);
  expect(JSON.stringify(renderer!.toJSON())).toContain("Choose a time first.");
  await press("8 AM");
  await press("Save right");
  expect(saved()[0].occurred_at).toBe("2026-11-01T22:00:00.000Z");
});

describe("from the review of #543", () => {
  const dose = (name: string, at: string, doseText?: string) => ({ id: `${name}-${at}`, kind: "medicine", title: name, body: "", child_id: "baby", occurred_at: at, data: { name, ...(doseText ? { dose: doseText } : {}) }, revision: 1, created_at: at, updated_at: at });
  // 4:14 PM on the phone in Honolulu is 12:14 PM the next day in Guam: only the "ago" is true on both.
  const now = new Date("2026-11-04T17:00:00.000Z");
  it("2: says how long ago as well as when, so a Last can be trusted on any clock", async () => {
    setup();
    scope.rows = [dose("Tylenol", "2026-11-04T15:00:00.000Z", "2.5 mL")];
    await mount();
    await press("Medicine");
    const chip = labels().find((label) => label?.startsWith("Tylenol"));
    expect(chip).toContain("2.5 mL");
    expect(chip).toContain("1:00 AM"); // Guam's clock, as Tracker reads.
    expect(chip?.replace(/\u00a0/g, " ")).toContain("2 h ago");
  });
  it("3: says when it can't reach the service, and keeps looking while the panel is open", async () => {
    setup();
    await mount();
    await press("Medicine");
    const panel = scope.options.at(-1);
    expect(panel).toMatchObject({ poll: true, kinds: ["medicine"], child: "baby" });
    expect(JSON.stringify(renderer!.toJSON())).not.toContain("on this phone");
    scope.care = { error: "No connection" };
    await act(async () => renderer!.update(<Inline child={child} now={now} shown={panelTrackers("born")} />));
    expect(JSON.stringify(renderer!.toJSON())).toContain("Showing what’s on this phone");
    scope.care = { stale: true };
    await act(async () => renderer!.update(<Inline child={child} now={now} shown={panelTrackers("born")} />));
    expect(JSON.stringify(renderer!.toJSON())).toContain("Showing what’s on this phone");
    scope.care = {};
    scope.account.online = false;
    await act(async () => renderer!.update(<Inline child={child} now={now} shown={panelTrackers("born")} />));
    expect(JSON.stringify(renderer!.toJSON())).toContain("Showing what’s on this phone");
  });
  it("5: shows the Last of a medicine she types, even one not offered as a chip", async () => {
    setup();
    scope.rows = [dose("A", "2026-11-04T16:00:00.000Z"), dose("B", "2026-11-04T15:50:00.000Z"), dose("C", "2026-11-04T15:40:00.000Z"), dose("Gas drops", "2026-11-04T15:00:00.000Z", "0.3 mL")];
    await mount();
    await press("Medicine");
    expect(labels().some((label) => label?.startsWith("Gas drops"))).toBe(false);
    expect(JSON.stringify(renderer!.toJSON())).not.toContain("0.3 mL");
    await type("Name", "gas drops");
    const text = JSON.stringify(renderer!.toJSON());
    expect(text).toContain("0.3 mL");
    expect(text.replace(/\u00a0/g, " ")).toContain("2 h ago");
  });
  it("10: names the baby in the panel and the saved row when there's more than one", async () => {
    setup((state) => ({ ...state, bootstrap: { ...state.bootstrap!, children: [child, { id: "two", name: "Noa", revision: 1 }] } }));
    await mount();
    await press("Pumping");
    expect(JSON.stringify(renderer!.toJSON())).toContain("For Mia");
    await press("Save left");
    expect(labels()).toContain("Undo Pumping, Left, 3 oz, for Mia");
  });
  it("10: doesn't name a baby with only one, or on her own logs", async () => {
    setup((state) => ({ ...state, bootstrap: { ...state.bootstrap!, children: [child, { id: "two", name: "Noa", revision: 1 }] } }));
    await mount(undefined, "expecting");
    await press("Blood pressure");
    expect(JSON.stringify(renderer!.toJSON())).not.toContain("For Mia");
    await act(async () => renderer!.unmount());
    setup();
    await mount();
    await press("Pumping");
    expect(JSON.stringify(renderer!.toJSON())).not.toContain("For Mia");
  });
  it("18: a picked time ahead of now becomes now", async () => {
    setup();
    await mount();
    const before = Date.now();
    await press("Pumping");
    await press("Change time, Now");
    await press("Pick a time");
    await act(async () => renderer!.root.findByType("DateField" as never).props.onChange(new Date(Date.now() + 5 * 3600_000).toISOString()));
    await press("Save left");
    expect(new Date(saved()[0].occurred_at).getTime()).toBeLessThan(before + 60_000);
  });
});

describe("from the re-check of #543", () => {
  const now = new Date("2026-11-04T17:00:00.000Z");
  const other = { id: "other", name: "Noa", revision: 1, birth_date: "2026-11-01" };
  const history = (kind: string, data: object) => ({ id: "history", kind, title: kind, body: "", child_id: "baby", occurred_at: "2026-11-04T15:00:00Z", data, revision: 1, created_at: "", updated_at: "" });
  const again = (who = child) => act(async () => renderer!.update(<Inline child={who} now={now} shown={panelTrackers("born")} />));
  it("High: a medicine typed for one baby can't be saved on another after switching", async () => {
    setup();
    await mount();
    await press("Medicine");
    await type("Name", "Draft meant for Mia");
    await again(other);
    await press("Medicine");
    await save("Save medicine");
    expect(saved()).toEqual([]);
    expect(renderer!.root.findAll((n) => String(n.type) === "Field").find((n) => n.props.label === "Name")!.props.value).toBe("");
  });
  it("High: an amount set for one baby isn't what gets saved for the other", async () => {
    setup();
    await mount();
    await press("Pumping");
    await press("More");
    await again(other);
    await press("Pumping");
    await press("Save left");
    expect(saved()[0]).toMatchObject({ child_id: "other", data: { amount: 3 } });
  });
  it("High: a time picked for one baby doesn't carry to the other", async () => {
    setup();
    await mount();
    await press("Pumping");
    await press("Change time, Now");
    await press("5 min ago");
    await again(other);
    await press("Pumping");
    const before = Date.now();
    await press("Save left");
    expect(new Date(saved()[0].occurred_at).getTime()).toBeGreaterThanOrEqual(before - 1000);
  });
  it("High: her own log keeps what she typed when the baby on screen changes, since it isn't that baby's", async () => {
    setup();
    await mount(undefined, "expecting");
    await press("My weight");
    await type("Weight (lb)", "145.5");
    await act(async () => renderer!.update(<Inline child={other} now={now} shown={panelTrackers("expecting")} />));
    await save("Save my weight");
    expect(saved()[0]).toMatchObject({ child_id: null, data: { value: 145.5 } });
  });
  it("pumping can go down to 5 mL and 0.25 oz", async () => {
    setup();
    scope.rows = [history("pumping", { side: "both", amount: 20, unit: "ml" })];
    await mount();
    await press("Pumping");
    await press("Less");
    await press("Less");
    await press("Less");
    await press("Less");
    await press("Save left");
    expect(saved()[0].data).toMatchObject({ amount: 5, unit: "ml" });
    await act(async () => renderer!.unmount());
    setup();
    scope.rows = [history("pumping", { side: "both", amount: 0.75, unit: "oz" })];
    await mount();
    await press("Pumping");
    await press("Less");
    await press("Less");
    await press("Less");
    await press("Save left");
    expect(saved()[0].data).toMatchObject({ amount: 0.25, unit: "oz" });
  });
  it("bottles step by five milliliters or half an ounce", async () => {
    const { stepAmount } = await import("./quick-care");
    expect(stepAmount({ amount: 20, unit: "ml" }, -1)).toBe(15);
    expect(stepAmount({ amount: 10, unit: "ml" }, -1)).toBe(5);
    expect(stepAmount({ amount: 1, unit: "oz" }, -1)).toBe(0.5);
  });
  it("history arriving after the panel opens seeds an untouched amount", async () => {
    setup();
    await mount();
    await press("Pumping");
    scope.rows = [history("pumping", { side: "both", amount: 35, unit: "ml" })];
    await again();
    await press("Save left");
    expect(saved()[0].data).toMatchObject({ amount: 35, unit: "ml" });
  });
  it("history arriving after the panel opens leaves an amount she changed alone", async () => {
    setup();
    await mount();
    await press("Pumping");
    await press("More");
    scope.rows = [history("pumping", { side: "both", amount: 35, unit: "ml" })];
    await again();
    await press("Save left");
    expect(saved()[0].data).toMatchObject({ amount: 3.25, unit: "oz" });
  });
  it("history arriving after the panel opens seeds an untouched temperature scale", async () => {
    setup();
    await mount();
    await press("Temperature");
    scope.rows = [history("temperature", { value: 37, unit: "c" })];
    await again();
    await type("Temperature", "37.5");
    await save("Save temperature");
    expect(saved()[0]?.data).toMatchObject({ value: 37.5, unit: "c" });
  });
  it("history arriving after she typed leaves what she typed alone", async () => {
    setup();
    await mount();
    await press("Temperature");
    await type("Temperature", "99.1");
    scope.rows = [history("temperature", { value: 37, unit: "c" })];
    await again();
    await save("Save temperature");
    expect(saved()[0]?.data).toMatchObject({ value: 99.1, unit: "f" });
  });
});


it("shows ACOG’s fixed postpartum 140 and/or 90 call route before any reading is entered", async () => {
  setup(); await mount(); await press("Blood pressure");
  const text = JSON.stringify(renderer!.toJSON());
  expect(text).toContain("After delivery, ACOG says:");
  expect(text).toContain("Call your doctor right away if you check your blood pressure and get a systolic reading of 140 mm Hg or higher and/or a diastolic reading of 90 mm Hg or higher.");
  expect(text).toContain("If you can’t reach your ob-gyn");
  expect(text).toContain("call 911 or go to the hospital");
  expect(text).toContain("without assessing it");
  expect(saved()).toEqual([]);
});

it("shows fever-method caveats on the temperature form, not just Help", async () => {
  setup(); await mount(); await press("Temperature");
  const text = JSON.stringify(renderer!.toJSON());
  for (const phrase of ["100.4°F (38°C)", "mouth, ear and forehead", "underarm fever may have a lower cutoff", "under 6 months", "under 12 weeks", "do not give fever medicine before being seen"])
    expect(text).toContain(phrase);
});
