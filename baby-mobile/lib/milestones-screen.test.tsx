import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));
import type { BabyRecord, Child } from "./models";

const m = vi.hoisted(() => ({ rows: [] as unknown[], error: "", read: true, child: {} as unknown, logged: [] as { record: { kind: string; title: string; child_id: string; data: { milestone_id: string } } }[], undone: 0, amended: 0, deleted: [] as { rows: { id: string }[]; label: string }[], toast: vi.fn(), push: vi.fn(), spaces: undefined as unknown, params: {} as { child?: string }, others: [] as unknown[], setParams: vi.fn() }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", Modal: "Modal", Platform: { OS: "ios" }, Linking: { openURL: vi.fn(async () => undefined) }, useColorScheme: () => "light", useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("@react-native-community/datetimepicker", () => ({ default: "DateTimePicker" }));
vi.mock("@/components/detail-chrome", () => ({ ActionSheet: "ActionSheet" }));
vi.mock("expo-router", () => ({ Stack: { Screen: ({ options }: { options?: { headerRight?: () => React.ReactNode } }) => options?.headerRight?.() ?? null }, router: { push: m.push, setParams: m.setParams }, useLocalSearchParams: () => m.params }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: (element: unknown) => ({ headerRight: () => element }) }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ state: { bootstrap: { children: [m.child, ...m.others], profile: { timezone: "Pacific/Guam" }, spaces: m.spaces }, selectedChild: null } }) }));
vi.mock("@/lib/milestones", () => import("./milestones"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/quick-care", () => ({
  careWrite: (kind: string, child_id: string, data: unknown, at: Date) => ({ id: "new", kind, title: "Milestone", body: "", child_id, data, occurred_at: at.toISOString() }),
  logCare: async (_: unknown, record: never) => { m.logged.push({ record }); return async () => { m.undone++; }; },
  amendCare: async () => { m.amended++; }, undoSaved: () => async () => { m.undone++; },
}));
vi.mock("@/components/record-menu", () => ({ deleteWithUndo: async (_: unknown, __: unknown, rows: { id: string }[], label: string) => { m.deleted.push({ rows, label }); return true; } }));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/today-care", () => ({ useTodayCare: () => ({ all: m.rows, error: m.error, read: m.read, loading: !m.read && !m.error }) }));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/components/ui", () => ({
  Button: "Button", Card: "Card", Copy: "Copy", Empty: "Empty", FilterChips: "FilterChips", Grouped: "Grouped", Icon: "Icon", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget", Row: "Row", Screen: "Screen", Section: "Section",
  radii: {}, tap: () => undefined, useColors: () => ({}), useToast: () => m.toast,
}));
vi.mock("@/components/child-filter", () => ({ ChildFilter: "ChildFilter", everyBaby: "all" }));
vi.mock("@/components/disclosure", () => ({ Disclosure: ({ children, title }: { children: React.ReactNode; title: string }) => React.createElement("Disclosure", { title }, children) }));
vi.mock("@/components/medical-source", () => ({ MedicalSource: "MedicalSource" }));
vi.mock("@/components/care-glance", () => ({ useMinuteClock: () => new Date("2027-03-10T02:00:00Z") }));
import Milestones from "../app/milestones";
import { milestones } from "./milestones";

const born = { id: "kid", name: "Isla", birth_date: "2027-01-20", due_date: null } as unknown as Child;
const juniper = { id: "juniper", name: "Juniper", birth_date: "2020-03-10", due_date: null };
const first = milestones.ages[0].domains[0].items[0];
let renderer: ReactTestRenderer | undefined;
const mount = () => act(async () => { renderer = create(<Milestones />); });
const words = () => JSON.stringify(renderer!.toJSON());
const button = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === title)!;
const sheet = () => renderer!.root.findAll((n) => String(n.type) === "ActionSheet")[0];
const action = (title: string) => sheet().props.actions.find((one: { title: string }) => one.title === title);
/** Everything drawn, in order, with what it says: to show nothing before a tapped row changed. */
const drawn = () => renderer!.root.findAll((n) => typeof n.type === "string" && !["ActionSheet", "DateTimePicker", "Modal"].includes(String(n.type)))
  .map((n) => [n.type, n.props.accessibilityLabel ?? n.props.title, typeof n.props.children === "string" ? n.props.children : undefined]);
