import React from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BabyRecord, Child, EventOccurrence, RecordData, RecordPage } from "./models";
import { expectNothingAboveMoves } from "./expect-ui07";

const m = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), setParams: vi.fn(), open: vi.fn(), gallery: [] as unknown[], upcoming: [] as unknown[], care: {} as Record<string, unknown[]>,
  titles: {} as Record<string, string>, fontScale: 1, realGallery: false }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", useWindowDimensions: () => ({ fontScale: m.fontScale }) }));
vi.mock("expo-router", () => ({ Stack: { Screen: ({ options }: { options?: { headerRight?: () => React.ReactNode } }) => options?.headerRight?.() ?? null }, router: { push: m.push, setParams: m.setParams } }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "id" }));
vi.mock("./context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("./use-gallery", async (original) => {
  const { useGallery } = await original<typeof import("./use-gallery")>();
  return { useGallery: (...args: Parameters<typeof useGallery>) => m.realGallery ? useGallery(...args) : { items: m.gallery, coverItems: m.gallery } };
});
vi.mock("./use-events", async (original) => ({ ...await original<typeof import("./use-events")>(), useUpcomingEvents: () => ({ items: m.upcoming }) }));
vi.mock("./today-care", () => ({ useTodayCare: ({ kinds }: { kinds: string[] }) => ({ all: m.care[kinds[0]] ?? [] }) }));
vi.mock("./visit-titles", () => ({ useVisitInfo: () => (id: string) => ({ title: m.titles[id], data: {} }) }));
vi.mock("../components/event-row", () => ({ openEvent: m.open }));
vi.mock("../components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
const ui = vi.hoisted(() => ({ Chips: "Chips", Copy: "Copy", Grouped: "Grouped", HeaderAction: "HeaderAction", Icon: "Icon", PressTarget: "PressTarget", Row: "Row", Screen: "Screen",
  radii: { card: 24 }, typeScale: { caption: {} }, useColors: () => ({ surface: "#fff", muted: "#999" }) }));
vi.mock("../components/tab-stack", () => ({ CareActions: "CareActions", HeaderIconButton: "HeaderIconButton", headerActions: (element: unknown) => ({ headerRight: () => element }) }));
vi.mock("../components/ui", () => ui);
import { BabyOverview, atBirthWords, lastGrowth, latestPhoto, nextVisit, photoHeight } from "../components/baby-overview";
import { galleryItems, type GalleryItem } from "./gallery";
import { goingHomeTitle } from "./birth-sync";
import { rememberAttachmentType } from "./concerns";
import { birthWords, measuredOn } from "./growth-chart";
import { bornMeasures } from "./birth-day";
import { localEntries } from "./doctor-summary";
import { emptyState, type DeviceState } from "./models";
import { configuration } from "./config";
import { homeOrder, olderChild } from "./child-home";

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
/** The places a baby's page opens; the details from Edit details, under them, have their own describe. */
const detailTitles = new Set(["Birthday", "Usual formula bottle", "Feeding", "Feeding as a newborn", "Weeks pregnant at birth", "Due date", "Girl or boy"]);
const rows = () => renderer!.root.findAll((n) => String(n.type) === "Row" && !detailTitles.has(n.props.title)).map((n) => n.props);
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
  m.gallery = []; m.upcoming = []; m.care = {}; m.titles = {}; m.fontScale = 1; m.realGallery = false; m.push.mockReset(); m.setParams.mockReset(); m.open.mockReset();
  // The tests above this file's child homes describe are the overview with them switched off, which a build can still choose.
  configuration.childHomes = false;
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
    ["Measurements & growth", "7 lb 4 oz · 1-week checkup, Dec 5"],
    ["Stats", "Feeds, diapers and sleep by day"],
    ["Shots", "1 shot · latest Hep B, Dec 1"],
    ["Firsts", "1 first · latest First smile, Dec 7"],
    ["Birth record", "Born Dec 1 · 7 lb 8 oz"],
  ]);
  for (const row of rows()) await act(async () => row.onPress());
  expect(m.open).toHaveBeenCalledWith(m.upcoming[1]);
  expect(m.push.mock.calls.map(([to]) => to)).toEqual([
    // Stats opens over this page, on this baby, so Back comes here.
    { pathname: "/growth", params: { child: "mia" } }, { pathname: "/day", params: { child: "mia", view: "stats" } },
    { pathname: "/well-visits", params: { child: "mia" } }, { pathname: "/milestones", params: { child: "mia" } },
    { pathname: "/birth-record", params: { id: "mia" } }]);
  await act(async () => renderer!.root.findByProps({ accessibilityHint: "Opens Photos & papers" }).props.onPress());
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/photos", params: { child: "mia" } });
  const care = renderer!.root.findByType("CareActions" as never);
  const edit = care.props.action;
  expect(edit.props.title).toBe("Edit details");
  await act(async () => edit.props.onPress());
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/child", params: { id: "mia", edit: "1" } });
});

