import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type Child, type DeviceState, type Mutation } from "./models";
import { addMutation, pendingRecords } from "./outbox";
import { postpartumBloodPressureLine } from "./medical-wording";
import { expectNothingAboveMoves } from "./expect-ui07";

const scope = vi.hoisted(() => ({ account: null as any, toast: vi.fn(), push: vi.fn() }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }));
vi.mock("react-native", () => ({
  View: "View", Text: "Text", Pressable: "Pressable", ScrollView: "ScrollView", Platform: { OS: "ios" }, Linking: { openURL: async () => undefined },
  TextInput: Object.assign(() => null, { State: { currentlyFocusedInput: () => null } }),
  Keyboard: { isVisible: () => false, dismiss: () => undefined, addListener: () => ({ remove() {} }) },
  useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  Alert: { alert: () => undefined },
  AccessibilityInfo: { isScreenReaderEnabled: async () => false, announceForAccessibility() {} },
  Animated: { View: "AnimatedView", Value: class { setValue() {} stopAnimation() {} }, timing: () => ({ start() {} }) },
}));
vi.mock("expo-router", () => ({ router: { push: scope.push, back: vi.fn(), canGoBack: () => true }, useFocusEffect: () => undefined }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: () => ({ all: pendingRecords(scope.account.state), rows: [], loading: false, error: "", answer: null, refresh: vi.fn(async () => undefined) }) }));
for (const name of ["models", "care-format", "care-glance", "quick-care", "feed-timer", "running-feed", "feed-reducer", "tracker", "more-logs", "trackers", "timing", "outbox", "visits"])
  vi.doMock(`@/lib/${name}`, () => import(`./${name}`));
vi.mock("@/lib/api", () => ({ sendsCareDetails: true }));
const ui = await vi.hoisted(async () => ({
  undoSettle: 0, KeyboardSave: { Provider: "KeyboardSave" }, KeyboardDone: "KeyboardDone", PressTarget: "Pressable", Icon: "Icon", Button: "Button", Card: "Card", Copy: "Copy",
  Grouped: "Grouped", Row: "Row", QuietRow: "QuietRow", Notice: "Notice", OnSurface: "OnSurface", Field: "Field", Chips: "Chips", FilterChips: "FilterChips",
  easeOut: () => 0, fonts: {}, radii: {}, typeScale: { footnote: {}, caption: {}, headline: {} }, useColors: () => ({}), useClosingToast: () => scope.toast, useToast: () => scope.toast, tap: () => undefined,
}));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("../components/care-glance", () => ({ useMinuteClock: () => new Date() }));
vi.mock("../components/medical-source", () => ({ MedicalSource: "MedicalSource" }));
vi.mock("../components/fever-call", () => ({ FeverCall: "FeverCall" }));
vi.mock("../components/motion", () => ({ useReducedMotion: () => false }));
vi.mock("../components/date-field", () => ({ DateField: "DateField" }));
const { VisitNumbers } = await import("../components/visit-numbers");

const guam = "Pacific/Guam", now = new Date("2026-12-08T02:00:00Z");
const baby: Child = { id: "mia", name: "Mia", revision: 1, birth_date: "2026-11-01", space_id: "fam" };
/** Leon booked it for Kami in the family, as D0's `for_member` says. */
const visit = { ...optimisticRecord({ id: "visit", kind: "event", title: "Postpartum checkup", body: "", child_id: null, occurred_at: "2026-12-08T00:00:00Z", data: { category: "appointment", timezone: guam, for_member: "kami" } }), space_id: "fam", created_by: "leon" } as BabyRecord;
let renderer: ReactTestRenderer | undefined;
function setup(owner: string, records: BabyRecord[] = [visit], family = true) {
  const b: any = {
    owner, online: true,
    get records() { return pendingRecords(b.state); },
    state: { ...emptyState(), records, bootstrap: { generation: 2, active: true, ai_available: false, children: [baby], profile: { display_name: "K", timezone: guam, ai_consent: false },
      ...(family ? { personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] } : {}) } } as DeviceState,
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); }),
    // As the account queues it: placed in its space, as Save would send it.
    queue: vi.fn(async (m: Mutation) => { b.state = addMutation(b.state, m); }),
    sync: vi.fn(async () => undefined),
  };
  scope.account = b;
  return b;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const field = (label: string) => all("Field").find((n) => n.props.label === label)!;