const row = (label: string) => renderer!.root.findAll((n) => String(n.type) === "PressTarget").find((n) => n.props.accessibilityLabel === label)!;

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.rows = []; m.error = ""; m.read = true; m.child = born; m.logged = []; m.undone = 0; m.amended = 0; m.deleted = []; m.toast.mockClear(); m.push.mockClear(); m.spaces = undefined; m.params = {}; m.others = []; m.setParams.mockClear(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

const saved = (): BabyRecord => ({ id: "m1", kind: "milestone", title: first.text, body: "", child_id: "kid", occurred_at: "2027-02-20T02:00:00Z", data: { milestone_id: first.id }, revision: 1, created_at: "", updated_at: "" });

describe("the list", () => {
  it("opens at the child's age with CDC's heading, words, attribution and non-endorsement line", async () => {
    await mount();
    const text = words();
    expect(text).toContain("What most babies do by 2 months");
    expect(text).toContain(first.text);
    expect(text).toContain(milestones.attribution);
    expect(text).toContain(milestones.non_endorsement);
    expect(text).toContain(milestones.not_a_screening_tool);
    expect(text).toContain(milestones.concerned.text);
    expect(text).toContain(milestones.ages[0].url);
  });
  it("never scores: no count, percentage, progress or 'behind', with or without checked milestones", async () => {
    m.rows = [saved()];
    await mount();
    const shown = renderer!.root.findAll((n) => ["Copy", "Row", "Screen", "Empty"].includes(String(n.type))).map((n) => [n.props.title, n.props.detail, n.props.body, n.props.subtitle, ...[n.props.children].flat()].filter((v) => typeof v === "string").join(" ")).join("\n");
    expect(shown).not.toMatch(/\d+\s*(of|\/)\s*\d+|\d\s*%|percent|score|progress|behind|delayed|overdue|on track/i);
  });
  it("shows nothing to check before birth", async () => {
    m.child = { id: "kid", name: "Isla", birth_date: null, due_date: "2027-06-01" };
    await mount();
    expect(words()).not.toContain(first.text);
    expect(renderer!.root.findAll((n) => String(n.type) === "Empty")[0].props.title).toBe("Milestones start after birth");
  });
});

describe("a baby born early", () => {
  // Six months old on the family's Mar 10, born at 28 weeks: four months from the due date.
  const early = { id: "kid", name: "Juniper", birth_date: "2026-09-05", due_date: null, details: { weeks_at_birth: 28 } } as unknown as Child;
  const ageChips = () => renderer!.root.findAllByType("FilterChips" as never).find((node) => node.props.label === "Age")!;
  it("opens at the age from the due date, says so once, and links AAP", async () => {
    m.child = early;
    await mount();
    expect(ageChips().props.value).toBe("4mo");
    expect(words()).toContain("Juniper was born early, so this list opens at the age counted from the due date.");
    expect(renderer!.root.findAll((n) => String(n.type) === "MedicalSource").map((n) => n.props.url))
      .toContain("https://www.healthychildren.org/English/ages-stages/baby/preemie/Pages/Corrected-Age-For-Preemies.aspx");
    expect(words()).not.toContain("These lists count age from birth");
    expect(words()).not.toContain("Born early? Add weeks at birth");
  });
  it("opens at the birth age for a baby born at term, with no line about it", async () => {
    m.child = { ...early, details: { weeks_at_birth: 37 } };
    await mount();
    expect(ageChips().props.value).toBe("6mo");
    expect(words()).not.toContain("was born early");
    expect(words()).not.toContain("Born early? Add weeks at birth");
  });
  it("doesn't ask when a saved due date already says the baby was born at term", async () => {
    m.child = { ...early, due_date: "2026-09-10", details: {} };
    await mount();
    expect(words()).toContain("These lists count age from birth");
    expect(words()).not.toContain("Born early? Add weeks at birth");
  });
  it("doesn't ask before the birth", async () => {
    m.child = { ...early, birth_date: null, due_date: "2027-06-01", details: {} };
    await mount();
    expect(words()).not.toContain("Born early? Add weeks at birth");
  });
  it("asks a parent with no weeks saved, and opens Edit details at them; never a caregiver", async () => {
    await mount();
    await act(async () => button("Born early? Add weeks at birth").props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/child", params: { id: "kid", edit: "1", field: "weeks" } });
    await act(async () => renderer!.unmount());
    m.child = { ...born, space_id: "fam" };
    m.spaces = [{ id: "fam", kind: "family", role: "caregiver", generation: 1 }];
    await mount();
    expect(words()).not.toContain("Born early? Add weeks at birth");
  });
});

describe("nothing kept yet", () => {
  const empty = () => renderer!.root.findAll((n) => String(n.type) === "Empty").map((n) => n.props), chips = () => renderer!.root.findAll((n) => String(n.type) === "FilterChips")[0];
  it("draws booties for a baby once the app has looked, and never when it couldn't", async () => {
    m.read = false;
    await mount();
    await act(async () => chips().props.onChange("kept"));
    expect([empty(), renderer!.root.findAll((n) => String(n.type) === "Loading").length]).toEqual([[], 1]);
    m.read = true;
    await act(async () => renderer!.update(<Milestones />));
    expect(empty()).toMatchObject([{ title: "Nothing kept yet", drawing: "firsts", tight: true }]);
    Object.assign(m, { read: false, error: "Offline." });
    await act(async () => renderer!.update(<Milestones />));
    expect(empty()[0]).toMatchObject({ title: "Nothing kept yet", drawing: undefined });
  });
  it("has no booties on an older child's page", async () => {
    m.others = [juniper];
    m.params = { child: juniper.id };
    await mount();
    expect(empty()[0]).toMatchObject({ title: "No milestones yet", drawing: undefined });
  });
});
describe("Firsts & memories for an older child", () => {
  it("opens on the selected child's saved milestones in date order, with their age at each one", async () => {
    m.others = [juniper];
    m.params = { child: juniper.id };
    m.rows = [
      saved(), // The baby sibling's checked milestone.
      { ...saved(), id: "bike", child_id: juniper.id, data: {}, title: "Rode a bike", occurred_at: "2026-08-12T02:00:00Z" },
      { ...saved(), id: "play", child_id: juniper.id, data: {}, title: "First school play", occurred_at: "2027-03-09T15:00:00Z" },
      { ...saved(), id: "checked", child_id: juniper.id, occurred_at: "2020-05-10T02:00:00Z" },
    ];
    await mount();
    expect(renderer!.root.findByType("Screen" as never).props).toMatchObject({ title: "Firsts & memories", subtitle: "Juniper" });
    const views = renderer!.root.findByType("FilterChips" as never);
    expect(views.props.value).toBe("kept");
    expect(views.props.options).toContainEqual({ label: "CDC checklist history", value: "age" });
    expect(words()).not.toContain("What most children do by 5 years");
    expect(renderer!.root.findAllByType("PressTarget" as never)).toEqual([]);
    const kept = renderer!.root.findAllByType("Row" as never);
    expect(kept.map((node) => [node.props.title, node.props.detail])).toEqual([
      ["First school play", "March 10, 2027 · at 7 years"],
      ["Rode a bike", "August 12, 2026 · at 6 years"],
      [first.text, "May 10, 2020 · at 2 months"],
    ]);
    await act(async () => kept[1].props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "bike" } });
    await act(async () => button("Add a milestone").props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "milestone", child: juniper.id, milestoneForm: "1" } });
  });

  it("keeps earlier CDC checks and opens the baby's normal checklist when switching siblings", async () => {
    m.others = [juniper];
    m.params = { child: juniper.id };
    m.rows = [{ ...saved(), child_id: juniper.id, occurred_at: "2020-05-10T02:00:00Z" }];
    await mount();
    const chips = (label: string) => renderer!.root.findAllByType("FilterChips" as never).find((node) => node.props.label === label)!;
    await act(async () => chips("View").props.onChange("age"));
    expect(chips("Age").props.value).toBe("5yr");
    await act(async () => chips("Age").props.onChange("2mo"));
    expect(row(first.text).props.accessibilityState.checked).toBe(true);
    expect(words()).toContain(milestones.attribution);

    await act(async () => { m.params = { child: born.id }; renderer!.update(<Milestones />); });
    expect(chips("View").props.value).toBe("age");
    expect(chips("Age").props.value).toBe("2mo");
    expect(row(first.text).props.accessibilityState.checked).toBe(false);
    expect(button("Add a first")).toBeTruthy();
    expect(button("Add a milestone")).toBeUndefined();

    await act(async () => { m.params = { child: juniper.id }; renderer!.update(<Milestones />); });
    expect(chips("View").props.value).toBe("kept");
  });
});

