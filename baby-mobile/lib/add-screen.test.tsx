import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type Child, type DeviceState, type Mutation } from "./models";
import { pendingRecords } from "./outbox";
import { keepItems, trackerById, trackersFor } from "./trackers";
import { expectNothingAboveMoves } from "./expect-ui07";

const scope = vi.hoisted(() => ({ params: {} as Record<string, string>, account: null as any, toast: vi.fn(), replace: vi.fn(), push: vi.fn(), back: vi.fn(), care: [] as any[], fontScale: 1 }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }));
vi.mock("react-native", () => ({
  View: "View", Text: "Text", Pressable: "Pressable", TextInput: "TextInput", ScrollView: "ScrollView", useWindowDimensions: () => ({ fontScale: scope.fontScale }),
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  Alert: { alert() {} },
  AccessibilityInfo: { isScreenReaderEnabled: async () => false, announceForAccessibility: () => undefined },
  Animated: { View: "AnimatedView", Value: class { setValue() {} stopAnimation() {} }, timing: () => ({ start() {} }) },
}));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { replace: scope.replace, push: scope.push, back: scope.back, canGoBack: () => true }, useLocalSearchParams: () => scope.params, useFocusEffect: () => undefined,
  useNavigation: () => ({ isFocused: () => !covered.by, addListener: (event: string, heard: () => void) => { if (event === "focus") covered.back.push(heard); return () => { covered.back = covered.back.filter((one) => one !== heard); }; } }) }));
