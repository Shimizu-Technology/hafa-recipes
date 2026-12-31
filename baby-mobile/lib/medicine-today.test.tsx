import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type BabyRecord, type Child, type DeviceState, type Mutation } from "./models";

const scope = vi.hoisted(() => ({ account: null as any, push: vi.fn(), toast: vi.fn(), logCare: vi.fn(), undo: vi.fn(), alert: vi.fn(), platform: { OS: "ios" }, realLog: false, fontScale: 1, reader: false }));
vi.mock("react-native", () => ({ View: "View", Alert: { alert: scope.alert }, Platform: scope.platform, AccessibilityInfo: { isScreenReaderEnabled: async () => scope.reader },
  useWindowDimensions: () => ({ fontScale: scope.fontScale }) }));
vi.mock("../lib/running-feed", () => ({ undoShown: (reader: boolean) => (reader ? 20_000 : 8000), undoGrace: 500 }));
vi.mock("expo-router", () => ({ router: { push: scope.push } }));
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/medicine-checks", () => import("./medicine-checks"));
vi.mock("@/lib/care-format", () => import("./care-format"));

vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
// logCare is real only where a test asks for it.
vi.mock("@/lib/quick-care", async () => {
  const real = await import("./quick-care");
  return { careWrite: (kind: string, child_id: string, data: unknown) => ({ id: "new", kind, title: "Medicine", body: "", child_id, occurred_at: new Date().toISOString(), data }),
    logCare: (...args: Parameters<typeof real.logCare>) => (scope.realLog ? real.logCare(...args) : scope.logCare(...args)) };
});
vi.mock("../components/ui", () => ({ Button: "Button", Card: "Card", Copy: "Copy", PressTarget: "PressTarget", tap: vi.fn(), useToast: () => scope.toast }));
import { MedicineToday, medicineTextLimit } from "../components/medicine-today";

