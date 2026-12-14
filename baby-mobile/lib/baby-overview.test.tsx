import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BabyRecord, Child, EventOccurrence, RecordData } from "./models";
import { expectNothingAboveMoves } from "./expect-ui07";

const m = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), open: vi.fn(), gallery: [] as unknown[], upcoming: [] as unknown[], care: {} as Record<string, unknown[]>,
  titles: {} as Record<string, string>, fontScale: 1 }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", useWindowDimensions: () => ({ fontScale: m.fontScale }) }));
vi.mock("expo-router", () => ({ router: { push: m.push } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("./context", () => ({ useBaby: () => m.baby }));
vi.mock("./use-gallery", () => ({ useGallery: () => ({ items: m.gallery }) }));
vi.mock("./use-events", () => ({ useUpcomingEvents: () => ({ items: m.upcoming }) }));
vi.mock("./today-care", () => ({ useTodayCare: ({ kinds }: { kinds: string[] }) => ({ all: m.care[kinds[0]] ?? [] }) }));
vi.mock("./visit-titles", () => ({ useVisitTitles: () => (id: string) => m.titles[id] }));
vi.mock("../components/event-row", () => ({ openEvent: m.open }));
vi.mock("../components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
const ui = vi.hoisted(() => ({ Copy: "Copy", Grouped: "Grouped", HeaderAction: "HeaderAction", Icon: "Icon", PressTarget: "PressTarget", Row: "Row", Screen: "Screen",
  radii: { card: 24 }, typeScale: { caption: {} }, useColors: () => ({ surface: "#fff", muted: "#999" }) }));
vi.mock("../components/ui", () => ui);
import { BabyOverview, atBirthWords, lastGrowth, latestPhoto, nextVisit, photoHeight } from "../components/baby-overview";
import { galleryItems } from "./gallery";
import { goingHomeTitle } from "./birth-sync";
import { rememberAttachmentType } from "./concerns";
import { birthWords, measuredOn } from "./growth-chart";
import { bornMeasures } from "./birth-day";
import { localEntries } from "./doctor-summary";
import { emptyState, type DeviceState } from "./models";

const zone = "Pacific/Guam", parentSpaces = [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }],
  caregiverSpaces = [...parentSpaces, { id: "f", kind: "family", role: "caregiver", generation: 1, access_version: 1 }];
const mia = (extra: Partial<Child> = {}): Child => ({ id: "mia", name: "Mia", revision: 1, birth_date: "2026-12-01", details: { weight_at_birth_g: 3402 }, space_id: "p", ...extra });
const record = (id: string, kind: BabyRecord["kind"], at: string, data: RecordData, title = id): BabyRecord => ({ id, kind, title, body: "", child_id: "mia",
  occurred_at: at, data, revision: 1, created_at: at, updated_at: at, space_id: "p" });
const visit = (id: string, title: string, start: string, child: string | null): EventOccurrence => ({ event_id: id, original_start: start, occurrence_start: start, occurrence_end: null,
  all_day: false, timezone: zone, title, category: "appointment", location: null, attendees: [], child_id: child, repeats: false, changed: false, revision: 1 });

let renderer: ReactTestRenderer | undefined;
function setup(child: Child, spaces = parentSpaces) {
  m.baby = { state: { selectedChild: "mia", bootstrap: { generation: 1, personal_space_id: "p", spaces, children: [child], profile: { timezone: zone } } }, commit: vi.fn(async () => undefined) };
}
const mount = async (child: Child) => { await act(async () => { renderer = create(<BabyOverview child={child} />); }); };
const rows = () => renderer!.root.findAll((n) => String(n.type) === "Row").map((n) => n.props);
const line = (title: string) => rows().find((row) => row.title === title)?.detail;
/** Everything a baby born Dec 1 has by Dec 9: a photo, a visit coming, a checkup's weight, Hep B and a first smile. */
function filled() {
  m.gallery = [{ id: "photo-1", source: "moment", record: record("moment", "journal", "2026-12-05T02:00:00Z", { moment: true }) }];
  m.upcoming = [visit("mine", "My postpartum visit", "2026-12-10T00:00:00Z", null), visit("v2", "2-week checkup", "2026-12-15T00:00:00Z", "mia")];
  m.care = {
    growth: [record("born", "growth", "2026-12-01T02:00:00Z", { weight: 7.5, weight_unit: "lb" }), record("checkup", "growth", "2026-12-05T02:00:00Z", { weight: 7.25, weight_unit: "lb", event_id: "v1" })],
    custom: [record("hep-b", "custom", "2026-12-01T02:00:00Z", { label: "Shot" }, "Hep B")],
    milestone: [record("smile", "milestone", "2026-12-07T02:00:00Z", {}, "First smile")],
  };
  m.titles = { v1: "1-week checkup" };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: new Date("2026-12-09T02:00:00Z"), toFake: ["Date"] });
  m.gallery = []; m.upcoming = []; m.care = {}; m.titles = {}; m.fontScale = 1; m.push.mockReset(); m.open.mockReset();
});
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("shows a born baby's photo, next visit, last growth, shots, firsts and Birth record, each opening its list", async () => {
  setup(mia()); filled();
  await mount(mia());
  expect(renderer!.root.findByType("Screen" as never).props.title).toBe("Mia");
  expect(renderer!.root.findAll((n) => String(n.type) === "SavedThumb").map((n) => n.props.id)).toEqual(["photo-1"]);
  expect(rows().map((row) => [row.title, row.detail])).toEqual([
    // Her own visit on no baby isn't the baby's.
    ["Next visit", expect.stringMatching(/^2-week checkup\n/)],
    ["Last growth", "7 lb 4 oz · 1-week checkup, Dec 5"],
    ["Shots", "1 shot · latest Hep B, Dec 1"],
    ["Firsts", "1 first · latest First smile, Dec 7"],
    ["Birth record", "Born Dec 1 · 7 lb 8 oz"],
  ]);
  for (const row of rows()) await act(async () => row.onPress());
  expect(m.open).toHaveBeenCalledWith(m.upcoming[1]);
  expect(m.push.mock.calls.map(([to]) => to)).toEqual([
    { pathname: "/growth", params: { child: "mia" } }, { pathname: "/well-visits", params: { child: "mia" } }, { pathname: "/milestones", params: { child: "mia" } },
    { pathname: "/birth-record", params: { id: "mia" } }]);
  await act(async () => renderer!.root.findByProps({ accessibilityHint: "Opens Photos & papers" }).props.onPress());
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/photos", params: { child: "mia" } });
  const edit = renderer!.root.findByType("Screen" as never).props.action;
  expect(edit.props.title).toBe("Edit details");
  await act(async () => edit.props.onPress());
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/child", params: { id: "mia", edit: "1" } });
});

