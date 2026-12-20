import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type Child, type ChildDraft, type DeviceState, type Mutation } from "./models";
import { withPendingBirths } from "./outbox";

const f = vi.hoisted(() => ({
  params: {} as { id?: string; stage?: string; edit?: string; field?: string },
  back: vi.fn(), toast: vi.fn(), child: vi.fn(), request: vi.fn(), roster: vi.fn(), refreshProfiles: vi.fn(async () => true), refresh: vi.fn(async () => {}), alert: vi.fn(),
  children: [] as unknown[],
  generation: 3, commits: 0, spaces: undefined as unknown, commitError: undefined as Error | undefined,
  drafts: undefined as Record<string, unknown> | undefined,
  birthState: undefined as DeviceState | undefined,
  outbox: [] as Mutation[],
  contacts: undefined as object | undefined,
  growth: [] as unknown[], push: vi.fn(), read: true, careError: "",
}));
vi.mock("react-native", () => ({ Alert: { alert: f.alert }, AccessibilityInfo: { isScreenReaderEnabled: async () => false }, View: "View", Pressable: "Pressable", useWindowDimensions: () => ({ fontScale: 1, height: 844 }) }));
vi.mock("expo-router", () => ({ router: { back: f.back, push: f.push }, useLocalSearchParams: () => f.params }));
vi.mock("@/lib/today-care", () => ({ useTodayCare: () => ({ all: f.growth, read: f.read, error: f.careError }) }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "new-id" }));
const accountApi = { child: f.child, request: f.request, childRoster: f.roster, deleteChild: async () => undefined };
vi.mock("@/lib/context", () => ({ useBaby: () => f.birthState ? {
  state: f.birthState, api: accountApi, records: [], sync: vi.fn(),
  commit: async (update: (s: DeviceState) => DeviceState) => { f.birthState = update(f.birthState!); },
} : ({
  state: { bootstrap: { generation: f.generation, profile: { timezone: "Pacific/Guam" }, children: f.children, ...(f.contacts ? { contacts: f.contacts } : {}), ...(f.spaces ? { personal_space_id: "p", spaces: f.spaces } : {}) }, childDrafts: f.drafts, records: [], outbox: [] },
  latest: () => ({ bootstrap: { generation: f.generation, children: f.children, personal_space_id: "p", spaces: f.spaces }, outbox: f.outbox }),
  records: [], refresh: f.refresh, refreshProfiles: f.refreshProfiles,
  commit: async (update: (s: any) => any) => { if (f.commitError) throw f.commitError; f.commits++; f.drafts = update({ bootstrap: { generation: f.generation, children: f.children }, childDrafts: f.drafts }).childDrafts; },
  api: accountApi,
}) }));
vi.mock("../components/ui", () => ({
  Button: "Button", Chips: "Chips", Copy: "Copy", Field: "Field", Icon: "Icon", Notice: "Notice", Row: "Row", Screen: "Screen", Section: "Section",
  useToast: () => f.toast, useColors: () => ({}), tap: vi.fn(),
}));
vi.mock("@/components/ui", () => import("../components/ui"));
vi.mock("@/components/date-field", () => ({ DateField: "DateField" }));
vi.mock("@/components/time-field", () => ({ TimeField: "TimeField" }));
vi.mock("@/components/expecting-ask", () => ({ ExpectingProfile: "ExpectingProfile" }));
vi.mock("@/components/hospital-fields", () => ({ HospitalFields: "HospitalFields" }));
vi.mock("@/components/usual-bottle", () => import("../components/usual-bottle"));
vi.mock("../components/sheet", () => ({ Sheet: "Sheet", SheetProblem: "SheetProblem" }));
vi.mock("../components/quick-log", () => ({ AmountStepper: "AmountStepper" }));
vi.mock("@/components/stage-options", () => ({ StageOptions: "StageOptions" }));
vi.mock("@/components/baby-overview", () => ({ BabyOverview: "BabyOverview" }));
vi.mock("@/components/disclosure", () => import("../components/disclosure"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/api", () => import("./api"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/child-setup", () => import("./child-setup"));
import ChildEditor from "../app/child";
import Birth from "../app/birth";
import { UsualBottle } from "../components/usual-bottle";
import { OfflineAccount, type OfflineSession } from "./offline-account";
const reloadSaves = new Set<() => Promise<unknown>>();
const offlineSession: OfflineSession = { account: { instance: "i", userId: "u", sessionId: "s" }, end: async () => {}, settles: () => () => {},
  flushes: (save) => { reloadSaves.add(save); return () => { reloadSaves.delete(save); }; } };

import { ApiError } from "./api";

let view: ReactTestRenderer;
const open = async () => { await act(async () => { view = create(<ChildEditor />); }); };
const button = (title: string) => view.root.findAll((n) => (n.type as unknown) === "Button" && n.props.title === title);
const field = (label: string) => view.root.find((n) => (n.type as unknown) === "Field" && n.props.label === label);
const stages = () => view.root.find((n) => (n.type as unknown) === "StageOptions").props;
const choose = (stage: string) => act(async () => stages().onChoose(stage));
const type = (label: string, text: string) => act(async () => field(label).props.onChange(text));
const save = () => act(async () => { button("Save profile")[0].props.onPress(); for (let n = 0; n < 40; n++) await Promise.resolve(); });
const shown = (type: string) => view.root.findAll((n) => (n.type as unknown) === type).map((n) => n.props.children);
const saved = (extra: Partial<Child> = {}): Child => ({ id: "kid", name: "Mia", revision: 4, ...extra });

beforeEach(() => {
  vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: new Date("2026-11-05T00:00:00Z"), toFake: ["Date"] });
  f.params = {}; f.children = []; f.growth = []; f.read = true; f.careError = ""; f.drafts = undefined; f.contacts = undefined; f.generation = 3; f.commits = 0; vi.clearAllMocks();
  f.birthState = undefined; f.outbox = [];
  f.child.mockImplementation(async (write: Partial<Child>) => ({ revision: 1, ...write }));
});
afterEach(() => { act(() => view.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("asks the one question first, then shows the fields for that answer", async () => {
  await open();
  expect(view.root.findAll((n) => (n.type as unknown) === "Field")).toHaveLength(0);
  expect(button("Save profile")).toHaveLength(0);
  await choose("expecting");
  expect(field("Name or nickname")).toBeTruthy();
  expect(field("Weeks")).toBeTruthy();
  await choose("here");
  expect(view.root.findAll((n) => (n.type as unknown) === "Field" && n.props.label === "Weeks")).toHaveLength(0);
  expect(view.root.findAll((n) => (n.type as unknown) === "Field" && n.props.label === "Weight, lb")).toHaveLength(0);
});

it("opens on the choice Today made", async () => {
  f.params = { stage: "here" };
  await open();
  expect(stages().value).toBe("here");
  expect(field("Name or nickname")).toBeTruthy();
});

it.each([false, true])("adds an older sibling by name and birthday with optional birth details opened: %s", async (addTime) => {
  f.children = [saved({ birth_date: "2026-11-01", details: { feeding: "nursing" } })];
  await open();
  expect(stages().labels.here).toBe("Already born");
  await choose("here");
  const birthday = view.root.findByProps({ label: "Birthday" });
  expect(birthday.props.value).toBe("");
  await type("Name or nickname", "Juniper");
  await save();
  expect(shown("Notice").flat()).toContain("Choose their birthday.");
  expect(f.child).not.toHaveBeenCalled();
  await act(async () => birthday.props.onChange("2019-10-01"));
  expect(view.root.findAllByProps({ label: "Time of birth (optional)" })).toHaveLength(0);
  expect(view.root.findAllByProps({ label: "Due date" })).toHaveLength(0);
  if (addTime) {
    await act(async () => view.root.findByProps({ accessibilityLabel: "Birth details (optional)" }).props.onPress());
    await act(async () => view.root.findByProps({ label: "Time of birth (optional)" }).props.onChange("13:30"));
  }
  await save();
  expect(f.child).toHaveBeenCalledExactlyOnceWith({ id: "new-id", name: "Juniper", birth_date: "2019-10-01", due_date: null,
    ...(addTime ? { details: { birth_time: "13:30" } } : {}) }, 3);
});

it("can reopen, change and remove an optional birth time for a child under two added by birthday", async () => {
  await open();
  await choose("here");
  await type("Name or nickname", "Juniper");
  await act(async () => view.root.findByProps({ label: "Birthday" }).props.onChange("2026-06-01"));
  await act(async () => view.root.findByProps({ accessibilityLabel: "Birth details (optional)" }).props.onPress());
  await act(async () => view.root.findByProps({ label: "Time of birth (optional)" }).props.onChange("13:30"));
  await save();
  expect(f.child).toHaveBeenCalledExactlyOnceWith({
    id: "new-id", name: "Juniper", birth_date: "2026-06-01", due_date: null, details: { birth_time: "13:30" },
  }, 3);

  let child = await f.child.mock.results[0].value as Child;
  const editDetails = async () => {
    await act(async () => view.unmount());
    f.children = [child];
    f.params = { id: child.id, edit: "1" };
    await open();
  };
  const time = () => view.root.findByProps({ label: "Time of birth (optional)" });
  await editDetails();
  expect(time().props.value).toBe("13:30");
  expect(button("Remove the time")).toHaveLength(1);
  await act(async () => time().props.onChange("14:45"));
  await save();
  expect(f.child).toHaveBeenLastCalledWith({ id: "new-id", revision: 1, details: { birth_time: "14:45" } }, 3);

  const changed = await f.child.mock.results[1].value as Child;
  child = { ...child, ...changed };
  await editDetails();
  expect(time().props.value).toBe("14:45");
  await act(async () => button("Remove the time")[0].props.onPress());
  expect(time().props.value).toBeNull();
  await save();
  expect(f.child).toHaveBeenLastCalledWith({ id: "new-id", revision: 1, details: { birth_time: null } }, 3);
  const cleared = await f.child.mock.results[2].value as Child;
  child = { ...child, ...cleared };
  await editDetails();
  expect(button("Remove the time")).toHaveLength(0);
  expect(view.root.findAllByProps({ label: "Time of birth (optional)" })).toHaveLength(0);
});

it("shows the newborn's time in Edit details after Baby is here saves it", async () => {
  const juniper = saved({ name: "Juniper", due_date: "2026-11-05" });
  f.params = { id: juniper.id };
  f.birthState = { ...emptyState(), bootstrap: { generation: 3, ai_available: false, children: [juniper],
    profile: { timezone: "Pacific/Guam", ai_consent: false, display_name: "" } } };
  await act(async () => { view = create(<Birth />); });
  const time = () => view.root.findByProps({ label: "Time of birth (optional)" });
  await act(async () => time().props.onChange("07:30"));
  await act(async () => view.root.findByProps({ title: "Baby is here" }).props.footer.props.onPress());
  expect(f.birthState!.outbox).toMatchObject([{ type: "child_birth", details: { birth_time: "07:30" } }]);

  await act(async () => view.unmount());
  f.children = withPendingBirths(f.birthState!).bootstrap!.children;
  f.outbox = f.birthState!.outbox;
  f.birthState = undefined;
  f.params = { id: juniper.id, edit: "1" };
  await open();
  expect(time().props.value).toBe("07:30");
  expect(button("Remove the time")).toHaveLength(1);
  await act(async () => time().props.onChange("08:15"));
  await save();
  expect(f.child).not.toHaveBeenCalled();
  expect(shown("Notice").flat()).toContain("The birth time is still syncing. Try again after it’s synced. What you typed is kept.");

  f.outbox = [];
  await save();
  expect(f.child).toHaveBeenCalledExactlyOnceWith({ id: juniper.id, revision: juniper.revision, details: { birth_time: "08:15" } }, 3);
});

it.each([["Add a child", undefined, "Birthday"], ["Baby’s here", "here", "Birth date"]])(
  "%s shows the entered due date after switching to Already born, with a way to clear it before saving",
  async (_flow, stage, birthLabel) => {
    f.params = { stage };
    await open();
    await choose("expecting");
    await type("Name or nickname", "Juniper");
    await act(async () => view.root.findByProps({ label: "Due date" }).props.onChange("2026-11-12"));
    await choose("here");
    await act(async () => view.root.findByProps({ label: birthLabel }).props.onChange("2026-11-01"));
    const dueDate = view.root.findByProps({ label: "Due date" });
    expect(dueDate.props.value).toBe("2026-11-12");
    await act(async () => dueDate.props.onChange(""));
    await save();
    expect(f.child).toHaveBeenCalledExactlyOnceWith({ id: "new-id", name: "Juniper", birth_date: "2026-11-01", due_date: null }, 3);
  },
);

it("saves expecting with only a name and goes back", async () => {
  f.params = { stage: "expecting" };
  await open();
  await save();
  expect(shown("Notice").flat()).toEqual(["Enter a name or nickname. You can change it later."]);
  expect(f.child).not.toHaveBeenCalled();
  await type("Name or nickname", "Mia");
  await save();
  expect(f.child).toHaveBeenCalledWith({ id: "new-id", name: "Mia", birth_date: null, due_date: null }, 3);
  expect(f.back).toHaveBeenCalledOnce();
  expect(f.toast).toHaveBeenCalledWith("Profile saved.");
});

it("clears a problem as soon as she changes something", async () => {
  f.params = { stage: "expecting" };
  await open();
  await save();
  expect(shown("Notice").flat()).toHaveLength(1);
  await type("Name or nickname", "M");
  expect(shown("Notice").flat()).toHaveLength(0);
});

it("says when a saved birth date came from today", async () => {
  f.params = { stage: "here" };
  await open();
  await type("Name or nickname", "Mia");
  await save();
  expect(f.child.mock.calls[0][0].birth_date).toBe("2026-11-05");
  expect(f.toast).toHaveBeenCalledWith("Birth date set to today. You can change it in Settings.");
});

it("shows how far along back as a date, in the profile's day", async () => {
  f.params = { stage: "expecting" };
  await open();
  await type("Weeks", "35");
  expect(shown("Copy").flat()).toContain("Due Thursday, December 10, 2026");
  await type("Name or nickname", "Mia");
  await save();
  expect(f.child.mock.calls[0][0].due_date).toBe("2026-12-10");
});

it("offline: says so, stays on the form, keeps what she typed, and saves on the next try", async () => {
  f.params = { stage: "expecting" };
  f.child.mockRejectedValueOnce(new ApiError("Could not connect. You’re offline. Your work is saved on this phone and can retry when you reconnect.", 0));
  await open();
  await type("Name or nickname", "Mia");
  await type("Weeks", "35");
  await save();
  expect(shown("Notice").flat()).toEqual(["You’re offline, so this isn’t saved yet. What you typed is still here. Try again when you’re connected."]);
  expect(f.back).not.toHaveBeenCalled();
  expect(field("Name or nickname").props.value).toBe("Mia");
  expect(field("Weeks").props.value).toBe("35");
  await save();
  expect(f.child).toHaveBeenLastCalledWith({ id: "new-id", name: "Mia", birth_date: null, due_date: "2026-12-10" }, 3);
  expect(f.back).toHaveBeenCalledOnce();
});

it("a first save that landed with its answer lost becomes an edit of only what she touched since", async () => {
  f.params = { stage: "expecting" };
  f.child.mockRejectedValueOnce(new ApiError("offline", 0));
  await open();
  await type("Name or nickname", "Mia");
  await save();
  await type("Name or nickname", "Mia Rose");
  f.child.mockRejectedValueOnce(new ApiError("x", 409));
  f.request.mockResolvedValue({ items: [saved({ id: "new-id", name: "Mia", revision: 1 })] });
  await save();
  expect(f.request).toHaveBeenCalledWith("/children");
  expect(f.child).toHaveBeenLastCalledWith({ id: "new-id", name: "Mia Rose", revision: 1 }, 3);
  expect(f.back).toHaveBeenCalledOnce();
});

it("edits on the same screen: Baby's here on an expecting profile keeps the due date", async () => {
  const child = saved({ due_date: "2026-12-10", details: { sex: "girl" } });
  f.children = [child]; f.params = { edit: "1", id: "kid" };
  await open();
  expect(stages().value).toBe("expecting");
  expect(field("Name or nickname").props.value).toBe("Mia");
  await choose("here");
  await save();
  expect(f.child).toHaveBeenCalledWith({ id: "kid", birth_date: "2026-11-05", revision: 4 }, 3);
});

it("opens saved details instead of hiding them, and re-reads the profile after a conflict", async () => {
  const child = saved({ birth_date: "2026-11-01", details: { weight_at_birth_g: 3402, feeding: "both", tracking: { diaper: false } } });
  f.children = [child]; f.params = { edit: "1", id: "kid" };
  f.child.mockRejectedValueOnce(new ApiError("x", 409));
  await open();
  expect([field("Weight, lb").props.value, field("and oz").props.value]).toEqual(["7", "8"]);
  await type("Name or nickname", "Mia Rose");
  await save();
  expect(f.child.mock.calls[0][0]).toEqual({ id: "kid", name: "Mia Rose", revision: 4 });
  expect(f.refresh).toHaveBeenCalledOnce();
  expect(shown("Notice").flat()).toEqual(["This profile changed on another phone. Check it, then save again."]);
  expect(field("Name or nickname").props.value).toBe("Mia Rose");
});

describe("opened from a row on the baby's page", () => {
  const born = (details = {}) => saved({ name: "Bean", birth_date: "2026-11-01", details });
  const bottleSheet = () => view.root.find((n) => String(n.type) === "Sheet" && n.props.title === "Usual formula bottle");
  const feeding = () => view.root.findAll((n) => String(n.type) === "Chips" && n.props.label === "How are you feeding");
  const layout = () => act(async () => {
    for (const spot of view.root.findAll((n) => String(n.type) === "View" && !!n.props.onLayout)) spot.props.onLayout();
  });
  /** The page's scroller, and every field she might land on drawn this far down the page. */
  async function land(child: Child, field?: string, y = 900) {
    f.children = [child]; f.params = { edit: "1", id: "kid", ...(field ? { field } : {}) };
    const scrollTo = vi.fn(), measureLayout = vi.fn((_to: unknown, done: (x: number, y: number, width: number, height: number) => void) => done(0, y, 390, 60));
    await act(async () => { view = create(<ChildEditor />, { createNodeMock: () => ({ measureLayout }) }); });
    view.root.find((n) => (n.type as unknown) === "Screen").props.scrollRef.current = { getInnerViewRef: () => ({}), scrollTo };
    await layout();
    return { scrollTo, measureLayout };
  }
  it("opens the bottle sheet once and keeps it closed after toggling the stage", async () => {
    await land(born(), "bottle");
    expect(bottleSheet().props.visible).toBe(true);
    await act(async () => button("Cancel")[0].props.onPress());
    expect(bottleSheet().props.visible).toBe(false);
    await choose("expecting");
    expect(view.root.findAllByType(UsualBottle)).toHaveLength(0);
    await choose("here");
    expect(bottleSheet().props.visible).toBe(false);
  });
  it("lands on feeding once, even after More details is collapsed and reopened", async () => {
    const { scrollTo } = await land(born(), "feeding");
    expect(feeding()).toHaveLength(1);
    expect(scrollTo.mock.calls).toEqual([[{ y: 900 - 120, animated: false }]]);
    expect(bottleSheet().props.visible).toBe(false);
    const toggle = view.root.findByProps({ accessibilityLabel: "Add more details" });
    await act(async () => toggle.props.onPress());
    expect(feeding()).toHaveLength(0);
    await act(async () => toggle.props.onPress());
    expect(feeding()).toHaveLength(1);
    await layout();
    expect(scrollTo).toHaveBeenCalledOnce();
  });
  it("leaves an already-visible field where it is", async () => {
    const { scrollTo, measureLayout } = await land(born(), "sex", 520);
    expect(measureLayout).toHaveBeenCalledOnce();
    expect(scrollTo).not.toHaveBeenCalled();
  });
  it("lands on weeks at birth and on a born baby's due date", async () => {
    expect((await land(born(), "weeks")).scrollTo).toHaveBeenCalledOnce();
    act(() => view.unmount());
    expect((await land(born(), "due")).scrollTo).not.toHaveBeenCalled();
    act(() => view.unmount());
    expect((await land({ ...born(), due_date: "2026-11-04" }, "due")).scrollTo).toHaveBeenCalledOnce();
  });
  it("waits for the birth-day Growth read before landing, so boxes drawn above it can't move it after", async () => {
    f.read = false;
    const { scrollTo, measureLayout } = await land(born(), "weeks");
    expect(measureLayout).not.toHaveBeenCalled();
    expect(view.root.findAll((n) => (n.type as unknown) === "Field" && n.props.label === "Weight, lb")).toHaveLength(0);
    f.read = true;
    await act(async () => { view.update(<ChildEditor />); });
    expect(field("Weight, lb")).toBeTruthy();
    expect(measureLayout).toHaveBeenCalledOnce();
    expect(scrollTo).toHaveBeenCalledOnce();
    await layout();
    expect(scrollTo).toHaveBeenCalledOnce();
  });
  it("drops a landing still waiting on the birth-day read once she starts typing", async () => {
    f.read = false;
    const { scrollTo, measureLayout } = await land(born(), "weeks");
    await type("Name or nickname", "Bean Rose");
    f.read = true;
    await act(async () => { view.update(<ChildEditor />); });
    await layout();
    expect(measureLayout).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
  });
  it("opened as before, with no field, never moves the page", async () => {
    expect((await land(born({ feeding: "both" }))).scrollTo).not.toHaveBeenCalled();
  });
});

it("has no baby's doctor boxes, which People to call holds now, and a save leaves a doctor saved here as it was", async () => {
  // Help, the fever line and older builds still read it.
  f.contacts = {}; f.children = [saved({ birth_date: "2026-11-01", details: { doctor: { name: "Dr. Lee", phone: "671-555-0102" } } })]; f.params = { edit: "1", id: "kid" };
  await open();
  const labels = view.root.findAll((n) => (n.type as unknown) === "Field").map((n) => n.props.label);
  expect(labels).not.toContain("Phone");
  expect(JSON.stringify(view.toJSON())).not.toMatch(/Baby’s doctor|Dr\. Lee|671-555-0102/);
  await type("Name or nickname", "Mia Rose");
  await save();
  expect(f.child.mock.calls[0][0]).toEqual({ id: "kid", name: "Mia Rose", revision: 4 });
});

describe("a new baby in a family is checked against the family's babies first (#1204)", () => {
  const family = [{ id: "p", kind: "personal", role: "parent", generation: 3, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 5, access_version: 1 }];
  const proof = (n: number) => String(n).repeat(64);
  const list = (n: number, items: Child[] = [], open = true) => ({ space_id: "f", generation: 5, roster: proof(n), items, create_enabled: open });
  const bean = { id: "bean", name: "Bean", birth_date: "2026-11-05", revision: 1, space_id: "f", generation: 5 };
  const addButton = () => view.root.findAll((n) => (n.type as unknown) === "Button" && /as a new baby$/.test(n.props.title));
  const add = () => act(async () => { addButton()[0].props.onPress(); for (let n = 0; n < 40; n++) await Promise.resolve(); });
  const rows = () => view.root.findAll((n) => (n.type as unknown) === "Row").map((n) => n.props);
  const text = () => JSON.stringify(view.toJSON());
  const refused = (code: string) => new ApiError("x", 409, false, undefined, code);
  const ready = async (name = "Bean") => {
    f.spaces = family; f.params = { stage: "here" };
    await open();
    await type("Name or nickname", name);
  };
  const reset = () => {
    vi.clearAllMocks(); f.roster.mockReset(); f.child.mockReset(); f.drafts = undefined;
    f.child.mockImplementation(async (write: Partial<Child>) => ({ revision: 1, ...write }));
  };
  beforeEach(reset);
  afterEach(() => { f.spaces = undefined; });

  it("shows the family's babies on Save, writes nothing, and adds only on her tap, with that list's proof", async () => {
    f.roster.mockResolvedValueOnce(list(1));
    await ready();
    const where = view.root.findAll((n) => (n.type as unknown) === "Button").map((n) => n.props.title).indexOf("Save profile");
    await save();
    expect(f.roster).toHaveBeenCalledWith("f");
    expect(f.child).not.toHaveBeenCalled();
    expect(text()).toMatch(/No babies in your family yet/);
    // Save stays where it was: the list opens under it.
    expect(view.root.findAll((n) => (n.type as unknown) === "Button").map((n) => n.props.title).indexOf("Save profile")).toBe(where);
    expect(addButton()[0].props.title).toBe("Add Bean as a new baby");
    await add();
    expect(f.child).toHaveBeenCalledOnce();
    expect(f.child).toHaveBeenCalledWith({ id: "new-id", name: "Bean", birth_date: "2026-11-05", due_date: null }, { generation: 5, space_id: "f" }, proof(1));
    expect(f.back).toHaveBeenCalledOnce();
  });

  it("saved second: keeps the draft, never reads the list again by itself, and asks her to check it, in both save orders", async () => {
    // This phone's save lands first in the first pass, and second, behind the other parent's, in the next.
    for (const second of [false, true]) {
      reset();
      f.roster.mockResolvedValueOnce(list(1)).mockResolvedValueOnce(list(2, [bean]));
      if (second) {
        f.child.mockRejectedValueOnce(refused("roster_changed"));
        f.refreshProfiles.mockImplementationOnce(async () => { f.children = [bean, { ...bean, id: "personal", space_id: "p", name: "Private" }]; return true; });
      }
      await ready("Peanut");
      await save();
      await add();
      if (!second) {
        expect(f.child).toHaveBeenCalledOnce();
        expect(f.back).toHaveBeenCalledOnce();
        act(() => view.unmount());
        continue;
      }
      expect(f.back).not.toHaveBeenCalled();
      expect(f.request).not.toHaveBeenCalled();
      expect(f.roster).toHaveBeenCalledOnce();
      expect(f.refreshProfiles).toHaveBeenCalledOnce();
      expect(rows().map(row => row.title)).toEqual(["Bean"]);
      expect(shown("Notice").flat()).toEqual(["Your family’s babies changed on another phone. What you typed is kept. Tap Save profile to check them again."]);
      expect(field("Name or nickname").props.value).toBe("Peanut");
      expect(addButton()).toEqual([]);
      await act(async () => { for (let n = 0; n < 40; n++) await Promise.resolve(); });
      expect(f.drafts?.new).toMatchObject({ creation_id: "new-id", attempted: true });
      expect((f.drafts?.new as ChildDraft | undefined)?.roster).toBeUndefined();
      // Her next Save reads the family afresh and still writes nothing until she taps.
      await save();
      expect(f.roster).toHaveBeenCalledTimes(2);
      expect(f.child).toHaveBeenCalledOnce();
      expect(rows().map((row) => row.title)).toEqual(["Bean"]);
      await add();
      expect(f.child).toHaveBeenLastCalledWith(expect.objectContaining({ id: "new-id", name: "Peanut" }), { generation: 5, space_id: "f" }, proof(2));
      expect(f.back).toHaveBeenCalledOnce();
    }
  });

  it("waits for the same conflict refresh after reopening Add", async () => {
    let finish!: (merged: boolean) => void;
    f.refreshProfiles.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
    f.roster.mockResolvedValueOnce(list(1)).mockResolvedValueOnce(list(2, [bean]));
    f.child.mockRejectedValueOnce(refused("roster_changed"));
    await ready("Peanut");
    await save();
    await add();
    act(() => view.unmount());
    await open();
    await save();
    expect(f.roster).toHaveBeenCalledOnce();
    await act(async () => { f.children = [bean]; finish(true); });
    expect(f.roster).toHaveBeenCalledTimes(2);
    await add();
    expect(f.child).toHaveBeenCalledTimes(2);
    expect(f.back).toHaveBeenCalledOnce();
  });

  it.each([true, false])("shows a newer sync even when the conflict refresh loses the race (sync first %s)", async first => {
    let finish!: (merged: boolean) => void;
    f.refreshProfiles.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
    f.roster.mockResolvedValueOnce(list(1));
    f.child.mockRejectedValueOnce(refused("roster_changed"));
    await ready("Peanut");
    await save();
    await add();
    const sync = async () => act(async () => { f.children = [bean]; view.update(<ChildEditor />); });
    if (first) await sync();
    await act(async () => finish(false));
    if (!first) {
      expect(JSON.stringify(view.toJSON())).not.toContain("No babies in your family yet.");
      await sync();
    }
    expect(rows().map(row => row.title)).toEqual(["Bean"]);
    expect(addButton()).toEqual([]);
    expect(f.roster).toHaveBeenCalledOnce();
    expect(f.child).toHaveBeenCalledOnce();
    expect(f.drafts?.new).toMatchObject({ creation_id: "new-id", attempted: true });
    expect((f.drafts?.new as ChildDraft | undefined)?.roster).toBeUndefined();
  });

  it("keeps a discarded draft reset when the conflict refresh finishes", async () => {
    let finish!: (merged: boolean) => void;
    f.refreshProfiles.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
    f.roster.mockResolvedValueOnce(list(1));
    f.child.mockRejectedValueOnce(refused("roster_changed"));
    await ready("Peanut");
    await save();
    await add();
    await act(async () => button("Discard what you typed")[0].props.onPress());
    await act(async () => f.alert.mock.lastCall![2][1].onPress());
    await act(async () => { f.children = [bean]; finish(true); });
    expect(rows()).toEqual([]);
    expect(field("Name or nickname").props.value).toBe("");
    expect(f.drafts?.new).toBeUndefined();
    expect(f.roster).toHaveBeenCalledOnce();
    expect(f.child).toHaveBeenCalledOnce();
  });

  it("finishes the conflict refresh before a parent can review and retry", async () => {
    let finish!: (merged: boolean) => void;
    f.refreshProfiles.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
    f.roster.mockResolvedValueOnce(list(1)).mockResolvedValueOnce(list(2, [bean]));
    f.child.mockRejectedValueOnce(refused("roster_changed"));
    await ready("Peanut");
    await save();
    await add();
    await save();
    expect(f.roster).toHaveBeenCalledOnce();
    expect(f.child).toHaveBeenCalledOnce();
    expect(f.drafts?.new).toMatchObject({ creation_id: "new-id", attempted: true });
    await act(async () => { f.children = [bean]; finish(true); });
    await save();
    await add();
    expect(f.child).toHaveBeenCalledTimes(2);
    expect(f.back).toHaveBeenCalledOnce();
  });

  it("an older phone's refusal (no list sent) asks for the same check, and is never turned into an edit", async () => {
    f.roster.mockResolvedValueOnce(list(1));
    f.child.mockRejectedValueOnce(refused("roster_review_required"));
    await ready();
    await save();
    await add();
    expect(f.request).not.toHaveBeenCalled();
    expect(f.child).toHaveBeenCalledOnce();
    expect(shown("Notice").flat()[0]).toMatch(/Tap Save profile to check them again/);
  });

  it("lets her add a different baby with the same name and birthday, pointing out the look-alike and merging nothing", async () => {
    f.roster.mockResolvedValueOnce(list(1, [bean]));
    await ready("bean ");
    await save();
    expect(shown("Notice").flat()).toEqual(["Bean is already in your family with these details. Open their profile above, or add a new baby only if this is a different child."]);
    await add();
    expect(f.child).toHaveBeenCalledWith(expect.objectContaining({ id: "new-id", name: "bean", birth_date: "2026-11-05" }), { generation: 5, space_id: "f" }, proof(1));
  });

  it("opens a baby already there on their own profile, and keeps what she typed", async () => {
    f.roster.mockResolvedValueOnce(list(1, [bean]));
    await ready();
    await save();
    f.refreshProfiles.mockImplementationOnce(async () => { f.children = [bean]; return true; });
    await act(async () => rows()[0].onPress());
    expect(f.refreshProfiles).toHaveBeenCalledOnce();
    expect(f.push).toHaveBeenCalledWith({ pathname: "/child", params: { id: "bean" } });
    // Leaving, or a reload, keeps the draft on its own route.
    act(() => view.unmount());
    await act(async () => { for (let n = 0; n < 40; n++) await Promise.resolve(); });
    expect((f.drafts?.new as ChildDraft | undefined)?.form.name).toBe("Bean");
    expect(f.child).not.toHaveBeenCalled();
    f.params = { id: "bean" };
    await open();
    expect(view.root.findByType("BabyOverview" as never).props.child.id).toBe("bean");
    act(() => view.unmount());
    f.params = {};
    await open();
    expect(field("Name or nickname").props.value).toBe("Bean");
  });

  it("keeps a listed profile openable after a failed refresh", async () => {
    f.roster.mockResolvedValueOnce(list(1, [bean]));
    await ready();
    await save();
    f.refreshProfiles.mockRejectedValueOnce(new ApiError("offline", 0));
    await act(async () => rows()[0].onPress());
    expect(text()).toContain("Couldn’t refresh the family");
    expect(f.push).not.toHaveBeenCalled();
    expect(field("Name or nickname").props.value).toBe("Bean");
    f.refreshProfiles.mockImplementationOnce(async () => { f.children = [bean]; return true; });
    await act(async () => rows()[0].onPress());
    expect(f.push).toHaveBeenCalledWith({ pathname: "/child", params: { id: "bean" } });
  });

  it("requires a new review when Today changes the stage of an offline draft", async () => {
    f.roster.mockResolvedValueOnce(list(1)).mockResolvedValueOnce(list(2));
    f.child.mockRejectedValueOnce(new ApiError("offline", 0));
    await ready();
    await save();
    await add();
    act(() => view.unmount());
    f.params = { stage: "expecting" };
    await open();
    await save();
    expect(f.child).toHaveBeenCalledOnce();
    expect(f.roster).toHaveBeenCalledTimes(2);
    await add();
    expect(f.child).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Bean", birth_date: null }), expect.anything(), proof(2));
  });

  it("stays on the draft if the listed profile disappeared during refresh", async () => {
    f.roster.mockResolvedValueOnce(list(1, [bean]));
    await ready();
    await save();
    await act(async () => rows()[0].onPress());
    expect(f.push).not.toHaveBeenCalled();
    expect(text()).toContain("This profile isn’t available");
  });

  it("fails closed when the API doesn't open the add, or answers without saying", async () => {
    for (const answer of [list(1, [], false), { ...list(1), create_enabled: undefined }]) {
      reset();
      f.roster.mockResolvedValueOnce(answer);
      await ready();
      await save();
      expect(addButton()).toEqual([]);
      expect(shown("Notice").flat()).toEqual(["Adding a baby to your family isn’t open on this phone yet. What you typed is kept here."]);
      expect(f.child).not.toHaveBeenCalled();
      act(() => view.unmount());
    }
    await open();
  });

  it("stale access: a list for another generation or family, or a refused read, shows nothing to add", async () => {
    for (const answer of [{ ...list(1), generation: 4 }, { ...list(1), space_id: "g" }, { ...list(1), roster: "x" }]) {
      reset();
      f.roster.mockResolvedValueOnce(answer);
      await ready();
      await save();
      expect(addButton()).toEqual([]);
      expect(shown("Notice").flat()).toEqual(["Your family changed. Sync, then try again. What you typed is kept."]);
      act(() => view.unmount());
    }
    reset();
    f.roster.mockRejectedValueOnce(new ApiError("This action is unavailable.", 403));
    await ready();
    await save();
    expect(addButton()).toEqual([]);
    expect(shown("Notice").flat()).toEqual(["Couldn’t check your family’s babies. What you typed is kept. Try again."]);
    expect(f.child).not.toHaveBeenCalled();
  });

  it("offline: keeps the list she confirmed with the draft and sends the same one when she's back, without reading it again", async () => {
    f.roster.mockResolvedValueOnce(list(1));
    f.child.mockRejectedValueOnce(new ApiError("offline", 0));
    await ready();
    await save();
    await add();
    await act(async () => { for (let n = 0; n < 40; n++) await Promise.resolve(); });
    expect((f.drafts?.new as ChildDraft | undefined)?.roster).toEqual({ space_id: "f", generation: 5, roster: proof(1) });
    act(() => view.unmount());
    vi.setSystemTime(new Date("2026-11-06T00:00:00Z"));
    await open();
    expect(field("Name or nickname").props.value).toBe("Bean");
    await save();
    expect(f.child.mock.calls[1][0]).toEqual(f.child.mock.calls[0][0]);
    expect(f.roster).toHaveBeenCalledOnce();
    expect(f.child).toHaveBeenLastCalledWith(expect.objectContaining({ id: "new-id", name: "Bean" }), { generation: 5, space_id: "f" }, proof(1));
    expect(f.back).toHaveBeenCalledOnce();
  });

  it("a list from before the family's generation changed is put away, and adds nothing", async () => {
    f.roster.mockResolvedValueOnce(list(1)).mockResolvedValueOnce({ ...list(2), generation: 6 });
    await ready();
    await save();
    expect(addButton()).toHaveLength(1);
    f.spaces = [family[0], { ...family[1], generation: 6 }];
    await act(async () => { view.update(<ChildEditor />); });
    expect(addButton()).toEqual([]);
    await save();
    expect(f.roster).toHaveBeenCalledTimes(2);
    await add();
    expect(f.child).toHaveBeenCalledOnce();
    expect(f.child).toHaveBeenCalledWith(expect.objectContaining({ id: "new-id" }), { generation: 6, space_id: "f" }, proof(2));
  });

  it("offline while reading the family: says so and keeps the draft", async () => {
    f.roster.mockRejectedValueOnce(new ApiError("offline", 0));
    await ready();
    await save();
    expect(shown("Notice").flat()).toEqual(["You’re offline, so this isn’t saved yet. What you typed is still here. Try again when you’re connected."]);
    expect(f.child).not.toHaveBeenCalled();
  });

  it("changing the name after confirming asks her to check the family again", async () => {
    f.roster.mockResolvedValueOnce(list(1)).mockResolvedValueOnce(list(1));
    f.child.mockRejectedValueOnce(new ApiError("offline", 0));
    await ready();
    await save();
    await add();
    await type("Name or nickname", "Bean Two");
    await save();
    expect(f.roster).toHaveBeenCalledTimes(2);
    expect(f.child).toHaveBeenCalledOnce();
  });

  it("a confirmed list for another family, or a legacy draft with none, needs a fresh review", async () => {
    const draft = { form: { stage: "here", name: "Bean", birth: "2026-11-05", due: "", weeks: "", days: "", sex: "", unit: "imperial", grams: null, lb: "", oz: "", kg: "", cm: null, length: "", weeksAtBirth: "", feeding: "", doctorName: "", doctorPhone: "" },
      touched: ["stage", "name"], attempted: false, since: [], creation_id: "old-id", generation: 3 };
    for (const roster of [{ space_id: "g", generation: 5, roster: proof(9) }, { space_id: "f", generation: 4, roster: proof(9) }, undefined]) {
      reset();
      f.roster.mockResolvedValueOnce(list(1));
      f.spaces = family; f.params = { stage: "here" }; f.drafts = { new: { ...draft, ...(roster ? { roster } : {}) } };
      await open();
      await save();
      expect(f.roster).toHaveBeenCalledOnce();
      expect(f.child).not.toHaveBeenCalled();
      await add();
      expect(f.child).toHaveBeenCalledWith(expect.objectContaining({ id: "old-id", name: "Bean" }), { generation: 5, space_id: "f" }, proof(1));
      act(() => view.unmount());
    }
    await open();
  });

  it("an upgraded phone's earlier save that landed finishes as the same baby, even with the add closed", async () => {
    // Build 88 tried this create, and its answer was lost. After the upgrade, the family list has it by its id.
    const draft = { form: { stage: "expecting", name: "Mia", birth: "", due: "", weeks: "", days: "", sex: "", unit: "imperial", grams: null, lb: "", oz: "", kg: "", cm: null, length: "", weeksAtBirth: "", feeding: "", doctorName: "", doctorPhone: "" },
      touched: ["stage", "name"], attempted: true, since: [], creation_id: "old-id", generation: 3 };
    f.spaces = family; f.params = { stage: "expecting" }; f.drafts = { new: draft };
    f.roster.mockResolvedValueOnce(list(3, [{ id: "old-id", name: "Mia", revision: 1, space_id: "f", generation: 5 }], false));
    await open();
    await save();
    expect(rows().map((row) => row.detail)).toEqual(["Saved from this phone"]);
    expect(addButton()).toEqual([]);
    await act(async () => { button("Finish saving")[0].props.onPress(); for (let n = 0; n < 40; n++) await Promise.resolve(); });
    // The identical replay: the server answers with the row it already has.
    expect(f.child).toHaveBeenCalledWith({ id: "old-id", name: "Mia", birth_date: null, due_date: null }, { generation: 5, space_id: "f" }, proof(3));
    expect(f.back).toHaveBeenCalledOnce();
  });

  it("never patches yesterday's landed birth date after upgrading and retrying offline", async () => {
    const landed = { ...bean, id: "old-id", birth_date: "2026-11-04" };
    f.spaces = family;
    f.drafts = { new: { form: { stage: "here", name: "Bean", birth: "", due: "", unit: "imperial" },
      touched: ["stage", "name"], attempted: true, since: [], creation_id: landed.id, generation: 3 } };
    f.roster.mockResolvedValueOnce(list(1, [landed]));
    f.child.mockRejectedValueOnce(new ApiError("offline", 0)).mockRejectedValueOnce(new ApiError("conflict", 409));
    f.request.mockResolvedValueOnce({ items: [landed] });
    await open();
    await save();
    await act(async () => { button("Finish saving")[0].props.onPress(); });
    act(() => view.unmount());
    await open();
    await save();
    expect(f.request).toHaveBeenCalledWith("/children");
    expect(f.child).toHaveBeenCalledTimes(2);
    expect(f.back).toHaveBeenCalledOnce();
  });

  it("personal creates and ordinary edits never read the family", async () => {
    f.spaces = [family[0]]; f.params = { stage: "expecting" };
    await open();
    await type("Name or nickname", "Mia");
    await save();
    expect(f.child).toHaveBeenCalledWith({ id: "new-id", name: "Mia", birth_date: null, due_date: null }, { generation: 3, space_id: "p" });
    act(() => view.unmount());
    reset();
    f.spaces = family; f.children = [bean]; f.params = { edit: "1", id: "bean" };
    await open();
    await type("Name or nickname", "Bean Rose");
    await save();
    expect(f.roster).not.toHaveBeenCalled();
    expect(f.child).toHaveBeenCalledWith({ id: "bean", name: "Bean Rose", revision: 1 }, { generation: 5, space_id: "f" });
    f.children = [];
  });
});

describe("a draft from a build that still had the baby's doctor boxes", () => {
  const doctor = { name: "Dr. Lee", phone: "671-555-0102" };
  // What that build kept: the doctor boxes touched (one cleared, one stale), not saved yet.
  const legacy = (child: Child, extra: object = {}) => ({ ...noEditsFor(child), touched: ["doctorName", "doctorPhone"], form: { ...noEditsFor(child).form, doctorName: "", doctorPhone: "671-555-0000" },
    creation_id: "old-id", generation: 3, ...extra });
  const noEditsFor = (child: Child) => ({ form: { stage: "here", name: child.name, birth: child.birth_date ?? "", due: "", weeks: "", days: "", sex: "", unit: "imperial", grams: null, lb: "", oz: "", kg: "", cm: null, length: "", weeksAtBirth: "", feeding: "", doctorName: "", doctorPhone: "" }, touched: [] as string[], attempted: false, since: [] as string[] });
  it("after the upgrade, a rename sends just the name, so the saved doctor stays as it was", async () => {
    const child = saved({ birth_date: "2026-11-01", details: { doctor } });
    f.children = [child]; f.params = { edit: "1", id: "kid" }; f.drafts = { kid: legacy(child) };
    await open();
    await type("Name or nickname", "Mia Rose");
    await save();
    expect(f.child).toHaveBeenCalledTimes(1);
    expect(f.child.mock.calls[0][0]).toEqual({ id: "kid", name: "Mia Rose", revision: 4 });
  });
  it("with only the doctor touched, sends nothing at all", async () => {
    const child = saved({ birth_date: "2026-11-01", details: { doctor } });
    f.children = [child]; f.params = { edit: "1", id: "kid" }; f.drafts = { kid: legacy(child) };
    await open();
    await save();
    expect(f.child).not.toHaveBeenCalled();
    expect(f.back).toHaveBeenCalled();
  });
  it("a lost create's retry leaves the doctor out of what it still owes", async () => {
    f.params = { stage: "here" };
    f.drafts = { new: { ...legacy(saved({ name: "Mia" })), touched: ["stage", "name", "doctorName", "doctorPhone"], attempted: true, since: ["doctorName", "doctorPhone"], creation_id: "new-id" } };
    f.child.mockRejectedValueOnce(new ApiError("x", 409));
    f.request.mockResolvedValue({ items: [saved({ id: "new-id", name: "Mia", revision: 1, details: { doctor } })] });
    await open();
    await save();
    // The create itself carries no doctor, and with nothing else owed the landed profile is kept as it is, its doctor included.
    expect(f.child.mock.calls[0][0].details?.doctor).toBeUndefined();
    expect(f.request).toHaveBeenCalledWith("/children");
    expect(f.child).toHaveBeenCalledTimes(1);
    expect(f.back).toHaveBeenCalled();
  });
});

describe("when another phone changed the profile", () => {
  const retryAfter = async (before: Child, after: Child, edit: () => Promise<void>) => {
    f.children = [before]; f.params = { edit: "1", id: before.id };
    f.child.mockRejectedValueOnce(new ApiError("x", 409));
    f.refresh.mockImplementationOnce(async () => { f.children = [after]; });
    await open();
    await edit();
    await save();
    await act(async () => { view.update(<ChildEditor />); });
    expect(shown("Notice").flat()).toEqual(["This profile changed on another phone. Check it, then save again."]);
    await save();
    return f.child.mock.lastCall![0];
  };
  it("a rename doesn't resend the sex the other parent just changed", async () => {
    const sent = await retryAfter(saved({ due_date: "2026-12-10", details: { sex: "girl" } }), saved({ revision: 5, due_date: "2026-12-10", details: { sex: "boy" } }),
      () => type("Name or nickname", "Mia Rose"));
    expect(sent).toEqual({ id: "kid", name: "Mia Rose", revision: 5 });
    expect(view.root.findAll((n) => (n.type as unknown) === "Chips")[0].props.value).toBe("boy");
  });
  it("a rename doesn't clear the birth date the other parent just recorded, and the screen follows it", async () => {
    const sent = await retryAfter(saved({ due_date: "2026-12-10" }), saved({ revision: 5, due_date: "2026-12-10", birth_date: "2026-11-05" }),
      () => type("Name or nickname", "Mia Rose"));
    expect(sent).toEqual({ id: "kid", name: "Mia Rose", revision: 5 });
    expect(stages().value).toBe("here");
  });
  it("what she did change is still sent, over the other phone's values for the rest", async () => {
    const sent = await retryAfter(saved({ due_date: "2026-12-10", details: { sex: "girl" } }), saved({ revision: 5, name: "Mia Rose", due_date: "2026-12-20", details: { sex: "girl" } }),
      () => type("Weeks", "30"));
    expect(sent).toEqual({ id: "kid", due_date: "2027-01-14", revision: 5 });
    expect(field("Name or nickname").props.value).toBe("Mia Rose");
  });
  it("an answer she gave wins, and a date that only defaulted to today doesn't beat a real one", async () => {
    await retryAfter(saved({ due_date: "2026-12-10" }), saved({ revision: 5, due_date: "2026-12-10", birth_date: "2026-11-03" }),
      () => choose("here"));
    expect(view.root.findAll((n) => (n.type as unknown) === "DateField")[0].props.value).toBe("2026-11-03");
    // Nothing of hers is left to send, so there's no second write.
    expect(f.child).toHaveBeenCalledOnce();
    expect(f.back).toHaveBeenCalledOnce();
  });
  it("follows a change that arrives while she's on the screen, with no failed save at all", async () => {
    f.children = [saved({ details: { sex: "girl" } })]; f.params = { edit: "1", id: "kid" };
    await open();
    await type("Name or nickname", "Mia Rose");
    f.children = [saved({ revision: 9, details: { sex: "boy" } })];
    await act(async () => { view.update(<ChildEditor />); });
    await save();
    expect(f.child).toHaveBeenLastCalledWith({ id: "kid", name: "Mia Rose", revision: 9 }, 3);
  });
});

describe("the private draft", () => {
  const reopen = async () => { await act(async () => view.unmount()); await open(); };
  it("keeps a failed offline setup when the editor is reopened, with its save identity", async () => {
    f.params = { stage: "expecting" };
    f.child.mockRejectedValueOnce(new ApiError("offline", 0));
    await open();
    await type("Name or nickname", "Mia");
    await type("Weeks", "35");
    await save();
    expect(f.drafts!.new).toMatchObject({ creation_id: "new-id", generation: 3 });
    await reopen();
    expect(field("Name or nickname").props.value).toBe("Mia");
    expect(field("Weeks").props.value).toBe("35");
    expect(shown("Notice").flat()).toContain("Restored what you typed earlier.");
    await save();
    expect(f.child).toHaveBeenLastCalledWith({ id: "new-id", name: "Mia", birth_date: null, due_date: "2026-12-10" }, 3);
    expect(f.drafts?.new).toBeUndefined();
  });
  it("keeps typing she left without saving, and an empty open leaves nothing behind", async () => {
    f.params = { stage: "here" };
    await open();
    await act(async () => view.unmount());
    expect(f.drafts?.new).toBeUndefined();
    await open();
    await type("Name or nickname", "Mia");
    await reopen();
    expect(field("Name or nickname").props.value).toBe("Mia");
  });
  it("keeps a failed save with nothing typed, as the notice promised", async () => {
    const child = saved({ due_date: "2026-12-10" });
    f.children = [child]; f.params = { edit: "1", id: "kid" };
    f.child.mockRejectedValueOnce(new ApiError("offline", 0));
    await open();
    await choose("here");
    await save();
    await reopen();
    expect(stages().value).toBe("here");
    await save();
    expect(f.child).toHaveBeenLastCalledWith({ id: "kid", birth_date: "2026-11-05", revision: 4 }, 3);
  });
  it("stays until it's saved or discarded, even if she opens it and leaves again", async () => {
    const child = saved({ due_date: "2026-12-10" });
    f.children = [child]; f.params = { edit: "1", id: "kid" };
    f.child.mockRejectedValueOnce(new ApiError("offline", 0));
    await open();
    await choose("here");
    await save();
    await reopen();
    await reopen();
    expect(stages().value).toBe("here");
    expect(f.drafts!.kid).toBeTruthy();
  });
  it("is gone after a deliberate discard, with a new save identity", async () => {
    f.params = { stage: "expecting" };
    f.child.mockRejectedValueOnce(new ApiError("offline", 0));
    await open();
    await type("Name or nickname", "Mia");
    await save();
    await reopen();
    await act(async () => button("Discard what you typed")[0].props.onPress());
    await act(async () => f.alert.mock.lastCall![2][1].onPress());
    expect(f.drafts?.new).toBeUndefined();
    expect(field("Name or nickname").props.value).toBe("");
    expect(button("Discard what you typed")).toHaveLength(0);
    await reopen();
    expect(field("Name or nickname").props.value).toBe("");
  });
  it("an edit's draft follows the profile if it changed meanwhile, and stays with that baby", async () => {
    f.children = [saved({ details: { sex: "girl" } })]; f.params = { edit: "1", id: "kid" };
    await open();
    await type("Name or nickname", "Mia Rose");
    f.children = [saved({ revision: 7, details: { sex: "boy" } })];
    await reopen();
    expect(field("Name or nickname").props.value).toBe("Mia Rose");
    expect(view.root.findAll((n) => (n.type as unknown) === "Chips")[0].props.value).toBe("boy");
    await save();
    expect(f.child).toHaveBeenLastCalledWith({ id: "kid", name: "Mia Rose", revision: 7 }, 3);
    expect(f.drafts?.kid).toBeUndefined();
  });
  it("doesn't restore a draft from before this account's data was cleared", async () => {
    f.params = { stage: "expecting" };
    f.drafts = { new: { generation: 2, creation_id: "old", form: { name: "Old" }, opened: {} } };
    await open();
    expect(field("Name or nickname").props.value).toBe("");
  });
});

describe("what she touched stays hers until a save succeeds", () => {
  const update = async () => { for (let n = 0; n < 3; n++) await act(async () => { view.update(<ChildEditor />); await new Promise((r) => setTimeout(r, 0)); }); };
  const chips = (label: string) => view.root.find((n) => (n.type as unknown) === "Chips" && n.props.label === label);
  const sex = (value: string) => act(async () => chips("Girl or boy").props.onChange(value));
  const expecting = (extra: Partial<Child> = {}) => saved({ due_date: "2026-12-10", ...extra });
  it("a deliberate sex choice survives two conflicts, even when the first made the values match", async () => {
    f.children = [expecting({ details: { sex: "girl" } })]; f.params = { edit: "1", id: "kid" };
    f.child.mockRejectedValueOnce(new ApiError("conflict", 409)).mockRejectedValueOnce(new ApiError("conflict", 409));
    await open(); await sex("boy"); await type("Name or nickname", "Mia Rose"); await save();
    f.children = [expecting({ revision: 5, details: { sex: "boy" } })]; await update();
    expect(chips("Girl or boy").props.value).toBe("boy"); await save();
    f.children = [expecting({ revision: 6, details: { sex: "girl" } })]; await update();
    expect(chips("Girl or boy").props.value).toBe("boy");
    await save(); expect(f.child.mock.lastCall![0]).toEqual({ id: "kid", name: "Mia Rose", details: { sex: "boy" }, revision: 6 });
  });
  it("a deliberate clear survives two conflicts while an untouched field follows the profile", async () => {
    f.children = [expecting({ details: { sex: "girl" } })]; f.params = { edit: "1", id: "kid" };
    f.child.mockRejectedValueOnce(new ApiError("conflict", 409)).mockRejectedValueOnce(new ApiError("conflict", 409));
    await open(); await sex("unsure"); await type("Weeks", "30"); await save();
    f.children = [expecting({ revision: 5, details: {} })]; await update(); await save();
    f.children = [expecting({ revision: 6, name: "Remote", details: { sex: "boy" } })]; await update();
    expect(field("Name or nickname").props.value).toBe("Remote");
    expect(chips("Girl or boy").props.value).toBe("unsure");
  });
  it("changing back to empty counts, and untouched details are never resent", async () => {
    f.children = [expecting()]; f.params = { edit: "1", id: "kid" };
    await open(); await sex("girl"); await sex("unsure"); await type("Name or nickname", "Rose");
    f.child.mockRejectedValueOnce(new ApiError("conflict", 409)); await save();
    f.children = [expecting({ revision: 5, details: { sex: "boy", feeding: "bottle" } })]; await update();
    expect(chips("Girl or boy").props.value).toBe("unsure"); await save();
    expect(f.child.mock.lastCall![0]).toEqual({ id: "kid", revision: 5, name: "Rose", details: { sex: null } });
  });
  it("a stage switch stays through two conflicts", async () => {
    f.children = [expecting()]; f.params = { edit: "1", id: "kid" };
    f.child.mockRejectedValueOnce(new ApiError("conflict", 409)).mockRejectedValueOnce(new ApiError("conflict", 409));
    await open(); await choose("here"); await type("Name or nickname", "Rose"); await save();
    f.children = [saved({ revision: 5, due_date: "2026-12-10", birth_date: "2026-11-03" })]; await update(); await save();
    f.children = [expecting({ revision: 6 })]; await update();
    expect(stages().value).toBe("here");
  });
  it("switching back to expecting takes away a birth date recorded meanwhile, because she chose that, and says so", async () => {
    f.children = [saved({ birth_date: "2026-11-01", due_date: "2026-12-10" })]; f.params = { edit: "1", id: "kid" };
    f.child.mockRejectedValueOnce(new ApiError("conflict", 409));
    await open(); await choose("expecting"); await save();
    f.children = [saved({ revision: 5, birth_date: "2026-11-02", due_date: "2026-12-10" })]; await update();
    expect(shown("Notice").flat()).toContain("Saving this removes the birth date.");
    await save();
    expect(f.child.mock.lastCall![0]).toEqual({ id: "kid", birth_date: null, revision: 5 });
  });
  it("saving with nothing touched sends nothing", async () => {
    f.children = [expecting()]; f.params = { edit: "1", id: "kid" };
    await open(); await save();
    expect(f.child).not.toHaveBeenCalled();
    expect(f.toast).toHaveBeenCalledWith("Profile saved.");
    expect(f.back).toHaveBeenCalledOnce();
  });
  it("lost create answer: recovery leaves what another phone added alone, with the draft reopened or not", async () => {
    f.params = { stage: "expecting" }; f.child.mockRejectedValueOnce(new ApiError("offline", 0));
    await open(); await type("Name or nickname", "First"); await save();
    await act(async () => view.unmount()); await open();
    await type("Name or nickname", "Second"); f.child.mockRejectedValueOnce(new ApiError("used", 409));
    f.request.mockResolvedValue({ items: [saved({ id: "new-id", name: "First", revision: 2, details: { sex: "boy" }, birth_date: "2026-11-02" })] });
    await save();
    expect(f.child.mock.calls.map((call) => call[0])).toEqual([
      { id: "new-id", name: "First", birth_date: null, due_date: null },
      { id: "new-id", name: "Second", birth_date: null, due_date: null },
      { id: "new-id", name: "Second", revision: 2 },
    ]);
    expect(f.drafts?.new).toBeUndefined();
  });
  it("switching units with an impossible weight refuses, keeps the text, and says why", async () => {
    f.children = [saved({ birth_date: "2026-11-01", details: { weight_at_birth_g: 3400 } })]; f.params = { edit: "1", id: "kid" };
    await open(); await type("and oz", "16");
    await act(async () => chips("Birth weight unit").props.onChange("metric"));
    expect(chips("Birth weight unit").props.value).toBe("imperial");
    expect(field("and oz").props.value).toBe("16");
    expect(shown("Notice").flat()).toEqual(["Check the birth weight. Use up to 22 lb, with ounces under 16."]);
    await save();
    expect(f.child).not.toHaveBeenCalled();
  });
  it("edited and cleared measures survive switches, and an untouched one still can't be resent", async () => {
    f.children = [saved({ birth_date: "2026-11-01", details: { weight_at_birth_g: 3400, length_at_birth_cm: 50.4 } })]; f.params = { edit: "1", id: "kid" };
    await open(); await type("and oz", "8"); await type("Length, in", "");
    await act(async () => chips("Birth weight unit").props.onChange("metric"));
    await act(async () => chips("Birth weight unit").props.onChange("imperial"));
    await act(async () => chips("Birth weight unit").props.onChange("metric"));
    expect(field("Weight, kg").props.value).toBe("3.402");
    await act(async () => chips("Birth length unit").props.onChange("cm"));
    expect(field("Length, cm").props.value).toBe("");
    await save();
    expect(f.child.mock.lastCall![0].details).toEqual({ weight_at_birth_g: 3402, length_at_birth_cm: null });
  });
});

describe("an edit whose profile is gone", () => {
  const update = async () => { await act(async () => { view.update(<ChildEditor />); }); };
  it("says so, can't become a new profile, and keeps her draft in its own slot", async () => {
    f.children = [saved({ due_date: "2026-12-10" })]; f.params = { edit: "1", id: "kid" };
    await open(); await type("Name or nickname", "Mia Rose");
    f.children = []; await update();
    expect(button("Save profile")).toHaveLength(0);
    expect(view.root.findAll((n) => (n.type as unknown) === "StageOptions")).toHaveLength(0);
    expect(shown("Notice").flat().join(" ")).toMatch(/removed/);
    expect(view.root.find((n) => (n.type as unknown) === "Screen").props.title).toBe("Baby profile");
    expect(f.child).not.toHaveBeenCalled();
    expect(f.back).not.toHaveBeenCalled();
    await act(async () => view.unmount());
    expect(f.drafts?.kid).toBeTruthy();
    expect(f.drafts?.new).toBeUndefined();
    await open();
    expect(view.root.find((n) => (n.type as unknown) === "Screen").props.title).toBe("Baby profile");
    expect(f.drafts?.kid).toBeTruthy();
  });
  it("a save that finds it gone re-reads the profiles, and ends up here rather than retrying", async () => {
    f.children = [saved({ due_date: "2026-12-10" })]; f.params = { edit: "1", id: "kid" };
    f.child.mockRejectedValueOnce(new ApiError("gone", 404));
    f.refresh.mockImplementationOnce(async () => { f.children = []; });
    await open(); await type("Name or nickname", "Mia Rose"); await save(); await update();
    expect(button("Save profile")).toHaveLength(0);
    expect(shown("Notice").flat().join(" ")).toMatch(/removed/);
    expect(f.child).toHaveBeenCalledOnce();
  });
  it("can discard that draft, and has a way back", async () => {
    f.children = []; f.params = { edit: "1", id: "kid" };
    f.drafts = { kid: { generation: 3, creation_id: "x", form: {}, touched: ["name"], since: [], attempted: false } };
    await open();
    await act(async () => button("Discard what you typed")[0].props.onPress());
    await act(async () => f.alert.mock.lastCall![2][1].onPress());
    expect(f.drafts?.kid).toBeUndefined();
    await act(async () => button("Back")[0].props.onPress());
    expect(f.back).toHaveBeenCalledOnce();
  });
});

describe("the generation fence", () => {
  it("a late failed save can't overwrite a draft from after the reset", async () => {
    let reject!: (e: Error) => void;
    f.params = { stage: "expecting" };
    f.child.mockImplementationOnce(() => new Promise((_resolve, r) => { reject = r; }));
    await open(); await type("Name or nickname", "Old secret");
    await act(async () => { button("Save profile")[0].props.onPress(); });
    await act(async () => view.unmount());
    const fresh = { generation: 4, creation_id: "fresh-id", form: { name: "Fresh draft" }, touched: ["name"], since: [], attempted: false };
    f.generation = 4; f.drafts = { new: fresh };
    await act(async () => { reject(new ApiError("stopped old response", 410, true)); for (let n = 0; n < 40; n++) await Promise.resolve(); });
    expect(f.drafts?.new).toBe(fresh);
  });
  it("a late successful save or a late removal can't touch the new generation either", async () => {
    let resolve!: (row: Child) => void;
    f.params = { stage: "expecting" };
    f.child.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    await open(); await type("Name or nickname", "Old secret");
    await act(async () => { button("Save profile")[0].props.onPress(); });
    const fresh = { generation: 4, creation_id: "fresh-id", form: { name: "Fresh" }, touched: ["name"], since: [], attempted: false };
    f.generation = 4; f.drafts = { new: fresh };
    await act(async () => { resolve(saved({ id: "new-id" })); for (let n = 0; n < 40; n++) await Promise.resolve(); });
    expect(f.drafts?.new).toBe(fresh);
  });
});

describe("drafts by baby", () => {
  it("a stage change on an existing profile comes back when she reopens it", async () => {
    f.children = [saved({ due_date: "2026-12-10" })]; f.params = { edit: "1", id: "kid" };
    await open(); await choose("here"); await act(async () => view.unmount());
    await open();
    expect(stages().value).toBe("here");
  });
  it("a stage from the Today card alone leaves nothing behind, on either kind of profile", async () => {
    f.children = [saved({ due_date: "2026-12-10" })]; f.params = { edit: "1", id: "kid", stage: "here" };
    await open(); await act(async () => view.unmount());
    expect(f.drafts?.kid).toBeUndefined();
  });
  it("a new baby and two existing ones keep separate drafts", async () => {
    f.children = [saved({ due_date: "2026-12-10" }), saved({ id: "second", name: "Other", due_date: "2026-12-10" })];
    f.params = { edit: "1", id: "kid" }; await open(); await type("Name or nickname", "First edit"); await act(async () => view.unmount());
    f.params = { edit: "1", id: "second" }; await open(); await type("Name or nickname", "Second edit"); await act(async () => view.unmount());
    f.params = { stage: "expecting" }; await open(); await type("Name or nickname", "New baby"); await act(async () => view.unmount());
    expect(Object.keys(f.drafts!)).toEqual(["kid", "second", "new"]);
    f.params = { edit: "1", id: "kid" }; await open();
    expect(field("Name or nickname").props.value).toBe("First edit");
  });
});

it("reaches Buttons & cards from a saved baby's profile, and not before there is one", async () => {
  f.children = [saved({ due_date: "2026-12-10" })]; f.params = { edit: "1", id: "kid" };
  await open();
  expect(view.root.findAll((n) => String(n.type) === "Row").map((n) => n.props.title)).toContain("Buttons & cards");
  await act(async () => view.unmount());
  f.children = []; f.params = { stage: "expecting" };
  await open();
  expect(view.root.findAll((n) => String(n.type) === "Row")).toHaveLength(0);
});
it("keeps the profile-removal flow, and removing a profile takes its draft with it", async () => {
  f.children = [saved({ due_date: "2026-12-10" })]; f.params = { edit: "1", id: "kid" };
  await open();
  await type("Name or nickname", "Mia Rose");
  await act(async () => button("Remove this profile")[0].props.onPress());
  expect(f.alert.mock.calls[0][0]).toBe("Remove this child profile?");
  await act(async () => f.alert.mock.calls[0][2][1].onPress());
  await act(async () => view.unmount());
  expect(f.drafts?.kid).toBeUndefined();
  await open();
});

describe("as a caregiver", () => {
  const helper = [{ id: "p", kind: "personal", role: "parent", generation: 3, access_version: 1 }, { id: "f", kind: "family", role: "caregiver", generation: 1, access_version: 1 }];
  afterEach(() => { f.spaces = undefined; f.params = {}; f.children = []; });
  it("explains a removed sibling link even when a caregiver cannot create profiles", async () => {
    f.spaces = helper;
    f.children = [{ id: "baby", name: "Mia", revision: 2, space_id: "f", generation: 1 }];
    f.params = { id: "removed-sibling" };
    await open();
    expect(shown("Notice").flat().join(" ")).toMatch(/removed/);
    expect(button("Save profile")).toHaveLength(0);
  });
  it("can't rename or delete a baby, and doesn't get the form to try", async () => {
    f.spaces = helper;
    f.children = [{ id: "baby", name: "Juniper", birth_date: "2019-10-01", revision: 2, space_id: "f", generation: 1 }];
    f.params = { edit: "1", id: "baby" };
    await open();
    expect(JSON.stringify(view.toJSON())).toMatch(/Only a parent/);
    expect(view.root.findAll((n) => (n.type as unknown) === "Field")).toEqual([]);
    expect(button("Delete this profile")).toEqual([]);
  });
  it("can't add one either", async () => {
    f.spaces = helper;
    await open();
    expect(JSON.stringify(view.toJSON())).toMatch(/Only a parent/);
    expect(button("Save profile")).toEqual([]);
  });
});

it("shows saved profile measurements in both units without a Growth entry", async () => {
  f.params = { edit: "1", id: "kid" };
  f.children = [saved({ birth_date: "2026-11-01", details: { weight_at_birth_g: 3402, length_at_birth_cm: 51 } })];
  await open();
  const savedLines = () => {
    const rendered = JSON.stringify(view.toJSON());
    expect(rendered).toContain("About 7 lb 8 oz · 3,402 g");
    expect(rendered).toContain("About 20.1 in · 51 cm");
  };
  savedLines();
  await type("and oz", "9");
  expect(field("and oz").props.value).toBe("9");
  savedLines();
  await type("Length, in", "2");
  expect(field("Length, in").props.value).toBe("2");
  savedLines();
});

it("keeps weeks and the due-date picker mounted when another phone adds the birth date", async () => {
  const child = saved({ due_date: "2026-12-10", details: { feeding: "both" } });
  f.params = { edit: "1", id: "kid" };
  f.children = [child];
  await open();
  await choose("here");
  const due = () => view.root.find((n) => (n.type as unknown) === "DateField" && n.props.label === "Due date");
  const weeks = field("Weeks pregnant at birth"), picker = due();
  await type("Weeks pregnant at birth", "3");
  f.children = [{ ...child, revision: 5, birth_date: "2026-11-05" }];
  for (const read of [false, true]) {
    f.read = read;
    await act(async () => { view.update(<ChildEditor />); });
    expect(field("Weeks pregnant at birth") === weeks).toBe(true);
    expect(weeks.props.value).toBe("3");
    expect(due() === picker).toBe(true);
  }
});

it("keeps synced profile summaries below the editable fields while typing", async () => {
  f.params = { edit: "1", id: "kid" };
  f.children = [saved({ birth_date: "2026-11-01", details: { length_at_birth_cm: 51 } })];
  await open();
  const ounces = field("and oz");
  await type("and oz", "9");
  f.children = [saved({ birth_date: "2026-11-01", revision: 5, details: { weight_at_birth_g: 3402 } })];
  await act(async () => { view.update(<ChildEditor />); });
  expect(field("and oz")).toBe(ounces);
  expect(ounces.props.value).toBe("9");
  const rendered = JSON.stringify(view.toJSON());
  expect(rendered).toContain("3,402 g");
  expect(rendered).not.toContain("20.1 in · 51 cm");
  expect(rendered.indexOf("3,402 g")).toBeGreaterThan(rendered.indexOf("Weeks pregnant at birth"));
});

it("shows the birth's Growth entry in place of the boxes it fills, so a measurement at birth is kept in one place (#978)", async () => {
  f.params = { edit: "1", id: "kid" };
  f.children = [saved({ birth_date: "2026-11-01", details: { weight_at_birth_g: 3402, length_at_birth_cm: 50.8 } })];
  f.growth = [{ id: "at-birth", kind: "growth", title: "Growth", body: "", child_id: "kid", occurred_at: "2026-11-01T13:40:00.000Z", data: { weight: 7.5, weight_unit: "lb", head: 13.5, head_unit: "in" }, revision: 1 }];
  await open();
  const entry = view.root.find((n) => (n.type as unknown) === "Row" && n.props.detail === "At birth, in Growth");
  expect(entry.props.title).toBe("7 lb 8 oz · about 3,400 g\nHead 13.5 in · about 34.3 cm");
  expect(entry.props.wrap).toBe(true);
  expect(JSON.stringify(view.toJSON())).toContain("About 20 in · 50.8 cm");
  expect(JSON.stringify(view.toJSON())).not.toContain("3,402 g");
  expect(view.root.findAll((n) => (n.type as unknown) === "Field" && n.props.label === "Weight, lb")).toHaveLength(0);
  // Length isn't on the entry, so it's still here to fill.
  expect(field("Length, in").props.value).toBe("20");
  await act(async () => entry.props.onPress());
  expect(f.push).toHaveBeenCalledWith({ pathname: "/record/[id]", params: { id: "at-birth" } });
});

it("reads a metric birth entry in both systems, pounds and inches first, with its own centimetres as stored", async () => {
  f.params = { edit: "1", id: "kid" };
  f.children = [saved({ birth_date: "2026-11-01", details: { weight_at_birth_g: 3402 } })];
  f.growth = [{ id: "at-birth", kind: "growth", title: "Growth", body: "", child_id: "kid", occurred_at: "2026-11-01T13:40:00.000Z", data: { length: 49.5, length_unit: "cm" }, revision: 1 }];
  await open();
  const entries = view.root.findAll((n) => (n.type as unknown) === "Row" && n.props.detail === "At birth, in Growth");
  expect(entries.map((entry) => entry.props.title)).toEqual(["About 19.5 in · 49.5 cm"]);
});

it("holds the birth boxes back until Growth has answered, so they don't show and then go, and shows them with no signal", async () => {
  f.params = { edit: "1", id: "kid" };
  f.children = [saved({ birth_date: "2026-11-01", details: { weight_at_birth_g: 3402 } })];
  f.read = false;
  await open();
  expect(view.root.findAll((n) => (n.type as unknown) === "Field" && n.props.label === "Weight, lb")).toHaveLength(0);
  f.careError = "No connection.";
  await act(async () => view.update(<ChildEditor />));
  expect(field("Weight, lb").props.value).toBe("7");
});
it("opens the birth record from a born baby's profile, and only once there's a birth (#986)", async () => {
  f.children = [saved({ birth_date: "2026-11-01" })]; f.params = { edit: "1", id: "kid" };
  await open();
  const row = view.root.find((n) => String(n.type) === "Row" && n.props.title === "Birth record");
  await act(async () => row.props.onPress());
  expect(f.push).toHaveBeenCalledWith({ pathname: "/birth-record", params: { id: "kid" } });
  await act(async () => view.unmount());
  f.children = [saved({ due_date: "2026-12-10" })];
  await open();
  expect(view.root.findAll((n) => String(n.type) === "Row" && n.props.title === "Birth record")).toHaveLength(0);
});

describe("the overview (D7)", () => {
  afterEach(() => { f.spaces = undefined; });
  const overview = () => view.root.findAll((n) => String(n.type) === "BabyOverview");
  it("opens a saved baby on their overview, and Edit details on the form", async () => {
    f.children = [saved({ birth_date: "2026-11-01" })]; f.params = { id: "kid" };
    await open();
    expect(overview().map((n) => n.props.child.id)).toEqual(["kid"]);
    expect(view.root.findAll((n) => (n.type as unknown) === "Field")).toEqual([]);
    await act(async () => view.unmount());
    f.params = { id: "kid", edit: "1" };
    await open();
    expect(overview()).toEqual([]);
    expect(field("Name or nickname").props.value).toBe("Mia");
  });
  it("still opens the form for a new baby, a stage chosen on Today, and a parent's baby with no date yet", async () => {
    for (const [params, children] of [[{}, []], [{ stage: "expecting" }, []], [{ id: "kid", stage: "here" }, [saved({ due_date: "2026-12-10" })]], [{ id: "kid" }, [saved()]]] as const) {
      f.children = [...children]; f.params = params;
      await open();
      expect(overview()).toEqual([]);
      expect(stages()).toBeTruthy();
      await act(async () => view.unmount());
    }
    await open();
  });
  it("shows a caregiver the overview, even of a baby with no date yet", async () => {
    f.spaces = [{ id: "p", kind: "personal", role: "parent", generation: 3, access_version: 1 }, { id: "f", kind: "family", role: "caregiver", generation: 1, access_version: 1 }];
    f.children = [{ id: "baby", name: "Mia", revision: 2, space_id: "f", generation: 1 }]; f.params = { id: "baby" };
    await open();
    expect(overview()).toHaveLength(1);
  });
});
it("doesn't call a checkup on the birth day the measurement at birth, so its boxes stay to fill (D7)", async () => {
  f.params = { edit: "1", id: "kid" };
  f.children = [saved({ birth_date: "2026-11-01", details: { weight_at_birth_g: 3402 } })];
  f.growth = [{ id: "checkup", kind: "growth", title: "Growth", body: "", child_id: "kid", occurred_at: "2026-11-01T05:00:00.000Z", data: { weight: 7.25, weight_unit: "lb", event_id: "visit" }, revision: 1 }];
  await open();
  expect(view.root.findAll((n) => (n.type as unknown) === "Row" && n.props.detail === "At birth, in Growth")).toEqual([]);
  expect(field("Weight, lb").props.value).toBe("7");
});

it("saves her half-typed profile at once when Clerk is about to reload under it offline, and says when it couldn't", async () => {
  reloadSaves.clear();
  f.params = { stage: "here" };
  await act(async () => { view = create(<OfflineAccount.Provider value={offlineSession}><ChildEditor /></OfflineAccount.Provider>); });
  await type("Name or nickname", "Mia");
  expect(reloadSaves.size).toBe(1);
  const [save] = reloadSaves;
  await act(async () => { await save(); });
  expect(Object.values(f.drafts ?? {})).toEqual([expect.objectContaining({ form: expect.objectContaining({ name: "Mia" }) })]);
  f.commitError = Error("disk full");
  await expect(save()).rejects.toThrow("disk full");
  f.commitError = undefined;
});

describe("switching between child homes (#1205)", () => {
  const update = async () => { await act(async () => { view.update(<ChildEditor />); }); };
  const overview = () => view.root.findAll((n) => (n.type as unknown) === "BabyOverview");
  it("draws the sibling the route names, afresh, and a sibling removed meanwhile can't become a new profile", async () => {
    const mia = saved({ id: "mia", birth_date: "2026-10-01" }), kai = saved({ id: "kai", name: "Kai", birth_date: "2020-06-10" });
    f.children = [mia, kai]; f.params = { id: "mia" };
    await open();
    expect(overview().map((n) => n.props.child.id)).toEqual(["mia"]);
    f.params = { id: "kai" }; await update();
    expect(overview().map((n) => n.props.child.id)).toEqual(["kai"]);
    // Removed on the other phone, then opened by an old link, back or reload: never a blank new baby.
    f.children = [mia]; await update();
    expect(overview()).toHaveLength(0);
    expect(shown("Notice").flat().join(" ")).toMatch(/removed/);
    expect(button("Save profile")).toHaveLength(0);
    expect(f.child).not.toHaveBeenCalled();
  });
});

it("offers the usual formula bottle on a born baby's profile, saved apart from Save profile", async () => {
  f.children = [saved({ birth_date: "2026-11-01" }), saved({ id: "due", name: "Bean", due_date: "2027-03-01" })];
  f.params = { edit: "1", id: "kid" };
  await open();
  expect(view.root.findAllByType(UsualBottle).map((n) => n.props.child.id)).toEqual(["kid"]);
  act(() => view.unmount());
  f.params = { edit: "1", id: "due" };
  await open();
  expect(view.root.findAllByType(UsualBottle)).toHaveLength(0);
});