it("keeps Help beside Edit details on the Baby page, folding Edit details to an icon at large text", async () => {
  const juniper = mia({ id: "juniper", name: "Juniper" });
  setup(juniper);
  m.fontScale = 2;
  await mount(juniper);
  const care = renderer!.root.findByType("CareActions" as never);
  expect(care.props.action.type).toBe("HeaderIconButton");
  expect(care.props.action.props.label).toBe("Edit details");
  await act(async () => care.props.action.props.onPress());
  expect(m.push).toHaveBeenLastCalledWith({ pathname: "/child", params: { id: "juniper", edit: "1" } });
});

it("says what's missing on each card rather than leaving one out, and Add a visit adds one for this baby", async () => {
  setup(mia({ details: {} }));
  await mount(mia({ details: {} }));
  expect(renderer!.root.findByProps({ accessibilityHint: "Opens Photos & papers" }).props.accessibilityLabel).toBe("No photos yet");
  expect(rows().map((row) => row.detail)).toEqual(["No visit booked\nAdd a visit", "Nothing measured yet", "Feeds, diapers and sleep by day", "None recorded yet", "None yet", "Born Dec 1"]);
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

describe("the cover photo", () => {
  const item = (id: string, source: string, day: number, data: RecordData = {}, kind: BabyRecord["kind"] = "journal") =>
    ({ id, source, record: record(id, kind, `2026-12-0${day}T02:00:00Z`, data) });
  const bottle = record("bottle", "feeding", "2026-12-07T02:00:00Z", {
    method: "bottle", amount: 90, unit: "ml", attachment_ids: ["shared.jpg", "feed-only.jpg"],
  });
  const sharedMoment = record("shared-moment", "journal", "2026-12-08T02:00:00Z", {
    moment: true, caregivers: true, attachment_ids: ["shared.jpg"],
  });
  const olderMoment = record("older-moment", "journal", "2026-12-06T02:00:00Z", {
    moment: true, caregivers: true, attachment_ids: ["older.jpg"],
  });
  it("is the newest moment or first, never a newer diaper, health, journal, visit or birth record photo", async () => {
    setup(mia());
    m.gallery = [item("stool.jpg", "diaper", 8, {}, "diaper"), item("rash.jpg", "concern", 7, { concern: true }), item("note.jpg", "journal", 6),
      item("visit.jpg", "visit", 5, {}, "event"), item("papers.jpg", "birth", 5, { birth_record: true }, "event"),
      item("bath.jpg", "milestone", 4, {}, "milestone"), item("smile.jpg", "moment", 3, { moment: true })];
    await mount(mia());
    expect(renderer!.root.findByType("SavedThumb" as never).props.id).toBe("bath.jpg");
    expect(latestPhoto(m.gallery.slice(0, 5) as GalleryItem[])).toBeUndefined();
  });
  it("leaves the empty frame, at its height, when the only photos are a diaper's or a visit's", async () => {
    setup(mia());
    m.gallery = [item("stool.jpg", "diaper", 8, {}, "diaper"), item("visit.jpg", "visit", 5, {}, "event")];
    await mount(mia());
    const frame = renderer!.root.findByProps({ accessibilityHint: "Opens Photos & papers" });
    expect(frame.props.accessibilityLabel).toBe("No photos yet");
    expect([frame.props.style].flat()[0].height).toBe(photoHeight);
    expect(renderer!.root.findAll((n) => String(n.type) === "SavedThumb")).toHaveLength(0);
  });
  it("keeps the empty cover when all the photos are on a bottle feed", async () => {
    const child = mia();
    setup(child);
    m.gallery = galleryItems([bottle], m.baby.state.bootstrap, child.id, new Set());
    expect(m.gallery).toHaveLength(2);
    await mount(child);
    expect(renderer!.root.findByProps({ accessibilityHint: "Opens Photos & papers" }).props.accessibilityLabel).toBe("No photos yet");
    expect(renderer!.root.findAll((n) => String(n.type) === "SavedThumb")).toHaveLength(0);
  });
  it("uses the next memory when the newest moment's photo is also on an older bottle feed", async () => {
    const child = mia();
    setup(child);
    m.gallery = galleryItems([sharedMoment, bottle, olderMoment], m.baby.state.bootstrap, child.id, new Set());
    await mount(child);
    expect(renderer!.root.findByType("SavedThumb" as never).props.id).toBe("older.jpg");
  });
  it.each([
    { hasKnownBottleLink: true, expectedCover: "older.jpg" },
    { hasKnownBottleLink: false, expectedCover: "shared.jpg" },
  ])("respects the caregiver's gallery (known bottle link: $hasKnownBottleLink)", async ({ hasKnownBottleLink, expectedCover }) => {
    const child = mia({ space_id: "f" });
    setup(child, caregiverSpaces);
    // The API strips the album for caregivers, but still allows the photo through the explicitly shared moment.
    const feed: BabyRecord = hasKnownBottleLink ? bottle : { ...bottle, data: { method: "bottle", amount: 90, unit: "ml" } };
    const familyRecords = [sharedMoment, feed, olderMoment].map((row) => ({ ...row, space_id: "f" }));
    const items = galleryItems(familyRecords, m.baby.state.bootstrap, child.id, new Set());
    expect(items.map((item) => item.id)).toEqual(["shared.jpg", "older.jpg"]);
    m.gallery = items;
    await mount(child);
    expect(renderer!.root.findByType("SavedThumb" as never).props.id).toBe(expectedCover);
  });

  function startGalleryRead(cached: BabyRecord[], role: "parent" | "caregiver" = "parent") {
    const child = mia({ space_id: "f" });
    setup(child, [...parentSpaces, { ...caregiverSpaces[1], role }]);
    m.realGallery = true;
    m.baby.state.bootstrap.children.push(mia({ id: "leo", name: "Leo", space_id: "f" }));
    const inFamily = (row: BabyRecord) => ({ ...row, space_id: "f" });
    m.baby.state.records = Object.freeze(cached.map(inFamily));
    m.baby.state.outbox = [];
    m.baby.records = m.baby.state.records;
    m.baby.current = () => true;
    let answer!: (page: RecordPage) => void;
    const read = new Promise<RecordPage>((resolve) => { answer = resolve; });
    m.baby.api = { lease: () => ({}), assertLease: vi.fn(), records: vi.fn(() => read) };
    const finish = (coverIds?: string[]) => answer({
      items: [sharedMoment, olderMoment].map(inFamily), total: 2, has_more: false,
      ...(coverIds && { cover_attachment_ids: coverIds }),
    });
    return { child, finish };
  }

  const coverFrame = (node: ReactTestInstance) => String(node.type) === "PressTarget" && node.props.accessibilityHint === "Opens Photos & papers";
  const coverIds = () => renderer!.root.findAllByType("SavedThumb" as never).map((thumb) => thumb.props.id);

  it.each([
    ["older sibling", "leo", "2026-12-07T02:00:00Z"],
    ["newer sibling", "leo", "2026-12-09T02:00:00Z"],
    ["unassigned", null, "2026-12-07T02:00:00Z"],
  ])("skips the shared photo on a cached %s feed after the child-scoped read", async (_case, childId, occurredAt) => {
    const feed = { ...bottle, child_id: childId, occurred_at: occurredAt };
    const { child, finish } = startGalleryRead([sharedMoment, feed, olderMoment]);
    await mount(child);
    expect.soft(coverIds()).toEqual([]);
    expect(m.baby.api.records).toHaveBeenCalledWith(expect.objectContaining({ child_id: child.id, files: true, cover: true }));
    await act(async () => finish(["older.jpg"]));
    expect(coverIds()).toEqual(["older.jpg"]);
    expect(m.baby.state.records[1].data.attachment_ids).toEqual(["shared.jpg", "feed-only.jpg"]);
  });

  it.each(["mia", "leo", null])("keeps the frame calm while checking a feed beyond the cache on %s", async (childId) => {
    const oldFeed = { ...bottle, child_id: childId, occurred_at: "2026-11-01T02:00:00Z" };
    const recent = Array.from({ length: 98 }, (_, i) => ({ ...olderMoment, id: `recent-${i}`, kind: "diaper" as const, data: {} }));
    const history = [sharedMoment, olderMoment, ...recent, oldFeed];
    const { child, finish } = startGalleryRead(history.slice(0, 100));
    await mount(child);
    expect.soft(coverIds()).toEqual([]);
    expect.soft(renderer!.root.find(coverFrame).props.accessibilityLabel).toBe("No photos yet");
    const next = (root: ReactTestInstance) => root.findByProps({ title: "Next visit" });
    await expectNothingAboveMoves(renderer!, next, () => finish(["older.jpg"]), { fixed: coverFrame });
    expect(coverIds()).toEqual(["older.jpg"]);
  });

  it("keeps the parent frame calm when an older server returns no cover proof", async () => {
    const { child, finish } = startGalleryRead([sharedMoment, olderMoment]);
    await mount(child);
    expect.soft(coverIds()).toEqual([]);
    await act(async () => finish());
    expect(coverIds()).toEqual([]);
  });

  it("honors a sibling's pending bottle photo added while the cover check was in flight", async () => {
    const { child, finish } = startGalleryRead([sharedMoment, olderMoment]);
    await mount(child);
    await act(async () => {
      const feed = { ...bottle, child_id: "leo", space_id: "f" };
      m.baby.records = [...m.baby.state.records, feed];
      m.baby.state.outbox = [{ type: "save", record: feed }];
      finish(["shared.jpg", "older.jpg"]);
    });
    expect(coverIds()).toEqual(["older.jpg"]);
  });

  it("keeps the caregiver's shared moment as the cover without asking for feed information", async () => {
    const { child, finish } = startGalleryRead([sharedMoment, olderMoment], "caregiver");
    await mount(child);
    expect(coverIds()).toEqual(["shared.jpg"]);
    expect(m.baby.api.records.mock.calls[0][0]).not.toHaveProperty("cover");
    await act(async () => finish());
    expect(coverIds()).toEqual(["shared.jpg"]);
  });
});

it("passes over a file that turns out not to be a photo, and shows the newest one that is", async () => {
  setup(mia());
  m.gallery = [{ id: "scan.pdf", source: "moment", record: record("note", "journal", "2026-12-08T02:00:00Z", {}) },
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
    ["Next visit", "No visit booked\nAdd a visit"], ["Measurements & growth", "Starts once Mia is here"], ["Shots", "Starts once Mia is here"], ["Firsts", "Starts once Mia is here"]]);
  expect(renderer!.root.findByType("Screen" as never).props.subtitle).toBeUndefined();
});

describe("a caregiver", () => {
  it("gets no Edit details and no Birth record", async () => {
    const theirs = mia({ space_id: "f" });
    setup(theirs, caregiverSpaces); filled();
    await mount(theirs);
    expect(renderer!.root.findByType("CareActions" as never).props.action).toBeUndefined();
    expect(rows().map((row) => row.title)).toEqual(["Next visit", "Measurements & growth", "Stats", "Shots", "Firsts"]);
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
    expect(line("Measurements & growth")).toBe("3.2 kg · Going home, Dec 1");
    // Setup's 3402 g, in the unit of her newest measurement, as the Growth chart shows it.
    expect(line("Birth record")).toBe("Born Dec 1 · 3.4 kg");
  });
  it("ignores a later reading today and dates a completed visit in the clinic zone", () => {
    const at = "2026-12-08T17:00:00Z";
    const rows = [record("check", "growth", at, { weight: 3, weight_unit: "kg", event_id: "v" }),
      record("later", "growth", "2026-12-09T03:00:00Z", { weight: 6, weight_unit: "kg" })];
    const clinic = () => ({ title: "Clinic", child_id: "mia", occurred_at: at, data: { completed_test: true, timezone: "UTC" } });
    expect(lastGrowth(rows, mia(), "2026-12-09", zone, clinic)).toBe("3 kg · Clinic, Dec 8");
    expect(lastGrowth(rows, mia({ birth_date: "2026-12-09", details: {} }), "2026-12-09", zone, clinic)).toBeNull();
  });
  it("reads a checkup on the birth day as that checkup", () => {
    const rows = [record("check", "growth", "2026-12-01T05:00:00Z", { weight: 7.25, weight_unit: "lb", event_id: "v0" })];
    expect(lastGrowth(rows, mia(), "2026-12-09", zone, (id) => (id === "v0" ? { ...rows[0], title: "Hospital checkup" } : undefined))).toBe("7 lb 4 oz · Hospital checkup, Dec 1");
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
  expect(empty).toEqual([[2, 2], [1, 1], [1, 1], [1, 1], [1, 1], [1, 1]]);
  await expectNothingAboveMoves(renderer!, birth, () => { filled(); renderer!.update(<BabyOverview child={mia()} />); }, { fixed: frame });
  expect(renderer!.root.findAll((n) => String(n.type) === "SavedThumb")).toHaveLength(1);
  expect(lines()).toEqual(empty);
});

it("lets every line wrap at large text, where the rows stack, rather than cut a visit's time off", async () => {
  setup(mia()); filled(); m.fontScale = 2;
  await mount(mia());
  expect(rows().map((row) => row.detailLines)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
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

describe("each child's home (#1205)", () => {
  // Synthetic siblings only: a newborn, a school-age brother with his baby years on record, and an expecting one.
  const kai = (extra: Partial<Child> = {}) => mia({ id: "kai", name: "Kai", birth_date: "2020-06-10", details: {}, ...extra }),
    hers = (child: Child, id: string, kind: BabyRecord["kind"], at: string, data: RecordData, title = id) => ({ ...record(id, kind, at, data, title), child_id: child.id });
  const titles = () => rows().map((row) => row.title), chips = () => renderer!.root.findAll((n) => String(n.type) === "Chips");
  beforeEach(() => { configuration.childHomes = true; });
  afterEach(() => { configuration.childHomes = true; });

  it("names every sibling, and a switch changes the route alone, never the baby Today shows", async () => {
    setup(mia()); m.baby.state.bootstrap.children.push(kai());
    await mount(mia());
    const [switcher] = chips();
    expect(switcher.props.options).toEqual([{ label: "Mia", value: "mia" }, { label: "Kai", value: "kai" }]);
    expect(switcher.props.value).toBe("mia");
    await act(async () => switcher.props.onChange("kai"));
    expect(m.setParams).toHaveBeenCalledWith({ id: "kai" });
    expect(m.baby.commit).not.toHaveBeenCalled();
    expect(m.baby.state.selectedChild).toBe("mia");
  });

  it("with one child shows no switch, as before", async () => {
    setup(mia());
    await mount(mia());
    expect(chips()).toHaveLength(0);
  });

  it("a newborn's page leads with growth and firsts, then every other place, each for this baby", async () => {
    setup(mia()); filled();
    await mount(mia());
    expect(titles()).toEqual(["Next visit", "Measurements & growth", "Stats", "Shots", "Firsts", "Birth record", "Visits & results", "Care logs", "Doctor summary", "Journal", "Lists & routines"]);
    for (const title of ["Visits & results", "Care logs", "Doctor summary", "Journal", "Lists & routines"]) await act(async () => rows().find((row) => row.title === title)!.onPress());
    // Journal and lists open on this child too (#1206), so nothing she writes from them starts for a sibling.
    expect(m.push.mock.calls.map(([to]) => to)).toEqual([
      { pathname: "/well-visits", params: { child: "mia" } }, { pathname: "/care-logs", params: { filter: "care", child: "mia" } },
      { pathname: "/doctor-summary", params: { child: "mia" } }, { pathname: "/journal", params: { filter: "all", child: "mia" } },
      { pathname: "/routines", params: { child: "mia" } }]);
    expect(line("Doctor summary")).toBe("Mia’s page to bring to an appointment");
    expect(line("Journal")).toBe("Notes and doctor questions for Mia");
    expect(line("Lists & routines")).toBe("Checklists and routines for Mia");
    expect(m.baby.commit).not.toHaveBeenCalled();
  });

  it("an older child's visits, shots and results lead; their baby years stay, a first past five counts, and nothing is inferred", async () => {
    const brother = kai();
    setup(brother); m.baby.state.bootstrap.children.push(mia());
    m.care = {
      growth: [hers(brother, "baby-weight", "growth", "2020-08-10T02:00:00Z", { weight: 11, weight_unit: "lb" })],
      // His two-month shot is the only one recorded: no others are assumed from his age.
      custom: [hers(brother, "dtap", "custom", "2020-08-10T02:00:00Z", { label: "Shot" }, "DTaP")],
      milestone: [hers(brother, "bike", "milestone", "2026-11-20T02:00:00Z", { custom: true }, "Rode a bike")],
    };
    await mount(brother);
    expect(titles()).toEqual(["Next visit", "Shots", "Visits & results", "Doctor summary", "Measurements & growth", "Stats", "Firsts & memories", "Birth record", "Care logs", "Journal", "Lists & routines"]);
    expect(line("Shots")).toBe("1 shot · latest DTaP, Aug 10, 2020");
    // His last measurement is from when he was a baby: shown as that, never carried forward.
    expect(line("Measurements & growth")).toBe("11 lb 0 oz · Aug 10, 2020");
    expect(line("Firsts & memories")).toBe("1 first · latest Rode a bike, Nov 20");
    expect(line("Care logs")).toBe("Feeds, diapers and sleep from earlier, all kept");
    for (const title of ["Firsts & memories", "Measurements & growth", "Care logs"]) await act(async () => rows().find((row) => row.title === title)!.onPress());
    expect(m.push.mock.calls.map(([to]) => to)).toEqual([{ pathname: "/milestones", params: { child: "kai" } }, { pathname: "/growth", params: { child: "kai" } },
      { pathname: "/care-logs", params: { filter: "care", child: "kai" } }]);
    const birthday = renderer!.root.findByProps({ title: "Birthday" });
    await act(async () => birthday.props.onPress());
    expect(m.push).toHaveBeenLastCalledWith({ pathname: "/child", params: { id: brother.id, edit: "1", field: "birth" } });
  });

  it("a caregiver gets the switch and the places they can open, with no Edit details or Birth record", async () => {
    const theirs = mia({ space_id: "f" });
    setup(theirs, caregiverSpaces); m.baby.state.bootstrap.children.push(kai({ space_id: "f" })); filled();
    await mount(theirs);
    expect(renderer!.root.findByType("CareActions" as never).props.action).toBeUndefined();
    expect(chips()).toHaveLength(1);
    expect(titles()).toEqual(["Next visit", "Measurements & growth", "Stats", "Shots", "Firsts", "Visits & results", "Care logs", "Doctor summary", "Journal", "Lists & routines"]);
  });

  it("an expecting sibling has the cards that start at birth, and only the family's places below", async () => {
    const expecting = mia({ id: "bean", name: "Bean", birth_date: null, due_date: "2027-01-20", details: {} });
    setup(expecting); m.baby.state.bootstrap.children.push(kai());
    await mount(expecting);
    expect(titles()).toEqual(["Next visit", "Measurements & growth", "Shots", "Firsts"]);
  });

  it("a sibling gone from the profiles leaves the switch at once", async () => {
    setup(mia()); m.baby.state.bootstrap.children.push(kai());
    await mount(mia());
    expect(chips()[0].props.options).toHaveLength(2);
    m.baby.state.bootstrap.children.pop();
    await act(async () => { renderer!.update(<BabyOverview child={mia()} />); });
    expect(chips()).toHaveLength(0);
  });

  it("draws every row from the start, so what arrives later moves nothing (UI-07), and wraps at large text", async () => {
    setup(mia()); m.baby.state.bootstrap.children.push(kai());
    await mount(mia());
    const last = (root: ReactTestInstance) => root.findAll((n) => String(n.type) === "Row" && n.props.title === "Doctor summary")[0],
      frame = (node: ReactTestInstance) => String(node.type) === "PressTarget" && node.props.accessibilityHint === "Opens Photos & papers";
    const before = titles();
    await expectNothingAboveMoves(renderer!, last, () => { filled(); renderer!.update(<BabyOverview child={mia()} />); }, { fixed: frame });
    expect(titles()).toEqual(before);
    m.fontScale = 2;
    await act(async () => { renderer!.update(<BabyOverview child={mia()} />); });
    expect(rows().every((row) => row.detailLines === undefined)).toBe(true);
  });

  it("switched off, keeps one baby's overview: no switch and no second group", async () => {
    configuration.childHomes = false;
    setup(mia()); m.baby.state.bootstrap.children.push(kai()); filled();
    await mount(mia());
    expect(chips()).toHaveLength(0);
    expect(titles()).toEqual(["Next visit", "Measurements & growth", "Stats", "Shots", "Firsts", "Birth record"]);
    // Only the details' own card under it.
    expect(renderer!.root.findAll((n) => String(n.type) === "Grouped").map((g) => g.findAll((n) => String(n.type) === "Row")[0].props.title)).toEqual(["Next visit", "Usual formula bottle"]);
  });
});

describe("older child", () => {
  it("starts on the second birthday, by the calendar", () => {
    const born = { birth_date: "2025-03-01" };
    expect(olderChild(born, new Date(2027, 1, 28))).toBe(false);
    expect(olderChild(born, new Date(2027, 2, 1))).toBe(true);
    expect(olderChild({ birth_date: null }, new Date(2027, 2, 1))).toBe(false);
  });
  it("keeps every place in both orders, before the birth only those that apply", () => {
    const all = (born: boolean, older: boolean) => homeOrder(born, older).flat().sort();
    expect(all(true, true)).toEqual(all(true, false));
    expect(all(false, false)).toEqual(["firsts", "growth", "shots", "visit"]);
  });
});

describe("the baby's details, read from Edit details", () => {
  const groups = () => renderer!.root.findAll((n) => String(n.type) === "Grouped").map((g) => g.findAll((n) => String(n.type) === "Row").map((n) => n.props));
  const details = { weight_at_birth_g: 3402, bottle: { amount: 60, unit: "ml" as const }, feeding: "both" as const, weeks_at_birth: 38, sex: "girl" as const };
  it("shows each one with a value in its own card under everything else, and each opens Edit details at its field", async () => {
    const child = mia({ due_date: "2026-12-04", details });
    setup(child);
    await mount(child);
    const [lead, last] = groups();
    expect(lead.map((row) => row.title)).toEqual(["Next visit", "Measurements & growth", "Stats", "Shots", "Firsts", "Birth record"]);
    expect(last.map((row) => [row.title, row.detail])).toEqual([
      ["Usual formula bottle", "60\u00A0mL"], ["Feeding", "Nursing and bottle"], ["Weeks pregnant at birth", "38 weeks"], ["Due date", "Dec 4"], ["Girl or boy", "Girl"]]);
    for (const row of last) await act(async () => row.onPress());
    expect(m.push.mock.calls.map(([to]) => to.params.field)).toEqual(["bottle", "feeding", "weeks", "due", "sex"]);
    expect(m.push.mock.calls[0][0]).toEqual({ pathname: "/child", params: { id: "mia", edit: "1", field: "bottle" } });
  });
  it("adds no row for an empty value, and says when the usual bottle isn't set", async () => {
    setup(mia());
    await mount(mia());
    expect(groups()[1].map((row) => [row.title, row.detail])).toEqual([["Usual formula bottle", "Not set"]]);
  });
  it.each([[40, "oz"], [0, "ml"], [NaN, "ml"]] as const)("treats a usual bottle of %s %s as unset", async (amount, unit) => {
    const child = mia({ name: "Bean", details: { bottle: { amount, unit } } });
    setup(child);
    await mount(child);
    expect(groups()[1].map((row) => [row.title, row.detail])).toEqual([["Usual formula bottle", "Not set"]]);
  });
  it("wraps every line at large text", async () => {
    const child = mia({ details });
    setup(child); m.fontScale = 1.4;
    await mount(child);
    expect(groups()[1].every((row) => row.detailLines === undefined)).toBe(true);
  });
  it("before the birth, shows the due date and sex and hides born-only details", async () => {
    const expecting = mia({ name: "Bean", birth_date: null, due_date: "2027-01-20", details: { ...details, sex: "boy" } });
    setup(expecting);
    await mount(expecting);
    expect(groups()[1].map((row) => [row.title, row.detail])).toEqual([["Due date", "Jan 20, 2027"], ["Girl or boy", "Boy"]]);
  });
  it("are read only to a caregiver: nothing opens Edit details", async () => {
    const theirs = mia({ space_id: "f", details });
    setup(theirs, caregiverSpaces);
    await mount(theirs);
    const last = groups()[1];
    expect(last.map((row) => row.title)).toEqual(["Usual formula bottle", "Feeding", "Weeks pregnant at birth", "Girl or boy"]);
    expect(last.every((row) => row.onPress === undefined)).toBe(true);
  });
});