it("says what's missing on each card rather than leaving one out, and Add a visit adds one for this baby", async () => {
  setup(mia({ details: {} }));
  await mount(mia({ details: {} }));
  expect(renderer!.root.findByProps({ accessibilityHint: "Opens Photos & papers" }).props.accessibilityLabel).toBe("No photos yet");
  expect(rows().map((row) => row.detail)).toEqual(["No visit booked\nAdd a visit", "Nothing measured yet", "None recorded yet", "None yet", "Born Dec 1"]);
  await act(async () => rows()[0].onPress());
  expect(m.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "event", day: "2026-12-09", child: "mia" } });
});

it("opens Well visits and Milestones for another baby by name, leaving the baby Today shows as it was", async () => {
  const twin = mia({ id: "rae", name: "Rae" });
  setup(mia()); m.baby.state.bootstrap.children.push(twin);
  await mount(twin);
  for (const title of ["Shots", "Firsts"]) await act(async () => rows().find((row) => row.title === title)!.onPress());
  expect(m.push.mock.calls.map(([to]) => to)).toEqual([{ pathname: "/well-visits", params: { child: "rae" } }, { pathname: "/milestones", params: { child: "rae" } }]);
  expect(m.baby.commit).not.toHaveBeenCalled();
  expect(m.baby.state.selectedChild).toBe("mia");
});

