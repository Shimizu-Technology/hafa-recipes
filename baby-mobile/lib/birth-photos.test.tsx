import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { birthMoments, birthPhotoInstant, newBirthRecord } from "./birth";
import { galleryItems } from "./gallery";
import { expectNothingAboveMoves } from "./expect-ui07";
import { emptyState, type BabyRecord, type Bootstrap, type Child, type DeviceState } from "./models";

const m = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), back: vi.fn(), toast: vi.fn(), params: {} as Record<string, string>, fontScale: 1, read: [] as any[], asked: [] as any[], readError: "", refresh: vi.fn() }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", useWindowDimensions: () => ({ fontScale: m.fontScale }) }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `id-${Math.random().toString(36).slice(2)}` }));
vi.mock("expo-router", () => ({ router: { push: m.push, back: m.back }, useLocalSearchParams: () => m.params }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/use-events", () => ({ keepEvents: async () => undefined }));
// The birth day's own read: what the API has for that day, past the phone's newest rows.
vi.mock("../lib/today-care", () => ({ useTodayCare: (asked: unknown) => { m.asked.push(asked); return { all: m.read, error: m.readError, loading: false, refresh: m.refresh }; } }));
vi.mock("../components/medical-source", () => ({ MedicalSource: "MedicalSource" }));
vi.mock("@/components/hospital-fields", () => ({ HospitalFields: "HospitalFields" }));
vi.mock("@/components/visit-papers", () => ({ VisitPapers: "VisitPapers" }));
vi.mock("@/components/record-row", () => ({ RecordRow: "RecordRow" }));
vi.mock("@/components/birth-day", () => ({ BirthTimeline: "BirthTimeline" }));
vi.mock("../components/record-menu", () => ({ deleteWithUndo: async () => true }));
const ui = vi.hoisted(() => ({ Button: "Button", Choice: "Choice", Chips: "Chips", Copy: "Copy", Grouped: "Grouped", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget", Row: "Row",
  Screen: "Screen", Section: "Section", fonts: {}, typeScale: {}, tap: vi.fn(), useColors: () => ({}), useClosingToast: () => m.toast, useToast: () => m.toast }));
vi.mock("../components/ui", () => ui);
vi.mock("@/components/ui", () => ui);
import { BirthWelcome } from "../components/this-week";
import BirthRecord from "../app/birth-record";

const zone = "Pacific/Guam";
const mia = { id: "c", name: "Mia", birth_date: "2026-12-10", revision: 4, space_id: "fam", details: { birth_time: "03:15" } } as unknown as Child;
const row = (id: string, kind: BabyRecord["kind"], data: BabyRecord["data"], occurred_at = "2026-12-10T05:00:00.000Z", extra: Partial<BabyRecord> = {}) =>
  ({ id, kind, title: "", body: "", child_id: "c", occurred_at, data: { attachment_ids: [`${id}-file`], ...data }, revision: 1,
    created_at: occurred_at, updated_at: occurred_at, space_id: "fam", ...extra }) as BabyRecord;

describe("photos from the birth", () => {
  it("are the baby's moments and firsts on the birth day, on the family's clock", () => {
    const records = [
      row("moment", "journal", { moment: true }),
      row("born", "milestone", {}),
      // 11:30 PM Dec 10 in Guam is still the birth day.
      row("late", "journal", { moment: true }, "2026-12-10T13:30:00.000Z"),
      row("next-day", "journal", { moment: true }, "2026-12-10T14:30:00.000Z"),
      row("diary", "journal", {}),
      row("worry", "journal", { concern: true }),
      row("cdc", "milestone", { milestone_id: "2m-1" }),
      row("other-baby", "journal", { moment: true }, undefined, { child_id: "x" }),
    ];
    expect(birthMoments(records, mia, zone).map((one) => one.id)).toEqual(["born", "moment", "late"]);
    expect(birthMoments(records, { ...mia, birth_date: null }, zone)).toEqual([]);
  });
  it("picked later, go on the birth day at the birth time, or noon; on the day itself, now", () => {
    const later = new Date("2026-12-12T00:00:00.000Z"), sameDay = new Date("2026-12-10T08:00:00.000Z");
    expect(birthPhotoInstant(mia, zone, later).toISOString()).toBe("2026-12-09T17:15:00.000Z");
    expect(birthPhotoInstant({ ...mia, details: {} }, zone, later).toISOString()).toBe("2026-12-10T02:00:00.000Z");
    expect(birthPhotoInstant(mia, zone, sameDay)).toBe(sameDay);
  });
  it("show a caregiver nothing until a parent turns that on, and never the hospital papers", () => {
    const papers = { ...newBirthRecord(mia, "record", zone), data: { ...newBirthRecord(mia, "record", zone).data, attachment_ids: ["paper"] } },
      hidden = row("moment", "journal", { moment: true }), shown = row("shown", "journal", { moment: true, caregivers: true }),
      boot = (role: "parent" | "caregiver") => ({ spaces: [{ id: "fam", kind: "family", role }] }) as unknown as Bootstrap,
      ids = (rows: BabyRecord[], role: "parent" | "caregiver") => galleryItems(rows, boot(role), "c", new Set()).map((item) => item.id);
    expect(ids([hidden, papers], "parent")).toEqual(["moment-file", "paper"]);
    expect(ids([hidden, papers], "caregiver")).toEqual([]);
    expect(ids([hidden, shown, papers], "caregiver")).toEqual(["shown-file"]);
  });
});

describe("Today's welcome after the birth", () => {
  let renderer: ReactTestRenderer | undefined;
  const all = (type: string) => renderer!.root.findAll((node) => String(node.type) === type);
  const rowTitled = (title: string) => (root: ReactTestRenderer["root"]) => root.findAll((node) => String(node.type) === "Row" && node.props.title === title)[0];
  function setup(hiddenToday?: string[]) {
    let state = { ...emptyState(), hiddenToday } as DeviceState;
    m.baby = { get state() { return state; }, records: [], commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { state = change(state); }) };
  }
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.push.mockClear(); m.toast.mockClear(); m.fontScale = 1; setup(); });
  afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });
  const mount = async (child = mia, today = new Date(2026, 11, 10), family = true) => {
    await act(async () => { renderer = create(<BirthWelcome child={child} today={today} family={family} />); });
  };

  it("offers photos of the baby as a moment on the birth day, and the papers on the birth record, in plain words", async () => {
    await mount();
    expect(all("Section")[0].props.title).toBe("Welcome, Mia");
    expect(all("Row").map((one) => [one.props.title, one.props.detail])).toEqual([
      ["Photos of Mia", "Of the baby and what’s going on. Shared with your family; caregivers only if you choose."],
      ["Hospital papers", "Photos and PDFs of the papers. Only parents see them."]]);
    await act(async () => all("Row")[0].props.onPress());
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "journal", mode: "photo", born: "1", child: "c" } });
    await act(async () => all("Row")[1].props.onPress());
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/birth-record", params: { id: "c" } });
  });
  it("says a moment starts Just me when that's where her new entries start (#1017)", async () => {
    m.baby.state.bootstrap = { profile: { timezone: zone, new_entries_shared: false } } as never;
    await mount();
    expect(all("Row")[0].props.detail).toBe("Of the baby and what’s going on. Starts as Just me; you can share it when you save.");
  });
  it("says how many photos she's added, counting those still uploading, and Add more opens several at once", async () => {
    m.baby.records = [row("moment", "journal", { moment: true }), row("other-day", "journal", { moment: true }, "2026-12-12T05:00:00.000Z")];
    m.baby.state.outbox = [{ id: "s", type: "save", generation: 1, record: { ...row("moment", "journal", { moment: true }) }, files: [{ id: "f", uri: "file:///f.jpg", name: "f.jpg", mime_type: "image/jpeg" }] }] as never;
    await mount();
    expect(all("Row")[0].props).toMatchObject({ title: "Photos of Mia", detail: "2 photos · Add more" });
  });
  it("says nothing about family or caregivers for a baby who's only hers, and names no one when there's no name", async () => {
    await mount({ ...mia, name: " " }, undefined, false);
    expect(all("Section")[0].props.title).toBe("Welcome, little one");
    expect(all("Row").map((one) => one.props.title)).toEqual(["Photos of your baby", "Hospital papers"]);
    expect(JSON.stringify(all("Row").map((one) => one.props.detail))).not.toMatch(/family|caregiver/);
  });
  it("at the largest text, leaves the title the whole width and puts Hide under the rows", async () => {
    m.fontScale = 3.1;
    await mount();
    expect(all("Section")[0].props.action).toBeUndefined();
    const hide = all("Button").find((one) => one.props.accessibilityLabel === "Hide Welcome")!;
    expect(hide.props.title).toBe("Hide");
    await act(async () => { hide.props.onPress(); });
    expect(m.baby.state.hiddenToday).toEqual(["welcome:c"]);
  });
  it("is there for the first two weeks only", async () => {
    await mount(mia, new Date(2026, 11, 23));
    expect(all("Section")).toHaveLength(1);
    await act(async () => renderer!.unmount());
    await mount(mia, new Date(2026, 11, 24));
    expect(renderer!.toJSON()).toBeNull();
  });
  it("hides for that baby on this phone, says where the photos and papers still are, and Undo brings it back", async () => {
    await mount();
    await act(async () => { all("Section")[0].props.action.props.onPress(); });
    expect(m.baby.state.hiddenToday).toEqual(["welcome:c"]);
    expect(m.toast.mock.calls[0][0]).toBe("Hidden. Mia’s birth record is on their profile, with the hospital papers and photos.");
    await act(async () => renderer!.update(<BirthWelcome child={mia} today={new Date(2026, 11, 10)} family />));
    expect(renderer!.toJSON()).toBeNull();
    await act(async () => { m.toast.mock.calls[0][1].onPress(); });
    await act(async () => renderer!.update(<BirthWelcome child={mia} today={new Date(2026, 11, 10)} family />));
    expect(all("Row")).toHaveLength(2);
    // Another baby's welcome isn't hidden with it.
    await act(async () => { await m.baby.commit((s: DeviceState) => ({ ...s, hiddenToday: ["welcome:other"] })); });
    await act(async () => renderer!.update(<BirthWelcome child={mia} today={new Date(2026, 11, 10)} family />));
    expect(all("Row")).toHaveLength(2);
  });
  it("opens each on its own screen: nothing above what she tapped moves (UI-07)", async () => {
    await mount();
    await expectNothingAboveMoves(renderer!, rowTitled("Hospital papers"), () => rowTitled("Photos of Mia")(renderer!.root).props.onPress());
    await expectNothingAboveMoves(renderer!, rowTitled("Hospital papers"), () => rowTitled("Hospital papers")(renderer!.root).props.onPress());
  });
});