const words = () => all("Copy").map((n) => [n.props.children].flat().join(""));
const saved = (b: any) => b.state.outbox.filter((m: Mutation) => m.type === "save").map((m: Extract<Mutation, { type: "save" }>) => m.record);
const spaces = (b: any) => b.state.outbox.map((m: Mutation) => m.space_id);
async function mount(node: React.ReactElement) { await act(async () => { renderer = create(node); }); }
async function enter(values: Record<string, string>, save: string) {
  for (const [label, text] of Object.entries(values)) await act(async () => field(label).props.onChange(text));
  await act(async () => { all("Button").find((n) => n.props.accessibilityLabel === save)!.props.onPress(); });
}
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("saves her weight from her own visit as her own log, linked to the family's visit by her own link, and says only she can see it", async () => {
  const b = setup("kami"), done = vi.fn();
  await mount(<VisitNumbers visit={visit} at={visit.occurred_at} adding onSaved={done} />);
  // First under the sheet's title.
  expect(words()[0]).toBe("Only you can see this.");
  expect(all("FilterChips")[0].props.options.map((o: { label: string }) => o.label)).toEqual(["My weight", "Blood pressure"]);
  await enter({ "Weight (lb)": "142" }, "Save my weight");
  expect(saved(b)).toEqual([expect.objectContaining({ kind: "custom", child_id: null, data: expect.objectContaining({ label: "My weight", own_event_id: "visit" }) })]);
  expect(saved(b)[0].data).not.toHaveProperty("event_id");
  // Into her own space, never the family's the visit is in.
  expect(spaces(b)).toEqual(["me"]);
  expect(done).toHaveBeenCalledOnce();
  expect(scope.toast.mock.calls[0][0]).toBe("Saved: 142.0 lb");
});

it("keeps the blood pressure sheet's reviewed words, and links a visit in her own space directly", async () => {
  const mine = { ...visit, space_id: undefined, data: { ...visit.data, for_member: undefined }, created_by: "kami" } as BabyRecord, b = setup("kami", [mine], false);
  await mount(<VisitNumbers visit={mine} at={mine.occurred_at} adding />);
  await expectNothingAboveMoves(renderer!, (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "FilterChips")[0],
    () => all("FilterChips")[0].props.onChange("blood_pressure"));
  expect(words()).toContain(`“${postpartumBloodPressureLine}”`);
  await enter({ "Top number": "118", "Bottom number": "76" }, "Save blood pressure");
  expect(saved(b)[0]).toMatchObject({ child_id: null, data: { label: "Blood pressure", event_id: "visit" } });
});

it("lets her keep her numbers from her visit before her baby has a profile", async () => {
  const b = setup("kami");
  b.state = { ...b.state, bootstrap: { ...b.state.bootstrap, children: [] } };
  await mount(<VisitNumbers visit={visit} at={visit.occurred_at} adding />);
  expect(words()[0]).toBe("Only you can see this.");
  expect(all("Notice")).toHaveLength(0);
  await enter({ "Weight (lb)": "142" }, "Save my weight");
  expect(saved(b)).toEqual([expect.objectContaining({ child_id: null, data: expect.objectContaining({ label: "My weight", own_event_id: "visit" }) })]);
  expect(spaces(b)).toEqual(["me"]);
});