it("passes over a file that turns out not to be a photo, and shows the newest one that is", async () => {
  setup(mia());
  m.gallery = [{ id: "scan.pdf", source: "journal", record: record("note", "journal", "2026-12-08T02:00:00Z", {}) },
    { id: "smile.jpg", source: "moment", record: record("moment", "journal", "2026-12-05T02:00:00Z", { moment: true }) }];
  await mount(mia());
  const thumb = () => renderer!.root.findByType("SavedThumb" as never);
  expect(thumb().props.id).toBe("scan.pdf");
  rememberAttachmentType("scan.pdf", "application/pdf");
  await act(async () => thumb().props.onKnown());
  expect(thumb().props.id).toBe("smile.jpg");
});

it("before the birth, keeps every card with a line saying when it starts", async () => {
  const expecting = mia({ birth_date: null, due_date: "2027-01-20", details: {} });
  setup(expecting);
  await mount(expecting);
  expect(rows().map((row) => [row.title, row.detail])).toEqual([
    ["Next visit", "No visit booked\nAdd a visit"], ["Last growth", "Starts once Mia is here"], ["Shots", "Starts once Mia is here"], ["Firsts", "Starts once Mia is here"]]);
  expect(renderer!.root.findByType("Screen" as never).props.subtitle).toBeUndefined();
});

describe("a caregiver", () => {
  it("gets no Edit details and no Birth record", async () => {
    const theirs = mia({ space_id: "f" });
    setup(theirs, caregiverSpaces); filled();
    await mount(theirs);
    expect(renderer!.root.findByType("Screen" as never).props.action).toBeUndefined();
    expect(rows().map((row) => row.title)).toEqual(["Next visit", "Last growth", "Shots", "Firsts"]);
  });
  it("sees only a photo a parent showed them as the latest, never a parent-only one or the hospital's papers", () => {
    const at = (day: number) => `2026-12-0${day}T02:00:00Z`,
      shown = { ...record("shown", "journal", at(2), { moment: true, caregivers: true, attachment_ids: ["shown.jpg"] }), space_id: "f" },
      parentOnly = { ...record("parents", "journal", at(4), { moment: true, attachment_ids: ["parents.jpg"] }), space_id: "f" },
      papers = { ...record("birth", "event", at(5), { birth_record: true, attachment_ids: ["papers.jpg"] }), space_id: "f" },
      bootstrap = { spaces: caregiverSpaces } as never;
    expect(latestPhoto(galleryItems([shown, parentOnly, papers], bootstrap, "mia", new Set()))?.id).toBe("shown.jpg");
    // A parent sees their newest photo, and still never a paper.
    expect(latestPhoto(galleryItems([shown, parentOnly, papers], { spaces: [...parentSpaces, { ...caregiverSpaces[1], role: "parent" }] } as never, "mia", new Set()))?.id).toBe("parents.jpg");
  });
});

describe("At birth", () => {
  it("comes from the birth day's entries and setup, never the going-home weight on the same day", async () => {
    const child = mia();
    setup(child);
    m.care = { growth: [record("home", "growth", "2026-12-01T02:00:00Z", { weight: 3.2, weight_unit: "kg" }, goingHomeTitle)] };
    await mount(child);
    expect(line("Last growth")).toBe("3.2 kg · Going home, Dec 1");
    // Setup's 3402 g, in the unit of her newest measurement, as the Growth chart shows it.
    expect(line("Birth record")).toBe("Born Dec 1 · 3.4 kg");
  });
  it("reads a checkup on the birth day as that checkup", () => {
    const rows = [record("check", "growth", "2026-12-01T05:00:00Z", { weight: 7.25, weight_unit: "lb", event_id: "v0" })];
    expect(lastGrowth(rows, mia(), "2026-12-09", zone, (id) => (id === "v0" ? "Hospital checkup" : undefined))).toBe("7 lb 4 oz · Hospital checkup, Dec 1");
    expect(lastGrowth(rows, mia(), "2026-12-09", zone)).toBe("7 lb 4 oz · At a visit, Dec 1");
  });
  it("labels the birth's own entry, and with nothing logged reads setup's answers", () => {
    expect(lastGrowth([record("born", "growth", "2026-12-01T02:00:00Z", { weight: 7.5, weight_unit: "lb" })], mia(), "2026-12-09", zone)).toBe("7 lb 8 oz · At birth, Dec 1");
    expect(lastGrowth([], mia(), "2026-12-09", zone)).toBe("7 lb 8 oz · At birth, Dec 1");
    expect(lastGrowth([], mia({ details: {} }), "2026-12-09", zone)).toBeNull();
  });
});