/** What's over Add, and who waits for it to go. */
const covered = { by: "", back: [] as (() => void)[] };
vi.mock("@/components/tab-stack", () => ({ HelpButton: "HelpButton" }));
vi.mock("expo-crypto", () => { let id = 0; return { randomUUID: () => `id-${++id}` }; });
vi.mock("@/lib/context", () => ({ useBaby: () => scope.account }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/care-glance", () => import("./care-glance"));
vi.mock("@/lib/feed-timer", () => import("./feed-timer"));
vi.mock("@/lib/running-feed", () => import("./running-feed"));
vi.mock("@/lib/feed-reducer", () => import("./feed-reducer"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/quick-care", () => import("./quick-care"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/more-logs", () => import("./more-logs"));
vi.mock("@/lib/trackers", () => import("./trackers"));
vi.mock("@/lib/api", () => ({ sendsCareDetails: true }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: () => ({ all: scope.care, rows: scope.care, loading: false, error: "", refresh: vi.fn() }) }));
const ui = await vi.hoisted(async () => ({ undoSettle: 0, KeyboardSave: (await import("react")).createContext(null), KeyboardDone: "KeyboardDone", PressTarget: "Pressable", Icon: "Icon", Button: "Button", Card: "Card", Copy: "Copy", Grouped: "Grouped", Row: "Row", QuietRow: "QuietRow", Screen: "Screen", OnSurface: "OnSurface", Field: "Field", Chips: "Chips",
  easeOut: () => 0, fonts: {}, radii: {}, typeScale: { footnote: { fontSize: 14 }, caption: {} }, useColors: () => ({}), useClosingToast: () => scope.toast, useToast: () => scope.toast, tap: () => undefined }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
vi.mock("./ui", () => ui);
vi.mock("@/components/record-row", () => ({ kindIcon: {} }));
vi.mock("@/components/feed-timer", () => ({ LegacyTimer: "LegacyTimer" }));
vi.mock("@/components/child-filter", () => ({ ChildFilter: "ChildFilter", everyBaby: "all" }));
vi.mock("@/components/care-glance", () => ({ useMinuteClock: () => new Date() }));
vi.mock("@/components/quick-log", () => import("../components/quick-log"));
vi.mock("@/components/more-logs", () => import("../components/more-logs"));
vi.mock("@/components/tracker-panel", () => import("../components/tracker-panel"));
vi.mock("../components/motion", () => ({ useReducedMotion: () => false }));
vi.mock("../components/date-field", () => ({ DateField: "DateField" }));
vi.mock("../components/feed-timer", () => ({ useSecondClock: () => new Date() }));
import Add from "../app/add";
import { feedWrite } from "./running-feed";

const now = new Date("2026-11-04T17:00:00.000Z");
const newborn: Child = { id: "baby", name: "Mia", revision: 1, birth_date: "2026-11-01" };
const expected: Child = { id: "due", name: "Lani", revision: 1, due_date: "2026-12-10" };
let renderer: ReactTestRenderer | undefined;
function setup(children: Child[], selectedChild: string | null = null) {
  const b = {
    online: true,
    units: "us" as const, get records() { return pendingRecords(b.state); },
    state: { ...emptyState(), selectedChild, bootstrap: { generation: 2, active: true, ai_available: false, children,
      profile: { display_name: "K", timezone: "Pacific/Guam", ai_consent: false } } } as DeviceState,
    commit: vi.fn(async (change: (state: DeviceState) => DeviceState) => { b.state = change(b.state); }),
    queue: vi.fn(async (m: Mutation) => { b.state = { ...b.state, outbox: [...b.state.outbox, m] }; }),
    sync: vi.fn(async () => undefined),
  };
  scope.account = b;
  return b;
}
async function mount() { await act(async () => { renderer = create(<Add />); }); }
const tiles = () => renderer!.root.findAll((n) => String(n.type) === "Pressable");
const tile = (label: string) => tiles().find((n) => n.props.accessibilityLabel === label || n.props.accessibilityLabel?.startsWith(`${label},`));
async function press(label: string) {
  const node = tile(label);
  expect(node, label).toBeDefined();
  await act(async () => { await node!.props.onPress(); });
}
const texts = () => renderer!.root.findAll((n) => String(n.type) === "Text" || String(n.type) === "Copy").map((n) => [n.props.children].flat().join(""));
const rows = () => renderer!.root.findAll((n) => String(n.type) === "Row");
const saves = () => scope.account.state.outbox.filter((m: Mutation) => m.type === "save") as Extract<Mutation, { type: "save" }>[];
/** What's named on screen, in the order it's shown. */
const order = () => renderer!.root.findAll((n) => ["Pressable", "Row"].includes(String(n.type)) || (["Text", "Copy"].includes(String(n.type)) && ["Track", "More to track", "Save"].some((word) => [n.props.children].flat().join("").startsWith(word))))
  .map((n) => n.props.accessibilityLabel ?? n.props.title ?? [n.props.children].flat().join(""));

beforeEach(() => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  scope.params = {}; scope.care = []; scope.fontScale = 1; scope.toast.mockClear(); scope.replace.mockClear(); scope.push.mockClear(); scope.back.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { act(() => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Add", () => {
  const heads = ["Track", "Save", "For Mia", "For you"];
  const shown = () => renderer!.root.findAll((n) => ["Pressable", "Row"].includes(String(n.type)) || (["Text", "Copy"].includes(String(n.type)) && heads.some((word) => [n.props.children].flat().join("") === word || [n.props.children].flat().join("").startsWith("Track for") || [n.props.children].flat().join("").startsWith("For "))))
    .map((n) => n.props.accessibilityLabel ?? n.props.title ?? [n.props.children].flat().join(""));
  it.each(["older", null])("uses Juniper’s tracker choices in Add with selection %s", async (selectedChild) => {
    const juniper = { id: "older", name: "Juniper", revision: 1, birth_date: "2019-11-01", details: { tracking: { bottle: true } } };
    setup([expected, juniper], selectedChild);
    await mount();

    const visible = order(), save = visible.indexOf("Save");
    expect(visible[0]).toBe("Track for Juniper");
    expect(visible.slice(0, save)).toContain("Bottle");
    for (const tracker of ["Breastfeed", "Diaper", "Sleep"]) {
      expect(visible.slice(0, save)).not.toContain(tracker);
      expect(visible.slice(save + 1)).toContain(tracker);
    }
  });
  it("goes Track, with Medicine and Temperature though they have no button on Today, then Keep, then the rest for the baby, then the rest for her", async () => {
    setup([newborn]);
    await mount();
    expect(shown()).toEqual(["Track", "Breastfeed", "Bottle", "Diaper", "Sleep", "Spit-up", "Medicine", "Temperature", "Growth", "Milestones",
      "Save", "Photo", "Note", ...keepItems.map((item) => item.label), "Visit", "Test",
      "For Mia", "Shots",
      "For you", "Pumping", "How I’m feeling", "My weight", "Blood pressure", "My vitamins & medicine", "Buttons & cards"]);
  });
  it("lists Pumping under For you, as hers to do, and still logs it for the baby", async () => {
    setup([newborn]);
    await mount();
    const seen = shown();
    expect(seen.indexOf("Pumping")).toBeGreaterThan(seen.indexOf("For you"));
    // Who it's about is unchanged, so Tracker, Today and the doctor summary read it as the baby's feeds, as before.
    expect(trackerById("pumping")).toMatchObject({ about: "baby", listed: "her" });
    await press("Pumping");
    expect(scope.replace).toHaveBeenLastCalledWith({ pathname: "/log/[tracker]", params: { tracker: "pumping", child: "baby" } });
  });
  it("makes Keep the same tiles, saying more to VoiceOver as a hint", async () => {
    setup([newborn]);
    await mount();
    for (const item of keepItems) expect(tile(item.label)!.props.accessibilityHint).toBe(item.detail);
    await press(keepItems[0].label);
    expect(scope.replace).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: keepItems[0].kind } });
  });
  it("D2: Photo opens the Photo editor about this baby, and Note the Note editor, ahead of what she keeps", async () => {
    setup([newborn]);
    await mount();
    const labels = shown(), keep = labels.indexOf("Save");
    expect(labels.slice(keep + 1, keep + 3)).toEqual(["Photo", "Note"]);
    await press("Photo");
    expect(scope.replace).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "journal", mode: "photo", child: "baby" } });
    // A Note starts About where Note says (the baby once born), so a draft about herself isn't moved to the baby.
    await press("Note");
    expect(scope.replace).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "journal", mode: "note" } });
    const past = renderer!.root.findAllByType("QuietRow" as React.ElementType).find((n) => n.props.title === "Your journal")!;
    expect(past).toBeDefined();
    await act(async () => past.props.onPress());
    expect(scope.replace).toHaveBeenLastCalledWith({ pathname: "/journal", params: { filter: "all", at: expect.any(String) } });
  });
  it("has a quiet Photos & papers under Keep's tiles that opens this baby's album, and moves no tile (Leon, Dec 10)", async () => {
    const b = setup([{ ...newborn, space_id: "fam" }]);
    const spaces = (role: string) => ({ ...b.state.bootstrap!, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role, generation: 1 }] }) as DeviceState["bootstrap"];
    b.state.bootstrap = spaces("parent");
    await mount();
    const link = () => renderer!.root.findAllByType("QuietRow" as React.ElementType).find((n) => n.props.title === "Photos & papers");
    // Drawn after every tile in Keep's row, so nothing above a tile is new.
    const keep = ["Photo", "Note", ...keepItems.map((item) => item.label), "Visit"], drawn = renderer!.root.findAll((n) => ["Pressable", "QuietRow"].includes(String(n.type))),
      at = drawn.findIndex((n) => n.props.title === "Photos & papers");
    for (const label of keep) expect(drawn.indexOf(tile(label)!), label).toBeLessThan(at);
    // Anyone who can open the album has it, so a role that changes underneath neither adds nor takes it away.
    for (const label of keep) await expectNothingAboveMoves(renderer!, () => tile(label), async () => {
      b.state = { ...b.state, bootstrap: spaces(b.state.bootstrap!.spaces!.find((space) => space.id === "fam")!.role === "parent" ? "caregiver" : "parent") };
      await act(async () => renderer!.update(<Add />));
    });
    expect(link()).toBeDefined();
    await expectNothingAboveMoves(renderer!, () => tile("Photo"), async () => { link()!.props.onPress(); });
    expect(scope.replace).toHaveBeenLastCalledWith({ pathname: "/photos", params: { child: "baby" } });
  });
  it("leaves Photos & papers out with no baby yet, since there's no album to open", async () => {
    setup([]);
    await mount();
    expect(renderer!.root.findAllByType("QuietRow" as React.ElementType).map((n) => n.props.title)).toEqual(["Your journal"]);
  });
  it("D3b: Visit, last in Keep, opens the event form as a doctor's visit, with the family's parents read as Add opens", async () => {
    const b: any = setup([{ ...newborn, space_id: "fam" }]);
    b.owner = "kami";
    b.api = { lease: () => 1, assertLease: () => undefined, familyMembers: vi.fn(async () => ({ items: [{ app_user_id: "leon", role: "parent", status: "active", access_version: 1, display_name: "Leon" }] })) };
    b.state.bootstrap = { ...b.state.bootstrap, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "parent", generation: 1 }] };
    await mount();
    expect(b.api.familyMembers).toHaveBeenCalledWith("fam");
    expect(b.state.familyParents).toEqual({ "fam:1": [{ id: "leon", name: "Leon" }] });
    expect(tile("Visit")!.props.accessibilityHint).toBe("A doctor’s visit, for you or your baby");
    await press("Visit");
    expect(scope.replace).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "event", category: "appointment" } });
  });
  it("Test, after Visit, logs a done test for this baby, and only a parent of the baby has it", async () => {
    const b = setup([{ ...newborn, space_id: "fam" }]);
    const spaces = (role: string) => ({ ...b.state.bootstrap!, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role, generation: 1 }] }) as DeviceState["bootstrap"];
    b.state.bootstrap = spaces("parent");
    await mount();
    const seen = shown();
    expect(seen.indexOf("Test")).toBe(seen.indexOf("Visit") + 1);
    expect(tile("Test")!.props.accessibilityHint).toBe("A test or checkup Mia has had");
    await press("Test");
    expect(scope.replace).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "event", category: "appointment", done: "1", child: "baby" } });
    // Visit still opens as it did, with no baby or test on its route.
    await press("Visit");
    expect(scope.replace).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "event", category: "appointment" } });
    b.state = { ...b.state, bootstrap: spaces("caregiver") };
    await act(async () => renderer!.update(<Add />));
    expect(tile("Test")).toBeUndefined();
    expect(tile("Visit")).toBeDefined();
  });
  it("leaves Test out with no baby to log it for", async () => {
    setup([]);
    await mount();
    expect(tile("Test")).toBeUndefined();
  });
  it("D2: retires Journal, Moment, Journal photo, Health concern, Note and Custom from Add, at every stage", async () => {
    const retired = ["Journal", "Moment", "Journal photo", "Something I’m worried about", "Custom"];
    for (const children of [[newborn], [{ ...newborn, details: { tracking: { note: true, custom: true } } }], [expected], []]) {
      setup(children);
      await mount();
      for (const label of retired) expect(tile(label), label).toBeUndefined();
      // Note's only tile is Keep's, even with the Note tracker switched on.
      expect(tiles().filter((n) => n.props.accessibilityLabel?.startsWith("Note"))).toHaveLength(1);
      expect(shown().filter((label: string) => label === "Custom")).toEqual([]);
      act(() => renderer!.unmount());
    }
  });
  it("D2: a caregiver gets Photo and Note too, and a role that changes underneath never moves them (UI-07)", async () => {
    const b = setup([{ ...newborn, space_id: "fam" }]);
    const spaces = (role: string) => ({ ...b.state.bootstrap!, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role, generation: 1 }] }) as DeviceState["bootstrap"];
    b.state.bootstrap = spaces("parent");
    await mount();
    for (const label of ["Photo", "Note"]) await expectNothingAboveMoves(renderer!, () => tile(label), async () => {
      b.state = { ...b.state, bootstrap: spaces(b.state.bootstrap!.spaces!.find((space) => space.id === "fam")!.role === "parent" ? "caregiver" : "parent") };
      await act(async () => renderer!.update(<Add />));
    });
    expect(tile("Photo")).toBeDefined();
    expect(tile("Note")).toBeDefined();
  });
  it("still logs a diaper in two taps, with no photo step on the way", async () => {
    setup([newborn]);
    await mount();
    await press("Diaper");
    await press("Poo");
    expect(saves()).toHaveLength(1);
    expect(saves()[0].record.data).not.toHaveProperty("attachment_ids");
    expect(saves()[0].files).toEqual([]);
    expect(scope.back).toHaveBeenCalledOnce();
  });
  it("opens a diaper's photo and details in Add's place, so Save and Back land where she was before Add", async () => {
    setup([newborn]);
    await mount();
    await press("Diaper");
    await press("Add photo & details");
    expect(scope.replace).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "diaper", details: "1", child: "baby", when: now.toISOString() } });
    expect(scope.push).not.toHaveBeenCalled();
    expect(scope.back).not.toHaveBeenCalled();
    expect(saves()).toEqual([]);
  });
  it("on Everything, with a baby here and one on the way, logs a diaper for the baby in the same two taps (#970)", async () => {
    setup([expected, newborn]);
    await mount();
    expect(texts()).toContain("Track for Mia");
    await press("Diaper");
    await press("Poo");
    expect(saves()[0].record.child_id).toBe("baby");
  });
  it("after the birth, leaves the pregnancy timers out", async () => {
    setup([newborn]);
    await mount();
    expect(shown()).not.toContain("Kick counter");
    expect(shown()).not.toContain("Contraction timer");
  });
  it("while expecting, leaves feeds, diapers and sleep out, and has no empty heading", async () => {
    setup([expected]);
    await mount();
    expect(shown()).toEqual(["Track", "Kick counter", "Contraction timer", "How I’m feeling", "My weight", "Blood pressure", "My vitamins & medicine",
      "Save", "Photo", "Note", ...keepItems.map((item) => item.label), "Visit", "Test", "Buttons & cards"]);
  });
  it("F5: a caregiver on the pregnancy gets its care, never the pregnant parent's own weight, blood pressure or vitamins", async () => {
    const b = setup([{ ...expected, space_id: "fam" }]);
    b.state.bootstrap = { ...b.state.bootstrap!, personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role: "caregiver", generation: 1 }] } as DeviceState["bootstrap"];
    await mount();
    expect(shown().slice(0, shown().indexOf("Save"))).toEqual(["Track", "Kick counter", "Contraction timer"]);
    for (const label of ["How I’m feeling", "My weight", "Blood pressure", "My vitamins & medicine"]) expect(shown()).not.toContain(label);
  });
  it("F5: a parent of the family still has her own trackers, and so does a caregiver for a pregnancy of her own", async () => {
    const b = setup([{ ...expected, space_id: "fam" }]);
    const spaces = (role: string, space: string) => {
      b.state.bootstrap = { ...b.state.bootstrap!, children: [{ ...expected, space_id: space }], personal_space_id: "me", spaces: [{ id: "me", kind: "personal", role: "parent", generation: 1 }, { id: "fam", kind: "family", role, generation: 1 }] } as DeviceState["bootstrap"];
    };
    spaces("parent", "fam");
    await mount();
    expect(shown()).toContain("My weight");
    act(() => renderer!.unmount());
    spaces("caregiver", "me");
    await mount();
    expect(shown()).toContain("My weight");
  });
  it("brings in a tracker from another stage only when it's on, and Buttons & cards still has it", async () => {
    setup([{ ...expected, details: { tracking: { expecting_diaper: true } } }]);
    await mount();
    expect(shown().slice(1, shown().indexOf("Save"))).toContain("Diaper");
    expect(shown()).not.toContain("Sleep");
  });
  it("logs a feed in two taps, closes, and offers Undo on the screen beneath", async () => {
    const b = setup([newborn]);
    await mount();
    await press("Breastfeed");
    await press("Left");
    expect(saves()).toHaveLength(1);
    expect(saves()[0].record).toMatchObject({ kind: "feeding", child_id: "baby" });
    expect(saves()[0].record.data).toMatchObject({ method: "breast" });
    expect(scope.back).toHaveBeenCalledOnce();
    const [message, action] = scope.toast.mock.calls.at(-1)!;
    expect(message).toBe("Saved: Left");
    await act(async () => { await action.onPress(); });
    expect(b.records.filter((row: BabyRecord) => row.kind === "feeding")).toHaveLength(0);
    expect(scope.toast.mock.calls.at(-1)![0]).toBe("Undone.");
  });
  it("leaves Help up when a save finishes under it, and closes once it's closed", async () => {
    setup([newborn]);
    await mount();
    await press("Diaper");
    covered.by = "help-sheet";
    await press("Pee");
    expect(saves()).toHaveLength(1);
    expect(scope.back).not.toHaveBeenCalled();
    covered.by = "";
    await act(async () => { [...covered.back].forEach((heard) => heard()); });
    expect(scope.back).toHaveBeenCalledOnce();
  });
  it("waits for Help to be closed before a link takes this sheet's place", async () => {
    setup([newborn]);
    covered.by = "help-sheet"; scope.params = { open: "growth", link: "1" };
    await mount();
    expect(scope.replace).not.toHaveBeenCalled();
    covered.by = "";
    await act(async () => { [...covered.back].forEach((heard) => heard()); });
    expect(scope.replace).toHaveBeenCalledOnce();
  });
  it("doesn't close over a panel a newer link opened while a save waited under Help", async () => {
    setup([newborn]);
    await mount();
    await press("Diaper");
    covered.by = "help-sheet";
    await press("Pee");
    scope.params = { open: "bottle", link: "2" };
    await act(async () => { renderer!.update(<Add />); });
    covered.by = "";
    await act(async () => { [...covered.back].forEach((heard) => heard()); });
    expect(scope.back).not.toHaveBeenCalled();
    expect(tile("Save formula")).toBeDefined();
  });
  it("closes the same way after a diaper, a bottle and a sleep", async () => {
    for (const [first, second, kind] of [["Diaper", "Pee", "diaper"], ["Bottle", "Save formula", "feeding"], ["Sleep", "Start", "sleep"]]) {
      setup([newborn]);
      scope.back.mockClear();
      await mount();
      await press(first);
      await press(second);
      expect(saves().map((m) => m.record.kind)).toEqual([kind]);
      expect(scope.back).toHaveBeenCalledOnce();
      act(() => renderer!.unmount());
    }
    renderer = undefined;
  });
  it("stays open and says why if a save fails", async () => {
    const b = setup([newborn]);
    b.commit = vi.fn(async () => { throw Error("This phone can't keep that."); });
    b.queue = vi.fn(async () => { throw Error("This phone can't keep that."); });
    await mount();
    await press("Diaper");
    await press("Pee");
    expect(scope.back).not.toHaveBeenCalled();
    expect(scope.toast.mock.calls.at(-1)![0]).toBe("This phone can't keep that.");
  });
  it("opens one quick panel at a time, and a form in its own sheet in Add's place", async () => {
    setup([newborn]);
    await mount();
    await press("Breastfeed");
    expect(tile("Left")).toBeDefined();
    await press("Diaper");
    expect(tile("Left")).toBeUndefined();
    expect(tile("Pee")).toBeDefined();
    await press("Temperature");
    expect(tile("Pee")).toBeUndefined();
    expect(renderer!.root.findAll((n) => String(n.type) === "Field")).toHaveLength(0);
    expect(scope.replace).toHaveBeenCalledWith({ pathname: "/log/[tracker]", params: { tracker: "temperature", child: "baby" } });
    // A second tap while that sheet comes up doesn't stack another.
    await press("Temperature");
    expect(scope.replace).toHaveBeenCalledOnce();
  });
  it.each([[[newborn]], [[newborn, expected]]])("starts Track at the sheet's own header gap (UI-08, %#)", async (children) => {
    setup(children);
    await mount();
    // No extra room of its own: Screen's 16pt gap is the whole gap, with one baby or the filter above it.
    const heading = renderer!.root.findAll((n) => String(n.type) === "Copy" && String(n.props.children).startsWith("Track"))[0];
    expect(heading.parent!.props.style).not.toHaveProperty("paddingTop");
  });
  describe("nothing above the tapped tile moves (UI-07)", () => {
    // The header's own button isn't on the page.
    const page = () => JSON.stringify(renderer!.toJSON(), (key, value) => key === "action" ? undefined : value);
    /** The sheet down to a tile, which is everything that could move it. */
    const above = (label: string) => page().slice(0, page().indexOf(`"accessibilityLabel":"${label}"`));
    const labels = () => tiles().map((n) => n.props.accessibilityLabel as string);
    const row = ["Breastfeed", "Bottle", "Diaper", "Sleep", "Spit-up", "Medicine", "Temperature", "Growth", "Milestones"];

    /** Where a panel opened from `tapped` sits: right after the last tile of its row, with every tile before that where it was. */
    const opensUnder = (before: string[], tapped: string, rowEnd: string, choice: string) => {
      const after = labels(), end = before.indexOf(rowEnd) + 1;
      expect(after.slice(0, end)).toEqual(before.slice(0, end));
      expect(after.indexOf(choice)).toBe(end);
      // Everything after the panel is the same tiles, in the same order, one panel further down.
      expect(after.slice(-(before.length - end))).toEqual(before.slice(end));
      expect(after.indexOf(tapped)).toBe(before.indexOf(tapped));
    };

    it("opens a feed, diaper or sleep right under its own row, switches and closes there, and never scrolls", async () => {
      setup([newborn]);
      await mount();
      expect(renderer!.root.findByType("Screen" as React.ElementType).props).not.toHaveProperty("scrollRef");
      const before = page(), upTo = above("Breastfeed"), shown = labels();
      expect(shown.slice(0, row.length)).toEqual(row);
      // Two big tiles to a row: the time chip comes first in each panel, then its choices.
      for (const [open, rowEnd, choice] of [["Diaper", "Sleep", "Pee"], ["Sleep", "Sleep", "Start"], ["Breastfeed", "Bottle", "Left"]]) {
        await press(open);
        expect(above("Breastfeed")).toBe(upTo);
        opensUnder(shown, open, rowEnd, "Change time, Now");
        expect(labels()).toContain(choice);
      }
      await press("Breastfeed");
      expect(page()).toBe(before);
    });

    it("at the largest text, where each tile is its own row, opens just under the tile she tapped", async () => {
      scope.fontScale = 2;
      setup([newborn]);
      await mount();
      const shown = labels(), upTo = above("Bottle");
      await press("Bottle");
      expect(above("Bottle")).toBe(upTo);
      opensUnder(shown, "Bottle", "Bottle", "Change time, Now");
    });

    it("keeps a bottle's amount when a text size change moves the open panel to another row (#1009)", async () => {
      setup([newborn]);
      await mount();
      await press("Bottle");
      await press("More");
      expect(renderer!.root.findByProps({ accessibilityLabel: "Amount in oz" }).props.value).toBe("3.5");
      // Bigger text: Bottle is now a row of its own, under Breastfeed, and its panel follows it there as it was.
      scope.fontScale = 2;
      await act(async () => renderer!.update(<Add />));
      expect(renderer!.root.findByProps({ accessibilityLabel: "Amount in oz" }).props.value).toBe("3.5");
      const labels = tiles().map((n) => n.props.accessibilityLabel as string);
      expect(labels.indexOf("Change time, Now")).toBe(labels.indexOf("Bottle") + 1);
    });
    it("opens one switched off under its own group, with everything above that group where it was", async () => {
      setup([{ ...newborn, details: { tracking: { bottle: false } } }]);
      await mount();
      const upTo = above("Bottle"), at = labels().indexOf("Bottle");
      await press("Bottle");
      expect(above("Bottle")).toBe(upTo);
      expect(labels().slice(0, at + 1)).toEqual(labels().slice(0, at).concat("Bottle"));
      expect(texts()).toContain("For Mia");
      expect(labels().indexOf("Save formula")).toBeGreaterThan(at);
    });
  });
  it("sends the timers, shots and milestones to their own screens", async () => {
    for (const [child, label, to] of [[expected, "Kick counter", "/kicks"], [expected, "Contraction timer", "/contractions"], [newborn, "Shots", "/well-visits"], [newborn, "Milestones", "/milestones"]] as const) {
      setup([child]);
      await mount();
      await press(label);
      expect(scope.replace).toHaveBeenLastCalledWith(to);
      act(() => renderer!.unmount());
    }
    renderer = undefined;
  });
  it("opens straight to a panel when a tile on Today sends it there", async () => {
    scope.params = { open: "diaper" };
    setup([newborn]);
    await mount();
    expect(tile("Pee")).toBeDefined();
    await press("Pee");
    expect(saves().map((m) => m.record.kind)).toEqual(["diaper"]);
    expect(scope.back).toHaveBeenCalledOnce();
  });
  it("ignores an open it doesn't know", async () => {
    scope.params = { open: "nothing" };
    setup([newborn]);
    await mount();
    expect(tile("Breastfeed")).toBeDefined();
  });
  describe("from the feeding widget's Bottle (hafababy://bottle)", () => {
    const panelAt = () => shown().indexOf("Change time, Now");
    it.each([["switched off", { tracking: { bottle: false } }], ["nursing only", { feeding: "nursing" }]] as const)(
      "with Bottle %s, opens it at the top for this visit, not under Save", async (_, details) => {
        scope.params = { open: "bottle", link: "1" };
        setup([{ ...newborn, details } as Child]);
        await mount();
        const seen = shown();
        expect(seen.indexOf("Bottle")).toBeLessThan(seen.indexOf("Save"));
        expect(panelAt()).toBeGreaterThan(seen.indexOf("Bottle"));
        expect(panelAt()).toBeLessThan(seen.indexOf("Save"));
        expect(tile("More")).toBeDefined();
      });
    it("opens the panel again for a second link while Add is open, and never shuts it", async () => {
      scope.params = { open: "bottle", link: "1" };
      setup([newborn]);
      await mount();
      expect(panelAt()).toBeGreaterThan(-1);
      await press("Bottle");
      expect(panelAt()).toBe(-1);
      // The same params again (a redraw) don't open it.
      await act(async () => renderer!.update(<Add />));
      expect(panelAt()).toBe(-1);
      scope.params = { open: "bottle", link: "2" };
      await act(async () => renderer!.update(<Add />));
      expect(panelAt()).toBeGreaterThan(-1);
      scope.params = { open: "bottle", link: "3" };
      await act(async () => renderer!.update(<Add />));
      expect(panelAt()).toBeGreaterThan(-1);
    });
    it("keeps the amount she's set when the link comes while she has the switched-off Bottle open", async () => {
      setup([{ ...newborn, details: { tracking: { bottle: false } } }]);
      await mount();
      await press("Bottle");
      await press("More");
      const amount = () => renderer!.root.findByProps({ accessibilityLabel: "Amount in oz" }).props.value;
      expect(amount()).toBe("3.5");
      const at = shown().indexOf("Bottle");
      scope.params = { open: "bottle", link: "1" };
      await act(async () => renderer!.update(<Add />));
      // Left open where she opened it, under its own group, rather than moved to the top with a fresh amount.
      expect(amount()).toBe("3.5");
      expect(shown().indexOf("Bottle")).toBe(at);
      expect(shown().indexOf("For Mia")).toBeLessThan(at);
      expect(panelAt()).toBeGreaterThan(at);
      // A later link, after she's closed it, opens it again.
      await press("Bottle");
      expect(panelAt()).toBe(-1);
      scope.params = { open: "bottle", link: "2" };
      await act(async () => renderer!.update(<Add />));
      expect(panelAt()).toBeGreaterThan(-1);
    });
    it("with an expecting sibling chosen, opens nothing until she picks the baby who's born", async () => {
      scope.params = { open: "bottle", link: "1" };
      const b = setup([newborn, expected], "due");
      await mount();
      expect(texts()).toContain("Track for Lani");
      expect(panelAt()).toBe(-1);
      expect(tile("More")).toBeUndefined();
      b.state = { ...b.state, selectedChild: "baby" };
      await act(async () => renderer!.update(<Add />));
      expect(texts()).toContain("Track for Mia");
      expect(panelAt()).toBeGreaterThan(-1);
      expect(tile("More")).toBeDefined();
    });
  });
  it("follows her switches: what's off moves down, and what's on from another stage comes in", async () => {
    setup([{ ...newborn, details: { tracking: { diaper: false, pumping: true, kicks: true } } }]);
    await mount();
    const seen = shown();
    expect(seen.slice(1, seen.indexOf("Save"))).toEqual(["Breastfeed", "Bottle", "Sleep", "Spit-up", "Kick counter", "Pumping", "Medicine", "Temperature", "Growth", "Milestones"]);
    expect(seen.slice(seen.indexOf("For Mia"))).toContain("Diaper");
  });
  it("leads with setting up a baby when there is none, with nothing to track", async () => {
    setup([]);
    await mount();
    const seen = order();
    expect(seen[0]).toBe("Set up your baby");
    expect(seen).not.toContain("Track");
    expect(seen).not.toContain("Breastfeed");
    expect(shown().slice(1)).toEqual(["Save", "Photo", "Note", ...keepItems.map((item) => item.label), "Visit"]);
    await act(async () => rows()[0].props.onPress());
    expect(scope.replace).toHaveBeenCalledWith("/child");
  });
  it("leads with the date a named baby still needs, as Today does, with the logs still there", async () => {
    setup([{ id: "kid", name: "Noa", revision: 1 }]);
    await mount();
    expect(order()[0]).toBe("Is Noa here yet?");
    expect(order()).toContain("Breastfeed");
    await act(async () => rows()[0].props.onPress());
    expect(scope.replace).toHaveBeenCalledWith({ pathname: "/child", params: { id: "kid" } });
  });
  it("with one baby, doesn't ask which", async () => {
    setup([newborn]);
    await mount();
    expect(renderer!.root.findAll((n) => String(n.type) === "ChildFilter")).toHaveLength(0);
    expect(texts()).toContain("Track");
  });
  it("with two babies, says whose log it is before and after", async () => {
    const second = { ...newborn, id: "two", name: "Kai" };
    setup([newborn, second], "two");
    await mount();
    expect(renderer!.root.findByType("ChildFilter" as any).props.only).toBe("two");
    expect(texts()).toContain("Track for Kai");
    expect(texts()).toContain("For Kai");
    await press("Diaper");
    expect(texts().join(" ")).toContain("For Kai");
    await press("Pee");
    expect(saves()[0].record.child_id).toBe("two");
    expect(scope.toast.mock.calls.at(-1)![0]).toBe("Saved: Pee, for Kai");
  });
  it("closes an open panel when the baby changes, so a tap can't land on the other", async () => {
    const second = { ...newborn, id: "two", name: "Kai" };
    const b = setup([newborn, second], "baby");
    await mount();
    await press("Breastfeed");
    expect(tile("Left")).toBeDefined();
    b.state = { ...b.state, selectedChild: "two" };
    await act(async () => renderer!.update(<Add />));
    expect(tile("Left")).toBeUndefined();
  });
  it("shows a running feed with its Switch and Done, and a sleep under way, as Today does", async () => {
    setup([newborn]);
    const at = new Date(now.getTime() - 60_000).toISOString();
    scope.care = [
      { id: "s", kind: "sleep", title: "Sleep", body: "", child_id: "baby", occurred_at: "2026-11-04T16:00:00.000Z", data: {}, revision: 1, created_at: "2026-11-04T16:00:00.000Z", updated_at: "2026-11-04T16:00:00.000Z" } as BabyRecord,
      { ...feedWrite("baby", "left", new Date(at)), revision: 1, created_at: at, updated_at: at } as unknown as BabyRecord,
    ];
    await mount();
    expect(tile("Sleeping")).toBeDefined();
    expect(tile("Feeding")).toBeDefined();
    expect(tile("Switch to Right")).toBeDefined();
    expect(tile("Done")).toBeDefined();
  });
  it("has the old timer card, where the block on feeding sends her", async () => {
    setup([newborn]);
    await mount();
    expect(renderer!.root.findAll((n) => String(n.type) === "LegacyTimer")).toHaveLength(1);
  });
  describe("from the independent review", () => {
    const open = (id: string, minutes: number, end?: string) => { const at = new Date(now.getTime() - minutes * 60_000).toISOString();
      return { id, kind: "sleep", child_id: "baby", title: "Sleep", body: "", occurred_at: at, data: end ? { end_at: end } : {}, revision: 1, created_at: at, updated_at: at } as BabyRecord; };
    it.each([false, true])("Undo after unmount and a baby switch deletes only the original record; synced=%s", async (synced) => {
      const b = setup([newborn, { ...newborn, id: "two", name: "Kai" }], "baby");
      b.online = false;
      await mount(); await press("Diaper"); await press("Pee");
      const original = saves()[0].record, first = original.id, undo = scope.toast.mock.calls.at(-1)![1].onPress;
      if (synced) b.state = { ...b.state, outbox: [], records: [{ ...original, revision: 8, created_at: now.toISOString(), updated_at: now.toISOString() }] as BabyRecord[] };
      act(() => renderer!.unmount()); renderer = undefined;
      b.state = { ...b.state, selectedChild: "two", records: [...b.state.records,
        { id: "newer", kind: "diaper", child_id: "two", title: "Diaper", body: "", occurred_at: now.toISOString(), data: { type: "wet" }, revision: 1, created_at: now.toISOString(), updated_at: now.toISOString() } as BabyRecord] };
      await undo();
      expect(b.records.map((r: BabyRecord) => r.id)).toEqual(["newer"]);
      if (synced) { expect(b.state.outbox.filter((m) => m.type === "delete").map((m: any) => m.record.id)).toEqual([first]); }
    });
    it("a double tap before the phone write resolves queues one diaper", async () => {
      const b = setup([newborn]); let release!: () => void;
      const wait = new Promise<void>((resolve) => { release = resolve; });
      b.queue = vi.fn(async (m: Mutation) => { await wait; b.state = { ...b.state, outbox: [...b.state.outbox, m] }; });
      await mount(); await press("Diaper");
      const onPress = tile("Pee")!.props.onPress;
      await act(async () => { onPress(); onPress(); await Promise.resolve(); });
      expect(b.queue).toHaveBeenCalledOnce();
      await act(async () => { release(); await wait; });
      expect(saves()).toHaveLength(1);
    });
    it("a hidden sleep and breast tracker can still finish from Add", async () => {
      const b = setup([newborn]);
      const at = new Date(now.getTime() - 60_000).toISOString(), sleep = open("s", 1);
      scope.care = [sleep, { ...feedWrite("baby", "left", new Date(at)), revision: 1, created_at: at, updated_at: at } as unknown as BabyRecord];
      b.state.records = scope.care;
      await mount();
      expect(tile("Done")).toBeDefined();
      await press("Sleeping"); await press("End");
      expect(saves().at(-1)!.record).toMatchObject({ id: "s", data: { end_at: expect.any(String) } });
    });
    it("a switched-off sleep and breast tracker can still finish from Add", async () => {
      const b = setup([{ ...newborn, details: { tracking: { sleep: false, breast: false } } }]);
      const at = new Date(now.getTime() - 60_000).toISOString();
      scope.care = [open("s", 1), { ...feedWrite("baby", "left", new Date(at)), revision: 1, created_at: at, updated_at: at } as unknown as BabyRecord];
      b.state.records = scope.care;
      await mount();
      expect(tile("Done")).toBeDefined();
      await press("Sleeping"); await press("End");
      expect(saves().at(-1)!.record).toMatchObject({ id: "s", data: { end_at: expect.any(String) } });
    });
    it("a sleep under way can still be ended from Add while expecting, when Sleep isn't one of her tiles", async () => {
      const b = setup([expected]), sleep = { ...open("s", 1), child_id: "due" };
      scope.care = [sleep]; b.state.records = scope.care;
      await mount();
      await press("Sleeping"); await press("End");
      expect(saves().at(-1)!.record).toMatchObject({ id: "s", data: { end_at: expect.any(String) } });
    });
    it("a form for her opens in its sheet for the baby on screen, which logs it on neither", async () => {
      setup([expected, newborn], "due");
      await mount(); await press("How I’m feeling");
      expect(scope.replace).toHaveBeenCalledWith({ pathname: "/log/[tracker]", params: { tracker: "feeling", child: "due" } });
    });
    it("a late-arriving sleep from another phone isn't stranded: both show as running, and End both clears them", async () => {
      const b = setup([newborn]); b.online = false;
      // Start stays exactly as it is offline: this phone can't know about the other's yet.
      await mount(); await press("Sleep"); await press("Start");
      expect(saves().map((m) => m.record.kind)).toEqual(["sleep"]);
      b.state = { ...b.state, records: [open("other-phone", 1)] }; scope.care = b.records;
      await act(async () => renderer!.update(<Add />));
      await press("Sleeping");
      expect(texts().join(" ")).toContain("2 sleeps running");
      expect(tile("Start")).toBeUndefined();
      await press("End both");
      scope.care = b.records;
      await act(async () => renderer!.update(<Add />));
      expect(b.records.filter((r: BabyRecord) => r.kind === "sleep" && !r.data.end_at)).toHaveLength(0);
      expect(tile("Sleeping")).toBeUndefined();
      expect(scope.toast.mock.calls.at(-1)![0]).toBe("Saved: 2 sleeps ended");
    });
    it("takes both back with one Undo", async () => {
      const b = setup([newborn]);
      scope.care = [open("a", 10), open("b", 60)]; b.state.records = scope.care;
      await mount(); await press("Sleeping"); await press("End both");
      await act(async () => { await scope.toast.mock.calls.at(-1)![1].onPress(); });
      expect(b.records.filter((r: BabyRecord) => r.kind === "sleep" && !r.data.end_at).map((r: BabyRecord) => r.id).sort()).toEqual(["a", "b"]);
    });
    it("starts a Done's Undo when its toast can show, after a slow write, and holds the Done that long, so Undo goes before the hold ends", async () => {
      const b = setup([newborn]), at = new Date(now.getTime() - 60_000).toISOString();
      scope.care = [{ ...feedWrite("baby", "left", new Date(at)), revision: 1, created_at: at, updated_at: at }];
      b.state.records = scope.care;
      let release!: () => void; const wait = new Promise<void>((resolve) => { release = resolve; });
      b.queue = vi.fn(async (m: Mutation) => { await wait; b.state = { ...b.state, outbox: [...b.state.outbox, m] }; });
      await mount();
      await act(async () => { tile("Done")!.props.onPress(); await Promise.resolve(); });
      // A second to persist locally: no toast exists until saving finishes, so Undo's 8 seconds start then.
      await act(async () => { vi.advanceTimersByTime(1000); release(); await wait; });
      const held = b.state.outbox.find((m) => m.type === "feed_action")! as Extract<Mutation, { type: "feed_action" }>;
      const action = scope.toast.mock.calls.at(-1)![1];
      expect(action.until).toBe(now.getTime() + 1000 + 8000);
      expect(Date.parse(held.hold_until!)).toBe(action.until + 500);
    });
    it("gives a plain save no expiry of its own", async () => {
      setup([newborn]);
      await mount(); await press("Diaper"); await press("Pee");
      expect(scope.toast.mock.calls.at(-1)![1].until).toBeUndefined();
      // A new log's Undo still works once it's sent, as a delete, so leaving the app leaves it.
      expect(scope.toast.mock.calls.at(-1)![1].held).toBe(false);
    });
    it("marks a Done's Undo as taking back a held change, so leaving the app takes that Undo away", async () => {
      const b = setup([newborn]), at = new Date(now.getTime() - 60_000).toISOString();
      scope.care = [{ ...feedWrite("baby", "left", new Date(at)), revision: 1, created_at: at, updated_at: at }];
      b.state.records = scope.care;
      await mount();
      await act(async () => { await tile("Done")!.props.onPress(); });
      expect(scope.toast.mock.calls.at(-1)![1]).toMatchObject({ label: "Undo", held: true });
    });
  });
});