it("gives Leon nothing to save on the visit he booked for Kami, and lists none of her numbers for him", async () => {
  const b = setup("leon");
  await mount(<VisitNumbers visit={visit} at={visit.occurred_at} adding />);
  expect(all("Notice")).toHaveLength(1);
  expect(all("Field")).toHaveLength(0);
  expect(saved(b)).toEqual([]);
  await act(async () => renderer!.unmount());
  // Even if his phone held one of hers, which the API never sends him.
  setup("leon", [visit, { ...optimisticRecord({ id: "w", kind: "custom", title: "142 lb", body: "", child_id: null, occurred_at: now.toISOString(), data: { label: "My weight", own_event_id: "visit" } }) }]);
  await mount(<VisitNumbers visit={visit} at={visit.occurred_at} />);
  expect(renderer!.toJSON()).toBeNull();
});

it("lists her numbers on her visit, each saying only she can see it, and waits for the day on one still to come", async () => {
  setup("kami", [visit, { ...optimisticRecord({ id: "w", kind: "custom", title: "My weight", body: "", child_id: null, occurred_at: now.toISOString(), data: { label: "My weight", value: 142, unit: "lb", own_event_id: "visit" } as unknown as BabyRecord["data"] }) }]);
  await mount(<VisitNumbers visit={visit} at={visit.occurred_at} />);
  expect(all("Row").map((n) => [n.props.title, n.props.detail])).toEqual([["142.0 lb", "My weight · Only you can see this."]]);
  await act(async () => renderer!.unmount());
  const later = { ...visit, occurred_at: "2026-12-20T00:00:00Z" };
  setup("kami", [later]);
  await mount(<VisitNumbers visit={later} at={later.occurred_at} adding />);
  expect(all("Notice")).toHaveLength(1);
  expect(all("Field")).toHaveLength(0);
});

it("on a repeating visit, lists only that date's numbers (CodeRabbit)", async () => {
  const series = { ...visit, data: { ...visit.data, recurrence: { frequency: "weekly" as const, interval: 1 } } } as BabyRecord;
  const weight = (id: string, at: string) => optimisticRecord({ id, kind: "custom", title: "My weight", body: "", child_id: null, occurred_at: at, data: { label: "My weight", value: 140, unit: "lb", own_event_id: "visit" } as unknown as BabyRecord["data"] });
  setup("kami", [series, weight("this", "2026-12-08T01:00:00Z"), weight("last-week", "2026-12-01T01:00:00Z")]);
  await mount(<VisitNumbers visit={series} at={series.occurred_at} />);
  expect(all("Row")).toHaveLength(1);
  await act(async () => all("Row")[0].props.onPress());
  expect(scope.push).toHaveBeenLastCalledWith(expect.objectContaining({ params: expect.objectContaining({ id: "this" }) }));
});

describe("when her numbers are dated (CodeRabbit)", () => {
  const on = (at: string) => ({ ...visit, occurred_at: at }) as BabyRecord;
  const panel = () => renderer!.root.findAll((n) => typeof n.props.onTime === "function")[0];
  it("follows the visit if it moves while the sheet is open", async () => {
    const b = setup("kami", [on("2026-12-06T00:00:00Z")]);
    await mount(<VisitNumbers visit={on("2026-12-06T00:00:00Z")} at="2026-12-06T00:00:00Z" adding />);
    await act(async () => renderer!.update(<VisitNumbers visit={on("2026-12-05T00:00:00Z")} at="2026-12-06T00:00:00Z" adding />));
    await enter({ "Weight (lb)": "142" }, "Save my weight");
    expect(saved(b)[0].occurred_at).toBe("2026-12-05T00:00:00.000Z");
  });
  it("keeps a time she chose herself", async () => {
    const b = setup("kami", [on("2026-12-06T00:00:00Z")]);
    await mount(<VisitNumbers visit={on("2026-12-06T00:00:00Z")} at="2026-12-06T00:00:00Z" adding />);
    await act(async () => panel().props.onTime("2026-12-06T03:30:00.000Z"));
    await act(async () => renderer!.update(<VisitNumbers visit={on("2026-12-05T00:00:00Z")} at="2026-12-06T00:00:00Z" adding />));
    await enter({ "Weight (lb)": "142" }, "Save my weight");
    expect(saved(b)[0].occurred_at).toBe("2026-12-06T03:30:00.000Z");
  });
});
