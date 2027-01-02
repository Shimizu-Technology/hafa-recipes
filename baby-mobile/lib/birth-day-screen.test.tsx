import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyChanges, keepBirthRemovals } from "./changes";
import { backupState, sanitizeFamilyAccess } from "./family-access";
import { emptyState, type BabyRecord, type Child, type DeviceState } from "./models";
import { noticeTitle, settledRecord, withSettled, acknowledgedBirthDrafts, addMutation, keepHeldDraft, pendingRecords, withoutHeldDraft } from "./outbox";
import { expectNothingAboveMoves } from "./expect-ui07";

const NOW = "2026-12-09T12:30:00.000Z"; // 10:30 PM in Guam
const m = vi.hoisted(() => ({ alert: vi.fn(), fontScale: 1, baby: null as any, toast: vi.fn(), push: vi.fn(), params: {} as Record<string, string>, n: 0, drawn: () => undefined as void, reader: false }));
vi.mock("react-native", () => ({ Alert: { alert: m.alert }, View: "View", Text: "Text", Modal: "Modal", KeyboardAvoidingView: "KeyboardAvoidingView", ScrollView: "ScrollView", Platform: { OS: "ios" }, useWindowDimensions: () => ({ fontScale: m.fontScale, width: 402 }),
  AccessibilityInfo: { isScreenReaderEnabled: async () => m.reader } }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("../components/detail-chrome", () => ({ ActionSheet: "ActionSheet", MenuButton: "MenuButton" }));
vi.mock("../components/check-photos", () => ({ CheckPhotos: "CheckPhotos" }));
vi.mock("@/components/category-picker", () => ({ CategoryPicker: "CategoryPicker" }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: () => ({}) }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${++m.n}` }));
vi.mock("expo-router", () => ({ Stack: { Screen: "StackScreen" }, router: { push: m.push, back: vi.fn() }, useLocalSearchParams: () => m.params }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("../components/care-glance", () => ({ useMinuteClock: () => new Date(NOW) }));
vi.mock("../components/date-field", () => ({ DateField: "DateField" }));
vi.mock("./medical-source", () => ({ MedicalSource: "MedicalSource" }));
vi.mock("../components/medical-source", () => ({ MedicalSource: "MedicalSource" }));
const ui = vi.hoisted(() => () => ({
  Button: "Button", Card: "Card", Chips: "Chips", Choice: "Choice", Copy: "Copy", QuietRow: "QuietRow", Field: "Field", Grouped: "Grouped", Icon: "Icon", Notice: "Notice",
  PressTarget: "PressTarget", Row: "Row", Screen: "Screen", Section: "Section",
  fonts: { regular: "reg", medium: "med", semibold: "semi", bold: "bold", display: "disp" },
  radii: { card: 24, grouped: 22 },
  space: { xs: 4, sm: 8, md: 12, gutter: 16, header: 16, card: 22, section: 26 },
  tap: () => undefined, useToast: () => m.toast, useColors: () => ({ scrim: "black", action: "#5A4740", onAction: "#F8F3EE", soft: "#EFE5DC", text: "#5A4740" }),
}));
vi.mock("@/components/ui", ui);
vi.mock("../components/ui", ui);
import { SpaceBoundary } from "../components/space-boundary";
import BirthDay from "../app/birth-day";
import { BirthTimeline, WaterRow } from "../components/birth-day";

const expecting = { id: "c", name: "Mia", space_id: "fam", birth_date: null, due_date: "2026-12-10", details: {} } as unknown as Child;
let renderer: ReactTestRenderer | undefined;
const all = (type: string) => renderer!.root.findAll((node) => String(node.type) === type);
const row = (title: string) => (root: ReactTestInstance) => root.findAll((node) => String(node.type) === "Row" && node.props.title === title)[0];
const stepTarget = (title: string) => (root: ReactTestInstance) =>
  root.findAll((node) => String(node.type) === "PressTarget" && node.props.accessibilityHint === "Opens this step to change" && String(node.props.accessibilityLabel).startsWith(title))[0];
const noteTarget = (title: string) => (root: ReactTestInstance) =>
  root.findAll((node) => String(node.type) === "PressTarget" && (node.props.accessibilityLabel === `Add note to ${title}` || node.props.accessibilityLabel === `Edit note on ${title}`))[0];
const button = (title: string) => (root: ReactTestInstance) => root.findAll((node) => String(node.type) === "Button" && node.props.title === title)[0];
const copyTexts = () => all("Copy").map((node) => node.props.children);
const press = (find: (root: ReactTestInstance) => ReactTestInstance | undefined) => act(async () => { await find(renderer!.root)!.props.onPress(); });
const saves = () => (m.baby.state as DeviceState).outbox.filter((one) => one.type === "save") as Extract<DeviceState["outbox"][number], { type: "save" }>[];
const undo = () => act(async () => { await m.toast.mock.calls.at(-1)![1].onPress(); });

function setup(role = "parent", child: Child = expecting, records: BabyRecord[] = []) {
  let state = { ...emptyState(), records, bootstrap: { active: true, generation: 4, personal_space_id: "me", profile: { timezone: "Pacific/Guam" }, children: [child],
    spaces: [{ id: "fam", kind: "family", role, generation: 1 }] } } as unknown as DeviceState;
  m.baby = { owner: "kami", get state() { return state; }, latest: () => state, get records() { return pendingRecords(state); }, sync: vi.fn(),
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { state = change(state); m.drawn(); }),
    queue: vi.fn(async (mutation) => { state = addMutation(state, mutation); m.drawn(); }) };
}
/** Draws again on every change on this phone, as the app's own store does. */
function Live({ children }: { children: () => React.ReactElement }) {
  const [, draw] = React.useState(0);
  m.drawn = () => draw((n) => n + 1);
  return children();
}
const mount = async () => { await act(async () => { renderer = create(<Live>{() => <BirthDay />}</Live>); }); };

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(NOW)); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  m.toast.mockClear(); m.push.mockClear(); m.params = { child: "c" }; m.n = 0; m.fontScale = 1; m.reader = false; setup(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("the birth day screen (Kami, Dec 9)", () => {
  it("stacks each pair at accessibility sizes without flexing the button height", async () => {
    m.fontScale = 2;
    await mount();
    for (const label of ["Left for hospital", "Check", "Sent home"]) {
      const cell = button(label)(renderer!.root).parent!;
      expect(cell.parent!.props.style.flexDirection).toBe("column");
      expect(cell.props.style?.flex).toBeUndefined();
    }
  });
  it("shows all six quick actions with no hidden menu, and logs offline for both parents with Undo", async () => {
    await mount();
    expect(all("Copy")[0].props.children).toContain("Both parents see this; caregivers don’t.");
    for (const label of ["Left for hospital", "Checked in", "Check", "Staying", "Sent home", "Add a note"]) {
      expect(button(label)(renderer!.root)).toBeDefined();
    }
    expect(all("MenuButton")).toHaveLength(0);
    await press(button("Left for hospital"));
    expect(saves()[0]).toMatchObject({ space_id: "fam", record: { kind: "journal", title: "Left for the hospital", child_id: "c", occurred_at: NOW, data: { birth_step: "left_home" } } });
    expect(m.toast.mock.calls[0][0]).toBe("Left for the hospital · 10:30 PM");
    expect(stepTarget("Left for the hospital")(renderer!.root)).toBeDefined();
    await undo();
    expect(stepTarget("Left for the hospital")(renderer!.root)).toBeUndefined();
    await press(button("Checked in"));
    await press(button("Water broke"));
    await press(button("Done"));
    await press(button("Add a note"));
    await act(async () => { all("Field").find((f) => f.props.label === "Note")!.props.onChange("More cramps today"); });
    await act(async () => { all("Field").find((f) => f.props.label === "Label (optional)")!.props.onChange("Epidural"); });
    await press(button("Save"));
    expect(m.baby.records.filter((one: BabyRecord) => one.data.birth_step).map((one: BabyRecord) => [one.title, one.data.birth_step]))
      .toEqual(expect.arrayContaining([["Checked in", "checked_in"], ["Water broke", "other"], ["Epidural", "other"]]));
    // Nothing is sent from here: it waits in the outbox until there's signal.
    expect(m.baby.state.outbox.every((one: { sent?: boolean }) => !one.sent)).toBe(true);
  });
  it("fixes a time, keeps the steps in order, and deletes with Undo", async () => {
    await mount();
    await press(button("Water broke"));
    await press(button("Done"));
    await press(button("Epidural"));
    await press(stepTarget("Water broke"));
    const field = all("DateField")[0];
    expect(field.props).toMatchObject({ value: NOW, timeZone: "Pacific/Guam" });
    await act(async () => { field.props.onChange("2026-12-09T12:00:00.000Z"); });
    expect(saves().at(-1)!.record).toMatchObject({ title: "Water broke", occurred_at: "2026-12-09T12:00:00.000Z", data: { birth_step: "other" } });
    await press(button("Done"));
    await act(async () => { vi.setSystemTime(new Date("2026-12-09T12:31:00Z")); });
    await press(button("Pushing started"));
    const stepLabels = () => renderer!.root.findAll((node) => String(node.type) === "PressTarget" && node.props.accessibilityHint === "Opens this step to change").map((n) => n.props.accessibilityLabel.split(".")[0]);
    expect(stepLabels()).toEqual(["Water broke", "Epidural", "Pushing started"]);
    await press(stepTarget("Water broke"));
    await press(button("Delete"));
    expect(stepLabels()).toEqual(["Epidural", "Pushing started"]);
    expect(all("DateField")).toHaveLength(0);
    await undo();
    expect(stepLabels()).toEqual(["Water broke", "Epidural", "Pushing started"]);
  });
  it("offers labor's start from the first contraction timed, under the buttons", async () => {
    const contraction = (id: string, at: string) => ({ id, kind: "contraction", title: "Contraction", body: "", child_id: "c", occurred_at: at, data: {}, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
    setup("parent", expecting, [contraction("one", "2026-12-09T10:00:00Z"), contraction("two", "2026-12-09T10:07:00Z")]);
    await mount();
    await expectNothingAboveMoves(renderer!, button("Labor started"), () => button("Labor started 8:00 PM")(renderer!.root)!.props.onPress());
    expect(saves()[0].record).toMatchObject({ title: "Labor started", occurred_at: "2026-12-09T10:00:00.000Z", data: { birth_step: "labor" } });
    expect(button("Labor started 8:00 PM")(renderer!.root)).toBeUndefined();
  });
  it("links Baby is here to the birth flow, and never saves a birth of its own", async () => {
    await mount();
    await press(button("Baby is here"));
    expect(m.push).toHaveBeenCalledWith({ pathname: "/birth", params: { id: "c" } });
    expect(m.baby.state.outbox).toHaveLength(0);
  });
  it("asks for a past birth's own date and time, not a tap as it happens, when the child is years old", async () => {
    setup("parent", { ...expecting, name: "Juniper", birth_date: "2019-03-04", due_date: null } as unknown as Child);
    await mount();
    expect(all("Copy")[0].props.children).toBe("For a past birth, tap a step, then change its date and time to when it happened. Both parents see this; caregivers don’t.");
    expect(all("Copy").some((node) => node.props.children === "Nothing logged yet. Tap any action above to add a step.")).toBe(true);
    // A birth this week keeps the live wording.
    await act(async () => renderer!.unmount());
    setup("parent", { ...expecting, birth_date: "2026-12-08" } as unknown as Child);
    await mount();
    expect(all("Copy")[0].props.children).toContain("Tap each one as it happens.");
  });
  it("is the parents': a caregiver is told so and gets no steps or quick actions", async () => {
    setup("caregiver");
    await mount();
    expect(all("Notice")[0].props.children).toBe("Only a parent can see and change the birth day.");
    expect(all("Button")).toHaveLength(0);
  });
  it("never moves what's above a tap: quick actions, opening a step, or adding a moment (UI-07)", async () => {
    await mount();
    await expectNothingAboveMoves(renderer!, button("Left for hospital"), () => button("Left for hospital")(renderer!.root)!.props.onPress());
    await expectNothingAboveMoves(renderer!, button("Left for hospital"), () => button("Left for hospital")(renderer!.root)!.props.onPress(), { ignore: ["Modal"] });
    expect(all("DateField")).toHaveLength(1);
    await press(button("Done"));
    await expectNothingAboveMoves(renderer!, button("Water broke"), () => button("Water broke")(renderer!.root)!.props.onPress(), { ignore: ["Modal"] });
    expect(stepTarget("Water broke")(renderer!.root)).toBeDefined();
  });
});

describe("the birth day's step sheet (#1023)", () => {
  it("keeps Undo working for as long as VoiceOver's toast stays", async () => {
    m.reader = true;
    await mount();
    await press(button("Water broke"));
    await press(button("Delete"));
    expect(stepTarget("Water broke")(renderer!.root)).toBeUndefined();
    expect(all("Modal")).toHaveLength(0);
    // Past the 8 seconds a sighted toast stays, still inside VoiceOver's.
    await act(async () => { vi.setSystemTime(new Date(Date.parse(NOW) + 15_000)); });
    await undo();
    expect(stepTarget("Water broke")(renderer!.root)).toBeDefined();
  });
  // The sheet covers the app's toasts, so a problem is said in it, under Done and Delete, in room kept from the start.
  const problem = () => all("Copy").find((node) => node.props.tone === "error");
  it("says inside the sheet when a new time can't be kept, under the buttons, moving nothing (UI-07)", async () => {
    await mount();
    await press(button("Water broke"));
    m.toast.mockClear();
    expect(problem()!.props.children).toBe("");
    const commit = m.baby.commit;
    m.baby.commit = vi.fn(async () => { throw Error("This phone is out of space."); });
    await expectNothingAboveMoves(renderer!, button("Delete"), () => all("DateField")[0].props.onChange("2026-12-09T12:00:00.000Z"));
    expect(problem()!.props.children).toBe("This phone is out of space.");
    expect(m.toast).not.toHaveBeenCalled();
    expect(all("Modal")).toHaveLength(1);
    m.baby.commit = commit;
  });
  it("says inside the sheet when a delete didn't happen, and keeps it open", async () => {
    await mount();
    await press(button("Water broke"));
    m.toast.mockClear();
    // Her place in the family changes as she taps: nothing is deleted.
    const commit = m.baby.commit;
    m.baby.commit = vi.fn(async (change: (s: DeviceState) => DeviceState) => commit((s: DeviceState) =>
      change({ ...s, bootstrap: { ...s.bootstrap!, spaces: s.bootstrap!.spaces!.map((one) => ({ ...one, generation: 2 })) } } as DeviceState)));
    await press(button("Delete"));
    expect(problem()!.props.children).toBe("That couldn’t be deleted. Try again.");
    expect(all("Modal")).toHaveLength(1);
    expect(stepTarget("Water broke")(renderer!.root)).toBeDefined();
  });
  it("opens over the page, so switching from a fixed step to one of hers moves nothing (UI-07)", async () => {
    await mount();
    await press(button("Checked in"));
    await press(button("Water broke"));
    await press(button("Done"));
    await press(stepTarget("Checked in"));
    expect(all("Modal")).toHaveLength(1);
    await expectNothingAboveMoves(renderer!, stepTarget("Water broke"), () => stepTarget("Water broke")(renderer!.root)!.props.onPress(), { ignore: ["Modal"] });
    expect(all("DateField")[0].props.value).toBe(NOW);
    expect(all("Modal")).toHaveLength(1);
  });
  it("lists the other parent's tap of the same step, to change here too", async () => {
    const step = (id: string, at: string) => ({ id, kind: "journal", title: "Checked in", body: "", child_id: "c", occurred_at: at, data: { birth_step: "checked_in" }, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
    setup("parent", expecting, [step("mine", "2026-12-09T11:00:00Z"), step("theirs", "2026-12-09T11:02:00Z")]);
    await mount();
    const rows = renderer!.root.findAll((node) => String(node.type) === "PressTarget" && node.props.accessibilityHint === "Opens this step to change" && String(node.props.accessibilityLabel).startsWith("Checked in"));
    expect(rows).toHaveLength(2);
    await act(async () => { rows[1].props.onPress(); });
    expect(all("DateField")[0].props.value).toBe("2026-12-09T11:02:00Z");
  });
});

describe("hospital visits, checks, outcomes and one-tap notes (Leon & Kami, Dec 12)", () => {
  const chips = (label: string) => all("Chips").find((node) => node.props.label === label)!;
  const field = (label: string) => all("Field").find((node) => node.props.label === label)!;
  const reasonChip = (label: string) => renderer!.root.findAll((node) => String(node.type) === "PressTarget" && node.props.accessibilityRole === "checkbox" && node.props.accessibilityLabel === label)[0];

  it.each([
    ["the phone of whoever the family said is expecting", "My", { expecting_member: "kami", expecting_confirmed: true }, {}],
    ["her phone after the birth", "My", { expecting_member: "kami", expecting_confirmed: true }, { birth_date: "2026-12-08" }],
    ["the other parent's phone", "Her", { expecting_member: "leon", expecting_confirmed: true }, {}],
    ["a guess nobody confirmed", "Her", { expecting_member: "kami", expecting_confirmed: false }, {}],
    ["a family that hasn't said", "Her", {}, {}],
  ])("names the weight on a Check for %s: %s weight", async (_, whose, details, child) => {
    setup("parent", { ...expecting, ...child, details } as unknown as Child);
    await mount();
    await press(button("Check"));
    expect(field(`${whose} weight, lb (optional)`)).toBeDefined();
    expect(field(`${whose === "My" ? "Her" : "My"} weight, lb (optional)`)).toBeUndefined();
  });

  it("logs a Check with cm range, effacement, station, weight (following unit setting), note, photo slot, and shows Last check prominently without moving buttons (UI-07)", async () => {
    await mount();
    await expectNothingAboveMoves(renderer!, button("Check"), () => button("Check")(renderer!.root)!.props.onPress(), { ignore: ["Modal"] });
    expect(all("Modal")).toHaveLength(1);
    expect(all("CheckPhotos")).toHaveLength(1);
    // Tap one-tap range 2–3 cm, 60% effaced, -1 station, enter 189.0 lb weight and note; nothing above Done moves (UI-07).
    await expectNothingAboveMoves(renderer!, button("Done"), () => chips("Dilation range (cm)").props.onChange("2-3"));
    await expectNothingAboveMoves(renderer!, button("Done"), () => chips("Effacement").props.onChange("60"));
    await expectNothingAboveMoves(renderer!, button("Done"), () => chips("Station").props.onChange("-1"));
    await act(async () => { field("Her weight, lb (optional)").props.onChange("189"); });
    await act(async () => { field("Note (optional)").props.onChange("Still about 2-3cm dilated"); });
    await press(button("Done"));
    expect(all("Modal")).toHaveLength(0);
    const saved = m.baby.records.find((one: BabyRecord) => one.data.birth_step === "check")!;
    expect(saved).toMatchObject({
      title: "Check",
      body: "Still about 2-3cm dilated",
      data: { birth_step: "check", check: { dilation_cm: 2, dilation_to_cm: 3, effacement_pct: 60, station: -1, weight: 189, weight_unit: "lb" } },
    });
    // Prominent latest check card + timeline row.
    expect(copyTexts()).toContain("Last check: 2–3 cm at 10:30 PM");
    expect(copyTexts()).toContain("60% effaced · -1 station · 189.0 lb");
    expect(copyTexts()).toContain("Still about 2-3cm dilated");
  });

  it("follows metric weight unit when bottles use ml", async () => {
    const bottle = { id: "b", kind: "feeding", title: "Bottle", body: "", child_id: "c", occurred_at: NOW, data: { method: "bottle", amount: 60, unit: "ml" }, revision: 1, created_at: NOW, updated_at: NOW } as BabyRecord;
    setup("parent", expecting, [bottle]);
    await mount();
    await press(button("Check"));
    expect(field("Her weight, kg (optional)")).toBeDefined();
    await act(async () => { field("Her weight, kg (optional)").props.onChange("85.7"); });
    await press(button("Done"));
    const saved = m.baby.records.find((one: BabyRecord) => one.data.birth_step === "check")!;
    expect(saved.data.check).toEqual({ weight: 85.7, weight_unit: "kg" });
  });

  it.each([false, true])("opens a Check in the viewer's metric units (saved weight: %s)", async (existing) => {
    const check = { weight: 189, weight_unit: "lb" } as const;
    const saved = { id: "check", kind: "journal", title: "Check", body: "", child_id: "c", occurred_at: NOW,
      data: { birth_step: "check", check }, revision: 1, created_at: NOW, updated_at: NOW } as BabyRecord;
    setup("parent", expecting, existing ? [saved] : []);
    m.baby.units = "metric";
    await mount();
    await press(existing ? stepTarget("Check") : button("Check"));
    expect(field("Her weight, kg (optional)").props.value).toBe(existing ? "85.7" : "");
    await press(button("Done"));
    if (existing) expect(m.baby.records.find((row: BabyRecord) => row.id === saved.id).data.check).toEqual(check);
  });

  it("logs Sent home with reason chips, 'What they said to do' shown plainly, and starts Visit 2 after", async () => {
    await mount();
    await press(button("Left for hospital"));
    await press(button("Checked in"));
    await expectNothingAboveMoves(renderer!, button("Sent home"), () => button("Sent home")(renderer!.root)!.props.onPress(), { ignore: ["Modal"] });
    await expectNothingAboveMoves(renderer!, button("Done"), () => reasonChip("Not dilated enough").props.onPress());
    await act(async () => { field("What they said to do").props.onChange("Come back when 5-1-1 or water breaks"); });
    await act(async () => { field("Note (optional)").props.onChange("Rest and drink water"); });
    await press(button("Done"));
    expect(copyTexts()).toContain("Visit 1");
    expect(copyTexts()).toContain("What they said to do: Come back when 5-1-1 or water breaks");
    expect(copyTexts()).toContain("Rest and drink water");
    // After Sent home, tapping Left for hospital logs a new trip (Visit 2)!
    await act(async () => { vi.setSystemTime(new Date("2026-12-09T16:00:00Z")); });
    await press(button("Left for hospital"));
    await press(button("Checked in"));
    await press(button("Staying"));
    expect(copyTexts()).toContain("Visit 1");
    expect(copyTexts()).toContain("Visit 2");
    expect(m.baby.records.filter((one: BabyRecord) => one.data.birth_step === "left_home")).toHaveLength(2);
    expect(m.baby.records.some((one: BabyRecord) => one.data.birth_step === "admitted")).toBe(true);
  });

  it("groups an existing 'Going home' other-step as Visit 1 and allows Visit 2 after it", async () => {
    const mk = (id: string, at: string, title: string, data: BabyRecord["data"]) =>
      ({ id, kind: "journal", title, body: "", child_id: "c", occurred_at: at, data, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
    setup("parent", expecting, [
      mk("l1", "2026-12-09T10:00:00Z", "Left for the hospital", { birth_step: "left_home" }),
      mk("i1", "2026-12-09T10:20:00Z", "Checked in", { birth_step: "checked_in" }),
      mk("g1", "2026-12-09T11:30:00Z", "Going home", { birth_step: "other" }),
    ]);
    await mount();
    expect(copyTexts()).toContain("Visit 1");
    // Left for hospital is ready for Visit 2!
    await press(button("Left for hospital"));
    expect(copyTexts()).toContain("Visit 2");
  });

  it("lets every birth-day step type take a note in one tap from its row", async () => {
    const mk = (id: string, at: string, title: string, data: BabyRecord["data"]) =>
      ({ id, kind: "journal", title, body: "", child_id: "c", occurred_at: at, data, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
    setup("parent", expecting, [
      mk("s-left", "2026-12-09T10:00:00Z", "Left for the hospital", { birth_step: "left_home" }),
      mk("s-in", "2026-12-09T10:20:00Z", "Checked in", { birth_step: "checked_in" }),
      mk("s-check", "2026-12-09T10:30:00Z", "Check", { birth_step: "check", check: { dilation_cm: 2, dilation_to_cm: 3 } }),
      mk("s-home", "2026-12-09T11:30:00Z", "Sent home", { birth_step: "sent_home", sent_home: {} }),
      mk("s-water", "2026-12-09T11:45:00Z", "Water broke", { birth_step: "other", water: {} }),
      mk("s-other", "2026-12-09T11:50:00Z", "Epidural", { birth_step: "other" }),
      mk("s-admit", "2026-12-09T12:10:00Z", "Staying (admitted)", { birth_step: "admitted" }),
    ]);
    await mount();
    for (const [id, title] of [
      ["s-left", "Left for the hospital"],
      ["s-in", "Checked in"],
      ["s-check", "Check"],
      ["s-home", "Sent home"],
      ["s-water", "Water broke"],
      ["s-other", "Epidural"],
      ["s-admit", "Staying (admitted)"],
    ] as const) {
      await expectNothingAboveMoves(renderer!, noteTarget(title), () => noteTarget(title)(renderer!.root)!.props.onPress(), { ignore: ["Modal"] });
      expect(field("Note (optional)").props.autoFocus).toBe(true);
      await act(async () => { field("Note (optional)").props.onChange(`Note for ${title}`); });
      await press(button("Done"));
      expect(m.baby.records.find((one: BabyRecord) => one.id === id)!.body).toBe(`Note for ${title}`);
    }
  });

  it("wraps StepEditor and QuickNoteSheet in KeyboardAvoidingView (iOS padding) and automaticallyAdjustKeyboardInsets ScrollView", async () => {
    await mount();
    await press(button("Check"));
    expect(all("KeyboardAvoidingView")).toHaveLength(1);
    expect(all("KeyboardAvoidingView")[0].props.behavior).toBe("padding");
    expect(all("ScrollView").some((node) => node.props.automaticallyAdjustKeyboardInsets === true)).toBe(true);
    await press(button("Done"));

    await press(button("Add a note"));
    expect(all("KeyboardAvoidingView")).toHaveLength(1);
    expect(all("KeyboardAvoidingView")[0].props.behavior).toBe("padding");
    expect(all("ScrollView").some((node) => node.props.automaticallyAdjustKeyboardInsets === true)).toBe(true);
    await press(button("Cancel"));
  });

  it("preserves the exact typed weight across repeated lb <-> kg toggles, edits, clearing, autosave and reopen (#1109)", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(NOW));
    await mount();
    await press(button("Check"));
    await act(async () => { field("Her weight, lb (optional)").props.onChange("189"); });
    // Debounced autosave persists the original typed lb value before toggling.
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(m.baby.records.find((one: BabyRecord) => one.data.birth_step === "check")!.data.check).toMatchObject({ weight: 189, weight_unit: "lb" });

    // Repeated lb -> kg -> lb -> kg -> lb toggles never drift from 189.
    await expectNothingAboveMoves(renderer!, button("Done"), () => chips("Weight unit").props.onChange("kg"));
    expect(field("Her weight, kg (optional)").props.value).toBe("85.7");
    expect(m.baby.records.find((one: BabyRecord) => one.data.birth_step === "check")!.data.check).toMatchObject({ weight: 189, weight_unit: "lb" });

    await expectNothingAboveMoves(renderer!, button("Done"), () => chips("Weight unit").props.onChange("lb"));
    expect(field("Her weight, lb (optional)").props.value).toBe("189");
    expect(m.baby.records.find((one: BabyRecord) => one.data.birth_step === "check")!.data.check).toMatchObject({ weight: 189, weight_unit: "lb" });

    await act(async () => { chips("Weight unit").props.onChange("kg"); });
    expect(field("Her weight, kg (optional)").props.value).toBe("85.7");
    await act(async () => { chips("Weight unit").props.onChange("lb"); });
    expect(field("Her weight, lb (optional)").props.value).toBe("189");

    // Reopen shows the saved measurement in the selected unit (kg).
    await act(async () => { chips("Weight unit").props.onChange("kg"); });
    await press(button("Done"));
    expect(all("Modal")).toHaveLength(0);
    await press(stepTarget("Check"));
    expect(field("Her weight, kg (optional)").props.value).toBe("85.7");

    await act(async () => { chips("Weight unit").props.onChange("lb"); });
    expect(field("Her weight, lb (optional)").props.value).toBe("189");
    await act(async () => { chips("Weight unit").props.onChange("kg"); });

    // Editing the converted value establishes a new original in kg.
    await act(async () => { field("Her weight, kg (optional)").props.onChange("86"); });
    await act(async () => { chips("Weight unit").props.onChange("lb"); });
    expect(field("Her weight, lb (optional)").props.value).toBe("189.6");
    await act(async () => { chips("Weight unit").props.onChange("kg"); });
    expect(field("Her weight, kg (optional)").props.value).toBe("86");
    await press(button("Done"));
    await press(stepTarget("Check"));
    expect(field("Her weight, kg (optional)").props.value).toBe("86");

    // Clearing stays empty across unit toggles, saves cleared, and reopens empty.
    await act(async () => { field("Her weight, kg (optional)").props.onChange(""); });
    await act(async () => { chips("Weight unit").props.onChange("lb"); });
    expect(field("Her weight, lb (optional)").props.value).toBe("");
    await act(async () => { chips("Weight unit").props.onChange("kg"); });
    expect(field("Her weight, kg (optional)").props.value).toBe("");
    await press(button("Done"));
    expect(m.baby.records.find((one: BabyRecord) => one.data.birth_step === "check")!.data.check).toEqual({});
    await press(stepTarget("Check"));
    expect(field("Her weight, lb (optional)").props.value).toBe("");
    await press(button("Done"));
  });

  it("waits for an in-flight unit change before closing and reopening", async () => {
    await mount();
    await press(button("Check"));
    await act(async () => { field("Her weight, lb (optional)").props.onChange("173.25"); });
    await press(button("Done"));
    await press(stepTarget("Check"));
    const commit = m.baby.commit;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    m.baby.commit = async (change: (s: DeviceState) => DeviceState) => {
      await pending;
      await commit(change);
    };
    await act(async () => { chips("Weight unit").props.onChange("kg"); });
    let closing!: Promise<void>;
    await act(async () => {
      chips("Weight unit").props.onChange("lb");
      closing = button("Done")(renderer!.root).props.onPress();
    });
    expect(all("Modal")).toHaveLength(1);
    await act(async () => { release(); await closing; });
    expect(all("Modal")).toHaveLength(0);
    await press(stepTarget("Check"));
    expect(field("Her weight, lb (optional)").props.value).toBe("173.25");
    expect(m.baby.records.find((one: BabyRecord) => one.data.birth_step === "check")!.data.check)
      .toMatchObject({ weight: 173.25, weight_unit: "lb" });
  });

  it("keeps a failed weight save editable and restores the display unit on remount (#1109)", async () => {
    // Recovery from failed save preserves the typed draft and keeps the sheet open until retry succeeds.
    await mount();
    await press(button("Check"));
    await act(async () => { field("Her weight, lb (optional)").props.onChange("189"); });
    const origCommit = m.baby.commit;
    m.baby.commit = vi.fn(async () => { throw Error("This phone is out of space."); });
    await press(button("Done"));
    expect(all("Modal")).toHaveLength(1);
    expect(field("Her weight, lb (optional)").props.value).toBe("189");
    expect(all("Copy").find((node) => node.props.tone === "error")!.props.children).toBe("This phone is out of space.");
    m.baby.commit = origCommit;

    // Back / modal dismiss (onRequestClose) saves the draft, and reload + reopen restores it in the selected unit.
    await act(async () => { chips("Weight unit").props.onChange("kg"); });
    await act(async () => { await all("Modal")[0].props.onRequestClose(); });
    expect(all("Modal")).toHaveLength(0);
    await act(async () => renderer?.unmount());
    await mount();
    await press(stepTarget("Check"));
    expect(field("Her weight, kg (optional)").props.value).toBe("85.7");
    await press(button("Done"));

    // A missing child shows a notice and back navigation.
    await act(async () => renderer?.unmount());
    m.params = { child: "missing" };
    await mount();
    expect(all("Screen")[0].props).toMatchObject({ title: "Birth day", back: true });
    expect(all("Notice")[0].props.children).toBe("This baby isn’t on this phone.");
  });

  it("debounces saving weight and note as she types (~600ms), and Done closes cleanly", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(NOW));
    await mount();
    await press(button("Check"));
    const savesBeforeTyping = saves().length;
    await act(async () => {
      field("Her weight, lb (optional)").props.onChange("189");
      field("Note (optional)").props.onChange("Still 2-3cm");
    });
    // Not saved immediately before debounce elapses.
    expect(saves().length).toBe(savesBeforeTyping);
    await act(async () => { vi.advanceTimersByTime(600); });
    // Saved automatically after 600ms even before Done is tapped.
    expect(saves().length).toBe(savesBeforeTyping + 1);
    const saved = m.baby.records.find((one: BabyRecord) => one.data.birth_step === "check")!;
    expect(saved.body).toBe("Still 2-3cm");
    expect(saved.data.check).toMatchObject({ weight: 189, weight_unit: "lb" });
    // Done closes without queuing a redundant save.
    await press(button("Done"));
    expect(all("Modal")).toHaveLength(0);
    expect(saves().length).toBe(savesBeforeTyping + 1);
  });
});

describe("the timeline on the birth record", () => {
  it("says how the water broke beside its step", async () => {
    const born = { ...expecting, birth_date: "2026-11-02" } as unknown as Child;
    setup("parent", born, [{ id: "w", kind: "journal", title: "Water broke", body: "", child_id: "c", occurred_at: "2026-11-01T04:19:00Z", data: { birth_step: "other", water: { amount: "gush", color: "clear", odor: "none" } }, revision: 1, created_at: "", updated_at: "" } as BabyRecord]);
    await act(async () => { renderer = create(<Live>{() => <BirthTimeline child={born} />}</Live>); });
    expect(all("Copy")[0].props.children).toBe("Nov 1, 2:19 PM · Water broke · Gush, clear or pale, mild or no smell");
  });
  it("is in order, with the birth, what the hospital measured, and how long it took", async () => {
    const step = (id: string, at: string, title: string, birth_step: string) => ({ id, kind: "journal", title, body: "", child_id: "c", occurred_at: at, data: { birth_step }, revision: 1, created_at: at, updated_at: at }) as BabyRecord;
    const born = { ...expecting, birth_date: "2026-11-02", details: { birth_time: "12:45" } } as unknown as Child,
      growth = { ...step("g", "2026-11-02T02:45:00Z", "Growth", ""), kind: "growth", data: { weight: 7.5, weight_unit: "lb", length: 20, length_unit: "in" } } as BabyRecord;
    setup("parent", born, [step("in", "2026-11-01T13:30:00Z", "Checked in", "checked_in"), step("left", "2026-11-01T12:40:00Z", "Left for the hospital", "left_home"),
      step("labor", "2026-11-01T17:15:00Z", "Labor started", "labor"), growth]);
    await act(async () => { renderer = create(<Live>{() => <BirthTimeline child={born} />}</Live>); });
    expect(all("Copy").map((node) => node.props.children)).toEqual(["Nov 1, 10:40 PM · Left for the hospital", "Nov 1, 11:30 PM · Checked in", "Nov 2, 3:15 AM · Labor started",
      "Nov 2, 12:45 PM · Mia was born", "7 lb 8 oz · about 3,400 g", "20 in · about 50.8 cm", "About 14 hours from leaving home to meeting Mia", "Labor: about 9½ hours"]);
  });
  it("keeps a metric birth's own numbers under the birth, pounds and inches first, each line whole at any size", async () => {
    const born = { ...expecting, birth_date: "2026-11-02", details: { birth_time: "12:45", weight_at_birth_g: 3402 } } as unknown as Child,
      growth = { id: "g", kind: "growth", title: "Growth", body: "", child_id: "c", occurred_at: "2026-11-02T02:45:00Z", data: { weight: 3.25, weight_unit: "kg", head: 33.5, head_unit: "cm" }, revision: 1, created_at: "", updated_at: "" } as BabyRecord;
    setup("parent", born, [growth]);
    await act(async () => { renderer = create(<Live>{() => <BirthTimeline child={born} />}</Live>); });
    const copies = all("Copy");
    // The entry, not the details: one record, said once.
    expect(copies.map((node) => node.props.children)).toEqual(["Nov 2, 12:45 PM · Mia was born", "About 7 lb 3 oz · 3,250 g", "Head about 13.2 in · 33.5 cm"]);
    expect(copies.slice(1).map((node) => node.props.lines)).toEqual([undefined, undefined]);
  });
  it("puts a step after the birth when it was, whatever offset its phone wrote (#1023)", async () => {
    const born = { ...expecting, birth_date: "2026-11-02", details: { birth_time: "12:45" } } as unknown as Child,
      // 10:50 PM in New York on Nov 1 is 12:50 PM Nov 2 in Guam: five minutes after the birth, though its text sorts first.
      after = { id: "after", kind: "journal", title: "Skin to skin", body: "", child_id: "c", occurred_at: "2026-11-01T22:50:00-04:00", data: { birth_step: "other" }, revision: 1, created_at: "", updated_at: "" } as BabyRecord;
    setup("parent", born, [after]);
    await act(async () => { renderer = create(<Live>{() => <BirthTimeline child={born} />}</Live>); });
    expect(all("Copy").map((node) => node.props.children)).toEqual(["Nov 2, 12:45 PM · Mia was born", "Nov 2, 12:50 PM · Skin to skin"]);
  });
});

describe("the water breaking's sheet (TACO, Kami Dec 12)", () => {
  const chips = (label: string) => all("Chips").find((node) => node.props.label === label)!;
  const choose = (label: string, value: string) => act(async () => { chips(label).props.onChange(value); });
  /** What the call line says: the shown copy, not the unseen one keeping its room. */
  const call = () => { const shown = renderer!.root.findAll((node) => String(node.type) === "View" && node.props.accessible)[0]; return shown && shown.findAll((node) => String(node.type) === "Copy").map((node) => [node.props.children, node.props.tone]); };
  const water = () => m.baby.records.find((one: BabyRecord) => one.title === "Water broke") as BabyRecord;
  const old = { id: "old", kind: "journal", title: "Water broke", body: "", child_id: "c", occurred_at: "2026-12-09T11:00:00Z", data: { birth_step: "other" }, revision: 1, created_at: "", updated_at: "" } as BabyRecord;

  it("logs at this minute with Undo, opens straight away, and moves nothing above the tap (UI-07)", async () => {
    await mount();
    await expectNothingAboveMoves(renderer!, button("Water broke"), () => button("Water broke")(renderer!.root)!.props.onPress(), { ignore: ["Modal"] });
    expect(saves()[0].record).toMatchObject({ title: "Water broke", occurred_at: NOW, data: { birth_step: "other", water: {} } });
    expect(m.toast.mock.calls[0][0]).toBe("Water broke · 10:30 PM");
    expect(all("Modal")).toHaveLength(1);
    expect(all("DateField")[0].props.value).toBe(NOW);
    expect(all("Chips").map((node) => [node.props.label, node.props.value, node.props.options.map((one: { label: string }) => one.label)])).toEqual([
      ["Amount", "", ["Gush", "Trickle", "Not sure"]], ["Color", "", ["Clear or pale", "Pink or bloody", "Green or brown", "Not sure"]], ["Odor", "", ["None or mild", "Strong or bad", "Not sure"]]]);
    expect(button("Done")(renderer!.root)).toBeDefined();
    expect(button("Delete")(renderer!.root)).toBeDefined();
    await undo();
    expect(water()).toBeUndefined();
    expect(all("Modal")).toHaveLength(0);
  });
  it("saves each choice at once, offline, and changes or clears it again", async () => {
    await mount();
    await press(button("Water broke"));
    await choose("Amount", "gush");
    expect(saves().at(-1)!.record.data).toEqual({ birth_step: "other", water: { amount: "gush" } });
    await choose("Color", "clear");
    await choose("Odor", "none");
    expect(water().data.water).toEqual({ amount: "gush", color: "clear", odor: "none" });
    expect(chips("Amount").props.value).toBe("gush");
    await choose("Amount", "trickle");
    expect(water().data.water).toEqual({ amount: "trickle", color: "clear", odor: "none" });
    // A tap on the one chosen takes it off.
    await choose("Odor", "none");
    expect(water().data.water).toEqual({ amount: "trickle", color: "clear" });
    expect(chips("Odor").props.value).toBe("");
    expect(m.baby.state.outbox.every((one: { sent?: boolean }) => !one.sent)).toBe(true);
    await press(button("Done"));
    expect(all("Modal")).toHaveLength(0);
    expect(copyTexts()).toContain("10:30 PM · Trickle, clear or pale");
  });
  it("keeps the time to change, and reopens with its choices, Done and Delete", async () => {
    await mount();
    await press(button("Water broke"));
    await choose("Color", "green");
    await act(async () => { all("DateField")[0].props.onChange("2026-12-09T12:00:00.000Z"); });
    expect(water()).toMatchObject({ occurred_at: "2026-12-09T12:00:00.000Z", data: { water: { color: "green" } } });
    await press(button("Done"));
    await press(stepTarget("Water broke"));
    expect(chips("Color").props.value).toBe("green");
    await press(button("Delete"));
    expect(water()).toBeUndefined();
  });
  it("says to call, and to call now for blood, green or brown, or a strong smell, never moving Done (UI-07)", async () => {
    await mount();
    await press(button("Water broke"));
    // Due tomorrow: 39 weeks. Nobody's said who's expecting yet, so it's everyday words.
    expect(call()).toEqual([["Call the care team right away", undefined], ["Tell them these details, and follow their instructions.", undefined]]);
    for (const [label, value] of [["Color", "pink"], ["Color", "green"], ["Odor", "strong"]]) {
      await expectNothingAboveMoves(renderer!, button("Done"), () => chips(label).props.onChange(value));
      expect(call()![0]).toEqual(["Call the care team now", "error"]);
      await choose(label, value);
    }
    await choose("Color", "clear");
    await choose("Odor", "not_sure");
    expect(call()![0]).toEqual(["Call the care team right away", undefined]);
    expect(all("MedicalSource").map((node) => node.props.source)).toEqual(["Cleveland Clinic, water breaking", "MedlinePlus, early rupture of membranes", "ACOG, when labor begins"]);
  });
  it("says to call now before 37 weeks, and when the week isn't known", async () => {
    for (const due_date of ["2027-02-01", null]) {
      setup("parent", { ...expecting, due_date } as Child);
      await mount();
      await press(button("Water broke"));
      expect(call()![0]).toEqual(["Call the care team now", "error"]);
      expect(call()![1][0]).toMatch(/^Before 37 weeks, don’t wait\. Call right away or go to the hospital\./);
      await act(async () => renderer?.unmount());
    }
  });
  it("says 'your care team' on her phone, and her care team by name on her partner's", async () => {
    for (const [owner, said] of [["kami", "Call your care team right away"], ["leon", "Call Kami’s care team right away"]]) {
      setup("parent", { ...expecting, details: { expecting_member: "kami", expecting_confirmed: true } } as unknown as Child);
      m.baby.owner = owner;
      m.baby.state.bootstrap.people = { kami: "Kami", leon: "Leon" };
      await mount();
      await press(button("Water broke"));
      expect(call()![0][0]).toBe(said);
      await act(async () => renderer?.unmount());
    }
  });
  it("opens a 'Water broke' typed before, with no details, and takes them now", async () => {
    setup("parent", expecting, [old]);
    await mount();
    expect(copyTexts()).toContain("9:00 PM");
    await press(stepTarget("Water broke"));
    expect(chips("Amount").props.value).toBe("");
    await choose("Amount", "not_sure");
    expect(saves().at(-1)!.record).toMatchObject({ id: "old", data: { birth_step: "other", water: { amount: "not_sure" } } });
    expect(copyTexts()).toContain("9:00 PM · Amount not sure");
  });
  it("marks a 'Water broke' typed before a false alarm, giving it an empty water so a new title in Journal still saves", async () => {
    setup("parent", expecting, [old]);
    await mount();
    await press(stepTarget("Water broke"));
    await act(async () => { all("Choice").find((node) => node.props.label === "It was a false alarm")!.props.onPress(); });
    expect(saves().at(-1)!.record).toMatchObject({ id: "old", data: { birth_step: "other", water: {}, false_alarm: true } });
  });
  it("after the birth, keeps its details to change and no call line", async () => {
    setup("parent", { ...expecting, birth_date: "2026-12-09" } as Child, [{ ...old, data: { birth_step: "other", water: { amount: "gush" } } }]);
    await mount();
    await press(stepTarget("Water broke"));
    expect(chips("Amount").props.value).toBe("gush");
    expect(call()).toBeUndefined();
    expect(all("MedicalSource")).toHaveLength(0);
  });
  it("says in the sheet it's saved, over the toast's Undo, from its first draw and only then", async () => {
    await mount();
    const saved = () => all("Copy").filter((node) => node.props.children === "Saved. Delete takes it back.");
    await press(button("Water broke"));
    expect(saved()).toHaveLength(1);
    await expectNothingAboveMoves(renderer!, button("Done"), () => chips("Amount").props.onChange("gush"));
    expect(saved()).toHaveLength(1);
    await press(button("Done"));
    await press(stepTarget("Water broke"));
    expect(saved()).toHaveLength(0);
  });
  it("brings its choices back with Undo after a Delete", async () => {
    await mount();
    await press(button("Water broke"));
    await choose("Amount", "gush");
    await choose("Color", "pink");
    await press(button("Delete"));
    expect(water()).toBeUndefined();
    await undo();
    expect(water().data.water).toEqual({ amount: "gush", color: "pink" });
    await press(stepTarget("Water broke"));
    expect([chips("Amount").props.value, chips("Color").props.value]).toEqual(["gush", "pink"]);
  });
  it("opens when she types 'Water broke' herself", async () => {
    await mount();
    await press(button("Add a note"));
    await act(async () => { all("Field").find((f) => f.props.label === "Label (optional)")!.props.onChange("water broke"); });
    await press(button("Save"));
    expect(saves()[0].record).toMatchObject({ title: "water broke", data: { birth_step: "other", water: {} } });
    expect(all("Chips")).toHaveLength(3);
  });
  it("reads in her words when the family's parents, as last read, are her alone, as the contraction screen does", async () => {
    setup();
    m.baby.state.bootstrap.spaces[0].parents = ["kami"];
    await mount();
    await press(button("Water broke"));
    expect(call()![0][0]).toBe("Call your care team right away");
  });
  it("leaves another step's sheet as it was", async () => {
    await mount();
    await press(button("Epidural"));
    await press(stepTarget("Epidural"));
    expect(all("Chips")).toHaveLength(0);
    expect(call()).toBeUndefined();
  });
});

describe("the contraction screen's Water broke row (TACO, Kami Dec 12)", () => {
  const mountRow = (week?: number) => act(async () => { renderer = create(<Live>{() => <WaterRow child={expecting} week={week} voice={{ name: "Kami" }} />}</Live>); });
  const waterRow = row("Water broke");
  it("logs it in one tap at any week and opens its sheet in her partner's words; one from the last two days opens instead of logging again", async () => {
    await mountRow(30);
    expect(waterRow(renderer!.root)!.props).toMatchObject({ detail: "Tap when it happens", icon: "water-outline" });
    await expectNothingAboveMoves(renderer!, waterRow, () => waterRow(renderer!.root)!.props.onPress(), { ignore: ["Modal"] });
    expect(saves()).toHaveLength(1);
    expect(saves()[0]).toMatchObject({ space_id: "fam", record: { kind: "journal", title: "Water broke", occurred_at: NOW, data: { birth_step: "other", water: {} } } });
    expect(all("Modal")).toHaveLength(1);
    const shown = renderer!.root.findAll((node) => String(node.type) === "View" && node.props.accessible)[0];
    expect(shown.findAll((node) => String(node.type) === "Copy")[0].props.children).toBe("Call Kami’s care team now");
    await act(async () => { all("Chips")[0].props.onChange("gush"); });
    await press(button("Done"));
    expect(waterRow(renderer!.root)!.props).toMatchObject({ detail: "10:30 PM · Gush", icon: "checkmark-circle" });
    await press(waterRow);
    expect(saves()).toHaveLength(2);
    expect(all("Modal")).toHaveLength(1);
    expect(all("Chips")[0].props.value).toBe("gush");
  });
  it("shows the one just logged when the minute clock is behind since the phone woke, so a second tap opens it (Neon, #1085)", async () => {
    // The minute clock still says 10:30 PM; it's really three hours later.
    vi.setSystemTime(new Date(Date.parse(NOW) + 3 * 3600_000));
    await mountRow(36);
    await press(waterRow);
    await press(button("Done"));
    expect(waterRow(renderer!.root)!.props.icon).toBe("checkmark-circle");
    await press(waterRow);
    expect(saves()).toHaveLength(1);
    expect(all("Modal")).toHaveLength(1);
  });
  it("logs a new one when the last is from over two days ago", async () => {
    setup("parent", expecting, [{ id: "before", kind: "journal", title: "Water broke", body: "", child_id: "c", occurred_at: "2026-12-07T10:00:00Z", data: { birth_step: "other", water: {} }, revision: 1, created_at: "", updated_at: "" } as BabyRecord]);
    await mountRow(36);
    expect(waterRow(renderer!.root)!.props.detail).toBe("Tap when it happens");
    await press(waterRow);
    expect(saves()).toHaveLength(1);
  });
});

describe("a false alarm (Leon and Kami, Dec 12)", () => {
  const chips = (label: string) => all("Chips").find((node) => node.props.label === label)!;
  const mark = () => all("Choice").find((node) => node.props.label === "It was a false alarm")!;
  const toggle = () => act(async () => { mark().props.onPress(); });
  const call = () => renderer!.root.findAll((node) => String(node.type) === "View" && node.props.accessible)[0].findAll((node) => String(node.type) === "Copy").map((node) => [node.props.children, node.props.tone]);
  const water = () => m.baby.records.find((one: BabyRecord) => one.title === "Water broke") as BabyRecord;

  it("is marked and taken back in one tap each, offline, keeping her choices, and never moves Done or Delete (UI-07)", async () => {
    await mount();
    await press(button("Water broke"));
    await act(async () => { chips("Amount").props.onChange("trickle"); });
    expect(mark().props.selected).toBe(false);
    // Under the choices, over the call line and the buttons.
    const text = JSON.stringify(renderer!.toJSON());
    expect(text.indexOf("Odor")).toBeLessThan(text.indexOf("It was a false alarm"));
    expect(text.indexOf("It was a false alarm")).toBeLessThan(text.indexOf("Done"));
    await expectNothingAboveMoves(renderer!, button("Done"), () => mark().props.onPress());
    expect(saves().at(-1)!.record.data).toEqual({ birth_step: "other", water: { amount: "trickle" }, false_alarm: true });
    expect(mark().props.selected).toBe(true);
    expect(call()).toEqual([["Marked as a false alarm", undefined], ["If anything changes or you aren’t sure, call the care team.", undefined]]);
    // A choice after the mark keeps it, as build 79's whole-`water` edits do on the API.
    await act(async () => { chips("Color").props.onChange("clear"); });
    expect(water().data).toEqual({ birth_step: "other", water: { amount: "trickle", color: "clear" }, false_alarm: true });
    await press(button("Done"));
    expect(copyTexts()).toContain("10:30 PM · False alarm · Trickle, clear or pale");
    await press(stepTarget("Water broke"));
    await expectNothingAboveMoves(renderer!, button("Delete"), () => mark().props.onPress());
    // Taken back as false, so the API drops the mark rather than keeping it.
    expect(saves().at(-1)!.record.data.false_alarm).toBe(false);
    expect(call()![0]).toEqual(["Call the care team right away", undefined]);
    await press(button("Done"));
    expect(copyTexts()).toContain("10:30 PM · Trickle, clear or pale");
  });
  it("keeps the call-now line before 37 weeks, and with a warning sign chosen", async () => {
    setup("parent", { ...expecting, due_date: "2027-02-01" } as Child);
    await mount();
    await press(button("Water broke"));
    await toggle();
    expect(call()![0]).toEqual(["Call the care team now", "error"]);
    expect(call()![1][0]).toMatch(/^Before 37 weeks, don’t wait\./);
    await act(async () => renderer?.unmount());
    setup();
    await mount();
    await press(button("Water broke"));
    await toggle();
    await act(async () => { chips("Color").props.onChange("pink"); });
    expect(call()![0]).toEqual(["Call the care team now", "error"]);
  });
  it("reads as a false alarm on the birth record's timeline", async () => {
    const born = { ...expecting, birth_date: "2026-11-02" } as unknown as Child;
    setup("parent", born, [{ id: "s", kind: "journal", title: "Water broke", body: "", child_id: "c", occurred_at: "2026-11-01T04:19:00Z", data: { birth_step: "other", water: { amount: "gush" }, false_alarm: true }, revision: 1, created_at: "", updated_at: "" } as BabyRecord]);
    await act(async () => { renderer = create(<Live>{() => <BirthTimeline child={born} />}</Live>); });
    expect(all("Copy")[0].props.children).toBe("Nov 1, 2:19 PM · Water broke · False alarm · Gush");
  });
});


describe("the contraction screen's false alarm row (Leon and Kami, Dec 12)", () => {
  const mark = () => all("Choice").find((node) => node.props.label === "It was a false alarm")!;
  const waterRow = row("Water broke");
  const scareRow = (root: ReactTestInstance) => root.findAll((node) => String(node.type) === "QuietRow")[0];
  const scareStep = (id: string, at: string, extra: BabyRecord["data"] = {}) =>
    ({ id, kind: "journal", title: "Water broke", body: "", child_id: "c", occurred_at: at, data: { birth_step: "other", water: {}, false_alarm: true, ...extra }, revision: 1, created_at: "", updated_at: "" }) as BabyRecord;
  const mountRow = () => act(async () => { renderer = create(<Live>{() => <WaterRow child={expecting} week={30} voice={{ name: "Kami" }} />}</Live>); });

  it("comes under the Water broke row once the sheet she marked it in closes, never while it's open, and moves nothing above (UI-07)", async () => {
    await mountRow();
    await press(waterRow);
    await expectNothingAboveMoves(renderer!, waterRow, () => mark().props.onPress(), { ignore: ["Modal"] });
    // Still under her finger: nothing new on the page yet.
    expect(scareRow(renderer!.root)).toBeUndefined();
    await expectNothingAboveMoves(renderer!, waterRow, () => button("Done")(renderer!.root)!.props.onPress());
    expect(scareRow(renderer!.root)!.props).toMatchObject({ title: "False alarm · 10:30 PM", detail: "Tap to change" });
    // The Water broke row is ready for a real one, with nothing about the scare in its line.
    expect(waterRow(renderer!.root)!.props).toMatchObject({ detail: "Tap when it happens", icon: "water-outline" });
    const json = JSON.stringify(renderer!.toJSON());
    expect(json.indexOf("Water broke")).toBeLessThan(json.indexOf("False alarm · 10:30 PM"));
  });
  it("opens that entry's sheet, in the same voice and week, to fix the time and add details", async () => {
    setup("parent", expecting, [scareStep("s", "2026-12-09T11:00:00Z")]);
    await mountRow();
    await press(scareRow);
    expect(all("Modal")).toHaveLength(1);
    expect(all("DateField")[0].props.value).toBe("2026-12-09T11:00:00Z");
    expect(mark().props.selected).toBe(true);
    // 30 weeks: a scare still gets the call-now line, by her name on this phone.
    const shown = renderer!.root.findAll((node) => String(node.type) === "View" && node.props.accessible)[0];
    expect(shown.findAll((node) => String(node.type) === "Copy")[0].props.children).toBe("Call Kami’s care team now");
    await act(async () => { all("DateField")[0].props.onChange("2026-12-09T10:45:00.000Z"); });
    await act(async () => { all("Chips")[0].props.onChange("trickle"); });
    expect(m.baby.records.find((one: BabyRecord) => one.id === "s")).toMatchObject({ occurred_at: "2026-12-09T10:45:00.000Z", data: { water: { amount: "trickle" }, false_alarm: true } });
    await press(button("Done"));
    expect(scareRow(renderer!.root)!.props.title).toBe("False alarm · 8:45 PM");
    expect(saves()).toHaveLength(2);
  });
  it("goes once it's unmarked, and the Water broke row shows it as the water breaking", async () => {
    setup("parent", expecting, [scareStep("s", "2026-12-09T11:00:00Z", { water: { amount: "gush" } })]);
    await mountRow();
    await press(scareRow);
    await act(async () => { mark().props.onPress(); });
    expect(scareRow(renderer!.root)).toBeDefined();
    await press(button("Done"));
    expect(scareRow(renderer!.root)).toBeUndefined();
    expect(waterRow(renderer!.root)!.props).toMatchObject({ detail: "9:00 PM · Gush", icon: "checkmark-circle" });
  });
  it("goes once it's deleted, as its sheet closes, and comes back with Undo", async () => {
    setup("parent", expecting, [scareStep("s", "2026-12-09T11:00:00Z")]);
    await mountRow();
    await press(scareRow);
    await press(button("Delete"));
    expect(all("Modal")).toHaveLength(0);
    expect(scareRow(renderer!.root)).toBeUndefined();
    expect(waterRow(renderer!.root)!.props.detail).toBe("Tap when it happens");
    await undo();
    expect(scareRow(renderer!.root)!.props.title).toBe("False alarm · 9:00 PM");
  });
  it("stays beside a real one, which leads the Water broke row; a real one logged after it moves nothing above", async () => {
    setup("parent", expecting, [scareStep("s", "2026-12-09T11:00:00Z")]);
    await mountRow();
    await expectNothingAboveMoves(renderer!, waterRow, () => waterRow(renderer!.root)!.props.onPress(), { ignore: ["Modal"] });
    expect(mark().props.selected).toBe(false);
    await press(button("Done"));
    expect(waterRow(renderer!.root)!.props).toMatchObject({ detail: "10:30 PM · Tap to add details", icon: "checkmark-circle" });
    expect(scareRow(renderer!.root)!.props.title).toBe("False alarm · 9:00 PM");
    // Each opens its own entry.
    await press(waterRow);
    expect(mark().props.selected).toBe(false);
    await press(button("Done"));
    await press(scareRow);
    expect(mark().props.selected).toBe(true);
  });
  it("leaves out one from before the last two days, as the Water broke row does", async () => {
    setup("parent", expecting, [scareStep("old", "2026-12-07T10:00:00Z")]);
    await mountRow();
    expect(scareRow(renderer!.root)).toBeUndefined();
  });
});

describe("her private checks on Birth day (#1114)", () => {
  // Synthetic two-parent family: the shared arrival is the other parent's, the checks live in each parent's personal space.
  const link = (visit_id: string | null) => ({ access_version: 2, revision: 1, child_id: "c", child_space_id: "fam", child_generation: 1, visit_id, phase: "pre_delivery" as const, time_precision: "exact" as const });
  const at = (time: string, extra: Partial<BabyRecord> & Pick<BabyRecord, "id" | "title" | "data">) =>
    ({ kind: "journal", body: "", child_id: "c", occurred_at: time, revision: 1, created_at: time, updated_at: time, space_id: "fam", generation: 1, created_by: "partner", ...extra }) as BabyRecord;
  const arrival = at("2026-12-09T09:00:00Z", { id: "arr", title: "Checked in", data: { birth_step: "checked_in" } });
  const check = (id: string, time: string, visit: string | null, extra: Partial<BabyRecord> = {}) =>
    at(time, { id, title: "Check", body: "Synthetic note", child_id: null, space_id: "me", generation: 4, created_by: "kami", data: { birth_step: "check", check: { dilation_cm: 4 } }, labor_association: link(visit), ...extra });
  const linked = (records: BabyRecord[], outbox: DeviceState["outbox"] = []) => {
    setup("parent", expecting, records);
    const state = m.baby.state as DeviceState;
    m.baby.state.bootstrap.spaces = [{ id: "me", kind: "personal", role: "parent", generation: 4, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1, access_version: 2, parents: ["kami", "partner"] }];
    state.outbox = outbox;
  };
  const privateRows = () => all("View").filter((node) => String(node.props.accessibilityLabel ?? "").includes("only you see this")).map((node) => node.props.accessibilityLabel);

  it("does not treat the storage time of an untimed reading as the latest check", async () => {
    linked([arrival, at("2026-12-09T09:10:00Z", { id: "old", title: "Check", data: { birth_step: "check", check: { dilation_cm: 2 } } }),
      check("mine", "2026-12-09T09:30:00Z", "arr", { labor_association: { ...link("arr"), time_precision: "unknown" } })]);
    await mount();
    expect(copyTexts().join(" ")).toContain("Last check: 2 cm");
    expect(privateRows()[0]).toContain("Time unknown");
    expect(privateRows()[0]).not.toContain(":30");
  });

  it("orders a private check between shared steps in its own visit", async () => {
    linked([arrival, at("2026-12-09T09:30:00Z", { id: "later", title: "Admitted", data: { birth_step: "admitted" } }),
      check("mine", "2026-12-09T09:10:00Z", "arr")]);
    await mount();
    const labels = renderer!.root.findAll(node => typeof node.type === "string" &&
      (node.props.accessibilityHint === "Opens this step to change" || node.props.accessibilityLabel?.includes("only you see this")))
      .map(node => node.props.accessibilityLabel.split(/[.,]/)[0]);
    expect(labels).toEqual(["Checked in", "Check", "Admitted"]);
  });

  it("labels the newest private reading as last without an edit action", async () => {
    linked([arrival, at("2026-12-09T09:10:00Z", { id: "old", title: "Check", data: { birth_step: "check", check: { dilation_cm: 2 } } }),
      check("mine", "2026-12-09T09:30:00Z", "arr")]);
    await mount();
    expect(copyTexts().join(" ")).toContain("Last check: 4 cm");
    expect(copyTexts().join(" ")).not.toContain("Last check: 2 cm");
    expect(stepTarget("Last check:")(renderer!.root)).toBeUndefined();
  });

  it("shows hers under the visit she saved it in, read only, and never the other parent's", async () => {
    linked([arrival, check("mine", "2026-12-09T09:30:00Z", "arr"), check("theirs", "2026-12-09T09:40:00Z", "arr", { created_by: "partner", body: "Partner note" })]);
    await mount();
    expect(privateRows()).toEqual(["Check, only you see this. 7:30 PM · 4 cm. Synthetic note"]);
    expect(copyTexts()).toContain("Visit 1");
    expect(copyTexts()).not.toContain("Partner note");
    // It isn't a shared step, so it never opens the step editor.
    expect(stepTarget("Check.")(renderer!.root)).toBeUndefined();
    expect(stepTarget("Checked in")(renderer!.root)).toBeDefined();
  });

  it("lists checks with no visit on screen apart, saying why, and never inside a visit", async () => {
    linked([arrival, check("none", "2026-12-09T09:10:00Z", null), check("later", "2026-12-09T09:20:00Z", "arr-not-loaded")]);
    await mount();
    expect(copyTexts()).toContain("Not in a visit");
    expect(privateRows()).toEqual([
      "Check, only you see this. 7:10 PM · 4 cm. Synthetic note",
      "Check, only you see this. 7:20 PM · 4 cm · Its visit hasn’t loaded yet. Synthetic note",
    ]);
  });

  it("hides a check whose queued delete is out of date and says a sync will settle it", async () => {
    const saved = check("mine", "2026-12-09T09:30:00Z", "arr", { revision: 2 });
    linked([arrival, saved], [{ id: "del", type: "delete", generation: 4, space_id: "me", record: { ...saved, revision: 1 } }]);
    await mount();
    expect(privateRows()).toEqual([]);
    expect(all("Notice").map((node) => node.props.children)).toContain("Some of your private checks are hidden until this phone syncs with your family’s latest sharing.");
  });

  it.each(["Checked in", "Left for hospital", "Staying"])("does not duplicate a queued %s after access changes", async title => {
    linked([]);
    await mount();
    await press(button(title));
    expect(saves()).toHaveLength(1);
    await act(async () => {
      m.baby.state.changes = { cursor: {}, access: { fam: 3 } };
      m.drawn();
    });
    await press(button(title));
    expect(saves()).toHaveLength(1);
    expect(all("DateField")).toHaveLength(1);
  });

  it.each([false, true])("keeps a superseded time out of the editor while the save waits (conflict %s)", async conflict => {
    const corrected = { ...arrival, revision: 2, occurred_at: "2026-12-09T09:30:00Z" };
    linked([corrected], [{ id: "edit", type: "save", generation: 1, space_id: "fam", files: [], conflict,
      arrivalAccessVersion: 1, record: { ...arrival, occurred_at: "2026-12-09T09:15:00Z" } }]);
    await mount();
    expect(stepTarget("Checked in")(renderer!.root)!.props.accessibilityLabel).toContain("7:30 PM");
    await press(stepTarget("Checked in"));
    expect(all("DateField")).toHaveLength(0);
    expect(m.alert).toHaveBeenCalledWith("Check pending changes", expect.any(String), expect.any(Array));
    expect(saves()).toHaveLength(1);
  });

  it.each([false, true])("keeps an unsent note when sync supersedes the open draft (storage retry %s)", async retry => {
    linked([arrival], [{ id: "edit", type: "save", generation: 1, space_id: "fam", files: [],
      arrivalAccessVersion: 2, record: { ...arrival, occurred_at: "2026-12-09T09:15:00Z" } }]);
    m.alert.mockClear();
    await mount();
    await press(stepTarget("Checked in"));
    expect(all("DateField").length).toBeGreaterThan(0);
    await act(async () => { all("Field").find(f => f.props.label === "Note (optional)")!.props.onChange("Unsent arrival note"); });
    if (retry) m.baby.commit.mockRejectedValueOnce(new Error("storage"));
    await act(async () => {
      m.baby.state.records = [{ ...arrival, revision: 2, occurred_at: "2026-12-09T09:30:00Z" }];
      m.drawn();
    });
    expect(all("DateField")).toHaveLength(0);
    if (retry) {
      expect(m.baby.state.heldDrafts ?? []).toHaveLength(0);
      await press(button("Try again"));
    }
    expect(m.alert).toHaveBeenCalledWith("Check pending changes", expect.any(String), expect.any(Array));
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { id: "arr", body: "Unsent arrival note", space_id: "fam", files: [] } }]);
    expect(saves()).toHaveLength(1);
  });

  it.each([
    ["Check", "check", "Her weight, lb (optional)", "125.5", "Weight: 125.5 lb"],
    ["Sent home", "sent_home", "What they said to do", "Synthetic instructions", "What they said to do: Synthetic instructions"],
    ["Checked in", "checked_in", "Note (optional)", "Unsent words", "Unsent words"],
  ])("preserves interrupted %s text without a second save on older solo accounts", async (title, step, label, value, expected) => {
    const original = at(arrival.occurred_at, { id: "solo", title, data: { birth_step: step } as BabyRecord["data"],
      space_id: undefined, generation: undefined, body: "Already saved" });
    setup("parent", { ...expecting, space_id: undefined }, [original]);
    const state = m.baby.state;
    delete state.bootstrap.spaces;
    delete state.bootstrap.personal_space_id;
    state.outbox = [{ id: "edit", type: "save", generation: 4, files: [], record: original }];
    await mount();
    await press(stepTarget(title));
    await act(async () => { all("Field").find(f => f.props.label === label)!.props.onChange(value); });
    await act(async () => { state.outbox[0].conflict = true; m.drawn(); });
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { body: expected, files: [], generation: 4 } }]);
    const held = m.baby.state.heldDrafts[0];
    const recovered = keepHeldDraft(m.baby.state, held.id, () => "copy");
    expect(recovered.outbox.at(-1)).toMatchObject({ type: "save", record: {
      kind: "journal", child_id: null, body: expected, data: { birth_step: "other" },
    } });
    expect(saves()).toHaveLength(1);
  });

  it.each([
    ["Check", "Her weight, lb (optional)", "Clear weight", { birth_step: "check", check: { weight: 120, weight_unit: "lb" } }],
    ["Sent home", "What they said to do", "Clear instructions", { birth_step: "sent_home", sent_home: { instructions: "Old instructions" } }],
    ["Checked in", "Note (optional)", "Clear note", { birth_step: "checked_in" }],
  ] as const)("keeps an interrupted clear on %s without retaining the old value", async (title, label, intent, data) => {
    const original = at(arrival.occurred_at, { id: "step", title, data, body: "Earlier words" });
    linked([original], [{ id: "edit", type: "save", generation: 1, space_id: "fam", files: [], record: original }]);
    await mount();
    await press(stepTarget(title));
    await act(async () => { all("Field").find(f => f.props.label === label)!.props.onChange(""); });
    await act(async () => { m.baby.state.outbox[0].conflict = true; m.drawn(); });
    expect(m.baby.state.heldDrafts?.[0].draft.body).toBe("Unsent change: " + intent);
    expect(saves()).toHaveLength(1);
  });

  // A personal create acknowledgment (#1114) takes the step off this baby's timeline inside the 600ms debounce.
  const typeThenAck = async (title: string, label: string, value?: string, beforeAck?: () => Promise<void>, beforeOpen?: () => void) => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(NOW));
    linked([arrival]);
    beforeOpen?.();
    m.alert.mockClear();
    await mount();
    await press(button(title));
    expect(all("DateField").length).toBeGreaterThan(0);
    if (value !== undefined) await act(async () => { all("Field").find(f => f.props.label === label)!.props.onChange(value); });
    const sent = saves()[0], created = sent.record;
    expect(saves()).toHaveLength(1);
    await beforeAck?.();
    await act(async () => {
      m.baby.state.records = [arrival, { ...created, child_id: null, space_id: "me", generation: 4, revision: 1, created_by: "kami", created_at: NOW, updated_at: NOW }];
      Object.assign(m.baby.state, acknowledgedBirthDrafts(m.baby.state, sent, m.baby.state.records[1]));
      m.baby.state.settled = withSettled(m.baby.state, sent.id, settledRecord(m.baby.state, sent, m.baby.state.records[1])).settled;
      m.baby.state.outbox = [];
      m.drawn();
    });
    return created.id as string;
  };

  it.each(["Check", "Sent home"])("keeps %s text when cached access receives its first membership key", async title => {
    const id = await typeThenAck(title, title === "Check" ? "Note (optional)" : "What they said to do", "Offline words", async () => {
      m.baby.state.bootstrap.spaces[1].membership_key = "first";
    });
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { id, space_id: "me", body: expect.stringContaining("Offline words") } }]);
    expect(saves()).toHaveLength(0);
  });

  // Simulate a vault write ahead of queued editor commits.
  const pauseWrites = () => {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const commit = m.baby.commit;
    m.baby.commit = async (change: (s: DeviceState) => DeviceState) => {
      await wait;
      await commit(change);
    };
    return () => act(async () => { release(); });
  };

  it("does not both autosave and hold instructions when the acknowledgment wins the vault write", async () => {
    let resume!: ReturnType<typeof pauseWrites>;
    await typeThenAck("Sent home", "What they said to do", "Synthetic directions", async () => {
      resume = pauseWrites();
      await act(async () => { await vi.advanceTimersByTimeAsync(650); });
    });
    await resume();
    expect(saves()).toHaveLength(0);
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { body: "What they said to do: Synthetic directions" } }]);
  });

  const expectAccessNotice = () => {
    expect(m.alert.mock.calls).toEqual([["Unsent changes removed", "Access changed before this phone could save your edit."]]);
  };

  it.each(["before", "after", "during"])("waits for a child in a same-grant reset (recovery %s redraw)", async order => {
    let resume!: ReturnType<typeof pauseWrites>;
    await typeThenAck("Sent home", "What they said to do", "Still authorized", async () => {
      resume = pauseWrites();
    }, () => {
      m.baby.state.bootstrap.spaces[1].access_version = 3;
      m.baby.state.changes = { cursor: {}, access: { fam: 1 } };
    });
    m.baby.state.bootstrap.children = [];
    m.baby.state.changes = { cursor: {}, access: { fam: 3 }, resync: ["fam"] };
    if (order !== "before") await act(async () => { m.drawn(); });
    if (order !== "during") await resume();
    expect(m.baby.state.heldDrafts ?? []).toHaveLength(0);
    expect(m.alert).not.toHaveBeenCalled();
    await act(async () => {
      m.baby.state.bootstrap.children = [expecting];
      delete m.baby.state.changes.resync;
      m.drawn();
    });
    if (order === "during") await resume();
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: {
      body: "What they said to do: Still authorized", space_id: "me", child_id: null,
    } }]);
    expect(m.alert).toHaveBeenCalledTimes(1);
    expect(saves()).toHaveLength(0);
  });

  it("waits for membership without repeated vault writes when the child is still present", async () => {
    await typeThenAck("Check", "Note (optional)", "Waiting words", async () => {
      m.baby.state.laborGrantFloor = { fam: { generation: 1, version: 3 } };
      const commit = m.baby.commit;
      // Bound the regression even if each deferred write schedules another render.
      m.baby.commit = vi.fn(async (change: (state: DeviceState) => DeviceState) => {
        if (m.baby.commit.mock.calls.length > 2) throw Error("repeated write");
        await commit(change);
      });
    }, () => { m.baby.state.bootstrap.spaces[1].membership_key = "continuous"; });
    await act(async () => { m.drawn(); });
    expect(m.baby.commit).not.toHaveBeenCalled();
    expect(all("Notice").some(node => String(node.props.children).includes("Checking access"))).toBe(true);
    await act(async () => {
      m.baby.state.changes = { cursor: {}, access: { fam: 3 }, memberships: { fam: "continuous" } };
      m.drawn();
    });
    expect(m.baby.commit).toHaveBeenCalledTimes(1);
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { space_id: "me", body: "Waiting words" } }]);
  });

  it("reports a missing child once when the replacement snapshot ends without it", async () => {
    let resume!: ReturnType<typeof pauseWrites>;
    await typeThenAck("Check", "Note (optional)", "Temporary", async () => { resume = pauseWrites(); });
    m.baby.state.bootstrap.children = [];
    m.baby.state.changes = { cursor: {}, access: { fam: 2 }, resync: ["fam"] };
    await resume();
    expect(m.alert).not.toHaveBeenCalled();
    await act(async () => { delete m.baby.state.changes.resync; m.drawn(); });
    expectAccessNotice();
    expect(m.baby.state.heldDrafts ?? []).toHaveLength(0);
  });

  it.each([true, false])("drops text and reports child deletion once (render before recovery %s)", async redraw => {
    let resume!: ReturnType<typeof pauseWrites>;
    await typeThenAck("Sent home", "What they said to do", "Synthetic instructions", async () => { resume = pauseWrites(); });
    m.baby.state.bootstrap.children = [];
    if (redraw) await act(async () => { m.drawn(); });
    await resume();
    expect(m.baby.state.heldDrafts ?? []).toHaveLength(0);
    expect(saves()).toHaveLength(0);
    expectAccessNotice();
  });

  it.each([{ role: "caregiver" }, { generation: 2 }, { access_version: 3 }])("rechecks the source before recovery after %o", async change => {
    let resume!: ReturnType<typeof pauseWrites>;
    await typeThenAck("Check", "Note (optional)", "Synthetic note", async () => { resume = pauseWrites(); });
    Object.assign(m.baby.state.bootstrap.spaces[1], change);
    await resume();
    expect(m.baby.state.heldDrafts ?? []).toHaveLength(0);
    expectAccessNotice();
  });

  it("uses the grant at typing even when changes reports a replacement before acknowledgment", async () => {
    await typeThenAck("Check", "Note (optional)", "Synthetic note", async () => {
      m.baby.state.changes = { cursor: {}, access: { fam: 3 } };
    });
    expect(m.baby.state.heldDrafts ?? []).toHaveLength(0);
    expectAccessNotice();
  });

  it("does not recover old family text when the child reloads before the step after an access reset", async () => {
    linked([at(arrival.occurred_at, { id: "shared", title: "Check", data: { birth_step: "check", check: {} } })]);
    m.alert.mockClear();
    await mount();
    await press(stepTarget("Check"));
    await act(async () => { all("Field").find(f => f.props.label === "Note (optional)")!.props.onChange("Earlier words"); });
    await act(async () => {
      m.baby.state.records = [];
      m.baby.state.bootstrap.children = [];
      m.baby.state.changes = { cursor: {}, access: { fam: 3 } };
      m.drawn();
    });
    await act(async () => { m.baby.state.bootstrap.children = [expecting]; m.drawn(); });
    expect(m.baby.state.heldDrafts ?? []).toHaveLength(0);
    expectAccessNotice();
  });

  it("keeps new text when changes refreshed access before typing and bootstrap is behind", async () => {
    await typeThenAck("Check", "Note (optional)", "New words", undefined, () => {
      m.baby.state.changes = { cursor: {}, access: { fam: 3 } };
    });
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { body: "New words", space_id: "me" } }]);
    expect(saves()).toHaveLength(0);
  });

  it.each(["untouched", "between pages", "same page", "typing", "interrupted", "unit change", "failed after Done", "revoked after Done", "demoted after Done"])("keeps drafts separate across Check remounts (%s)", async scenario => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(NOW));
    m.alert.mockClear();
    const shared = at(arrival.occurred_at, { id: "shared", title: "Check", data: { birth_step: "check", check: { weight: 145, weight_unit: "lb" } } });
    linked([shared]);
    await act(async () => { renderer = create(<Live>{() => <SpaceBoundary><BirthDay /></SpaceBoundary>}</Live>); });
    await press(stepTarget("Check"));
    const note = () => all("Field").find(f => f.props.label === "Note (optional)")!;
    await act(async () => { note().props.onChange("First text"); });
    const commit = m.baby.commit;
    const fails = scenario.endsWith("after Done");
    if (fails) commit.mockRejectedValueOnce(new Error("storage"));
    const resume = pauseWrites();
    if (scenario === "unit change") {
      await act(async () => { all("Chips").find(node => node.props.label === "Weight unit")!.props.onChange("kg"); });
    }
    await act(async () => {
      m.baby.state.bootstrap.children = [];
      m.baby.state.records = [];
      m.baby.state.changes = { cursor: {}, access: { fam: 2 }, resync: ["fam"] };
      m.drawn();
    });
    if (!fails && scenario !== "same page" && scenario !== "unit change") await act(async () => { m.baby.state.bootstrap.children = [expecting]; m.drawn(); });
    if (scenario === "between pages") await resume();
    await act(async () => {
      m.baby.state.bootstrap.children = [expecting];
      m.baby.state.records = [shared];
      delete m.baby.state.changes.resync;
      m.drawn();
    });
    if (scenario === "unit change") {
      await resume();
      expect(m.baby.state.checkDisplayUnits.shared.unit).toBe("kg");
      expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { body: "First text" } }]);
      expect(saves()).toHaveLength(0);
      return;
    }
    if (fails) {
      await press(button("Done"));
      await resume();
      expect(button("Try again")(renderer!.root)).toBeDefined();
      if (scenario === "revoked after Done" || scenario === "demoted after Done") {
        await act(async () => {
          if (scenario === "demoted after Done") m.baby.state.bootstrap.spaces[1].role = "caregiver";
          else m.baby.state.changes.access.fam = 3;
          m.drawn();
        });
        expect(button("Try again")(renderer!.root)).toBeUndefined();
        expectAccessNotice();
        expect(m.baby.state.heldDrafts ?? []).toHaveLength(0);
        return;
      }
      await press(button("Try again"));
      expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { body: "First text" } }]);
      expect(saves()).toHaveLength(0);
      return;
    }
    if (scenario === "untouched" || scenario === "same page" || scenario === "between pages") {
      if (scenario !== "between pages") await resume();
      expect(note()).toBeDefined();
      expect(m.alert).not.toHaveBeenCalledWith("Step removed", expect.anything());
      await press(button("Done"));
      expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { body: "First text" } }]);
      expect(saves()).toHaveLength(0);
      return;
    }
    await act(async () => { note().props.onChange("Second text"); });
    if (scenario === "interrupted") {
      await act(async () => { m.baby.state.records = []; m.drawn(); });
      await resume();
      expect(m.baby.state.heldDrafts.map(({ draft }: { draft: { body: string } }) => draft.body))
        .toEqual(["First text", "Second text"]);
      expect(saves()).toHaveLength(0);
      return;
    }
    await resume();
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { body: "First text" } }]);
    expect(note()?.props.value).toBe("Second text");
    await act(async () => { await vi.advanceTimersByTimeAsync(650); });
    expect(saves()).toMatchObject([{ record: { id: "shared", body: "Second text" } }]);
  });

  it("does not recreate a discarded draft after switching to a conflicting step", async () => {
    const shared = at(arrival.occurred_at, { id: "shared", title: "Check", data: { birth_step: "check", check: {} } });
    linked([shared]);
    await mount();
    await press(stepTarget("Check"));
    await act(async () => { all("Field").find(f => f.props.label === "Note (optional)")!.props.onChange("Discard me"); });
    const resume = pauseWrites();
    await act(async () => {
      m.baby.state.bootstrap.children = [];
      m.baby.state.records = [];
      m.baby.state.changes = { cursor: {}, access: { fam: 2 }, resync: ["fam"] };
      m.drawn();
    });
    await act(async () => {
      m.baby.state.bootstrap.children = [expecting];
      m.baby.state.records = [arrival];
      m.baby.state.outbox = [{ type: "save", id: "conflict", generation: 1, space_id: "fam", record: arrival, files: [], conflict: true }];
      m.drawn();
    });
    await press(stepTarget("Checked in"));
    await resume();
    expect(m.baby.state.heldDrafts).toHaveLength(1);
    await act(async () => {
      await m.baby.commit((state: DeviceState) => withoutHeldDraft(state, state.heldDrafts![0].id));
      m.baby.state.records = [arrival, shared];
      m.baby.state.outbox = [];
      delete m.baby.state.changes.resync;
      m.drawn();
    });
    // Resolving the conflict must not reopen the dismissed second editor.
    expect(all("DateField")).toHaveLength(0);
    await press(stepTarget("Check."));
    expect(m.baby.state.heldDrafts).toHaveLength(0);
  });

  it("reports unsent text once when demotion remounts the navigation boundary", async () => {
    linked([arrival]);
    m.alert.mockClear();
    await act(async () => { renderer = create(<Live>{() => <SpaceBoundary><BirthDay /></SpaceBoundary>}</Live>); });
    await press(button("Check"));
    await act(async () => { all("Field").find(f => f.props.label === "Note (optional)")!.props.onChange("Private draft"); });
    await act(async () => { m.baby.state.bootstrap.spaces[1].role = "caregiver"; m.drawn(); });
    expectAccessNotice();
    expect(m.baby.state.heldDrafts ?? []).toHaveLength(0);
  });

  it("keeps a second editor and its text open when the first recovery completes", async () => {
    let resume!: ReturnType<typeof pauseWrites>;
    await typeThenAck("Check", "Note (optional)", "First words", async () => { resume = pauseWrites(); });
    await press(stepTarget("Checked in"));
    const note = () => all("Field").find(f => f.props.label === "Note (optional)")!;
    await act(async () => { note().props.onChange("Second words"); });
    await resume();
    expect(note()?.props.value).toBe("Second words");
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { body: "First words" } }]);
  });

  it.each([
    ["Sent home", "What they said to do", "Synthetic instructions", "What they said to do: Synthetic instructions"],
    ["Check", "Note (optional)", "Synthetic words", "Synthetic words"],
  ])("keeps %s text typed before a personal acknowledgment once, privately, with no save", async (title, label, value, expected) => {
    const id = await typeThenAck(title, label, value);
    expect(all("DateField")).toHaveLength(0);
    expect(m.alert).toHaveBeenCalledWith("Kept just for you", expect.stringContaining("Your unsent text is in Unfinished drafts."));
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { id, body: expected, space_id: "me", generation: 4, child_id: null, files: [] } }]);
    await act(async () => { vi.advanceTimersByTime(5000); m.drawn(); m.drawn(); });
    // The cancelled debounce never saves, to the family or the personal entry, and redraws hold no second copy.
    expect(saves()).toHaveLength(0);
    expect(m.baby.state.heldDrafts).toHaveLength(1);
    expect(m.alert).toHaveBeenCalledTimes(1);
    const kept = keepHeldDraft(m.baby.state, m.baby.state.heldDrafts[0].id, () => "copy");
    expect(kept.heldDrafts).toHaveLength(0);
    expect(kept.outbox).toHaveLength(1);
    expect(kept.outbox[0]).toMatchObject({ type: "save", space_id: "me", record: { child_id: null, body: expected, data: { birth_step: "other" } } });
  });

  it("announces a personal acknowledgment after reopening an untouched Check", async () => {
    await typeThenAck("Check", "Note (optional)", undefined, async () => {
      await press(button("Done"));
      await press(stepTarget("Check."));
      expect(all("DateField")).toHaveLength(1);
    });
    expect(m.alert).toHaveBeenCalledWith("Kept just for you", expect.stringContaining("is in your Journal"));
    expect(m.baby.state.heldDrafts ?? []).toHaveLength(0);
    expect(saves()).toHaveLength(0);
  });

  it.each(["Check", "Sent home"])("retains the private %s reply across a failed write and personal reset", async title => {
    const id = await typeThenAck(title, title === "Check" ? "Note (optional)" : "What they said to do", "Retry words", async () => {
      await act(async () => {
        m.baby.state.bootstrap.children = [];
        m.baby.state.changes = { cursor: {}, access: { fam: 2 }, resync: ["fam"] };
        m.drawn();
      });
      m.baby.commit.mockRejectedValueOnce(new Error("storage"));
      await act(async () => {
        m.baby.state.bootstrap.children = [expecting];
        delete m.baby.state.changes.resync;
        m.drawn();
      });
      expect(button("Try again")(renderer!.root)).toBeDefined();
    });
    const personal = m.baby.state.records[1];
    await act(async () => {
      if (title === "Check") m.baby.state.settled = {}; // The bounded history rolled over.
      m.baby.state.changes.resync = ["me"];
      m.baby.state.records = [arrival];
      m.drawn();
    });
    await press(button("Try again"));
    await act(async () => {
      delete m.baby.state.changes.resync;
      m.baby.state.records = [arrival, personal];
      m.drawn();
    });
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { id, space_id: "me", generation: 4, child_id: null } }]);
    expect(saves()).toHaveLength(0);
    const kept = keepHeldDraft(m.baby.state, m.baby.state.heldDrafts[0].id, () => "copy");
    expect(kept.outbox).toMatchObject([{ type: "save", space_id: "me", record: { child_id: null, body: expect.stringContaining("Retry words") } }]);
  });

  it.each(["Check", "Sent home"])("keeps %s privately when recovery finishes before acknowledgment", async title => {
    const id = await typeThenAck(title, title === "Check" ? "Note (optional)" : "What they said to do", "Early words", async () => {
      await act(async () => {
        m.baby.state.bootstrap.children = [];
        m.baby.state.changes = { cursor: {}, access: { fam: 2 }, resync: ["fam"] };
        m.drawn();
      });
      await act(async () => {
        m.baby.state.bootstrap.children = [expecting];
        delete m.baby.state.changes.resync;
        m.drawn();
      });
      expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { space_id: "fam" } }]);
      const sent = saves()[0], state: DeviceState = m.baby.state;
      const result = at(sent.record.occurred_at, { ...sent.record, space_id: "me", generation: 4, child_id: null });
      expect(acknowledgedBirthDrafts(state, { ...sent, id: "another" }, result)).toEqual({});
      expect(acknowledgedBirthDrafts(state, sent, { ...result, space_id: "fam" })).toEqual({});
      // A rejoin can replace the grant before the reply, without changing generation.
      expect(sanitizeFamilyAccess(state).heldDrafts).toEqual(state.heldDrafts);
      const page = (membership_key: string, reset: boolean, items: Parameters<typeof applyChanges>[1]["spaces"][number]["items"]) => ({
        spaces: [{ id: "fam", generation: 1, access_version: 5, membership_key, cursor: reset ? 0 : 5, has_more: false, reset, items }],
        cursor: {}, has_more: reset, removed_space_ids: [],
      });
      // Cached drafts from before membership keys can upgrade only at the same version.
      const cached = { ...state, heldDrafts: state.heldDrafts!.map(row => ({
        ...row, birthRecovery: { ...row.birthRecovery!, grant: 2 },
      })) };
      const upgraded = sanitizeFamilyAccess(cached);
      expect(upgraded.heldDrafts?.[0].birthRecovery?.grant).toBe("continuous");
      expect(acknowledgedBirthDrafts(cached, sent, result).heldDrafts?.[0].draft.space_id).toBe("me");
      expect(sanitizeFamilyAccess(applyChanges(cached, page("different", true, []), () => "changed").state).heldDrafts).toEqual([]);
      const waiting = sanitizeFamilyAccess({ ...state, laborGrantFloor: { fam: { generation: 1, version: 5 } } }, { currentUserId: "kami" });
      expect(waiting.heldDrafts).toEqual(state.heldDrafts);
      expect(backupState(waiting).heldDrafts).toEqual([]);
      const early = { ...waiting, ...acknowledgedBirthDrafts(waiting, sent, result) };
      expect(backupState(early).heldDrafts).toEqual([]);
      const caughtUp = (key: string) => sanitizeFamilyAccess(applyChanges(early, page(key, false, []), () => "confirmed").state);
      expect(caughtUp("continuous").heldDrafts).toMatchObject([{ draft: { space_id: "me" } }]);
      expect(caughtUp("replacement").heldDrafts).toEqual([]);
      const refresh = sanitizeFamilyAccess(applyChanges(waiting, page("continuous", true, []), () => "reset").state);
      expect(refresh.heldDrafts).toEqual(state.heldDrafts);
      const restored = sanitizeFamilyAccess(applyChanges(refresh, page("continuous", false, [{ ...expecting, entity: "child", seq: 5 }]), () => "restore").state);
      expect(restored.heldDrafts).toEqual(state.heldDrafts);
      expect(acknowledgedBirthDrafts(restored, sent, result).heldDrafts).toMatchObject([{ draft: { space_id: "me" } }]);
      const deleted = sanitizeFamilyAccess(applyChanges(refresh, page("continuous", false, []), () => "gone").state);
      expect(deleted.heldDrafts).toEqual([]);
      const removal = page("continuous", false, [{ id: expecting.id, seq: 6, removed: true }]);
      removal.spaces[0].cursor = 6;
      removal.spaces[0].has_more = removal.has_more = true;
      expect(sanitizeFamilyAccess(applyChanges(restored, removal, () => "delete").state).heldDrafts).toEqual([]);
      const concurrent = { ...restored, laborArrivalVersion: 42, changes: { ...restored.changes!, resync: ["fam"] } };
      const delayed = sanitizeFamilyAccess(keepBirthRemovals(restored, concurrent, removal));
      expect(delayed.heldDrafts).toEqual([]);
      expect(delayed.feedNotices).toEqual(deleted.feedNotices);
      expect(delayed.changes?.cursor).toEqual(concurrent.changes.cursor);
      expect(noticeTitle(deleted.feedNotices![0])).toBe("Unsent changes removed");
      expect(deleted.feedNotices).toEqual(["Access changed. Unsent Birth day text was removed from this phone."]);
      const replaced = sanitizeFamilyAccess(applyChanges(state, page("replacement", true, []), () => "rejoin").state);
      expect(replaced.heldDrafts).toEqual([]);
      expect(replaced.feedNotices).toEqual(["Access changed. Unsent Birth day text was removed from this phone."]);
      const late = sanitizeFamilyAccess({ ...replaced, ...acknowledgedBirthDrafts(replaced, sent, result) });
      expect(late.heldDrafts).toEqual([]);
      expect(late.feedNotices).toEqual(replaced.feedNotices);
      expect(acknowledgedBirthDrafts(withoutHeldDraft(state, state.heldDrafts![0].id), sent, result)).toEqual({});
      await press(button("Done"));
    }, () => { m.baby.state.bootstrap.spaces[1].membership_key = "continuous"; });
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { id, space_id: "me", generation: 4, child_id: null } }]);
    expect(saves()).toHaveLength(0);
    const kept = keepHeldDraft(m.baby.state, m.baby.state.heldDrafts[0].id, () => "copy");
    expect(kept.outbox).toMatchObject([{ type: "save", space_id: "me", record: { child_id: null, body: expect.stringContaining("Early words") } }]);
  });

  it.each(["queued", "retry"])("uses the personal acknowledgment at recovery write time (%s)", async mode => {
    let resume: (() => PromiseLike<void>) | undefined;
    await typeThenAck("Check", "Note (optional)", "Private words", async () => {
      if (mode === "retry") m.baby.commit.mockRejectedValueOnce(new Error("storage"));
      else resume = pauseWrites();
      await act(async () => { m.baby.state.outbox = []; m.drawn(); });
    });
    if (resume) await resume();
    else await press(button("Try again"));
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { body: "Private words", space_id: "me", generation: 4 } }]);
    expect(m.alert).toHaveBeenCalledWith("Kept just for you", expect.stringContaining("Unfinished drafts"));
    const kept = keepHeldDraft(m.baby.state, m.baby.state.heldDrafts[0].id, () => "copy");
    expect(kept.outbox).toMatchObject([{ type: "save", space_id: "me", record: { child_id: null } }]);
    expect(saves()).toHaveLength(0);
  });

  it("closes the sheet with a plain word and no draft when nothing was typed before the acknowledgment", async () => {
    await typeThenAck("Sent home", "What they said to do");
    expect(all("DateField")).toHaveLength(0);
    expect(m.alert).toHaveBeenCalledWith("Kept just for you", "Sent home is in your Journal, where only you see it.");
    expect(m.baby.state.heldDrafts ?? []).toHaveLength(0);
    expect(saves()).toHaveLength(0);
  });

  it("keeps the old family draft rules when the step is removed rather than kept as hers", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(NOW));
    linked([arrival]);
    m.alert.mockClear();
    await mount();
    await press(button("Sent home"));
    await act(async () => { all("Field").find(f => f.props.label === "What they said to do")!.props.onChange("Synthetic instructions"); });
    await undo();
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(all("DateField")).toHaveLength(0);
    expect(m.alert).toHaveBeenCalledWith("Step removed", "Your unsent text is in Unfinished drafts.");
    // Still in the family's space, so Sync offers copying the text, never keeping or sending it on its own.
    expect(m.baby.state.heldDrafts).toMatchObject([{ draft: { body: "What they said to do: Synthetic instructions", space_id: "fam", generation: 1 } }]);
    expect(m.baby.state.heldDrafts[0].uncertain).toBeUndefined();
    // Only the original create and Undo's delete: the typed words were never saved.
    expect(saves()).toHaveLength(1);
    expect(saves()[0].record.data.sent_home).toEqual({});
  });

  it("routes a conflicting Contractions shortcut through the same review as a timeline tap", async () => {
    linked([{ ...arrival, revision: 2 }], [{ id: "edit", type: "save", generation: 1, space_id: "fam", files: [], conflict: true,
      arrivalAccessVersion: 1, record: { ...arrival, occurred_at: "2026-12-09T09:15:00Z" } }]);
    m.params.edit = arrival.id;
    m.alert.mockClear();
    await mount();
    expect(all("DateField")).toHaveLength(0);
    expect(m.alert).toHaveBeenCalledWith("Check pending changes", expect.any(String), expect.any(Array));
  });

  it("explains a pending delete when a corrected arrival returns under a new grant", async () => {
    linked([{ ...arrival, revision: arrival.revision + 1 }], [{ id: "del", type: "delete", generation: 1, space_id: "fam", record: arrival, arrivalAccessVersion: 1 }]);
    await mount();
    await press(stepTarget("Checked in"));
    expect(m.alert).toHaveBeenCalledWith("Deletion pending", expect.stringContaining("Undo"));
    expect(all("DateField")).toHaveLength(0);
    expect(m.baby.state.outbox).toHaveLength(1);
    await act(async () => { m.baby.state.outbox = []; m.drawn(); });
    await press(stepTarget("Checked in"));
    expect(all("DateField").length).toBeGreaterThan(0);
  });

  it("keeps a queued arrival edit on screen, with her check following it", async () => {
    linked([arrival, check("mine", "2026-12-09T09:30:00Z", "arr")]);
    await mount();
    await press(stepTarget("Checked in"));
    await act(async () => { all("DateField")[0].props.onChange("2026-12-09T08:00:00.000Z"); });
    await press(button("Done"));
    expect(saves().at(-1)!.record).toMatchObject({ id: "arr", occurred_at: "2026-12-09T08:00:00.000Z" });
    expect(stepTarget("Checked in")(renderer!.root)!.props.accessibilityLabel).toContain("6:00 PM");
    expect(privateRows()).toEqual(["Check, only you see this. 7:30 PM · 4 cm. Synthetic note"]);
  });

  it("never moves the quick actions as she logs with her checks on screen (UI-07)", async () => {
    linked([arrival, check("mine", "2026-12-09T09:30:00Z", "arr"), check("none", "2026-12-09T09:10:00Z", null)]);
    await mount();
    await expectNothingAboveMoves(renderer!, button("Sent home"), () => button("Sent home")(renderer!.root)!.props.onPress(), { ignore: ["Modal"] });
    expect(privateRows()).toHaveLength(2);
  });
});