describe("checking one off", () => {
  it("opened for a baby this account no longer sees, saves nothing for a sibling and says so (#1206)", async () => {
    m.others = [{ id: "sib", name: "Kai", birth_date: "2027-01-01", due_date: null }];
    m.params = { child: "gone" };
    await mount();
    expect(renderer!.root.findAll((n) => String(n.type) === "Notice").map((n) => n.props.children).join("")).toContain("no longer available");
    expect(renderer!.root.findAll((n) => String(n.type) === "PressTarget")).toEqual([]);
    expect(words()).not.toContain("Isla");
    expect(words()).not.toContain("Kai");
    expect(m.logged).toEqual([]);
    // Choosing again is hers: it clears the gone baby and lets the page choose, rather than picking one for her.
    await act(async () => button("Open Milestones").props.onPress());
    expect(m.setParams).toHaveBeenCalledWith({ child: undefined });
  });
  it("saves a milestone record with its id, CDC's words and today's date, with Undo", async () => {
    await mount();
    await act(async () => row(first.text).props.onPress());
    expect(m.logged[0].record).toMatchObject({ kind: "milestone", title: first.text, child_id: "kid", data: { milestone_id: first.id } });
    const [message, action] = m.toast.mock.calls[0];
    expect(message).toBe("Saved with today’s date.");
    await act(async () => action.onPress());
    expect(m.undone).toBe(1);
  });
  it("saves quietly in place: the date line was kept, nothing above or below the row moves, and nothing opens (UI-07)", async () => {
    await mount();
    const second = milestones.ages[0].domains[0].items[1], before = drawn(), at = before.findIndex((one) => one[1] === first.text);
    // Unchecked, the row already holds an empty date line.
    expect(row(first.text).findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).toEqual([first.text, " "]);
    await act(async () => row(first.text).props.onPress());
    m.rows = [saved()];
    await act(async () => renderer!.update(<Milestones />));
    const after = drawn();
    // Everything before the tapped row is as it was, and so is the number of things after it: the next row is where it was.
    expect(after.slice(0, at)).toEqual(before.slice(0, at));
    expect(after).toHaveLength(before.length);
    expect(after.findIndex((one) => one[1] === second.text)).toBe(before.findIndex((one) => one[1] === second.text));
    expect(row(first.text).findAll((n) => String(n.type) === "Copy").map((n) => n.props.children)).toEqual([first.text, "February 20, 2027"]);
    expect(sheet().props.visible).toBe(false);
    expect(renderer!.root.findAll((n) => ["DateTimePicker", "Modal", "Button"].includes(String(n.type)) && !["Add a first", "Born early? Add weeks at birth"].includes(n.props.title))).toEqual([]);
  });
  it("reads as checked to VoiceOver with its date, and a second tap opens its choices over the page", async () => {
    m.rows = [saved()];
    await mount();
    const target = row(first.text), before = drawn();
    expect(target.props.accessibilityRole).toBe("checkbox");
    expect(target.props.accessibilityState).toEqual({ checked: true });
    expect(target.props.accessibilityValue.text).toContain("2027");
    await act(async () => target.props.onPress());
    expect(m.logged).toHaveLength(0);
    // In a sheet: the page under it is drawn exactly as before.
    expect(drawn()).toEqual(before);
    expect(sheet().props).toMatchObject({ visible: true, title: first.text, message: "February 20, 2027" });
    expect(sheet().props.actions.map((one: { title: string }) => one.title)).toEqual(["Change the date", "Add a photo", "Take this back"]);
    await act(async () => action("Change the date").onPress());
    const picker = () => renderer!.root.findAll((n) => String(n.type) === "DateTimePicker")[0];
    expect(picker().props.minimumDate).toEqual(new Date(2027, 0, 20));
    await act(async () => picker().props.onChange({ type: "set" }, new Date(2027, 1, 25)));
    const use = renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Use this date")!;
    await act(async () => use.props.onPress());
    expect(m.amended).toBe(1);
    expect(renderer!.root.findAll((n) => String(n.type) === "DateTimePicker")).toEqual([]);
    expect(drawn()).toEqual(before);
    await act(async () => action("Take this back").onPress());
    // Taken back like any deleted log: held, with Undo, rather than gone at once.
    expect(action("Take this back").destructive).toBe(true);
    expect(m.undone).toBe(0);
    expect(m.deleted).toEqual([{ rows: [expect.objectContaining({ id: saved().id })], label: "Milestone" }]);
  });
  it("closes a line's choices for good when it's taken back while they're open, so checking it again opens nothing (#1009)", async () => {
    m.rows = [saved()];
    await mount();
    await act(async () => row(first.text).props.onPress());
    expect(sheet().props.visible).toBe(true);
    // Undone on another phone, say, while the sheet is up.
    m.rows = [];
    await act(async () => renderer!.update(<Milestones />));
    expect(sheet().props.visible).toBe(false);
    // She checks it again: it saves quietly, and the old sheet doesn't come back.
    await act(async () => row(first.text).props.onPress());
    m.rows = [saved()];
    await act(async () => renderer!.update(<Milestones />));
    expect(m.logged).toHaveLength(1);
    expect(sheet().props.visible).toBe(false);
  });
  it("lists kept moments in Photos and firsts with their dates, opening the record", async () => {
    m.rows = [saved()];
    await mount();
    const views = renderer!.root.findAll((n) => String(n.type) === "FilterChips")[0];
    // Both views stay in sight and whole at the largest text sizes.
    expect(views.props).toMatchObject({ wrap: true, maxFontSizeMultiplier: 2 });
    expect(views.props.options.map((option: { label: string }) => option.label)).toEqual(["By age", "Photos and firsts"]);
    await act(async () => views.props.onChange("kept"));
    const kept = renderer!.root.findAll((n) => String(n.type) === "Row")[0];
    expect(kept.props.title).toBe(first.text);
    expect(kept.props.detail).toContain("February 20, 2027");
    kept.props.onPress();
    expect(m.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "m1" } });
  });
});