it("an old pending save does not close the second baby's new panel, and still says it saved", async () => {
  const b = setup([newborn, { ...newborn, id: "two", name: "Kai" }], "baby");
  let release!: () => void; const wait = new Promise<void>((resolve) => { release = resolve; });
  b.queue = vi.fn(async (m: Mutation) => { await wait; b.state = { ...b.state, outbox: [...b.state.outbox, m] }; });
  await mount(); await press("Diaper");
  await act(async () => { tile("Pee")!.props.onPress(); await Promise.resolve(); });
  b.state = { ...b.state, selectedChild: "two" };
  await act(async () => renderer!.update(<Add />));
  await press("Breastfeed");
  expect(tile("Left")).toBeDefined();
  await act(async () => { release(); await wait; });
  expect(saves()[0].record.child_id).toBe("baby");
  expect(scope.back).not.toHaveBeenCalled();
  // The panel she opened for Kai is still open, and what saved for Mia still offers Undo.
  expect(tile("Left")).toBeDefined();
  expect(scope.toast.mock.calls.at(-1)![0]).toBe("Saved: Pee, for Mia");
});
it("doesn't navigate after the sheet has already gone", async () => {
  const b = setup([newborn]);
  let release!: () => void; const wait = new Promise<void>((resolve) => { release = resolve; });
  b.queue = vi.fn(async (m: Mutation) => { await wait; b.state = { ...b.state, outbox: [...b.state.outbox, m] }; });
  await mount(); await press("Diaper");
  await act(async () => { tile("Pee")!.props.onPress(); await Promise.resolve(); });
  act(() => renderer!.unmount()); renderer = undefined;
  await act(async () => { release(); await wait; });
  expect(scope.back).not.toHaveBeenCalled();
  expect(scope.toast.mock.calls.at(-1)![0]).toBe("Saved: Pee");
});