it("keeps the next visit's own baby: her visit on no baby, and other categories, aren't it", () => {
  const items = [visit("mine", "Mine", "2026-12-10T00:00:00Z", null), { ...visit("party", "Party", "2026-12-11T00:00:00Z", "mia"), category: "celebration" as const },
    visit("v2", "2-week checkup", "2026-12-15T00:00:00Z", "mia")];
  expect(nextVisit(items, mia(), new Date(), zone)?.event_id).toBe("v2");
});

it("draws every card from the start, so what arrives later moves nothing (UI-07)", async () => {
  setup(mia());
  await mount(mia());
  const birth = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "Row" && n.props.title === "Birth record")[0],
    frame = (node: ReactTestInstance) => String(node.type) === "PressTarget" && node.props.accessibilityHint === "Opens Photos & papers";
  expect([renderer!.root.find(frame).props.style].flat()[0].height).toBe(photoHeight);
  // Each row keeps its number of detail lines, empty or filled: the visit's name and time get one each.
  const lines = () => rows().map((row) => [row.detailLines, row.detail.split("\n").length]);
  const empty = lines();
  expect(empty).toEqual([[2, 2], [1, 1], [1, 1], [1, 1], [1, 1]]);
  await expectNothingAboveMoves(renderer!, birth, () => { filled(); renderer!.update(<BabyOverview child={mia()} />); }, { fixed: frame });
  expect(renderer!.root.findAll((n) => String(n.type) === "SavedThumb")).toHaveLength(1);
  expect(lines()).toEqual(empty);
});

it("lets every line wrap at large text, where the rows stack, rather than cut a visit's time off", async () => {
  setup(mia()); filled(); m.fontScale = 2;
  await mount(mia());
  expect(rows().map((row) => row.detailLines)).toEqual([undefined, undefined, undefined, undefined, undefined]);
});

describe("one At birth everywhere (D7 review)", () => {
  // Setup says 7 lb 8 oz. A checkup the same day weighed 7 lb 4 oz: that's the checkup's, never the birth's.
  const checkup = record("check", "growth", "2026-12-01T05:00:00Z", { weight: 7.25, weight_unit: "lb", event_id: "v0" }), rows = [checkup];
  it("the overview, Growth, the birth-day card and the doctor summary all say 7 lb 8 oz", () => {
    expect(atBirthWords(rows, mia(), zone)).toEqual(["7 lb 8 oz"]);
    const points = measuredOn(rows, mia(), "girls", "weight", zone, "2026-12-09");
    expect(points.filter((point) => point.atBirth).map((point) => point.text)).toEqual(["7 lb 8 oz"]);
    expect(points.find((point) => point.record?.id === "check")?.atBirth).toBeUndefined();
    expect(bornMeasures(rows, mia(), zone)).toEqual(["About 7 lb 8 oz · 3,402 g"]);
    const state: DeviceState = { ...emptyState(), records: rows };
    const summary = localEntries(state, "mia", "2026-11-25", "2026-12-09", zone, undefined, undefined, undefined, "2026-12-01");
    expect(summary.birth).toEqual([]);
    expect(birthWords(mia(), summary.logs, zone, summary.birth)).toEqual(["7 lb 8 oz"]);
  });
  it("reads setup's birth measures in the unit she logs in now", () => {
    const later = record("later", "growth", "2026-12-06T02:00:00Z", { weight: 3.6, weight_unit: "kg" });
    expect(atBirthWords([later], mia({ details: { weight_at_birth_g: 3402, length_at_birth_cm: 50.8 } }), zone)).toEqual(["3.4 kg", "20 in"]);
  });
});