const family = "f", child = { id: "baby" } as Child, now = new Date("2026-12-20T18:00:00.000Z");
const given = (over: Partial<BabyRecord> = {}): BabyRecord => ({ ...optimisticRecord({ id: "d1", kind: "medicine", title: "Vitamin D", body: "", child_id: "baby", occurred_at: "2026-12-20T17:00:00.000Z", data: { name: "Vitamin D", dose: "1 dropper" } as never }), revision: 1, space_id: family, created_by: "them", ...over });
let view: ReactTestRenderer;
function setup(state: Partial<DeviceState> = {}) {
  scope.account = { owner: "me", state: { ...emptyState(), bootstrap: { generation: 1, children: [child], profile: { timezone: "UTC" }, personal_space_id: "p", people: { me: "Leon", them: "Kami" },
    spaces: [{ id: "p", kind: "personal", role: "parent" }, { id: family, kind: "family", role: "parent" }] }, ...state } as unknown as DeviceState };
}
const buttons = () => view.root.findAll((n) => String(n.type) === "Button");
const words = () => view.root.findAll((n) => String(n.type) === "Copy").map((n) => n.props.children);
beforeEach(() => { vi.useFakeTimers({ now, toFake: ["Date"] }); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.stubGlobal("React", React); vi.clearAllMocks(); scope.platform.OS = "ios"; scope.realLog = false; scope.logCare.mockResolvedValue(scope.undo); });
afterEach(async () => { await act(async () => view?.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("shows nothing with no medicine in the last few days and no daily check", async () => {
  setup();
  await act(async () => { view = create(<MedicineToday child={child} rows={[]} now={now} />); });
  expect(view.toJSON()).toBeNull();
});

it("says when it was last given and by whom, and one tap logs the same medicine and dose again, with Undo", async () => {
  setup();
  await act(async () => { view = create(<MedicineToday child={child} rows={[given()]} now={now} />); });
  expect(words()).toContain("Vitamin D");
  expect(words().find((text) => String(text).startsWith("Last given"))).toMatch(/by Kami · 1 dropper$/);
  const log = buttons()[0];
  expect(log.props.title).toBe("Log again");
  expect(log.props.accessibilityLabel).toBe("Log Vitamin D, 1 dropper, now");
  await act(async () => { log.props.onPress(); });
  const [, record] = scope.logCare.mock.calls[0];
  expect(record).toMatchObject({ kind: "medicine", child_id: "baby", title: "Vitamin D", data: { name: "Vitamin D", dose: "1 dropper" } });
  expect(Object.keys(record.data).sort()).toEqual(["dose", "name"]);
  expect(scope.toast).toHaveBeenCalledWith("Vitamin D logged", expect.objectContaining({ label: "Undo" }));
  scope.toast.mock.calls[0][1].onPress();
  expect(scope.undo).toHaveBeenCalled();
});

it("a daily check shows whether it was logged today, and its button opens the check", async () => {
  setup({ medicineChecks: [{ child_id: "baby", name: "Vitamin D", remind_at: null }] });
  await act(async () => { view = create(<MedicineToday child={child} rows={[given()]} now={now} />); });
  expect(words()).toContain("Logged today");
  const daily = buttons()[1];
  // Says what it is: "Daily" alone read as a schedule (#909).
  expect(daily.props.title).toBe("Daily check ✓");
  expect(daily.props.accessibilityLabel).toBe("Vitamin D daily check, on");
  await act(async () => { daily.props.onPress(); });
  expect(scope.push).toHaveBeenCalledWith({ pathname: "/medicine-check", params: { child: "baby", name: "Vitamin D" } });
});

it("a dose just logged shows straight away, before the screen's 30-second clock ticks", async () => {
  setup({ medicineChecks: [{ child_id: "baby", name: "Vitamin D", remind_at: null }] });
  const yesterday = given({ id: "y", occurred_at: "2026-12-19T17:00:00.000Z" }), just = given({ id: "just", occurred_at: "2026-12-20T18:00:04.000Z", created_by: undefined });
  await act(async () => { view = create(<MedicineToday child={child} rows={[yesterday, just]} now={now} />); });
  expect(words()).toContain("Logged today");
  expect(words().find((text) => String(text).startsWith("Last given"))).toMatch(/by you · 1 dropper$/);
});

describe("a second dose within 30 minutes", () => {
  const press = async () => { await act(async () => { buttons()[0].props.onPress(); }); };
  const answer = async (text: string) => {
    const [, , choices] = scope.alert.mock.calls.at(-1)!;
    await act(async () => { choices.find((choice: { text: string }) => choice.text === text).onPress(); });
  };

  it("asks first when the same medicine was logged 10 minutes ago, and logs nothing until she says so", async () => {
    setup();
    await act(async () => { view = create(<MedicineToday child={child} rows={[given({ occurred_at: "2026-12-20T17:50:00.000Z" })]} now={now} />); });
    await press();
    expect(scope.alert).toHaveBeenCalledWith("Logged 10\u00A0min ago.", "Log another dose of Vitamin D?", expect.any(Array), expect.anything());
    expect(scope.logCare).not.toHaveBeenCalled();
    await answer("Don’t log");
    expect(scope.logCare).not.toHaveBeenCalled();
    await press();
    await answer("Log another dose");
    expect(scope.logCare).toHaveBeenCalledOnce();
  });

  it("doesn't ask once 30 minutes have passed", async () => {
    setup();
    await act(async () => { view = create(<MedicineToday child={child} rows={[given({ occurred_at: "2026-12-20T17:30:00.000Z" })]} now={now} />); });
    await press();
    expect(scope.alert).not.toHaveBeenCalled();
    expect(scope.logCare).toHaveBeenCalledOnce();
  });

  it("logs one dose from two taps in the same moment", async () => {
    setup();
    await act(async () => { view = create(<MedicineToday child={child} rows={[given()]} now={now} />); });
    const log = buttons()[0];
    await act(async () => { log.props.onPress(); log.props.onPress(); });
    expect(scope.logCare).toHaveBeenCalledOnce();
  });

  it("says Undone after Undo, and says why when Undo fails instead of failing silently", async () => {
    setup();
    await act(async () => { view = create(<MedicineToday child={child} rows={[given()]} now={now} />); });
    await press();
    const undo = scope.toast.mock.calls[0][1];
    await act(async () => { await undo.onPress(); });
    expect(scope.toast).toHaveBeenLastCalledWith("Undone.");
    scope.undo.mockRejectedValueOnce(Error("This dose already synced."));
    await act(async () => { await undo.onPress(); });
    expect(scope.toast).toHaveBeenLastCalledWith("This dose already synced.");
  });
});

describe("on the web, where Alert never answers", () => {
  it("asks with the browser's dialog, so the card never waits for good, and logs only on yes", async () => {
    scope.platform.OS = "web";
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    setup();
    await act(async () => { view = create(<MedicineToday child={child} rows={[given({ occurred_at: "2026-12-20T17:50:00.000Z" })]} now={now} />); });
    await act(async () => { buttons()[0].props.onPress(); });
    expect(confirm).toHaveBeenCalledWith("Logged 10\u00A0min ago. Log another dose of Vitamin D?");
    expect(scope.alert).not.toHaveBeenCalled();
    expect(scope.logCare).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await act(async () => { buttons()[0].props.onPress(); });
    expect(scope.logCare).toHaveBeenCalledOnce();
  });
});

describe("a dose logged again, with the provider's render-time state", () => {
  const mounted = async () => {
    scope.realLog = true;
    let live = { ...emptyState(), bootstrap: { generation: 1, children: [child], profile: { timezone: "UTC" }, personal_space_id: "p", people: { me: "Leon", them: "Kami" },
      spaces: [{ id: "p", kind: "personal", role: "parent" }, { id: family, kind: "family", role: "parent" }] } } as unknown as DeviceState;
    const sync = vi.fn(async () => undefined);
    // What the card got when it rendered. Writes change what the phone holds, never this copy.
    scope.account = { owner: "me", state: live, latest: () => live, sync,
      commit: async (change: (s: DeviceState) => DeviceState) => { live = change(live); },
      queue: async (m: Mutation) => { vi.setSystemTime(Date.now() + 2000); live = { ...live, outbox: [...live.outbox, m] }; await sync(); } };
    await act(async () => { view = create(<MedicineToday child={child} rows={[given()]} now={now} />); });
    await act(async () => { buttons()[0].props.onPress(); });
    return { outbox: () => live.outbox, sync, action: scope.toast.mock.calls.at(-1)![1] };
  };
  afterEach(() => { scope.reader = false; });
  it("goes at once, with Undo shown from when its toast shows, after a slow write", async () => {
    const { outbox, sync, action } = await mounted();
    expect(action.until).toBe(Date.now() + 8000);
    expect(outbox()).toEqual([expect.objectContaining({ type: "save", held_create: true })]);
    expect(outbox()[0]).not.toHaveProperty("hold_until");
    expect(sync).toHaveBeenCalled();
  });
  it("keeps Undo up as long as before with VoiceOver on, and Undo takes back a dose that hasn't begun to send", async () => {
    scope.reader = true;
    const { outbox, action } = await mounted();
    expect(action.until).toBe(Date.now() + 20_000);
    await act(async () => { await action.onPress(); });
    expect(outbox()).toEqual([]);
    expect(scope.toast).toHaveBeenLastCalledWith("Undone.");
  });
  it("Undo tapped twice takes the dose back once, and queues no delete for a dose that never left", async () => {
    const { outbox, action } = await mounted();
    await act(async () => { await Promise.all([action.onPress(), action.onPress()]); });
    await act(async () => { await action.onPress(); });
    expect(outbox()).toEqual([]);
  });
  it("opening the dose just logged ends its Undo, so coming back can't delete what she changes there", async () => {
    const dismiss = vi.fn();
    scope.toast.mockReturnValueOnce(dismiss);
    await mounted();
    await act(async () => { view.update(<MedicineToday child={child} rows={[given(), given({ id: "new", occurred_at: now.toISOString() })]} now={now} />); });
    const card = view.root.findAll((n) => String(n.type) === "PressTarget" && n.props.accessibilityHint === "Opens this entry")[0];
    await act(async () => { card.props.onPress(); });
    expect(dismiss).toHaveBeenCalledOnce();
    expect(scope.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "new" } });
  });
});

it("at the largest text stacks Log again over Daily check and stops them at twice their size, so neither breaks mid-word (#909)", async () => {
  setup();
  scope.fontScale = 3.1;
  await act(async () => { view = create(<MedicineToday child={child} rows={[given()]} now={now} />); });
  expect(buttons().map((n) => [n.props.title, n.props.maxFontSizeMultiplier])).toEqual([["Log again", medicineTextLimit], ["Daily check", medicineTextLimit]]);
  expect(buttons().map((n) => n.parent!.props.style.flexBasis)).toEqual(["100%", "100%"]);
  // "Daily check" at a large button's 17pt, twice over, fits a full-width button on a 375pt SE.
  expect("Daily check".length * 0.6 * 17 * medicineTextLimit).toBeLessThanOrEqual(375 - 2 * 16 - 2 * 18 - 2 * 20);
  scope.fontScale = 1;
  await act(async () => { view.update(<MedicineToday child={child} rows={[given()]} now={now} />); });
  expect(buttons().map((n) => n.parent!.props.style.flexBasis)).toEqual([140, 140]);
});