describe("photos and firsts (#988)", () => {
  const custom = (): BabyRecord => ({ ...saved(), id: "f1", title: "First bath", occurred_at: "2027-03-01T02:00:00Z", data: { attachment_ids: ["p1", "p2"] } });
  it("adds a first of her own from either view, in the same place, for this baby", async () => {
    await mount();
    await act(async () => button("Add a first").props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "milestone", child: "kid" } });
    const views = renderer!.root.findAll((n) => String(n.type) === "FilterChips")[0];
    await act(async () => views.props.onChange("kept"));
    expect(button("Add a first")).toBeTruthy();
  });
  it("offers a photo in a checked line's choices, between its date and Take this back, and counts what it holds", async () => {
    m.rows = [{ ...saved(), data: { milestone_id: first.id, attachment_ids: ["p1"] } }];
    await mount();
    expect(words()).toContain("1 photo");
    await act(async () => row(first.text).props.onPress());
    expect(sheet().props.actions.map((one: { title: string }) => one.title)).toEqual(["Change the date", "Add or remove photos", "Take this back"]);
    await act(async () => action("Add or remove photos").onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/edit", params: { id: "m1", kind: "milestone" } });
  });
  it("offers a caregiver no photo, as the API would refuse one", async () => {
    m.rows = [{ ...saved(), space_id: "fam" }];
    m.spaces = [{ id: "fam", kind: "family", role: "caregiver", generation: 1 }];
    await mount();
    await act(async () => row(first.text).props.onPress());
    expect(sheet().props.actions.map((one: { title: string }) => one.title)).not.toContain("Add a photo");
  });
  it("keeps her own firsts with the checked ones, newest first, with their photos", async () => {
    m.rows = [saved(), custom()];
    await mount();
    const views = renderer!.root.findAll((n) => String(n.type) === "FilterChips")[0];
    await act(async () => views.props.onChange("kept"));
    const kept = renderer!.root.findAll((n) => String(n.type) === "Row");
    expect(kept.map((n) => n.props.title)).toEqual(["First bath", first.text]);
    expect(kept[0].props.detail).toBe("March 1, 2027 · 2 photos");
  });
});

it("opens the baby a page names, whoever Today shows, and keeps a switch to this screen (D7)", async () => {
  m.others = [{ id: "twin", name: "Rae", birth_date: "2027-01-20", due_date: null }];
  m.params = { child: "twin" };
  await mount();
  expect(renderer!.root.findByType("Screen" as never).props.subtitle).toBe("Rae");
  await act(async () => button("Add a first").props.onPress());
  expect(m.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "milestone", child: "twin" } });
  const filter = renderer!.root.findByType("ChildFilter" as never);
  expect(filter.props.only).toBe("twin");
  await act(async () => filter.props.onChoose("kid"));
  expect(m.setParams).toHaveBeenCalledWith({ child: "kid" });
});

it("puts Help in Milestones' header", async () => {
  await mount();
  expect(renderer!.root.findAll((n) => String(n.type) === "CareActions")).toHaveLength(1);
});
