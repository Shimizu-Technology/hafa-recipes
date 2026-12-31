import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../components/health-note", () => ({ HealthNote: "HealthNote" }));

const m = vi.hoisted(() => ({ zone: "Pacific/Guam", hold: undefined as Promise<void> | undefined, careOptions: undefined as unknown, child: {} as unknown, rows: [] as unknown[], logged: [] as { kind: string; title: string; body: string; occurred_at?: string; data: { label: string } }[], toast: vi.fn(), read: vi.fn(), params: {} as { child?: string }, others: [] as unknown[], setParams: vi.fn(), push: vi.fn(), keep: undefined as Promise<void | boolean | "offline"> | undefined, care: undefined as unknown[] | undefined, careRead: true, incomplete: false, spaces: undefined as unknown[] | undefined }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", Pressable: "Pressable", Linking: { openURL: vi.fn(async () => undefined) }, useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("expo-router", () => ({ Stack: { Screen: ({ options }: { options?: { headerRight?: () => React.ReactNode } }) => options?.headerRight?.() ?? null }, router: { push: m.push, setParams: m.setParams }, useLocalSearchParams: () => m.params }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: (element: unknown) => ({ headerRight: () => element }) }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("@/lib/context", () => ({ useBaby: () => ({ api: { record: m.read }, owner: "mom", latest: () => ({ records: [], outbox: [] }), state: { bootstrap: { children: m.child ? [m.child, ...m.others] : m.others, profile: { timezone: m.zone }, spaces: m.spaces }, selectedChild: null } }) }));
vi.mock("@/lib/milestones", () => import("./milestones"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/quick-care", () => ({
  careWrite: (kind: string, child_id: string, data: unknown, at: Date) => ({ id: "new", kind, title: "Entry", body: "", child_id, data, occurred_at: at.toISOString() }),
  logCare: async (_: unknown, record: never) => { m.logged.push(record); await m.hold; return async () => undefined; },
}));
vi.mock("@/lib/outbox", () => ({ pendingRecords: () => m.rows }));
vi.mock("@/lib/visit-titles", () => import("./visit-titles"));
vi.mock("@/lib/timing", () => import("./timing"));
vi.mock("@/lib/today-care", () => ({ useTodayCare: (options: unknown) => { m.careOptions = options; return { all: m.care ?? m.rows, error: "", read: m.careRead, incomplete: m.incomplete }; } }));
vi.mock("@/lib/use-events", () => ({ keepEvents: () => m.keep ?? Promise.resolve(true) }));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/weekly-content", () => import("./weekly-content"));
vi.mock("@/lib/well-visits", () => import("./well-visits"));
vi.mock("@/components/add-visit", () => import("../components/add-visit"));
vi.mock("@/lib/visits", () => import("./visits"));
vi.mock("@/components/ui", () => ({
  Button: "Button", Card: "Card", Copy: "Copy", Empty: "Empty", Field: "Field", Grouped: "Grouped", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget", QuietRow: "QuietRow", Row: "Row", Screen: "Screen", Section: "Section",
  tap: () => undefined, useColors: () => ({}), useToast: () => m.toast,
}));
vi.mock("@/components/child-filter", () => ({ ChildFilter: "ChildFilter", everyBaby: "all" }));
vi.mock("@/components/date-field", () => ({ DateField: "DateField" }));
vi.mock("@/components/disclosure", () => ({ Disclosure: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/components/medical-source", () => ({ MedicalSource: "MedicalSource" }));
vi.mock("@/components/care-glance", () => ({ useMinuteClock: () => new Date("2027-03-10T02:00:00Z") }));
/** The sheet over the page, drawn only while it's open, as a Modal is. */
vi.mock("@/components/sheet", () => ({ Sheet: ({ visible, children, ...props }: { visible: boolean; children?: React.ReactNode }) => visible ? React.createElement("Sheet", props, children) : null,
  SheetProblem: ({ children }: { children: string }) => children ? React.createElement("SheetProblem", null, children) : null }));
import WellVisits from "../app/well-visits";
import { expectNothingAboveMoves } from "./expect-ui07";

let renderer: ReactTestRenderer | undefined;
const mount = () => act(async () => { renderer = create(<WellVisits />); });
const words = () => JSON.stringify(renderer!.toJSON());
const button = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === title)!;
const field = (label: string) => renderer!.root.findAll((n) => String(n.type) === "Field").find((n) => n.props.label === label)!;
const devButton = () => renderer!.root.findAll((n) => String(n.type) === "PressTarget").find((n) => String(n.props.accessibilityLabel).startsWith("Development only"));

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.zone = "Pacific/Guam"; m.hold = undefined; m.child = { id: "kid", name: "Isla", birth_date: "2027-01-20", due_date: null }; m.rows = []; m.logged = []; m.toast.mockClear(); m.params = {}; m.others = []; m.setParams.mockClear(); m.push.mockClear(); m.keep = undefined; m.care = undefined; m.careRead = true; m.incomplete = false; m.spaces = undefined; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("shows reviewed ages and both schedule links in a release build", async () => {
  vi.stubGlobal("__DEV__", false);
  await mount();
  const text = words();
  expect(text).toContain("Your baby’s doctor sets the real schedule.");
  expect(text).toContain("well visit");
  expect(text).toContain("Around ");
  expect(text).not.toContain("they differ");
  expect(devButton()).toBeUndefined();
  expect(text).toContain("https://www.healthychildren.org/English/safety-prevention/immunizations/Pages/Recommended-Immunization-Schedules.aspx");
  expect(text).toContain("https://www.cdc.gov/vaccines/hcp/imz-schedules/child-adolescent-age.html");
  expect(text).toContain("does not imply endorsement");
});

it("reviewed visits need no development preview and never say missed or overdue", async () => {
  vi.stubGlobal("__DEV__", true);
  await mount();
  expect(devButton()).toBeUndefined();
  const text = words();
  expect(text).not.toContain("Development only");
  expect(text).toContain("2-month well visit");
  expect(text).toContain("Around March 20, 2027");
  expect(text).not.toMatch(/missed|overdue|late\b|behind/i);
});

it("adds a visit to the calendar in one tap, and then says it's there", async () => {
  vi.stubGlobal("__DEV__", true);
  await mount();
  expect(devButton()).toBeUndefined();
  await act(async () => { await button("Add to calendar").props.onPress(); });
  expect(m.logged[0]).toMatchObject({ kind: "event", child_id: "kid", title: "2-month well visit", data: { all_day: true, timezone: "Pacific/Guam", category: "appointment" } });
  m.rows = [m.logged[0]];
  await act(async () => renderer?.unmount());
  await mount();
  expect(devButton()).toBeUndefined();
  // In the button's own place, at its height, so adding one never pulls the visits under it up (UI-07). It says when, and opens the visit.
  const booked = button("Booked · Mar 20");
  expect(booked.props).toMatchObject({ secondary: true });
  expect(booked.props.disabled).toBeFalsy();
  await act(async () => booked.props.onPress());
  expect(m.push).toHaveBeenCalledWith({ pathname: "/event/[id]", params: { id: "new", history: "1", at: "2027-03-19T14:00:00.000Z" } });
});

it("records a shot as a custom entry labelled Shot, with its name, date and note", async () => {
  await mount();
  // The form opens in a sheet over the page: the Shots list and everything else stay where they were (UI-07, #1009).
  const page = () => JSON.stringify(renderer!.toJSON(), (_, value) => Array.isArray(value) ? value.filter((one) => one?.type !== "Sheet") : value);
  const before = page();
  await act(async () => button("Record a shot").props.onPress());
  expect(renderer!.root.findAll((n) => String(n.type) === "Sheet")).toHaveLength(1);
  expect(page()).toBe(before);
  // Opening the form doesn't raise the keyboard on the same tap.
  expect(field("Which shot").props.autoFocus).toBeUndefined();
  await act(async () => button("Save shot").props.onPress());
  expect(m.logged).toHaveLength(0);
  // Said in the sheet, straight under Save and above Cancel, where she can fix it (#1051 review).
  const sheetParts = () => renderer!.root.findAll((n) => String(n.type) === "Sheet")[0].children.map((n) => typeof n === "string" ? n : String(n.type) === "Button" ? n.props.title : typeof n.type === "function" ? "SheetProblem" : String(n.type));
  expect(sheetParts().slice(-3)).toEqual(["Save shot", "SheetProblem", "Cancel"]);
  expect(renderer!.root.findByType("SheetProblem" as React.ElementType).props.children).toBe("Add the shot’s name.");
  await act(async () => field("Which shot").props.onChange("  Hep B  "));
  await act(async () => field("Note (optional)").props.onChange("Left leg"));
  await act(async () => button("Save shot").props.onPress());
  expect(m.logged[0]).toMatchObject({ kind: "custom", title: "Hep B", body: "Left leg", data: { label: "Shot" } });
  expect(renderer!.root.findAll((n) => String(n.type) === "Sheet")).toHaveLength(0);
});

it("logs one shot on a double tap, and can't be closed while it's saving (#1051 review)", async () => {
  let release!: () => void;
  m.hold = new Promise<void>((done) => { release = done; });
  await mount();
  await act(async () => button("Record a shot").props.onPress());
  await act(async () => field("Which shot").props.onChange("Hep B"));
  await act(async () => { void button("Save shot").props.onPress(); void button("Save shot").props.onPress(); });
  expect(m.logged).toHaveLength(1);
  const sheet = renderer!.root.findByType("Sheet" as React.ElementType);
  expect(sheet.props.busy).toBe(true);
  expect(button("Save shot").props.busy).toBe(true);
  expect(button("Cancel").props.disabled).toBe(true);
  await act(async () => { release(); await m.hold; });
  expect(renderer!.root.findAll((n) => String(n.type) === "Sheet")).toHaveLength(0);
  expect(m.logged).toHaveLength(1);
});

it("stays open when Cancel or a tap above lands in the same moment as Save, and rests its fields while it saves (#1054)", async () => {
  let release!: () => void;
  m.hold = new Promise<void>((done) => { release = done; });
  await mount();
  await act(async () => button("Record a shot").props.onPress());
  await act(async () => field("Which shot").props.onChange("Hep B"));
  // All from the same frame: Cancel and the sheet still have the props they had before Save was tapped.
  const sheet = renderer!.root.findByType("Sheet" as React.ElementType), cancel = button("Cancel");
  await act(async () => { void button("Save shot").props.onPress(); cancel.props.onPress(); sheet.props.onClose(); });
  expect(renderer!.root.findAll((n) => String(n.type) === "Sheet")).toHaveLength(1);
  expect([field("Which shot"), field("Note (optional)"), sheet.findByType("DateField" as React.ElementType)].map((n) => n.props.disabled)).toEqual([true, true, true]);
  await act(async () => { release(); await m.hold; });
  expect(renderer!.root.findAll((n) => String(n.type) === "Sheet")).toHaveLength(0);
});

it("won't take a shot dated before birth or in the future", async () => {
  await mount();
  await act(async () => button("Record a shot").props.onPress());
  await act(async () => field("Which shot").props.onChange("Hep B"));
  const date = () => renderer!.root.findAll((n) => String(n.type) === "DateField").find((n) => n.props.label === "Date")!;
  await act(async () => date().props.onChange("2027-01-01"));
  await act(async () => button("Save shot").props.onPress());
  await act(async () => date().props.onChange("2027-12-01"));
  await act(async () => button("Save shot").props.onPress());
  expect(m.logged).toHaveLength(0);
});

it("reads every page of custom entries, so an old shot can't fall off behind months of notes", async () => {
  vi.stubGlobal("__DEV__", false);
  await mount();
  expect(m.careOptions).toMatchObject({ kinds: ["custom", "growth"], poll: false, child: "kid" });
  expect((m.careOptions as { pages: number }).pages).toBeGreaterThanOrEqual(50);
  expect((m.careOptions as { limit: number }).limit).toBeGreaterThanOrEqual(5000);
});

it("adds the first-week checkup on the date her doctor gives, as an appointment for this baby, in place (UI-07)", async () => {
  await mount();
  const row = () => renderer!.root.findAll((n) => String(n.type) === "View").find((n) =>
    n.children.some((child) => typeof child !== "string" && String(child.type) === "Copy" && child.props.children === "First-week well visit"))!;
  const copy = row().findAll((n) => String(n.type) === "Copy").map((n) => n.props.children).join(" ");
  expect(copy).toContain("3 to 5 days after birth");
  expect(copy).not.toContain("Around ");
  const date = () => row().findAll((n) => String(n.type) === "DateField")[0];
  // Until she picks one, the last day it's due.
  expect(date().props).toMatchObject({ label: "Checkup date", value: "2027-01-25" });
  await act(async () => date().props.onChange("2027-01-10"));
  await act(async () => row().findAll((n) => String(n.type) === "Button")[0].props.onPress());
  expect(m.logged).toHaveLength(0);
  expect(m.toast).toHaveBeenCalledWith("Choose a date from January 20, 2027.");
  await act(async () => date().props.onChange("2027-01-23"));
  const button = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "Button" && n.parent === row())[0];
  await expectNothingAboveMoves(renderer!, button, async () => {
    await button(renderer!.root).props.onPress();
    m.rows = [{ ...m.logged[0], kind: "event" }];
    renderer!.update(<WellVisits />);
  });
  expect(m.logged[0]).toMatchObject({ kind: "event", title: "First-week well visit", child_id: "kid", data: { category: "appointment", all_day: true } });
  expect(m.logged[0].occurred_at).toBe("2027-01-22T14:00:00.000Z");
  // Its day has passed, so it says Done, never missed or overdue.
  expect(button(renderer!.root).props).toMatchObject({ title: "Done · Jan 23" });
  // Its saved date, read only, where the picker was.
  expect(date().props).toMatchObject({ value: "2027-01-23", disabled: true });
});

it("keeps a picked first-week date with its own baby", async () => {
  await mount();
  const date = () => renderer!.root.findAll((n) => String(n.type) === "DateField").find((n) => n.props.label === "Checkup date")!;
  await act(async () => date().props.onChange("2027-01-23"));
  expect(date().props.value).toBe("2027-01-23");
  m.child = { id: "twin", name: "Noa", birth_date: "2027-01-20", due_date: null };
  await act(async () => renderer!.update(<WellVisits />));
  expect(date().props.value).toBe("2027-01-25");
});

it("names the visit a shot was given at, beside its day", async () => {
  m.rows = [
    { id: "visit", kind: "event", title: "2 month checkup", body: "", child_id: "kid", occurred_at: "2027-03-01T02:00:00Z", data: { category: "appointment" } },
    { id: "s1", kind: "custom", title: "DTaP", body: "", child_id: "kid", occurred_at: "2027-03-01T02:00:00Z", data: { label: "Shot", event_id: "visit" } },
    { id: "s2", kind: "custom", title: "Hep B", body: "", child_id: "kid", occurred_at: "2027-01-21T02:00:00Z", data: { label: "Shot" } },
  ];
  await mount();
  const details = renderer!.root.findAll((n) => String(n.type) === "Row" && n.props.icon === "medkit-outline").map((n) => n.props.detail);
  expect(details).toEqual(["March 1, 2027 · 2 month checkup", "January 21, 2027"]);
});

it("names a visit this phone no longer holds, read once by its id", async () => {
  m.read.mockResolvedValue({ id: "old", kind: "event", title: "4 month checkup", data: {} });
  m.rows = [{ id: "s1", kind: "custom", title: "DTaP", body: "", child_id: "kid", occurred_at: "2027-03-01T02:00:00Z", data: { label: "Shot", event_id: "old" } }];
  await mount();
  expect(m.read).toHaveBeenCalledWith("old");
  expect(renderer!.root.findAll((n) => String(n.type) === "Row").map((n) => n.props.detail)).toEqual(["March 1, 2027 · 4 month checkup"]);
});

it("opens the baby a page names, whoever Today shows, and keeps a switch to this screen (D7)", async () => {
  m.others = [{ id: "twin", name: "Rae", birth_date: "2027-01-20", due_date: null }];
  m.params = { child: "twin" };
  await mount();
  expect(renderer!.root.findByType("Screen" as never).props.subtitle).toBe("Rae");
  expect((m.careOptions as { child: string }).child).toBe("twin");
  const filter = renderer!.root.findByType("ChildFilter" as never);
  expect(filter.props.only).toBe("twin");
  // The context has no commit: choosing here only changes this screen's param, never the selected baby.
  await act(async () => filter.props.onChoose("kid"));
  expect(m.setParams).toHaveBeenCalledWith({ child: "kid" });
});

describe("the visits on this baby's calendar (#909 Q4)", () => {
  const visit = (id: string, title: string, occurred_at: string, data: object = {}) => ({ id, kind: "event", title, body: "", child_id: "kid", occurred_at, created_at: occurred_at, data: { category: "appointment", timezone: "Pacific/Guam", ...data } });
  const section = (title: string) => renderer!.root.findAll((n) => String(n.type) === "Section").find((n) => n.props.title === title)!;
  const rows = (title: string) => section(title).findAll((n) => String(n.type) === "Row").map((n) => [n.props.title, n.props.detail]);

  it.each([true, false])("keeps the completed prenatal test before the birth boundary (all day %s)", async all_day => {
    m.zone = "America/Los_Angeles";
    m.child = { id: "kid", name: "Isla", birth_date: "2027-03-10" };
    m.rows = [visit("screen", "Screening", all_day ? "2027-03-08T14:00:00Z" : "2027-03-09T01:00:00Z", { completed_test: true, all_day })];
    await mount();
    expect(rows("Pregnancy visits")).toEqual([["Screening", expect.stringMatching(/^Done · Mar 9/)]]);
    expect(section("Past visits")).toBeUndefined();
  });

  it.each([true, false])("shows a completed birth-day checkup before the viewer’s calendar reaches that date (all day %s)", async all_day => {
    m.zone = "America/Los_Angeles";
    m.child = { id: "kid", name: "Isla", birth_date: "2027-03-10" };
    m.rows = [visit("screen", "Screening", all_day ? "2027-03-09T14:00:00Z" : "2027-03-09T16:00:00Z", { completed_test: true, all_day })];
    await mount();
    expect(rows("Past visits")).toEqual([["Screening", expect.stringMatching(/^Done · Mar 10/)]]);
    expect(section("Pregnancy visits")).toBeUndefined();
  });

  it("labels a completed test Done on the day of the test even after unlinking", async () => {
    m.rows = [{ ...visit("screen", "Screening", "2027-03-09T14:00:00Z", { completed_test: true, all_day: true }), child_id: null }];
    await mount();
    expect(rows("Unlinked visits")).toEqual([["Screening", expect.stringMatching(/^Done · Mar 10/)]]);
  });

  it("lists booked visits soonest first and past ones newest first, each past one with its measurements", async () => {
    m.rows = [
      visit("two-week", "2-week checkup", "2027-02-03T23:00:00Z"),
      visit("first", "First-week well visit", "2027-01-23T23:00:00Z"),
      visit("four", "4-month well visit", "2027-05-20T14:00:00Z", { all_day: true }),
      visit("two", "2 month checkup", "2027-03-20T23:00:00Z"),
      { id: "g1", kind: "growth", title: "", body: "", child_id: "kid", occurred_at: "2027-02-04T00:00:00Z", data: { weight: 9.5, weight_unit: "lb", length: 21, length_unit: "in", event_id: "two-week" } },
      // Someone else's visit, and a party, are neither.
      { ...visit("other", "Sick visit", "2027-03-01T23:00:00Z"), child_id: "twin" },
      visit("party", "Baby shower", "2027-03-25T23:00:00Z", { category: "family" }),
    ];
    await mount();
    expect(rows("Booked visits").map(([title]) => title)).toEqual(["2 month checkup", "4-month well visit"]);
    expect(rows("Past visits")).toEqual([["2-week checkup", expect.stringMatching(/Feb 4 · 9 lb 8 oz · 21 in$/)], ["First-week well visit", expect.stringMatching(/Jan 24 · No measurements yet$/)]]);
    await act(async () => section("Past visits").findAll((n) => String(n.type) === "Row")[0].props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/event/[id]", params: { id: "two-week", history: "1", at: "2027-02-03T23:00:00.000Z" } });
    // A suggested age with its checkup booked says so, by the same name or the same age and a checkup's words.
    expect(button("Booked · Mar 21")).toBeDefined();
    expect(button("Booked · May 21")).toBeDefined();
    expect(words()).not.toMatch(/missed|overdue/i);
  });

  it("never calls a sick visit near an age that age's checkup", async () => {
    m.rows = [visit("sick", "Sick visit: fever", "2027-03-20T23:00:00Z"), visit("shots", "2-month shots", "2027-03-21T23:00:00Z")];
    await mount();
    expect(rows("Booked visits").map(([title]) => title)).toEqual(["Sick visit: fever", "2-month shots"]);
    expect(renderer!.root.findAll((n) => String(n.type) === "Button" && String(n.props.title).startsWith("Booked"))).toHaveLength(0);
  });

  it("says where booked and past visits will show while there are none", async () => {
    await mount();
    const text = words();
    expect(text).toContain("Visits you book for Isla show up here.");
    expect(text).toContain("Visits from before today show up here, with their measurements.");
  });

  it("puts the lists last on the page, so a visit added from an age lands below the button (UI-07)", async () => {
    await mount();
    const titles = renderer!.root.findAll((n) => String(n.type) === "Section").map((n) => n.props.title);
    expect(titles).toEqual(["Well visits", "Shots", "Vaccine schedules", "Booked visits", "Past visits"]);
  });

  it("reads every event first, with the lists waiting, then they and the measurements come in without moving anything she might tap (UI-07)", async () => {
    let done!: () => void;
    m.keep = new Promise<void>((resolve) => { done = resolve; });
    m.careRead = false; m.care = [];
    m.rows = [visit("two-week", "2-week checkup", "2027-02-03T23:00:00Z"),
      { id: "g1", kind: "growth", title: "", body: "", child_id: "kid", occurred_at: "2027-02-04T00:00:00Z", data: { weight: 9.5, weight_unit: "lb", event_id: "two-week" } }];
    await mount();
    expect(renderer!.root.findAll((n) => String(n.type) === "Loading")).toHaveLength(1);
    expect(section("Past visits")).toBeUndefined();
    const shotButton = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "Button").find((n) => n.props.title === "Record a shot");
    const schedule = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "MedicalSource").at(-1);
    for (const find of [shotButton, schedule]) await expectNothingAboveMoves(renderer!, find, async () => {
      done();
      await m.keep;
      renderer!.update(<WellVisits />);
    });
    // Before the read answers, a past visit shows its date alone, never a "No measurements yet" that isn't so.
    expect(rows("Past visits")).toEqual([["2-week checkup", expect.stringMatching(/Feb 4$/)]]);
    await expectNothingAboveMoves(renderer!, schedule, async () => { m.careRead = true; m.care = undefined; renderer!.update(<WellVisits />); });
    expect(rows("Past visits")).toEqual([["2-week checkup", expect.stringMatching(/Feb 4 · 9 lb 8 oz$/)]]);
  });

  it("says No measurements yet only once a whole read finds none", async () => {
    m.rows = [visit("two-week", "2-week checkup", "2027-02-03T23:00:00Z")];
    m.incomplete = true;
    await mount();
    expect(rows("Past visits")).toEqual([["2-week checkup", expect.stringMatching(/Feb 4$/)]]);
    m.incomplete = false;
    await act(async () => renderer!.update(<WellVisits />));
    expect(rows("Past visits")).toEqual([["2-week checkup", expect.stringMatching(/Feb 4 · No measurements yet$/)]]);
  });

  it("doesn't bring back a measurement another phone deleted", async () => {
    const event = visit("two-week", "2-week checkup", "2027-02-03T23:00:00Z");
    // Still in this phone's copy, but the read (with this phone's own changes) no longer has it.
    m.rows = [event, { id: "gone", kind: "growth", title: "", body: "", child_id: "kid", occurred_at: "2027-02-04T00:00:00Z", data: { weight: 9.5, weight_unit: "lb", event_id: "two-week" } }];
    m.care = [event];
    await mount();
    expect(rows("Past visits")).toEqual([["2-week checkup", expect.stringMatching(/Feb 4 · No measurements yet$/)]]);
  });

  it.each([true, false])("uses the recorded date throughout a completed first-week card (all day %s)", async all_day => {
    m.zone = "America/Los_Angeles";
    m.child = { id: "kid", name: "Isla", birth_date: "2027-03-05" };
    m.rows = [visit("screen", "Newborn checkup", all_day ? "2027-03-08T14:00:00Z" : "2027-03-08T16:00:00Z", { completed_test: true, all_day })];
    await mount();
    const date = renderer!.root.findAll(n => String(n.type) === "DateField").find(n => n.props.label === "Checkup date")!;
    expect(date.props).toMatchObject({ value: "2027-03-09", disabled: true });
    expect(button("Done · Mar 9")).toBeDefined();
  });

  it("shows the completed checkup even when the original booking is still on the calendar", async () => {
    m.zone = "America/Los_Angeles";
    m.child = { id: "kid", name: "Isla", birth_date: "2027-03-07" };
    m.rows = [visit("book", "First-week well visit", "2027-03-09T16:00:00Z"),
      visit("done", "Newborn checkup", "2027-03-09T16:00:00Z", { completed_test: true })];
    await mount();
    expect(renderer!.root.findAll(n => String(n.type) === "DateField").find(n => n.props.label === "Checkup date")!.props.value).toBe("2027-03-10");
    expect(button("Done · Mar 10")).toBeDefined();
  });

  it("keeps the first-week date editable after a prenatal test with the same title", async () => {
    m.zone = "America/Los_Angeles";
    m.child = { id: "kid", name: "Isla", birth_date: "2027-03-07" };
    m.rows = [visit("early", "First-week well visit", "2027-03-05T16:00:00Z", { completed_test: true })];
    await mount();
    expect(rows("Pregnancy visits")[0][1]).toMatch(/^Done · Mar 6/);
    expect(renderer!.root.findAll(n => String(n.type) === "DateField").find(n => n.props.label === "Checkup date")!.props.disabled).toBe(false);
    expect(button("On your calendar")).toBeUndefined();
  });

  it("uses a matched first-week visit's own date, read only, above the Done button", async () => {
    m.rows = [visit("newborn", "Newborn checkup", "2027-01-24T23:00:00Z")];
    await mount();
    const date = renderer!.root.findAll((n) => String(n.type) === "DateField").find((n) => n.props.label === "Checkup date")!;
    expect(date.props).toMatchObject({ value: "2027-01-25", disabled: true });
    expect(button("Done · Jan 25")).toBeDefined();
  });

  it("says when a checkup years away is booked, with its year", async () => {
    m.rows = [visit("five", "5-year well visit", "2032-01-22T23:00:00Z"), visit("eighteen", "18 month checkup", "2028-07-20T23:00:00Z")];
    await mount();
    expect(rows("Booked visits").map(([title]) => title)).toEqual(["18 month checkup", "5-year well visit"]);
    expect(button("Booked · Jul 21, 2028")).toBeDefined();
    expect(button("Booked · Jan 23, 2032")).toBeDefined();
  });

  it("keeps the pregnancy's visits after the birth, newest first, last on the page, each opening its visit", async () => {
    m.child = { id: "kid", name: "Isla", birth_date: "2027-01-20", due_date: "2027-01-25" };
    m.rows = [
      visit("twenty", "20-week ultrasound", "2026-09-04T23:00:00Z"),
      visit("thirty-six", "36-week visit", "2027-01-02T23:00:00Z"),
      // Her own visit for no baby, saved with this pregnancy's due date.
      { ...visit("glucose", "Glucose test", "2026-10-20T23:00:00Z", { due_date_snapshot: "2027-01-25" }), child_id: null, created_by: "mom" },
      visit("two-week", "2-week checkup", "2027-02-03T23:00:00Z"),
    ];
    await mount();
    expect(rows("Pregnancy visits")).toEqual([["36-week visit", expect.stringMatching(/Jan 3$/)], ["20-week ultrasound", expect.stringMatching(/Sep 5, 2026$/)]]);
    expect(rows("Past visits").map(([title]) => title)).toEqual(["2-week checkup"]);
    expect(renderer!.root.findAll((n) => String(n.type) === "Section").map((n) => n.props.title).at(-1)).toBe("Pregnancy visits");
    expect(rows("Unlinked visits")).toEqual([["Glucose test", expect.stringMatching(/Oct 21, 2026$/)]]);
    await act(async () => section("Unlinked visits").findAll((n) => String(n.type) === "Row")[0].props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/event/[id]", params: { id: "glucose", history: "1", at: "2026-10-20T23:00:00.000Z" } });
  });

  it.each([false, "offline"] as const)("offers retry when visits are unavailable (%s)", async result => {
    m.child = { id: "kid", name: "Isla", birth_date: null, due_date: "2027-04-01" };
    m.keep = Promise.resolve(result);
    if (result === "offline") m.rows = [visit("cached", "Cached visit", "2027-02-01T23:00:00Z")];
    await mount();
    expect(words()).toContain("Couldn’t refresh visits");
    if (result === "offline") expect(words()).toContain("Cached visit");
    m.keep = Promise.resolve(true);
    await act(async () => button("Retry").props.onPress());
    expect(words()).not.toContain("Couldn’t refresh visits");
    expect(button("Retry")).toBeUndefined();
    if (result === false) expect(section("Past appointments")).toBeUndefined();
  });

  it("lists the pregnancy's past visits before the birth too, under its note", async () => {
    m.child = { id: "kid", name: "Isla", birth_date: null, due_date: "2027-04-01" };
    m.rows = [visit("done", "28-week visit", "2027-02-01T23:00:00Z", { due_date_snapshot: "2027-04-01" }), visit("next", "32-week visit", "2027-03-20T23:00:00Z")];
    await mount();
    expect(words()).toContain("These start after birth");
    expect(rows("Past appointments").map(([title]) => title)).toEqual(["28-week visit"]);
    expect(section("Pregnancy visits")).toBeUndefined();
  });

  it("does not switch siblings when the requested profile disappears", async () => {
    m.params = { child: "removed" };
    await mount();
    expect(words()).toContain("profile is no longer available");
    expect(words()).not.toContain("Doctor summary");
    await act(async () => button("Open Well visits & shots").props.onPress());
    expect(m.setParams).toHaveBeenCalledWith({ child: undefined });
  });

  it.each([true, false])("keeps personal visits separate after the last personal profile is removed (family %s)", async family => {
    m.child = family ? { id: "other", name: "Other", space_id: "fam" } : null;
    m.spaces = [{ id: "fam", kind: "family", role: "parent" }];
    m.rows = [{ ...visit("scan", "Private scan", "2026-12-10T01:00:00Z"), child_id: null }];
    await mount();
    expect(rows("Unlinked personal visits").map(([title]) => title)).toEqual(["Private scan"]);
    expect(section("Unlinked visits")).toBeUndefined();
  });

  it.each(["none", "personal", "caregiver"])("keeps unlinked family history for parents after the last child is removed (%s)", async mode => {
    m.child = mode === "personal" ? { id: "other", name: "Other", space_id: "mine" } : null;
    m.spaces = [{ id: "fam", kind: "family", role: mode === "caregiver" ? "caregiver" : "parent" }];
    m.rows = ["mom", "dad"].map(created_by => ({ ...visit(created_by, created_by, "2026-12-10T01:00:00Z",
      { due_date_snapshot: "2027-01-25" }), space_id: "fam", child_id: null, created_by }));
    m.rows.push({ ...visit("scan", "Ultrasound", "2026-12-15T01:00:00Z"), space_id: "fam", child_id: null });
    await mount();
    expect(section("Pregnancy visits")).toBeUndefined();
    if (mode === "caregiver") expect(section("Unlinked family visits")).toBeUndefined();
    else expect(rows("Unlinked family visits").map(([title]) => title)).toEqual(["Ultrasound", "mom", "dad"]);
  });

  it("leaves the pregnancy's visits off a caregiver's page", async () => {
    m.child = { id: "kid", name: "Isla", birth_date: "2027-01-20", due_date: "2027-01-25", space_id: "fam" };
    m.spaces = [{ id: "fam", kind: "family", role: "caregiver" }];
    m.rows = [visit("thirty-six", "36-week visit", "2027-01-02T23:00:00Z")];
    await mount();
    expect(section("Pregnancy visits")).toBeUndefined();
  });

  it("opens this baby's doctor summary from the top of the page", async () => {
    await mount();
    const link = renderer!.root.findAll((n) => String(n.type) === "QuietRow").find((n) => n.props.title === "Doctor summary")!;
    await act(async () => link.props.onPress());
    expect(m.push).toHaveBeenCalledWith({ pathname: "/doctor-summary", params: { child: "kid" } });
  });
});

it("keeps two same-name shots on separate clinic and profile dates across the date line", async () => {
  m.zone = "Pacific/Honolulu";
  const shot = { kind: "custom", title: "Example shot", child_id: "kid", body: "", data: { label: "Shot" } };
  m.rows = [
    { id: "clinic", kind: "event", child_id: "kid", title: "Checkup", occurred_at: "2027-03-09T11:00:00Z",
      data: { category: "appointment", completed_test: true, timezone: "Pacific/Kiritimati" } },
    { ...shot, id: "first", occurred_at: "2027-03-09T11:30:00Z" },
    { ...shot, id: "second", occurred_at: "2027-03-09T22:00:00Z", data: { ...shot.data, event_id: "clinic" } },
  ];
  await mount();
  expect(renderer!.root.findAll(n => String(n.type) === "Row" && n.props.icon === "medkit-outline").map(n => n.props.detail))
    .toEqual(["March 10, 2027 · Checkup", "March 9, 2027"]);
});

it("puts Help in Well visits' header", async () => {
  await mount();
  expect(renderer!.root.findAll((n) => String(n.type) === "CareActions")).toHaveLength(1);
});