describe("the birth record's photos", () => {
  let renderer: ReactTestRenderer | undefined;
  const all = (type: string) => renderer!.root.findAll((node) => String(node.type) === type);
  function setup(role = "parent", records: BabyRecord[] = []) {
    const state = { ...emptyState(), bootstrap: { generation: 4, profile: { timezone: zone }, children: [mia],
      spaces: [{ id: "fam", kind: "family", role, generation: 1 }] } } as unknown as DeviceState;
    m.baby = { owner: "kami", records, state, sync: vi.fn(), commit: vi.fn() };
  }
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); m.push.mockClear(); m.toast.mockClear(); m.params = { id: "c" }; m.read = []; m.asked = []; m.readError = ""; m.refresh.mockClear(); setup(); });
  afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });
  const mount = async () => { await act(async () => { renderer = create(<BirthRecord />); }); };
  const heading = (root: ReactTestRenderer["root"]) => root.findAll((node) => String(node.type) === "Copy" && node.props.children === "Photos of Mia")[0];

  it("lists the birth day's moments under the papers, and adds more there, shared as moments are", async () => {
    setup("parent", [row("moment", "journal", { moment: true }), row("next-day", "journal", { moment: true }, "2026-12-11T05:00:00.000Z")]);
    await mount();
    expect(all("VisitPapers")).toHaveLength(1);
    expect(all("RecordRow").map((one) => one.props.record.id)).toEqual(["moment"]);
    expect(JSON.stringify(all("Copy").map((one) => one.props.children))).toContain("Shared with your family; caregivers see them only if you choose.");
    expect(all("Copy")[0].props.children).toContain("Both parents see the papers; caregivers don’t.");
    const add = all("Button").find((one) => one.props.title === "Add photos of Mia")!;
    await act(async () => add.props.onPress());
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/edit", params: { kind: "journal", mode: "photo", born: "1", child: "c" } });
  });
  it("a moment arriving lists under its heading: the papers and heading above it don't move (UI-07)", async () => {
    await mount();
    expect(all("RecordRow")).toHaveLength(0);
    await expectNothingAboveMoves(renderer!, heading, () => {
      m.baby.records = [row("moment", "journal", { moment: true })];
      renderer!.update(<BirthRecord />);
    });
    expect(all("RecordRow")).toHaveLength(1);
  });
  it("reads the birth day's moments, so ones past the phone's newest rows still list (#1017)", async () => {
    m.read = [row("older", "journal", { moment: true }), row("first", "milestone", {}, "2026-12-10T06:00:00.000Z")];
    setup("parent", [row("moment", "journal", { moment: true }, "2026-12-10T05:30:00.000Z")]);
    await mount();
    expect(m.asked[0]).toMatchObject({ kinds: ["journal", "milestone"], child: "c", occurred_from: "2026-12-09T14:00:00.000Z", occurred_to: "2026-12-10T14:00:00.000Z", poll: false });
    expect(all("RecordRow").map((one) => one.props.record.id)).toEqual(["older", "moment", "first"]);
  });
  it("lists them under Add, so the button never moves when they arrive (UI-07)", async () => {
    await mount();
    const add = (root: ReactTestRenderer["root"]) => root.findAll((node) => String(node.type) === "Button" && node.props.title === "Add photos of Mia")[0];
    await expectNothingAboveMoves(renderer!, add, () => { m.read = [row("older", "journal", { moment: true })]; renderer!.update(<BirthRecord />); });
    expect(all("RecordRow")).toHaveLength(1);
  });
  it("lists the birth day's moments last, so nothing she can see moves when they arrive (UI-07)", async () => {
    await mount();
    const fields = (root: ReactTestRenderer["root"]) => root.findAll((node) => String(node.type) === "HospitalFields")[0];
    await expectNothingAboveMoves(renderer!, fields, () => { m.read = [row("older", "journal", { moment: true })]; renderer!.update(<BirthRecord />); });
    const order = renderer!.root.findAll((node) => ["HospitalFields", "RecordRow"].includes(String(node.type))).map((node) => String(node.type));
    expect(order).toEqual(["HospitalFields", "RecordRow"]);
    expect(JSON.stringify(all("Copy").map((one) => one.props.children))).toContain("From the birth day");
  });
  it("says when the birth day's entries couldn't load, without promising photos, with Try again, and nothing when there are none", async () => {
    await mount();
    expect(JSON.stringify(all("Copy").map((one) => one.props.children))).not.toContain("From the birth day");
    m.readError = "Offline";
    await act(async () => renderer!.update(<BirthRecord />));
    expect(JSON.stringify(all("Copy").map((one) => one.props.children))).toContain("Couldn’t load the birth day’s entries. They’re still in Journal and Photos & papers.");
    await act(async () => all("Button").find((one) => one.props.title === "Try again")!.props.onPress());
    expect(m.refresh).toHaveBeenCalled();
    // What's on the phone still lists, failed read or not.
    m.baby.records = [row("moment", "journal", { moment: true })];
    await act(async () => renderer!.update(<BirthRecord />));
    expect(all("RecordRow")).toHaveLength(1);
    expect(all("Button").some((one) => one.props.title === "Try again")).toBe(false);
  });
  it("says each moment starts Just me when that's where her new entries start (#1017)", async () => {
    m.baby.state.bootstrap.profile.new_entries_shared = false;
    await mount();
    expect(JSON.stringify(all("Copy").map((one) => one.props.children))).toContain("Each starts as Just me; you can share it when you save.");
  });
  it("says a save that fails in a toast, with nothing put above the papers (#1009)", async () => {
    m.baby.commit = vi.fn(async () => { throw Error("No room on this phone."); });
    await mount();
    await act(async () => { all("HospitalFields")[0].props.onChange({ place: "Guam Memorial" }); });
    await act(async () => { await all("Screen")[0].props.footer.props.onPress(); });
    expect(m.toast).toHaveBeenLastCalledWith("No room on this phone.");
    expect(all("Notice")).toHaveLength(0);
  });
  it("is a parent's: a caregiver sees neither the papers nor the photos here", async () => {
    setup("caregiver", [row("moment", "journal", { moment: true, caregivers: true })]);
    await mount();
    expect(all("VisitPapers")).toHaveLength(0);
    expect(all("RecordRow")).toHaveLength(0);
    expect(all("Notice")[0].props.children).toBe("Only a parent can see and change the birth record.");
  });
});
