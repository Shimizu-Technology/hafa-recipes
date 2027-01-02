import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type RecordData } from "./models";
import { expectNothingAboveMoves } from "./expect-ui07";

const mock = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), toast: vi.fn(), params: { child: "mia" } as Record<string, string>, thumbs: [] as string[],
  alert: vi.fn(), share: vi.fn(async () => undefined), uuid: 0, tap: vi.fn(), deleted: new Set<string>(), reader: vi.fn(async () => false) }));
vi.mock("react-native", () => {
  class Value { constructor(public value: number) {} setValue(value: number) { this.value = value; } interpolate() { return this; } }
  return { View: "View", Text: "Text", ScrollView: "ScrollView", FlatList: "FlatList", Modal: "Modal", StatusBar: "StatusBar", Pressable: "Pressable", Platform: { OS: "ios" }, Alert: { alert: mock.alert },
    AccessibilityInfo: { isScreenReaderEnabled: () => mock.reader() }, Animated: { View: "AnimatedView", Value }, useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }) };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }));
// Slide to select's gesture as built, so a test can play a finger through its callbacks (lib/select-drag.test.tsx has the rest).
vi.mock("react-native-gesture-handler", () => {
  const Pan = () => {
    const gesture: any = { set: {} };
    for (const name of ["runOnJS", "enabled", "activeOffsetX", "failOffsetY", "onBegin", "onStart", "onUpdate", "onFinalize"]) gesture[name] = (value: unknown) => { gesture.set[name] = value; return gesture; };
    return gesture;
  };
  return { Gesture: { Pan }, GestureDetector: "GestureDetector", GestureHandlerRootView: "GestureHandlerRootView" };
});
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("expo-crypto", () => ({ randomUUID: () => `m${++mock.uuid}` }));
vi.mock("../lib/files", () => ({ openAttachment: mock.share }));
const tabStack = vi.hoisted(() => ({ HeaderIconButton: "HeaderIconButton", HeaderPill: "HeaderPill", CareActions: "CareActions", headerActions: () => null }));
vi.mock("../components/tab-stack", () => tabStack);
vi.mock("@/components/tab-stack", () => tabStack);
vi.mock("expo-router", () => ({ router: { push: mock.push }, useLocalSearchParams: () => mock.params }));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/models", () => import("./models"));
// Delete the empty moment too goes through the real delete with Undo.
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/components/category-picker", () => ({ CategoryPicker: "CategoryPicker" }));
vi.mock("@/lib/care-format", () => ({ friendlyDate: (value: string) => value }));
vi.mock("../lib/use-events", () => ({ allPages: async (read: (page: object) => Promise<{ items: unknown[] }>) => (await read({ limit: 100 })).items }));
// One set, as the real hook keeps, so a memo built on it holds between draws.
// What's queued to delete is gone, as the real hook has it, in the same set each draw.
vi.mock("../lib/use-care-summary", () => ({ useDeleted: () => {
  mock.deleted.clear();
  for (const m of mock.baby?.state.outbox ?? []) if (m.type === "delete") mock.deleted.add(m.record.id);
  return mock.deleted;
} }));
vi.mock("@/components/saved-thumb", () => ({ SavedThumb: (props: { id: string }) => { mock.thumbs.push(props.id); return React.createElement("SavedThumb", props); } }));
vi.mock("../components/video-tile", () => ({ VideoPlayback: "VideoPlayback", videoPlaybackSupported: () => true }));
vi.mock("@/components/private-attachment", () => ({ PrivateAttachment: "PrivateAttachment" }));
const ui = vi.hoisted(() => ({ Button: "Button", Copy: "Copy", Empty: "Empty", FilterChips: "FilterChips", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget", Row: "Row", Screen: "Screen",
  Grouped: "Grouped", HeaderAction: "HeaderAction", Icon: "Icon", fonts: {}, radii: {}, FOOTER_TOP: 10, typeScale: { subhead: {}, headline: { lineHeight: 23 }, footnote: {} }, useClosingToast: () => mock.toast, useToast: () => mock.toast, useColors: () => ({ surface: "#fff" }),
  tap: mock.tap }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
import Photos from "../app/photos";
import { rememberAttachmentType } from "./concerns";
import { SavedNotKept, changeTodayPhotos } from "./use-today-photos";
import { attachmentInfo, fileToken } from "./photo-cache";
import { listWith } from "./today-photos";
import { ApiError } from "./api";
import Photo from "../app/photo";
import { peekRoom } from "../components/detail-chrome";
/** The API's answer to a save: her list with each baby that was sent replaced, merged as it does (#1021). */
const answered = (profile: any, { today_photos_by_child: babies = {}, ...change }: any) => ({ ...profile, ...change,
  today_photos: Object.entries(babies).reduce((list: any[], [child, ids]) => listWith(list, child, ids as string[]), profile.today_photos ?? []) });

let renderer: ReactTestRenderer | undefined;
const row = (id: string, kind: BabyRecord["kind"], data: RecordData): BabyRecord => ({ id, kind, title: id, body: "", child_id: "mia",
  occurred_at: "2026-12-01T00:00:00Z", data: { ...data, attachment_ids: [`${id}-file`] }, revision: 1, created_at: "", updated_at: "", space_id: "fam" });
// As an older API would answer, with every file still listed: the screen still shows a caregiver only what they may open.
const read = [row("diaper", "diaper", { type: "dirty" }), row("concern", "journal", { concern: true }), row("journal", "journal", {}),
  row("moment", "journal", { moment: true, caregivers: true }), row("milestone", "milestone", {}), row("visit", "event", { category: "appointment" }),
  row("birth", "event", { birth_record: true })];
function setup(role: "parent" | "caregiver", records: any = vi.fn(async () => ({ items: read, total: read.length, has_more: false }))) {
  const state = { ...emptyState(), bootstrap: { generation: 1, active: true, profile: { timezone: "Pacific/Guam" }, children: [{ id: "mia", name: "Mia" }],
    spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role, generation: 1, access_version: 1 }] } } as any;
  const account: any = { owner: "owner", state, records: [], current: () => true, latest: () => account.state, api: { records, lease: () => 1, assertLease: () => undefined } };
  mock.baby = account;
  return records;
}
/** A parent takes the moment back from caregivers: the next /changes pass is at a later access version and drops it. */
function revoke() {
  mock.baby.state = { ...mock.baby.state, changes: { access: { fam: 2 } } };
  mock.baby.records = [];
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const tiles = () => all("SavedThumb").map((n) => n.props.id);
async function mount() { await act(async () => { renderer = create(<Photos />); }); }
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); mock.params = { child: "mia" }; mock.thumbs = []; mock.uuid = 0; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("asks only for this baby's entries with files, and shows a parent every one", async () => {
  const records = setup("parent");
  await mount();
  expect(records).toHaveBeenCalledWith(expect.objectContaining({ files: true, child_id: "mia", kinds: ["event", "milestone", "diaper", "feeding", "journal"] }));
  expect(tiles()).toEqual(read.map((one) => `${one.id}-file`));
});
it("says there are none only once it has looked, never while it couldn't", async () => {
  setup("parent", vi.fn(async () => ({ items: [], total: 0, has_more: false })));
  await mount();
  expect(all("Empty").map((n) => n.props)).toMatchObject([{ drawing: "photos", title: "No photos or papers yet" }]);
  await act(async () => renderer!.unmount());
  setup("parent", vi.fn(async () => { throw Error("offline"); }));
  await mount();
  expect(all("Notice")[0].props.children).toBe("Photos and papers need a connection to load.");
  expect(all("Empty")).toHaveLength(0);
});
it("rechecks a late detail and a restored file without drawing omitted photos", async () => {
  const records = setup("parent");
  await mount();
  const detail = row("late", "milestone", {});
  const update = async (record: BabyRecord) => {
    mock.baby.records = [record];
    mock.baby.state = { ...mock.baby.state, records: [record] };
    await act(async () => { renderer!.update(<Photos />); });
  };
  await update(detail);
  expect(records).toHaveBeenCalledTimes(2);
  expect(tiles()).not.toContain("late-file");
  expect(mock.thumbs).not.toContain("late-file");
  const restored = { ...detail, revision: 2, data: { attachment_ids: ["late-file", "restored"] } };
  records.mockImplementation(async () => ({ items: [...read, { ...restored, data: { attachment_ids: ["restored"] } }],
    total: read.length + 1, has_more: false }));
  await update(restored);
  expect(tiles()).toContain("restored");
  expect(tiles()).not.toContain("late-file");
  expect(mock.thumbs).not.toContain("late-file");
});
it("never asks for a caregiver's hidden files, even when a read lists them", async () => {
  setup("caregiver");
  await mount();
  expect(tiles()).toEqual(["moment-file"]);
  expect(all("FilterChips")).toHaveLength(1);
});
it("filters Photos, Papers and places, and opens an item with a way to its entry", async () => {
  setup("parent");
  rememberAttachmentType("visit-file", "application/pdf");
  await mount();
  await act(async () => { all("FilterChips")[0].props.onChange("papers"); });
  expect(tiles()).toEqual(["visit-file", "birth-file"]);
  await act(async () => { all("FilterChips")[0].props.onChange("photos"); });
  await act(async () => { all("FilterChips")[1].props.onChange("diaper"); });
  expect(tiles()).toEqual(["diaper-file"]);
  // A paper opens on its own page, where it can be read or shared.
  await act(async () => { all("FilterChips")[0].props.onChange("papers"); all("FilterChips")[1].props.onChange("all"); });
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/photo", params: { id: "visit-file", record: "visit", kind: "event", source: "visit", child: "mia" } });
  mock.params = { id: "visit-file", record: "visit", kind: "event", source: "visit" };
  await act(async () => { renderer!.update(<Photo />); });
  expect(all("PrivateAttachment")[0].props.id).toBe("visit-file");
  await act(async () => { all("Row")[0].props.onPress(); });
  expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/event/[id]", params: { id: "visit" } });
});
it("shows what's on this phone with no signal, and says so", async () => {
  setup("parent", vi.fn(async () => { throw Error("offline"); }));
  mock.baby.records = [read[0]];
  await mount();
  expect(tiles()).toEqual(["diaper-file"]);
  expect(all("Notice")[0].props.children).toContain("Showing what’s on this phone");
});
it("drops a moment the moment it's taken back, never asks for its file again, and shows what's left", async () => {
  // An older milestone that's still shown, read only from the server.
  const older = row("older", "milestone", { caregivers: true });
  const records = setup("caregiver", vi.fn(async () => ({ items: [...read, older], total: 8, has_more: false })));
  await mount();
  expect(tiles()).toEqual(["moment-file", "older-file"]);
  records.mockImplementation(async () => ({ items: [older], total: 1, has_more: false }));
  // The /changes pass is ahead of the bootstrap's access versions, as it is until the next /bootstrap.
  revoke();
  mock.thumbs = [];
  await act(async () => { renderer!.update(<Photos />); });
  expect(mock.thumbs).not.toContain("moment-file");
  // The read started after the move is kept: no Loading left, and the older milestone is back.
  expect(records).toHaveBeenCalledTimes(2);
  expect(all("Loading")).toHaveLength(0);
  expect(tiles()).toEqual(["older-file"]);
});
it("drops a read that lands after the moment was taken back", async () => {
  let land!: (page: unknown) => void;
  const records = setup("caregiver", vi.fn(() => new Promise((resolve) => { land = resolve; })));
  await mount();
  expect(records).toHaveBeenCalledTimes(1);
  // The /changes pass has moved on before this screen draws again.
  revoke();
  await act(async () => { land({ items: read, total: read.length, has_more: false }); });
  expect(tiles()).toEqual([]);
  expect(mock.thumbs).not.toContain("moment-file");
});
it("goes back to Everywhere when the chosen place has nothing left", async () => {
  setup("parent");
  await mount();
  await act(async () => { all("FilterChips")[1].props.onChange("birth"); });
  expect(tiles()).toEqual(["birth-file"]);
  mock.baby.api.records.mockImplementation(async () => ({ items: read.filter((one) => one.id !== "birth"), total: 6, has_more: false }));
  mock.baby.changeTick = 1;
  await act(async () => { renderer!.update(<Photos />); });
  expect(all("FilterChips")[1].props.value).toBe("all");
  expect(tiles()).toHaveLength(6);
});
it("says each item's day on the family's clock", async () => {
  setup("parent", vi.fn(async () => ({ items: [{ ...read[0], occurred_at: "2026-12-01T20:00:00Z" }], total: 1, has_more: false })));
  await mount();
  expect(all("PressTarget")[0].props.accessibilityLabel).toBe("Photo from Diapers, 2026-12-02");
});
it("shows a caregiver their own photo on an older milestone this phone never uploaded", async () => {
  const first = { ...row("first", "milestone", {}), own_attachment_ids: ["first-file"] };
  setup("caregiver", vi.fn(async () => ({ items: [first], total: 1, has_more: false })));
  await mount();
  expect(tiles()).toEqual(["first-file"]);
});

describe("Photos you can find", () => {
  const early = { ...row("early", "journal", {}), child_id: null, space_id: "mine" } as BabyRecord;
  it("with one baby, lists photos saved on no baby, as the Today chooser does; with two, neither does", async () => {
    const records = setup("parent", vi.fn(async () => ({ items: [early, ...read], total: 8, has_more: false })));
    await mount();
    expect(records).toHaveBeenCalledWith(expect.objectContaining({ child_id: "mia", include_general: true }));
    expect(tiles()[0]).toBe("early-file");
    mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, children: [{ id: "mia", name: "Mia" }, { id: "leo", name: "Leo" }] } };
    mock.baby.changeTick = 1;
    await act(async () => { renderer!.update(<Photos />); });
    expect(records).toHaveBeenLastCalledWith(expect.not.objectContaining({ include_general: true }));
    expect(tiles()).not.toContain("early-file");
  });
  it("has Add photos for a parent, before the grid, that keeps them as a moment for this baby", async () => {
    setup("parent");
    await mount();
    const rows = all("Row");
    expect(rows.map((n) => n.props.title)).toEqual(["Add photos", "Choose for Today"]);
    await act(async () => { rows[0].props.onPress(); });
    expect(mock.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "journal", moment: "1", photo: "many", child: "mia" } });
    // A caregiver in the baby's family keeps no moments.
    setup("caregiver");
    mock.baby.state.bootstrap.children[0].space_id = "fam";
    await act(async () => { renderer!.update(<Photos />); });
    expect(all("Row").map((n) => n.props.title)).toEqual(["Choose for Today"]);
  });
  it("puts a photo on Today from its own page, takes it off again, and says when Today is full", async () => {
    setup("parent");
    const account = mock.baby;
    account.commit = vi.fn(async (change: (s: any) => any) => { account.state = change(account.state); });
    account.api.profile = vi.fn(async (change: any) => answered(account.state.bootstrap.profile, change));
    mock.params = { id: "moment-file", record: "moment", kind: "journal", source: "moment", child: "mia" };
    await act(async () => { renderer = create(<Photo />); });
    const toggle = () => all("Row").find((n) => /Today/.test(n.props.title))!;
    expect(toggle().props.title).toBe("Show on Today");
    await act(async () => { toggle().props.onPress(); });
    expect(account.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["moment-file"] } }, 1);
    await act(async () => { renderer!.update(<Photo />); });
    // The same row, in the same place, with its words changed.
    expect(all("Row").map((n) => n.props.title)).toEqual(["Remove from Today", "Go to the entry"]);
    await act(async () => { toggle().props.onPress(); });
    expect(account.state.bootstrap.profile.today_photos).toEqual([]);
    account.state.bootstrap.profile.today_photos = Array.from({ length: 12 }, (_, n) => ({ id: `p${n}`, child: "leo" }));
    await act(async () => { renderer!.update(<Photo />); });
    await act(async () => { toggle().props.onPress(); });
    expect(mock.toast).toHaveBeenLastCalledWith("Today is full. Take one off in Photos for Today first.");
    expect(account.api.profile).toHaveBeenCalledTimes(2);
  });
  it("doesn't offer Today for a diaper's or a concern's photo, or a paper", async () => {
    setup("parent");
    for (const source of ["diaper", "concern", "visit"]) {
      mock.params = { id: `${source}-file`, record: source, kind: "journal", source, child: "mia" };
      await act(async () => { renderer?.unmount(); renderer = create(<Photo />); });
      expect(all("Row").map((n) => n.props.title)).toEqual(["Go to the entry"]);
    }
  });
});

describe("The album (Leon, Dec 9)", () => {
  /** A parent's account that saves to this phone and its profile. */
  function parent(role: "parent" | "caregiver" = "parent", items = read, { typed = true }: { typed?: boolean } = {}) {
    const records = setup(role, vi.fn(async () => ({ items, total: items.length, has_more: false })));
    // As if each tile's file had been read: photos are images. Left out, nothing about a file's type is known yet.
    if (typed) for (const row of items) for (const id of row.data.attachment_ids ?? []) rememberAttachmentType(id, "image/jpeg");
    const account = mock.baby;
    account.records = items;
    Object.assign(account, { getToken: async () => "token", owner: "owner", online: true, sync: vi.fn(async () => undefined), bootstrapFresh: () => true,
      fileHeaders: () => ({}), commit: vi.fn(async (change: (s: any) => any) => { account.state = change(account.state); account.records = pendingFor(account.state, items); }) });
    account.state = { ...account.state, records: items };
    account.api = { ...account.api, attachmentUrl: (id: string) => `https://api/${id}`, fileHeaders: () => ({}),
      profile: vi.fn(async (change: any) => answered(account.state.bootstrap.profile, change)),
      attachment: vi.fn(async () => new Promise(() => undefined)), record: vi.fn(async (id: string) => items.find((row) => row.id === id)) };
    return records;
  }
  /** This phone's view: what's read, with its own queued saves over it. */
  const pendingFor = (state: any, items: BabyRecord[]) => items.map((row) => state.outbox.filter((m: any) => m.type === "save" && m.record.id === row.id).at(-1)?.record ?? row);
  const tile = (id: string) => all("PressTarget").find((n) => n.findAllByType("SavedThumb" as any)[0]?.props.id === id)!;
  const header = () => all("Screen")[0].props.action;
  const footer = () => all("Screen")[0].props.footer;
  const grid = (root: any) => root.findAll((n: any) => n.props.testID === "album")[0];
  /** The album's own tiles: not the peek's picture, which stays drawn while its menu is closed. */
  const inGrid = () => grid(renderer!.root).findAll((n: any) => String(n.type) === "SavedThumb").map((n: any) => n.props.id);
  const viewerButton = (title: string) => all("PressTarget").find((n) => n.props.accessibilityLabel === title);

  it("is a square grid, three across, newest first, with Add photos above it", async () => {
    parent();
    await mount();
    expect(grid(renderer!.root).props.style).toMatchObject({ flexDirection: "row", flexWrap: "wrap" });
    expect(all("View").filter((n) => n.props.style?.width === "33.333%" && n.props.style?.aspectRatio === 1)).toHaveLength(read.length);
    expect(all("Row")[0].props.title).toBe("Add photos");
  });
  it("opens a photo full screen over the album's photos, and swipes through them", async () => {
    parent();
    await mount();
    await act(async () => { tile("moment-file").props.onPress(); });
    const list = all("FlatList")[0];
    // Papers stay on their own page; every photo in the album is in the viewer, in the album's order.
    expect(list.props.data.map((one: { key: string }) => one.key)).toEqual(["diaper-file", "concern-file", "journal-file", "moment-file", "milestone-file"]);
    expect(list.props.initialScrollIndex).toBe(3);
    expect(["Remove from Today", "Show on Today", "Share", "Remove photo", "Open entry"].filter((title) => viewerButton(title))).toEqual(["Show on Today", "Share", "Remove photo", "Open entry"]);
    await act(async () => { viewerButton("Share")!.props.onPress(); });
    expect(mock.share).toHaveBeenCalledWith(mock.baby.api, "moment-file", mock.baby.getToken, "owner", mock.baby.current);
  });
  it("puts the photo on Today from the viewer, says so in place, and tells her in the viewer when Today is full", async () => {
    parent();
    await mount();
    await act(async () => { tile("moment-file").props.onPress(); });
    await act(async () => { viewerButton("Show on Today")!.props.onPress(); });
    expect(mock.baby.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["moment-file"] } }, 1);
    await act(async () => { renderer!.update(<Photos />); });
    expect(viewerButton("Remove from Today")).toBeDefined();
    mock.baby.state.bootstrap.profile.today_photos = Array.from({ length: 12 }, (_, n) => ({ id: `p${n}`, child: "leo" }));
    await act(async () => { renderer!.update(<Photos />); });
    await act(async () => { all("FlatList")[0].props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 390 * 4 } } }); });
    await act(async () => { viewerButton("Show on Today")!.props.onPress(); });
    expect(all("Text").map((n) => n.props.children)).toContain("Today is full. Take one off in Photos for Today first.");
    // No diaper's photo goes on Today.
    await act(async () => { all("FlatList")[0].props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 0 } } }); });
    expect(viewerButton("Show on Today")).toBeUndefined();
  });
  it("Select picks several without moving anything, and shows them on Today in one go, or none past the limit", async () => {
    parent();
    await mount();
    await expectNothingAboveMoves(renderer!, grid, async () => { header().props.onPress(); });
    expect(header().props.title).toBe("Done");
    // A paper can't be picked: it's dimmed where it is.
    expect(tile("visit-file").props.accessibilityState).toMatchObject({ disabled: true });
    await expectNothingAboveMoves(renderer!, grid, async () => { tile("moment-file").props.onPress(); tile("milestone-file").props.onPress(); });
    expect(tile("moment-file").props.accessibilityState).toMatchObject({ checked: true });
    expect(footer().props.children[0].props.children).toBe("2 selected");
    mock.baby.state.bootstrap.profile.today_photos = Array.from({ length: 11 }, (_, n) => ({ id: `p${n}`, child: "leo" }));
    await act(async () => { renderer!.update(<Photos />); });
    const showOnToday = () => footer().props.children[1].props.children[0].props.children;
    await act(async () => { await showOnToday().props.onPress(); });
    expect(mock.toast).toHaveBeenLastCalledWith("Today is full. Take one off in Photos for Today first.");
    expect(mock.baby.api.profile).not.toHaveBeenCalled();
    mock.baby.state.bootstrap.profile.today_photos = [];
    await act(async () => { renderer!.update(<Photos />); });
    await act(async () => { await showOnToday().props.onPress(); });
    expect(mock.baby.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["moment-file", "milestone-file"] } }, 1);
    expect(mock.toast).toHaveBeenLastCalledWith("2 photos on Today.");
    expect(header().props.title).toBe("Select");
  });
  it("removes a photo from its entry after asking, keeps the entry, and Undo takes it back before anything is sent", async () => {
    parent();
    await mount();
    await act(async () => { tile("moment-file").props.onPress(); });
    await act(async () => { viewerButton("Remove photo")!.props.onPress(); });
    const [title, , buttons] = mock.alert.mock.calls[0];
    expect(title).toBe("Remove this photo?");
    await act(async () => { buttons[1].onPress(); });
    await act(async () => undefined);
    // One save for the entry, with no photos and nothing else changed, held on this phone while Undo shows.
    const save = mock.baby.state.outbox[0];
    expect(save).toMatchObject({ type: "save", record: { id: "moment", title: "moment", data: { moment: true, caregivers: true, attachment_ids: [] } } });
    expect(new Date(save.hold_until).getTime()).toBeGreaterThan(Date.now() + 7000);
    expect(mock.baby.state.outbox.some((m: any) => m.type === "delete")).toBe(false);
    await act(async () => { renderer!.update(<Photos />); });
    expect(tiles()).not.toContain("moment-file");
    expect(all("Modal").filter((n) => n.props.visible)).toHaveLength(0);
    const [words, undo] = mock.toast.mock.calls.at(-1)!;
    expect(words).toBe("Photo removed.");
    await act(async () => { await undo.onPress(); });
    expect(mock.baby.state.outbox).toEqual([]);
    await act(async () => { renderer!.update(<Photos />); });
    expect(tiles()).toContain("moment-file");
  });
  it("says a removed photo moved to Recently Deleted, and offers that row last, only from an API that keeps them (review, Dec 11)", async () => {
    parent();
    await mount();
    // An older API: no row, and the toast says what it always said (the test above).
    expect(all("Row").map((n) => n.props.title)).not.toContain("Recently Deleted");
    await act(async () => { renderer!.unmount(); });
    parent();
    mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, recently_deleted: { days: 30 } } };
    await mount();
    const rowsNow = all("Row");
    expect(rowsNow.at(-1)!.props).toMatchObject({ title: "Recently Deleted", detail: "Kept 30 days, then erased" });
    rowsNow.at(-1)!.props.onPress();
    expect(mock.push).toHaveBeenCalledWith("/recently-deleted");
    await act(async () => { tile("moment-file").props.onPress(); });
    await act(async () => { viewerButton("Remove photo")!.props.onPress(); });
    await act(async () => { mock.alert.mock.calls.at(-1)![2][1].onPress(); });
    await act(async () => undefined);
    const [words, undo] = mock.toast.mock.calls.at(-1)!;
    expect(words).toBe("Photo moved to Recently Deleted.");
    expect(undo).toMatchObject({ label: "Undo" });
  });
  it("removes several at once from Select, one save per entry", async () => {
    const two = { ...row("two", "journal", { moment: true }), data: { moment: true, attachment_ids: ["two-a", "two-b", "two-c"] } };
    parent("parent", [two, ...read]);
    await mount();
    await act(async () => { header().props.onPress(); });
    await act(async () => { tile("two-a").props.onPress(); tile("two-b").props.onPress(); tile("journal-file").props.onPress(); });
    await act(async () => { footer().props.children[1].props.children[1].props.children.props.onPress(); });
    await chooseFrom(removeSheet(), "Remove 3 photos");
    expect(mock.alert.mock.calls[0][0]).toBe("Remove 3 photos?");
    await act(async () => { mock.alert.mock.calls[0][2][1].onPress(); });
    await act(async () => undefined);
    expect(mock.baby.state.outbox.map((m: any) => [m.record.id, m.record.data.attachment_ids])).toEqual([["two", ["two-c"]], ["journal", []]]);
    expect(mock.toast.mock.calls.at(-1)![0]).toBe("3 photos removed.");
  });
  it("never lets a caregiver remove a parent's photo, only their own on a milestone", async () => {
    const mine = { ...row("first", "milestone", {}), own_attachment_ids: ["first-file"] };
    parent("caregiver", [mine, ...read]);
    await mount();
    expect(tiles()).toEqual(["first-file", "moment-file"]);
    await act(async () => { tile("moment-file").props.onPress(); });
    expect(viewerButton("Remove photo")).toBeUndefined();
    await act(async () => { all("FlatList")[0].props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 0 } } }); });
    expect(viewerButton("Remove photo")).toBeDefined();
  });
  it("offers Remove only for a file read as an image: never while its type is unknown, never for a PDF (Neon, #1038)", async () => {
    const entry = { ...row("entry", "journal", {}), data: { attachment_ids: ["scan-x", "pic-x"] } };
    parent("parent", [entry], { typed: false });
    let answer!: (mime: string) => void;
    mock.baby.api.attachment = vi.fn(() => new Promise((done) => { answer = (mime) => done({ mime_type: mime }); }));
    await mount();
    // Offline, or before any tile has loaded: both look like photos, and neither can be removed.
    await act(async () => { header().props.onPress(); });
    await act(async () => { tile("scan-x").props.onPress(); tile("pic-x").props.onPress(); });
    expect(footer().props.children[1].props.children[1].props.children.props.disabled).toBe(true);
    await act(async () => { header().props.onPress(); });
    await act(async () => { tile("scan-x").props.onPress(); });
    expect(viewerButton("Remove photo")).toBeUndefined();
    // Read the type before choosing a viewer. A PDF opens on its own page.
    expect(mock.baby.api.attachment).toHaveBeenCalledWith("scan-x");
    await act(async () => { answer("application/pdf"); });
    expect(mock.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/photo" }));
    expect(viewerButton("Remove photo")).toBeUndefined();
    await act(async () => { tile("pic-x").props.onPress(); });
    await act(async () => { answer("image/jpeg"); });
    expect(viewerButton("Remove photo")).toBeDefined();
  });
  it("removes nothing if her place in the family changes while she's asked, and says so in the viewer", async () => {
    parent();
    await mount();
    await act(async () => { tile("moment-file").props.onPress(); });
    await act(async () => { viewerButton("Remove photo")!.props.onPress(); });
    const fam = mock.baby.state.bootstrap.spaces[1];
    mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, spaces: [mock.baby.state.bootstrap.spaces[0], { ...fam, access_version: 2 }] } };
    await act(async () => { mock.alert.mock.calls[0][2][1].onPress(); });
    await act(async () => undefined);
    expect(mock.baby.state.outbox).toEqual([]);
    expect(all("Text").map((n) => n.props.children)).toContain("This photo couldn’t be removed here. Open its entry to change it.");
    // The words are about that photo: they go when she swipes to another.
    await act(async () => { all("FlatList")[0].props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 0 } } }); });
    expect(all("Text").map((n) => n.props.children)).not.toContain("This photo couldn’t be removed here. Open its entry to change it.");
  });
  it("never pushes another photo off Today, or drops one, when a write ahead of it fills Today (Neon, #1038)", async () => {
    parent();
    await mount();
    await act(async () => { header().props.onPress(); });
    await act(async () => { tile("moment-file").props.onPress(); tile("milestone-file").props.onPress(); });
    // Another choice is on its way when she taps: by its turn, Today holds 11.
    let land!: () => void;
    const profile = mock.baby.api.profile;
    mock.baby.api.profile = vi.fn((change: any) => new Promise((done) => { land = () => done(profile(change)); }));
    const others = Array.from({ length: 11 }, (_, n) => ({ id: `p${n}`, child: "mia" }));
    let first!: Promise<unknown>;
    await act(async () => { first = changeTodayPhotos(mock.baby, () => others); });
    let shown!: Promise<unknown>;
    await act(async () => { shown = footer().props.children[1].props.children[0].props.children.props.onPress(); });
    await act(async () => { land(); await first; await shown; });
    // Only the first write went; hers would have needed 13, so nothing changed and she's told.
    expect(mock.baby.api.profile).toHaveBeenCalledTimes(1);
    expect(mock.baby.state.bootstrap.profile.today_photos).toEqual(others);
    expect(mock.toast).toHaveBeenLastCalledWith("Today is full. Take one off in Photos for Today first.");
  });
  it("shows a photo on Today and takes one off at once, with the write behind it, and puts it back and says so if the write fails (Leon, Dec 10)", async () => {
    parent();
    mock.baby.state.bootstrap.profile.today_photos = [{ id: "milestone-file", child: "mia" }];
    await mount();
    const profile = mock.baby.api.profile, writes: { done: () => void; fail: () => void }[] = [];
    mock.baby.api.profile = vi.fn((change: any) => new Promise((done, fail) => { writes.push({ done: () => done(profile(change)), fail: () => fail(Error("offline")) }); }));
    const sunny = (id: string) => tile(id).props.accessibilityLabel.endsWith(", on Today");
    await act(async () => { tile("moment-file").props.onAccessibilityAction({ nativeEvent: { actionName: "Show on Today" } }); });
    // On its tile and said, while the write is still on its way.
    expect(sunny("moment-file")).toBe(true);
    expect(mock.toast).toHaveBeenLastCalledWith("On Today.");
    await act(async () => { writes[0].fail(); });
    expect(sunny("moment-file")).toBe(false);
    expect(mock.toast.mock.calls.at(-1)![0]).toMatch(/^Today didn’t change\./);
    // Off Today: gone from the tile at once, and it stays off once the write lands.
    await act(async () => { tile("milestone-file").props.onAccessibilityAction({ nativeEvent: { actionName: "Remove from Today" } }); });
    expect(sunny("milestone-file")).toBe(false);
    expect(mock.toast).toHaveBeenLastCalledWith("Removed from Today.");
    await act(async () => { writes[1].done(); });
    expect(mock.baby.state.bootstrap.profile.today_photos).toEqual([]);
    expect(sunny("milestone-file")).toBe(false);
  });
  it("doesn't say Today didn't change when the API took the change and only this phone couldn't save it (review, Dec 11)", async () => {
    parent();
    mock.baby.state.bootstrap.profile.today_photos = [{ id: "milestone-file", child: "mia" }];
    await mount();
    mock.baby.commit.mockImplementationOnce(async () => { throw Error("The phone is full."); });
    await act(async () => { tile("milestone-file").props.onAccessibilityAction({ nativeEvent: { actionName: "Remove from Today" } }); });
    await act(async () => undefined);
    expect(mock.baby.api.profile).toHaveBeenCalledTimes(1);
    expect(mock.toast).toHaveBeenLastCalledWith(new SavedNotKept().message);
  });
  it("takes a photo back off Today and says Today is full when the API finds another phone's choices filled it (422, #1021)", async () => {
    parent();
    await mount();
    let refuse!: () => void;
    mock.baby.api.profile = vi.fn(() => new Promise((_, fail) => { refuse = () => fail(new ApiError("Too many photos", 422)); }));
    await act(async () => { tile("moment-file").props.onAccessibilityAction({ nativeEvent: { actionName: "Show on Today" } }); });
    expect(tile("moment-file").props.accessibilityLabel).toMatch(/, on Today$/);
    await act(async () => { refuse(); });
    expect(tile("moment-file").props.accessibilityLabel).not.toMatch(/on Today/);
    expect(mock.toast).toHaveBeenLastCalledWith("Today is full. Take one off in Photos for Today first.");
  });
  it("counts one on its way off Today as room: on a full Today, Remove one and Show another goes through (Neon, #1050)", async () => {
    parent();
    mock.baby.state.bootstrap.profile.today_photos = [{ id: "milestone-file", child: "mia" }, ...Array.from({ length: 11 }, (_, n) => ({ id: `p${n}`, child: "leo" }))];
    await mount();
    const profile = mock.baby.api.profile, writes: (() => void)[] = [];
    mock.baby.api.profile = vi.fn((change: any) => new Promise((done) => { writes.push(() => done(profile(change))); }));
    await act(async () => { tile("milestone-file").props.onAccessibilityAction({ nativeEvent: { actionName: "Remove from Today" } }); });
    await act(async () => { tile("moment-file").props.onAccessibilityAction({ nativeEvent: { actionName: "Show on Today" } }); });
    expect(mock.toast).toHaveBeenLastCalledWith("On Today.");
    expect(tile("moment-file").props.accessibilityLabel).toMatch(/, on Today$/);
    // The writes still go one after another, and the second finds the room the first made.
    await act(async () => { writes[0](); });
    await act(async () => { writes[1](); });
    expect(mock.baby.state.bootstrap.profile.today_photos.map((one: { id: string }) => one.id)).toContain("moment-file");
    expect(mock.baby.state.bootstrap.profile.today_photos.map((one: { id: string }) => one.id)).not.toContain("milestone-file");
  });
  it("takes removed photos off the grid at once, and brings them back and says so if they can't be removed (Leon, Dec 10)", async () => {
    parent();
    await mount();
    await act(async () => { header().props.onPress(); });
    await act(async () => { tile("journal-file").props.onPress(); });
    await act(async () => { footer().props.children[1].props.children[1].props.children.props.onPress(); });
    await chooseFrom(removeSheet(), "Remove 1 photo");
    const commit = mock.baby.commit;
    let release!: () => void;
    mock.baby.commit = vi.fn((change: (s: any) => any) => new Promise<void>((done) => { release = () => done(commit(change)); }));
    // Her place in the family moves while she's asked, so the write will refuse it.
    const fam = mock.baby.state.bootstrap.spaces[1];
    mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, spaces: [mock.baby.state.bootstrap.spaces[0], { ...fam, access_version: 2 }] } };
    await act(async () => { mock.alert.mock.calls[0][2][1].onPress(); });
    expect(tiles()).not.toContain("journal-file");
    expect(header().props.title).toBe("Select");
    await act(async () => { release(); });
    await act(async () => undefined);
    expect(tiles()).toContain("journal-file");
    expect(mock.baby.state.outbox).toEqual([]);
    expect(mock.toast).toHaveBeenLastCalledWith("This photo couldn’t be removed here. Open its entry to change it.");
  });
  it("drops a photo taken back from the open viewer at once, however much of it this phone holds in memory (Leon, Dec 10)", async () => {
    parent("caregiver");
    await mount();
    // Its type and a token are already here, as after the album has drawn it.
    mock.baby.api.attachment = vi.fn(async (id: string) => ({ id, mime_type: "image/jpeg" }));
    await attachmentInfo(mock.baby, "moment-file");
    await fileToken(mock.baby);
    const older = row("older", "milestone", { caregivers: true });
    mock.baby.records = [...mock.baby.records, older];
    await act(async () => { renderer!.update(<Photos />); });
    await act(async () => { tile("moment-file").props.onPress(); });
    expect(all("FlatList")[0].props.data.map((one: { key: string }) => one.key)).toContain("moment-file");
    mock.baby.state = { ...mock.baby.state, removed: ["fam:moment"] };
    mock.baby.records = [older];
    await act(async () => { renderer!.update(<Photos />); });
    expect(all("FlatList")[0].props.data.map((one: { key: string }) => one.key)).toEqual(["older-file"]);
    expect(tiles()).not.toContain("moment-file");
  });
  /** The long-press menu, once open. */
  const sheet = () => all("Modal").find((n) => n.props.onDismiss)!;
  /** The Select footer's Remove… sheet. */
  const removeSheet = () => all("Modal").filter((n) => n.props.onDismiss)[1]!;
  const menuOf = (target: any) => target.findAll((n: any) => String(n.type) === "PressTarget" && n.props.accessibilityRole === "button").map((n: any) => n.props.accessibilityLabel);
  const menu = () => menuOf(sheet());
  /** A menu choice runs once the menu has gone, as on the phone. */
  async function chooseFrom(target: any, title: string) {
    await act(async () => { target.findAll((n: any) => n.props.accessibilityLabel === title)[0].props.onPress(); });
    await act(async () => { target.props.onDismiss(); });
  }
  const choose = (title: string) => chooseFrom(sheet(), title);
  const hold = (id: string) => act(async () => { tile(id).props.onLongPress(); });

  it("has Choose for Today at the top, which opens the album with Today's photos ticked (Leon, Dec 10)", async () => {
    parent();
    mock.baby.state.bootstrap.profile.today_photos = [{ id: "milestone-file", child: "mia" }];
    await mount();
    const row = all("Row").find((n) => n.props.title === "Choose for Today")!;
    // Above the chips and the grid, so it's there from the first draw.
    expect(all("Row").indexOf(row)).toBeLessThan(2);
    await act(async () => { row.props.onPress(); });
    expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/photos", params: { child: "mia", today: "1" } });
    mock.params = { child: "mia", today: "1" };
    await act(async () => { renderer!.update(<Photos />); });
    expect(tile("milestone-file").props.accessibilityState).toMatchObject({ checked: true });
    expect(tile("moment-file").props.accessibilityState).toMatchObject({ checked: false });
  });
  it("a long press peeks at a photo, large, with the viewer's actions; tapping the picture opens it", async () => {
    parent();
    await mount();
    expect(all("Modal").filter((n) => n.props.visible)).toHaveLength(0);
    await hold("moment-file");
    expect(mock.tap).toHaveBeenCalled();
    expect(sheet().props.visible).toBe(true);
    expect(sheet().findAllByType("SavedThumb" as any)[0].props.id).toBe("moment-file");
    expect(menu()).toEqual(["Show on Today", "Share", "Remove photo", "Cancel"]);
    await choose("Open this photo");
    expect(sheet().props.visible).toBe(false);
    expect(all("FlatList")[0].props.data[all("FlatList")[0].props.initialScrollIndex].key).toBe("moment-file");
  });
  it("keeps a visit video in Photos and opens the full-screen player from the tile or its poster", async () => {
    parent();
    rememberAttachmentType("visit-file", "video/quicktime");
    await mount();
    await act(async () => { all("FilterChips")[0].props.onChange("papers"); });
    expect(inGrid()).not.toContain("visit-file");
    await act(async () => { all("FilterChips")[0].props.onChange("photos"); });
    expect(tile("visit-file").props.accessibilityLabel).toMatch(/^Video from /);
    await act(async () => { tile("visit-file").props.onPress(); });
    expect(all("VideoPlayback")[0].props.id).toBe("visit-file");
    expect(all("FlatList")).toHaveLength(0);
    expect(mock.push).not.toHaveBeenCalled();
    await act(async () => { all("VideoPlayback")[0].props.onClose(); });
    await hold("visit-file");
    expect(sheet().findAllByType("SavedThumb" as any)[0].props.videoPoster).toBe(true);
    await choose("Play this video");
    expect(all("VideoPlayback")[0].props.id).toBe("visit-file");
  });

  it("waits for an unread tile's type before opening the right player", async () => {
    parent("parent", [row("unread-video", "journal", { moment: true })], { typed: false });
    mock.baby.api.attachment.mockResolvedValue({ mime_type: "video/mp4" });
    await mount();
    await act(async () => { tile("unread-video-file").props.onPress(); });
    expect(all("VideoPlayback")[0].props.id).toBe("unread-video-file");
    expect(all("FlatList")).toHaveLength(0);
  });

  it("runs the peek's Show on Today, Share and Remove through the viewer's own code, with its rules", async () => {
    parent();
    await mount();
    await hold("moment-file");
    await choose("Show on Today");
    expect(mock.baby.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["moment-file"] } }, 1);
    expect(mock.toast).toHaveBeenLastCalledWith("On Today.");
    await act(async () => { renderer!.update(<Photos />); });
    await hold("moment-file");
    expect(menu()[0]).toBe("Remove from Today");
    await choose("Share");
    expect(mock.share).toHaveBeenCalledWith(mock.baby.api, "moment-file", mock.baby.getToken, "owner", mock.baby.current);
    // Today full past 12: nothing is written, and she's told.
    mock.baby.state.bootstrap.profile.today_photos = Array.from({ length: 12 }, (_, n) => ({ id: `p${n}`, child: "leo" }));
    await act(async () => { renderer!.update(<Photos />); });
    await hold("milestone-file");
    await choose("Show on Today");
    expect(mock.baby.api.profile).toHaveBeenCalledTimes(1);
    expect(mock.toast).toHaveBeenLastCalledWith("Today is full. Take one off in Photos for Today first.");
    // Remove asks first, holds one save, and offers Undo.
    await hold("journal-file");
    await choose("Remove photo");
    expect(mock.alert.mock.calls[0][0]).toBe("Remove this photo?");
    await act(async () => { mock.alert.mock.calls[0][2][1].onPress(); });
    await act(async () => undefined);
    expect(mock.baby.state.outbox).toHaveLength(1);
    expect(mock.baby.state.outbox[0]).toMatchObject({ type: "save", photo_removal: ["journal-file"], record: { id: "journal", data: { attachment_ids: [] } } });
    const [words, undo] = mock.toast.mock.calls.at(-1)!;
    expect([words, undo.label]).toEqual(["Photo removed.", "Undo"]);
    await act(async () => { await undo.onPress(); });
    expect(mock.baby.state.outbox).toEqual([]);
  });
  describe("Remove photo removes only the photo; an empty moment may go too (Kami, Dec 11; Leon, Dec 11, after build 75)", () => {
    const asked = () => { const [title, words, buttons] = mock.alert.mock.calls.at(-1)!; return { title, words, buttons: buttons.map((one: any) => one.text), preferred: buttons.find((one: any) => one.isPreferred)?.text, press: (text: string) => buttons.find((one: any) => one.text === text).onPress() }; };
    const untitled = (id: string, files: string[]) => ({ ...row(id, "journal", { moment: true }), title: "Journal entry", data: { moment: true, attachment_ids: files } });
    const press = async (count: number) => {
      await act(async () => { footer().props.children[1].props.children[1].props.children.props.onPress(); });
      await chooseFrom(removeSheet(), `Remove ${count} ${count === 1 ? "photo" : "photos"}`);
    };
    it("offers only the photo for a moment with words, says where the whole moment is deleted, and keeps it, with Undo", async () => {
      parent();
      await mount();
      await act(async () => { tile("moment-file").props.onPress(); });
      await act(async () => { viewerButton("Remove photo")!.props.onPress(); });
      expect(asked()).toMatchObject({ title: "Remove this photo?", buttons: ["Keep", "Remove"],
        words: "It comes off its entry. The entry stays, with its words.\n\nTo delete the whole moment, open it." });
      await act(async () => { asked().press("Remove"); });
      await act(async () => undefined);
      expect(mock.baby.state.outbox).toEqual([expect.objectContaining({ type: "save", photo_removal: ["moment-file"] })]);
      const [words, undo] = mock.toast.mock.calls.at(-1)!;
      expect(words).toBe("Photo removed.");
      await act(async () => { await undo.onPress(); });
      expect(mock.baby.state.outbox).toEqual([]);
    });
    it("never offers to delete a moment one of whose 8 photos she removes, even with no words on it", async () => {
      const eight = untitled("eight", ["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8"]);
      parent("parent", [eight, ...read]);
      await mount();
      await hold("e1");
      await choose("Remove photo");
      expect(asked()).toMatchObject({ title: "Remove this photo?", buttons: ["Keep", "Remove"] });
      await act(async () => { asked().press("Remove"); });
      await act(async () => undefined);
      expect(mock.baby.state.outbox).toEqual([expect.objectContaining({ type: "save", photo_removal: ["e1"] })]);
    });
    it("offers to delete an empty moment too, with Remove photo the default, and deletes it with Undo", async () => {
      const lone = untitled("lone", ["lone-a"]);
      parent("parent", [lone, ...read]);
      await mount();
      await hold("lone-a");
      await choose("Remove photo");
      expect(asked()).toEqual(expect.objectContaining({ title: "Remove this photo?", buttons: ["Keep", "Remove photo", "Delete the empty moment too"], preferred: "Remove photo",
        words: "Nothing else is on its moment: no words and no other photos." }));
      await act(async () => { asked().press("Delete the empty moment too"); });
      await act(async () => undefined);
      const [held] = mock.baby.state.outbox;
      expect(mock.baby.state.outbox).toHaveLength(1);
      expect(held).toMatchObject({ type: "delete", label: "Moment", record: { id: "lone" } });
      expect(new Date(held.hold_until).getTime()).toBeGreaterThan(Date.now());
      await act(async () => { renderer!.update(<Photos />); });
      expect(inGrid()).not.toContain("lone-a");
      const [words, undo] = mock.toast.mock.calls.at(-1)!;
      expect([words, undo.label]).toEqual(["Moment deleted.", "Undo"]);
      await act(async () => { await undo.onPress(); });
      expect(mock.toast).toHaveBeenLastCalledWith("Undone.");
      expect(mock.baby.state.outbox).toEqual([]);
      await act(async () => { renderer!.update(<Photos />); });
      expect(inGrid()).toContain("lone-a");
    });
    it("in Select, offers only the photos across a mix of moments, and the empty moments only when every one would be empty", async () => {
      const two = untitled("two", ["two-a", "two-b", "two-c"]), bare = untitled("bare", ["bare-a", "bare-b"]), lone = untitled("lone", ["lone-a"]);
      parent("parent", [two, bare, lone, ...read]);
      await mount();
      await act(async () => { header().props.onPress(); });
      await act(async () => { tile("two-a").props.onPress(); tile("two-b").props.onPress(); tile("journal-file").props.onPress(); tile("moment-file").props.onPress(); });
      await press(4);
      expect(asked()).toMatchObject({ title: "Remove 4 photos?", buttons: ["Keep", "Remove"],
        words: "They come off their entries. The entries stay, with their words.\n\nTo delete a whole moment, open it." });
      // Every photo on two empty moments, and one on a moment that keeps others: still the photos only.
      await act(async () => { tile("two-a").props.onPress(); tile("two-b").props.onPress(); tile("journal-file").props.onPress(); tile("moment-file").props.onPress(); });
      await act(async () => { tile("bare-a").props.onPress(); tile("bare-b").props.onPress(); tile("lone-a").props.onPress(); tile("two-c").props.onPress(); });
      await press(4);
      expect(asked().buttons).toEqual(["Keep", "Remove"]);
      await act(async () => { tile("two-c").props.onPress(); });
      await press(3);
      expect(asked()).toMatchObject({ title: "Remove 3 photos?", buttons: ["Keep", "Remove photos", "Delete the empty moments too"], preferred: "Remove photos",
        words: "Nothing else is on their moments: no words and no other photos." });
      await act(async () => { asked().press("Delete the empty moments too"); });
      await act(async () => undefined);
      expect(mock.baby.state.outbox.map((m: any) => [m.type, m.record.id, m.batch_size])).toEqual([["delete", "bare", 2], ["delete", "lone", 2]]);
      const [words, undo] = mock.toast.mock.calls.at(-1)!;
      expect(words).toBe("2 moments deleted.");
      await act(async () => { await undo.onPress(); });
      expect(mock.baby.state.outbox).toEqual([]);
    });
    it("a milestone is never empty: its photo is removed on its own", async () => {
      const first = { ...row("first", "milestone", {}), title: "" };
      parent("parent", [first, ...read]);
      await mount();
      await hold("first-file");
      await choose("Remove photo");
      expect(asked().buttons).toEqual(["Keep", "Remove"]);
    });
    it("never offers a caregiver to delete a moment, and asks them as before, even on their own milestone photo", async () => {
      const mine = { ...row("first", "milestone", {}), own_attachment_ids: ["first-file"] };
      parent("caregiver", [mine, ...read]);
      await mount();
      await hold("first-file");
      await choose("Remove photo");
      expect(asked()).toMatchObject({ title: "Remove this photo?", buttons: ["Keep", "Remove"], words: "It comes off its entry. The entry stays, with its words." });
      // A parent's moment shown to them has no Remove at all.
      await hold("moment-file");
      expect(menu()).not.toContain("Remove photo");
    });
    // A file not read yet counts as a paper here too (lib/album.test.ts).
    it("never deletes a moment holding a paper, and a paper can't be removed", async () => {
      const mixed = { ...untitled("mixed", ["mixed-pic", "mixed-pdf"]) };
      parent("parent", [mixed, ...read]);
      rememberAttachmentType("mixed-pdf", "application/pdf");
      await mount();
      await hold("mixed-pic");
      await choose("Remove photo");
      expect(asked().buttons).toEqual(["Keep", "Remove"]);
      // A paper itself can't be picked or removed here.
      await hold("mixed-pdf");
      expect(menu()).toEqual(["Open", "Cancel"]);
    });
    it("deletes nothing if the empty moment changed after she was asked, and says so", async () => {
      parent("parent", [untitled("lone", ["lone-a"]), ...read]);
      await mount();
      await hold("lone-a");
      await choose("Remove photo");
      // A partner adds a photo to it while the question is up: she wasn't told that one would go.
      mock.baby.state = { ...mock.baby.state, records: mock.baby.state.records.map((one: BabyRecord) => one.id === "lone" ? { ...one, data: { ...one.data, attachment_ids: ["lone-a", "new-file"] } } : one) };
      await act(async () => { asked().press("Delete the empty moment too"); });
      await act(async () => undefined);
      expect(mock.baby.state.outbox).toEqual([]);
      expect(mock.toast).toHaveBeenLastCalledWith("This moment couldn’t be deleted here. Open it to change it.");
      await act(async () => { renderer!.update(<Photos />); });
      expect(inGrid()).toContain("lone-a");
    });
    it("deletes nothing if a partner edits the moment while the delete is being written, and the photo comes back", async () => {
      parent("parent", [untitled("lone", ["lone-a"]), ...read]);
      await mount();
      await hold("lone-a");
      await choose("Remove photo");
      // Asked for the screen reader just before the deletes are written: a partner's edit lands while it answers.
      let answer = (_: boolean) => undefined as void;
      mock.reader.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));
      await act(async () => { asked().press("Delete the empty moment too"); });
      await act(async () => { renderer!.update(<Photos />); });
      expect(inGrid()).not.toContain("lone-a");
      mock.baby.state = { ...mock.baby.state, records: mock.baby.state.records.map((one: BabyRecord) => one.id === "lone" ? { ...one, body: "Their words", revision: 2 } : one) };
      await act(async () => { answer(false); });
      await act(async () => undefined);
      expect(mock.baby.state.outbox).toEqual([]);
      expect(mock.toast).toHaveBeenLastCalledWith("This moment couldn’t be deleted here. Open it to change it.");
      await act(async () => { renderer!.update(<Photos />); });
      expect(inGrid()).toContain("lone-a");
    });
    it("offers only the photo when the album read a partner's newer copy than this phone holds (Neon, Dec 11)", async () => {
      const bare = untitled("bare", ["bare-a"]);
      // The API's copy has their words; this phone's is the one from before.
      parent("parent", [{ ...bare, body: "Their words", revision: bare.revision + 1 }, ...read]);
      mock.baby.state = { ...mock.baby.state, records: [bare, ...read] };
      await mount();
      await hold("bare-a");
      await choose("Remove photo");
      expect(asked().buttons).toEqual(["Keep", "Remove"]);
      expect(asked().words).not.toMatch(/Nothing else is on/);
    });
    it("offers only the photo for an older empty moment the album read from the API but this phone doesn't keep", async () => {
      parent("parent", [untitled("older", ["older-a"]), ...read]);
      mock.baby.state = { ...mock.baby.state, records: read };
      await mount();
      await hold("older-a");
      await choose("Remove photo");
      expect(asked().buttons).toEqual(["Keep", "Remove"]);
    });
  });
  it("never offers Remove in the peek for a file whose type isn't known, and a paper only opens (Neon, #1038)", async () => {
    // Never read on this phone: offline, or before its thumbnail loads.
    const unread = { ...row("unread", "journal", {}), data: { attachment_ids: ["unread-x"] } };
    parent("parent", [unread, ...read], { typed: false });
    await mount();
    await hold("unread-x");
    expect(menu()).toEqual(["Show on Today", "Share", "Cancel"]);
    await act(async () => { sheet().props.onRequestClose(); });
    await hold("visit-file");
    expect(menu()).toEqual(["Open", "Cancel"]);
    await choose("Open");
    expect(mock.push).toHaveBeenLastCalledWith({ pathname: "/photo", params: { id: "visit-file", record: "visit", kind: "event", source: "visit", child: "mia" } });
    // A diaper's photo, read as one, can be shared or removed, never put on Today, as in the viewer.
    rememberAttachmentType("diaper-file", "image/jpeg");
    await hold("diaper-file");
    expect(menu()).toEqual(["Share", "Remove photo", "Cancel"]);
  });
  it("keeps the peek's picture below the status bar on an iPhone SE at the largest text: the choices scroll in what's left (Neon, #1046)", async () => {
    const se = { width: 375, height: 667, top: 20, bottom: 0 };
    for (const fontScale of [1, 2, 3.1]) {
      const { side, choices } = peekRoom({ ...se, fontScale }), cancel = Math.max(56, 28 + 23 * Math.min(fontScale, 2));
      // Top margin, picture and its gap, choices, gap, Cancel, and the bottom padding: all inside the screen.
      expect(8 + side + 4 + 8 + choices + 8 + cancel + 8, `at ${fontScale}x`).toBeLessThanOrEqual(se.height - se.top);
      // Two choices always fit before the picture gives way.
      expect(choices).toBeGreaterThanOrEqual(2 * cancel);
      expect(side).toBeGreaterThan(150);
    }
    // The choices' cap in the sheet is that room, not three quarters of the screen.
    parent();
    await mount();
    await hold("moment-file");
    const card = sheet().findAll((n) => String(n.type) === "View" && n.props.style?.overflow === "hidden" && "maxHeight" in n.props.style)[0];
    expect(card.props.style.maxHeight).toBe(peekRoom({ width: 390, height: 844, top: 0, bottom: 0, fontScale: 1 }).choices);
  });
  it("moves a file the peek finds is a PDF out of Photos, as its tile would (Neon, #1046)", async () => {
    const unread = { ...row("unread", "journal", {}), data: { attachment_ids: ["peek-pdf"] } };
    parent("parent", [unread, ...read], { typed: false });
    await mount();
    await act(async () => { all("FilterChips")[0].props.onChange("photos"); });
    expect(grid(renderer!.root).findAllByType("SavedThumb" as any).map((n: any) => n.props.id)).toContain("peek-pdf");
    await hold("peek-pdf");
    rememberAttachmentType("peek-pdf", "application/pdf");
    await act(async () => { sheet().findAllByType("SavedThumb" as any)[0].props.onKnown(); });
    expect(grid(renderer!.root).findAllByType("SavedThumb" as any).map((n: any) => n.props.id)).not.toContain("peek-pdf");
  });
  it("says Removed from Today when the peek or VoiceOver takes one off, as it says On Today (Neon, #1046)", async () => {
    parent();
    mock.baby.state.bootstrap.profile.today_photos = [{ id: "moment-file", child: "mia" }, { id: "milestone-file", child: "mia" }];
    await mount();
    await hold("moment-file");
    await choose("Remove from Today");
    expect(mock.baby.state.bootstrap.profile.today_photos).toEqual([{ id: "milestone-file", child: "mia" }]);
    expect(mock.toast).toHaveBeenLastCalledWith("Removed from Today.");
    await act(async () => { renderer!.update(<Photos />); });
    await act(async () => { tile("milestone-file").props.onAccessibilityAction({ nativeEvent: { actionName: "Remove from Today" } }); });
    expect(mock.baby.state.bootstrap.profile.today_photos).toEqual([]);
    expect(mock.toast).toHaveBeenLastCalledWith("Removed from Today.");
  });
  it("greys the peek's choices while a Share is still going, and says so rather than dropping a tap (Neon, #1046)", async () => {
    parent();
    let done!: () => void;
    mock.share.mockImplementationOnce(() => new Promise<undefined>((resolve) => { done = () => resolve(undefined); }));
    await mount();
    await hold("moment-file");
    await choose("Share");
    await hold("milestone-file");
    const choices = sheet().findAll((n) => String(n.type) === "PressTarget" && ["Show on Today", "Share", "Remove photo"].includes(n.props.accessibilityLabel));
    expect(choices.map((n) => n.props.disabled)).toEqual([true, true, true]);
    await act(async () => { sheet().props.onRequestClose(); });
    // VoiceOver's actions get through to the guard: nothing else starts, and she hears why.
    await act(async () => { tile("milestone-file").props.onAccessibilityAction({ nativeEvent: { actionName: "Share" } }); });
    expect(mock.share).toHaveBeenCalledTimes(1);
    expect(mock.toast).toHaveBeenLastCalledWith("Still working on the last one. Try again in a moment.");
    await act(async () => { done(); });
    await hold("milestone-file");
    expect(sheet().findAll((n) => n.props.accessibilityLabel === "Share")[0].props.disabled).toBe(false);
  });
  it("closes the peek and lets go of its picture when the photo is taken back or moved to Just me while it's open", async () => {
    parent("caregiver");
    await mount();
    await hold("moment-file");
    expect(sheet().props.visible).toBe(true);
    expect(sheet().findAllByType("SavedThumb" as any).map((n) => n.props.id)).toEqual(["moment-file"]);
    // A partner moves it to Just me: /changes says it left the family.
    mock.baby.state = { ...mock.baby.state, removed: ["fam:moment"] };
    mock.baby.records = [];
    await act(async () => { renderer!.update(<Photos />); });
    expect(sheet().props.visible).toBe(false);
    expect(sheet().findAllByType("SavedThumb" as any)).toHaveLength(0);
    expect(tiles()).not.toContain("moment-file");
  });
  it("doesn't open the menu by itself when a photo taken back while it was open is shared again (Neon, #1046)", async () => {
    parent("caregiver");
    await mount();
    await hold("moment-file");
    const shared = mock.baby.state, records = mock.baby.records;
    mock.baby.state = { ...shared, removed: ["fam:moment"] };
    mock.baby.records = [];
    await act(async () => { renderer!.update(<Photos />); });
    expect(sheet().props.visible).toBe(false);
    // The parent shares it again: it's back in the album, and the menu stays shut until she holds it.
    mock.baby.state = shared;
    mock.baby.records = records;
    mock.baby.changeTick = 1;
    await act(async () => { renderer!.update(<Photos />); });
    expect(tiles()).toContain("moment-file");
    expect(sheet().props.visible).toBe(false);
    expect(sheet().findAllByType("SavedThumb" as any)).toHaveLength(0);
  });
  it("gives VoiceOver the same actions on each tile, and none while Select is on", async () => {
    parent();
    await mount();
    const actions = (id: string) => tile(id).props.accessibilityActions?.map((one: { label: string }) => one.label);
    expect(actions("moment-file")).toEqual(["Show on Today", "Share", "Remove photo"]);
    expect(actions("visit-file")).toEqual(["Open"]);
    await act(async () => { tile("moment-file").props.onAccessibilityAction({ nativeEvent: { actionName: "Show on Today" } }); });
    expect(mock.baby.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["moment-file"] } }, 1);
    await act(async () => { tile("journal-file").props.onAccessibilityAction({ nativeEvent: { actionName: "Remove photo" } }); });
    expect(mock.alert.mock.calls[0][0]).toBe("Remove this photo?");
    // A caregiver's tile on a parent's photo has no Remove.
    await act(async () => { renderer?.unmount(); });
    parent("caregiver");
    await mount();
    expect(actions("moment-file")).toEqual(["Show on Today", "Share"]);
    await act(async () => { header().props.onPress(); });
    expect(tile("moment-file").props.accessibilityActions).toBeUndefined();
    expect(tile("moment-file").props.onLongPress).toBeUndefined();
  });
  it("with Today shared, gives a caregiver no way onto it, and a parent every way (review, Dec 11)", async () => {
    // Today is the parents' when shared: a caregiver's copy of the baby has no list, and the API turns her away (403).
    function sharing(role: "parent" | "caregiver") {
      parent(role);
      mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, shared_today: true,
        children: [{ id: "mia", name: "Mia", space_id: "fam", ...role === "parent" ? { today_photos: [], today_revision: 1 } : {} }] } };
    }
    const actions = (id: string) => tile(id).props.accessibilityActions?.map((one: { label: string }) => one.label);
    const todayWays = async () => {
      const found = { menu: actions("moment-file").includes("Show on Today"), rows: all("Row").map((n) => n.props.title).includes("Choose for Today") };
      await act(async () => { tile("moment-file").props.onPress(); });
      const viewer = !!viewerButton("Show on Today");
      await act(async () => { all("FlatList")[0].props.onRequestClose?.(); });
      return { ...found, viewer };
    };
    sharing("caregiver");
    await mount();
    expect(await todayWays()).toEqual({ menu: false, rows: false, viewer: false });
    // No Add photos and no Choose for Today: nothing above the grid, not even an empty card.
    expect(all("Grouped")).toHaveLength(0);
    await act(async () => { renderer!.update(<Photos />); });
    await act(async () => { header().props.onPress(); });
    expect(footer().props.children[1].props.children[0]).toBe(false);
    // Her photo's own page has no Show on Today either.
    mock.params = { id: "moment-file", record: "moment", kind: "journal", source: "moment", child: "mia" };
    await act(async () => { renderer?.unmount(); renderer = create(<Photo />); });
    expect(all("Row").map((n) => n.props.title)).toEqual(["Go to the entry"]);
    await act(async () => { renderer?.unmount(); renderer = undefined; });
    mock.params = { child: "mia" };
    sharing("parent");
    await mount();
    expect(await todayWays()).toEqual({ menu: true, rows: true, viewer: true });
    mock.params = { id: "moment-file", record: "moment", kind: "journal", source: "moment", child: "mia" };
    await act(async () => { renderer?.unmount(); renderer = create(<Photo />); });
    expect(all("Row").map((n) => n.props.title)).toEqual(["Show on Today", "Go to the entry"]);
  });
  describe("Slide to select, as in Photos (Leon, Dec 11)", () => {
    // Three across, 130 square: diaper, concern, journal / moment, milestone, visit (a paper) / birth (a paper).
    const finger = (x: number, y: number, from = { x, y }) => ({ x, y, translationX: x - from.x, translationY: y - from.y, absoluteX: x, absoluteY: y });
    const gesture = () => all("GestureDetector")[0].props.gesture;
    async function slide(points: [number, number][]) {
      const from = { x: points[0][0], y: points[0][1] };
      await act(async () => { all("View").find((n) => n.props.testID === "album")!.props.onLayout({ nativeEvent: { layout: { width: 390, height: 390 } } }); });
      // Down at the first point; the drag starts a slop along, its travel back at 0 (RNGH resets it then).
      const started = { x: from.x + 14, y: from.y };
      await act(async () => { gesture().set.onBegin(finger(from.x, from.y)); });
      await act(async () => { gesture().set.onStart(finger(started.x, started.y)); });
      for (const [x, y] of points.slice(1)) await act(async () => { gesture().set.onUpdate(finger(x, y, started)); });
    }
    const checked = () => all("PressTarget").filter((n) => n.props.accessibilityState?.checked).map((n) => n.findAllByType("SavedThumb" as any)[0].props.id);

    it("does nothing outside Select: a tap still opens, a long press still peeks, and a slide picks nothing", async () => {
      parent();
      await mount();
      expect(gesture().set.enabled).toBe(false);
      await slide([[65, 65], [325, 65]]);
      expect(footer()).toBeFalsy();
      expect(checked()).toEqual([]);
      expect(tile("moment-file").props.onLongPress).toBeDefined();
      await act(async () => { tile("moment-file").props.onPress(); });
      expect(all("FlatList")).toHaveLength(1);
    });
    it("picks every photo the finger passes, row by row, passing over papers, and redraws only the tiles that change", async () => {
      parent();
      await mount();
      await act(async () => { header().props.onPress(); });
      expect(gesture().set).toMatchObject({ enabled: true, activeOffsetX: [-12, 12], failOffsetY: [-6, 6] });
      mock.tap.mockClear();
      await expectNothingAboveMoves(renderer!, grid, async () => { await slide([[65, 65], [325, 65], [65, 195], [195, 195], [325, 195], [65, 325]]); });
      expect(checked()).toEqual(["diaper-file", "concern-file", "journal-file", "moment-file", "milestone-file"]);
      expect(footer().props.children[0].props.children).toBe("5 selected");
      // A light tap each time the count changed (a quick jump over two photos is one change); none for the papers.
      expect(mock.tap).toHaveBeenCalledTimes(4);
      expect(mock.tap).toHaveBeenCalledWith();
      mock.thumbs = [];
      await act(async () => { gesture().set.onUpdate(finger(65, 195, { x: 65, y: 65 })); });
      expect(checked()).toEqual(["diaper-file", "concern-file", "journal-file", "moment-file"]);
      expect(mock.thumbs).toEqual(["milestone-file"]);
      await act(async () => { gesture().set.onFinalize(); });
      // Starting on a picked photo lets go of what it passes; moving back picks them again.
      await slide([[195, 65], [325, 65]]);
      expect(checked()).toEqual(["diaper-file", "moment-file"]);
      await act(async () => { gesture().set.onUpdate(finger(195, 65, { x: 195, y: 65 })); });
      expect(checked()).toEqual(["diaper-file", "journal-file", "moment-file"]);
      await act(async () => { gesture().set.onFinalize(); });
      // A tap still picks and lets go, as before.
      await act(async () => { tile("milestone-file").props.onPress(); });
      expect(checked()).toEqual(["diaper-file", "journal-file", "moment-file", "milestone-file"]);
    });
    it("holds the page still while she slides, so it never takes the drag, and lets it scroll again after", async () => {
      parent();
      await mount();
      const page = () => all("Screen")[0].props;
      expect(page().scrollEnabled).toBe(true);
      await act(async () => { header().props.onPress(); });
      // Only while choosing does the page say where it's scrolled to, and so may go above 0 (under its large title).
      expect(page().onScrollY).toBeDefined();
      await slide([[65, 65], [325, 65]]);
      expect(page().scrollEnabled).toBe(false);
      await act(async () => { gesture().set.onFinalize(); });
      expect(page().scrollEnabled).toBe(true);
    });
    it("leaves Today's limit to Show on Today, all or none, and Remove to its own question", async () => {
      parent();
      await mount();
      await act(async () => { header().props.onPress(); });
      mock.baby.state.bootstrap.profile.today_photos = Array.from({ length: 11 }, (_, n) => ({ id: `p${n}`, child: "leo" }));
      await act(async () => { renderer!.update(<Photos />); });
      // Past the limit while she slides: nothing's said until she acts.
      await slide([[65, 65], [195, 195]]);
      expect(mock.toast).not.toHaveBeenCalled();
      expect(footer().props.children[0].props.children).toBe("5 selected");
      await act(async () => { gesture().set.onFinalize(); });
      const buttons = () => footer().props.children[1].props.children;
      await act(async () => { await buttons()[0].props.children.props.onPress(); });
      expect(mock.toast).toHaveBeenLastCalledWith("Today is full. Take one off in Photos for Today first.");
      expect(mock.baby.api.profile).not.toHaveBeenCalled();
      mock.baby.state.bootstrap.profile.today_photos = [];
      await act(async () => { renderer!.update(<Photos />); });
      await act(async () => { await buttons()[0].props.children.props.onPress(); });
      // A diaper's and a concern's photos never go on Today.
      expect(mock.baby.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["journal-file", "moment-file", "milestone-file"] } }, 1);
      await act(async () => { header().props.onPress(); });
      await slide([[65, 195], [195, 195]]);
      await act(async () => { buttons()[1].props.children.props.onPress(); });
      await chooseFrom(removeSheet(), "Remove 2 photos");
      expect(mock.alert.mock.calls.at(-1)![0]).toBe("Remove 2 photos?");
    });
  });
  describe("Smart buttons in album Select (Leon, Dec 11, after build 77)", () => {
    const leftBtn = () => footer().props.children[1].props.children[0].props.children;
    const rightBtn = () => footer().props.children[1].props.children[1].props.children;
    const sunny = (id: string) => tile(id).props.accessibilityLabel.endsWith(", on Today");

    it("matches left label to none, all and mixed Today picks, counts waiting/landed photos as on Today, and keeps one-line buttons (UI-07)", async () => {
      const landed = { ...row("landed", "journal", { moment: true }) };
      parent("parent", [landed, ...read]);
      mock.baby.state = { ...mock.baby.state,
        bootstrap: { ...mock.baby.state.bootstrap, profile: { ...mock.baby.state.bootstrap.profile, today_photos: [{ id: "milestone-file", child: "mia" }] } },
        todayPending: [{ record: "landed", child: "mia" }],
      };
      await mount();
      await act(async () => { header().props.onPress(); });
      // Nothing picked: default labels, one line each, fixed footer.
      expect(leftBtn().props).toMatchObject({ title: "Show on Today", disabled: true, lines: 1 });
      expect(rightBtn().props).toMatchObject({ title: "Remove…", disabled: true, lines: 1 });
      expect(footer().props.children[0].props.lines).toBe(1);
      // None on Today -> "Show on Today"
      await expectNothingAboveMoves(renderer!, grid, async () => { tile("moment-file").props.onPress(); });
      expect(leftBtn().props).toMatchObject({ title: "Show on Today", disabled: false });
      // Mix (moment off Today, milestone on Today) -> "Show all on Today"
      await expectNothingAboveMoves(renderer!, grid, async () => { tile("milestone-file").props.onPress(); });
      expect(leftBtn().props).toMatchObject({ title: "Show all on Today", disabled: false });
      // Unpick moment -> all picked on Today (milestone) -> "Take off Today"
      await expectNothingAboveMoves(renderer!, grid, async () => { tile("moment-file").props.onPress(); });
      expect(leftBtn().props).toMatchObject({ title: "Take off Today", disabled: false });
      // Add landed pending photo (on its way to Today): still all on Today -> "Take off Today"
      await act(async () => { tile("landed-file").props.onPress(); });
      expect(sunny("landed-file")).toBe(true);
      expect(leftBtn().props).toMatchObject({ title: "Take off Today", disabled: false });
      // Add journal (not on Today) -> mix again -> "Show all on Today"
      await act(async () => { tile("journal-file").props.onPress(); });
      expect(leftBtn().props).toMatchObject({ title: "Show all on Today", disabled: false });
    });

    it("Take off Today removes all picked photos in one write, updates optimistically, and toasts Taken off Today.", async () => {
      parent();
      mock.baby.state.bootstrap.profile.today_photos = [
        { id: "moment-file", child: "mia" },
        { id: "milestone-file", child: "mia" },
        { id: "journal-file", child: "mia" },
      ];
      await mount();
      const profile = mock.baby.api.profile;
      let done!: () => void;
      mock.baby.api.profile = vi.fn((change: any) => new Promise((resolve) => { done = () => resolve(profile(change)); }));
      await act(async () => { header().props.onPress(); });
      await act(async () => { tile("moment-file").props.onPress(); tile("milestone-file").props.onPress(); });
      expect(leftBtn().props.title).toBe("Take off Today");
      let write!: Promise<unknown>;
      await act(async () => { write = leftBtn().props.onPress(); });
      // Optimistically off Today immediately, Select closed, toast shown before API resolves.
      expect(header().props.title).toBe("Select");
      expect(sunny("moment-file")).toBe(false);
      expect(sunny("milestone-file")).toBe(false);
      expect(sunny("journal-file")).toBe(true);
      expect(mock.toast).toHaveBeenLastCalledWith("Taken off Today.");
      expect(mock.baby.api.profile).toHaveBeenCalledTimes(1);
      expect(mock.baby.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["journal-file"] } }, 1);
      await act(async () => { done(); await write; });
      expect(mock.baby.state.bootstrap.profile.today_photos).toEqual([{ id: "journal-file", child: "mia" }]);
      expect(sunny("moment-file")).toBe(false);
      expect(sunny("milestone-file")).toBe(false);
    });

    it("Show all on Today adds only the missing photos and counts only the ones being added against the 12 limit", async () => {
      parent();
      // 11 on Today including moment-file: 1 slot left.
      mock.baby.state.bootstrap.profile.today_photos = [
        { id: "moment-file", child: "mia" },
        ...Array.from({ length: 10 }, (_, n) => ({ id: `p${n}`, child: "leo" })),
      ];
      await mount();
      await act(async () => { header().props.onPress(); });
      // Pick moment (on Today) + milestone & journal (2 off Today) -> needs 2 slots, only 1 free -> full, all or none.
      await act(async () => { tile("moment-file").props.onPress(); tile("milestone-file").props.onPress(); tile("journal-file").props.onPress(); });
      expect(leftBtn().props.title).toBe("Show all on Today");
      await act(async () => { await leftBtn().props.onPress(); });
      expect(mock.toast).toHaveBeenLastCalledWith("Today is full. Take one off in Photos for Today first.");
      expect(mock.baby.api.profile).not.toHaveBeenCalled();
      expect(header().props.title).toBe("Done");
      // Unpick journal -> now moment (on Today) + milestone (1 off Today) -> needs 1 slot, fits!
      await act(async () => { tile("journal-file").props.onPress(); });
      expect(leftBtn().props.title).toBe("Show all on Today");
      await act(async () => { await leftBtn().props.onPress(); });
      expect(mock.baby.api.profile).toHaveBeenCalledTimes(1);
      expect(mock.baby.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: ["milestone-file", "moment-file"] } }, 1);
      expect(mock.toast).toHaveBeenLastCalledWith("On Today.");
      expect(header().props.title).toBe("Select");
    });

    it("Remove… opens ActionSheet with Take off Today (N) only when picked photos are on Today, plus Remove N photos and Cancel", async () => {
      parent();
      mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, recently_deleted: { days: 30 },
        profile: { ...mock.baby.state.bootstrap.profile, today_photos: [{ id: "moment-file", child: "mia" }] } } };
      await mount();
      await act(async () => { header().props.onPress(); });
      // Without Today items: no Take off Today option.
      await act(async () => { tile("journal-file").props.onPress(); tile("milestone-file").props.onPress(); });
      await act(async () => { rightBtn().props.onPress(); });
      expect(removeSheet().props.visible).toBe(true);
      expect(menuOf(removeSheet())).toEqual(["Remove 2 photos", "Cancel"]);
      // Cancel closes menu and keeps selection.
      await act(async () => { removeSheet().findAll((n: any) => n.props.accessibilityLabel === "Cancel")[0].props.onPress(); });
      expect(removeSheet().props.visible).toBe(false);
      expect(header().props.title).toBe("Done");
      // Add moment (on Today) -> menu shows Take off Today (1), Remove 3 photos, Cancel.
      await act(async () => { tile("moment-file").props.onPress(); });
      await act(async () => { rightBtn().props.onPress(); });
      expect(menuOf(removeSheet())).toEqual(["Take off Today (1)", "Remove 3 photos", "Cancel"]);
      // Choose Take off Today (1): takes only moment off Today in one write and toasts "Taken off Today."
      await act(async () => { removeSheet().findAll((n: any) => n.props.accessibilityLabel === "Take off Today (1)")[0].props.onPress(); });
      await act(async () => undefined);
      expect(mock.baby.api.profile).toHaveBeenCalledWith({ today_photos_by_child: { mia: [] } }, 1);
      expect(mock.toast).toHaveBeenLastCalledWith("Taken off Today.");
      expect(header().props.title).toBe("Select");
      // Pick again and choose Remove 2 photos -> uses existing #1072 confirmation + Undo + Recently Deleted.
      await act(async () => { header().props.onPress(); });
      await act(async () => { tile("journal-file").props.onPress(); tile("milestone-file").props.onPress(); });
      await act(async () => { rightBtn().props.onPress(); });
      await chooseFrom(removeSheet(), "Remove 2 photos");
      expect(mock.alert.mock.calls[0][0]).toBe("Remove 2 photos?");
      await act(async () => { mock.alert.mock.calls[0][2][1].onPress(); });
      await act(async () => undefined);
      const [words, undo] = mock.toast.mock.calls.at(-1)!;
      expect([words, undo.label]).toEqual(["2 photos moved to Recently Deleted.", "Undo"]);
    });

    it("keeps caregivers without Today buttons and with direct Remove in Select", async () => {
      const mine = { ...row("first", "milestone", {}), own_attachment_ids: ["first-file"] };
      parent("caregiver", [mine, ...read]);
      mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, shared_today: true,
        children: [{ id: "mia", name: "Mia", space_id: "fam" }] } };
      await mount();
      await act(async () => { header().props.onPress(); });
      await act(async () => { tile("first-file").props.onPress(); });
      expect(footer().props.children[1].props.children[0]).toBe(false);
      expect(rightBtn().props.title).toBe("Remove");
      await act(async () => { rightBtn().props.onPress(); });
      // Opens confirmation directly, not the ActionSheet.
      expect(removeSheet().props.visible).toBe(false);
      expect(mock.alert.mock.calls[0][0]).toBe("Remove this photo?");
    });

    it("rolls back optimistic Take off Today and Show all on Today with the error reason on failure", async () => {
      parent();
      mock.baby.state.bootstrap.profile.today_photos = [{ id: "moment-file", child: "mia" }, { id: "milestone-file", child: "mia" }];
      await mount();
      const fails: ((e: unknown) => void)[] = [];
      mock.baby.api.profile = vi.fn(() => new Promise((_, reject) => { fails.push(reject); }));
      // Take off Today fails -> both roll back onto Today with reason.
      await act(async () => { header().props.onPress(); });
      await act(async () => { tile("moment-file").props.onPress(); tile("milestone-file").props.onPress(); });
      let takeOff!: Promise<unknown>;
      await act(async () => { takeOff = leftBtn().props.onPress(); });
      expect(sunny("moment-file")).toBe(false);
      expect(sunny("milestone-file")).toBe(false);
      await act(async () => { fails[0](new Error("No signal.")); await takeOff; });
      expect(sunny("moment-file")).toBe(true);
      expect(sunny("milestone-file")).toBe(true);
      expect(mock.toast.mock.calls.at(-1)![0]).toBe("Today didn’t change. No signal.");
      // Show all on Today (mix: moment on Today, journal off Today) fails with 422 -> only journal rolls back, moment stays on Today.
      await act(async () => { header().props.onPress(); });
      await act(async () => { tile("moment-file").props.onPress(); tile("journal-file").props.onPress(); });
      expect(leftBtn().props.title).toBe("Show all on Today");
      let showAll!: Promise<unknown>;
      await act(async () => { showAll = leftBtn().props.onPress(); });
      expect(sunny("journal-file")).toBe(true);
      expect(sunny("moment-file")).toBe(true);
      await act(async () => { fails[1](new ApiError("Too many", 422)); await showAll; });
      expect(sunny("journal-file")).toBe(false);
      expect(sunny("moment-file")).toBe(true);
      expect(mock.toast).toHaveBeenLastCalledWith("Today is full. Take one off in Photos for Today first.");
    });

    it("uses the shared Today list for smart Select buttons when shared_today is enabled", async () => {
      parent();
      let server = { id: "mia", name: "Mia", space_id: "fam", revision: 1, today_photos: ["moment-file", "milestone-file"], today_revision: 1 };
      mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, shared_today: true, children: [server] } };
      mock.baby.api.todayPhotos = vi.fn(async (_child: any, { add = [], remove = [] }: { add?: string[]; remove?: string[] }) => {
        server = { ...server, today_photos: [...add, ...server.today_photos.filter((id) => !remove.includes(id) && !add.includes(id))], today_revision: server.today_revision + 1 };
        return server;
      });
      await mount();
      await act(async () => { header().props.onPress(); });
      await act(async () => { tile("moment-file").props.onPress(); tile("journal-file").props.onPress(); });
      expect(leftBtn().props.title).toBe("Show all on Today");
      await act(async () => { await leftBtn().props.onPress(); });
      expect(mock.baby.api.todayPhotos).toHaveBeenLastCalledWith(expect.objectContaining({ id: "mia" }), { add: ["journal-file"], remove: [] }, 1);
      await act(async () => { renderer!.update(<Photos />); });
      await act(async () => { header().props.onPress(); });
      await act(async () => { tile("moment-file").props.onPress(); tile("milestone-file").props.onPress(); });
      expect(leftBtn().props.title).toBe("Take off Today");
      await act(async () => { await leftBtn().props.onPress(); });
      expect(mock.baby.api.todayPhotos).toHaveBeenLastCalledWith(expect.objectContaining({ id: "mia" }), { add: [], remove: ["moment-file", "milestone-file"] }, 1);
      expect(mock.toast).toHaveBeenLastCalledWith("Taken off Today.");
    });

    it("keeps a small removal selection when keeping the other pending photos takes multiple requests", async () => {
      const moments = Array.from({ length: 15 }, (_, i) => {
        const item = row("album-" + i, "journal", { moment: true });
        item.data.attachment_ids = Array.from({ length: 8 }, (_, j) => "file-" + i + "-" + j);
        return item;
      });
      parent("parent", [row("shared", "journal", { moment: true }), ...moments]);
      const server = { id: "mia", name: "Mia", space_id: "fam", revision: 1, today_photos: ["shared-file"], today_more: [], today_revision: 1 };
      mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, shared_today: true, children: [server] };
      mock.baby.state.todayPending = moments.map(item => ({ record: item.id, child: "mia" }));
      mock.baby.api.todayPhotos = vi.fn().mockImplementationOnce(async (_, { add }) => ({ ...server, today_photos: add, today_revision: 2 }))
        .mockRejectedValueOnce(new Error("No signal."));
      await mount();
      await act(async () => { header().props.onPress(); });
      await act(async () => { grid(renderer!.root).props.onPick(["shared-file", ...moments.map(item => item.data.attachment_ids![0])]); });
      expect(leftBtn().props.title).toBe("Take off Today");
      await act(async () => { await leftBtn().props.onPress(); });
      expect(mock.baby.api.todayPhotos).toHaveBeenCalledTimes(2);
      expect(mock.baby.state.bootstrap.children[0].today_photos).toHaveLength(5);
      expect(mock.toast).toHaveBeenCalledTimes(1);
      expect(mock.toast).toHaveBeenLastCalledWith(expect.stringContaining("Some changes may already be on Today"));
      expect(grid(renderer!.root).props.picked).toHaveLength(16);
      expect(leftBtn().props.title).toBe("Take off Today");
      const [removed, ...remaining] = mock.baby.state.bootstrap.children[0].today_photos;
      let current = remaining;
      mock.baby.api.readBootstrap = vi.fn(async () => ({ ...mock.baby.state.bootstrap, children: [{ ...server, today_photos: current, today_revision: 3 }] }));
      mock.baby.api.todayPhotos.mockImplementation(async (_: unknown, { add }: { add: string[] }) => {
        current = [...add, ...current];
        return { ...server, today_photos: current.slice(0, 12), today_more: current.slice(12), today_revision: 4 };
      });
      await act(async () => { await leftBtn().props.onPress(); });
      expect(current).not.toContain(removed);
      expect(current).toHaveLength(104);
      expect(mock.baby.state.todayPending).toEqual([]);
    });

    it.each([true, false])("keeps the selection after a partial Today change and a dropped retry (adding %s)", async adding => {
      const items = Array.from({ length: 101 }, (_, i) => row("large-" + i, "journal", { moment: true }));
      parent("parent", items);
      let photos = adding ? [] : items.map(item => item.id + "-file");
      const server = () => ({ id: "mia", name: "Mia", space_id: "fam", revision: 1, today_photos: photos.slice(0, 12), today_more: photos.slice(12), today_revision: 1 });
      mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, shared_today: true, children: [server()] };
      mock.baby.api.readBootstrap = vi.fn(async () => ({ ...mock.baby.state.bootstrap, children: [server()] }));
      let sent = 0;
      mock.baby.api.todayPhotos = vi.fn(async (_, { add, remove }) => {
        if (++sent === 2) throw new Error("No signal.");
        photos = [...add, ...photos.filter(id => !remove.includes(id))];
        if (sent === 3) throw new Error("Lost reply.");
        return { ...server(), today_revision: sent + 1 };
      });
      await mount();
      await act(async () => { header().props.onPress(); });
      await act(async () => { grid(renderer!.root).props.onPick(items.map(item => item.id + "-file")); });
      await act(async () => { await leftBtn().props.onPress(); });
      expect(mock.baby.state.bootstrap.children[0].today_photos).toHaveLength(1);
      expect(mock.toast).toHaveBeenLastCalledWith(expect.stringContaining("Some changes may already be on Today"));
      expect(grid(renderer!.root).props.picked).toHaveLength(101);
      mock.toast.mockClear();
      await act(async () => { await leftBtn().props.onPress(); });
      expect(photos).toHaveLength(adding ? 101 : 0);
      expect(mock.toast).toHaveBeenCalledTimes(1);
      expect(mock.toast).toHaveBeenLastCalledWith(expect.stringContaining("Some changes may already be on Today"));
      expect(grid(renderer!.root).props.picked).toHaveLength(101);
    });

    it("limits a mixed selection retry to the original Take off Today targets", async () => {
      const items = Array.from({ length: 102 }, (_, i) => row("album-" + i, "journal", { moment: true }));
      parent("parent", items);
      const ids = items.map(item => item.id + "-file");
      let photos = ids.slice(0, 101), revision = 1;
      const server = () => ({ id: "mia", name: "Mia", space_id: "fam", revision: 1, today_photos: photos.slice(0, 12), today_more: photos.slice(12), today_revision: revision });
      mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, shared_today: true, children: [server()] };
      mock.baby.api.readBootstrap = vi.fn(async () => ({ ...mock.baby.state.bootstrap, children: [server()] }));
      mock.baby.api.todayPhotos = vi.fn(async (_, { remove }) => {
        if (++revision === 3) throw Error("offline");
        photos = photos.filter(id => !remove.includes(id));
        return server();
      });
      await mount();
      await act(async () => { header().props.onPress(); });
      await act(async () => { grid(renderer!.root).props.onPick(ids); });
      await act(async () => { rightBtn().props.onPress(); });
      await act(async () => { removeSheet().findAll((n: any) => n.props.accessibilityLabel === "Take off Today (101)")[0].props.onPress(); });
      expect(photos).toEqual([ids[100]]);
      photos.unshift(ids[101]);
      await act(async () => { await leftBtn().props.onPress(); });
      expect(photos).toEqual([ids[101]]);
    });

    it.each([true, false])("keeps a co-parent addition between the first two replies on manual album retry unless reselected (%s)", async reselect => {
      const items = Array.from({ length: 201 }, (_, i) => row("album-" + i, "journal", { moment: true }));
      parent("parent", items);
      const ids = items.map(item => item.id + "-file");
      let photos = [...ids], revision = 1;
      const server = () => ({ id: "mia", name: "Mia", space_id: "fam", revision: 1, today_photos: photos.slice(0, 12), today_more: photos.slice(12), today_revision: revision });
      mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, shared_today: true, children: [server()] };
      mock.baby.api.readBootstrap = vi.fn(async () => ({ ...mock.baby.state.bootstrap, children: [server()] }));
      mock.baby.api.todayPhotos = vi.fn(async (_, { remove }) => {
        if (++revision === 3) photos.unshift(ids[0]);
        if (revision === 4) throw Error("offline");
        photos = photos.filter(id => !remove.includes(id));
        return server();
      });
      await mount();
      await act(async () => { header().props.onPress(); });
      await act(async () => { grid(renderer!.root).props.onPick(ids); });
      await act(async () => { await leftBtn().props.onPress(); });
      expect(photos).toEqual([ids[0], ids[200]]);
      if (reselect) {
        await act(async () => { grid(renderer!.root).props.onPick(ids.slice(1)); });
        await act(async () => { grid(renderer!.root).props.onPick(ids); });
      }
      await act(async () => { await leftBtn().props.onPress(); });
      expect(photos).toEqual(reselect ? [] : [ids[0]]);
    });

    it("respects a co-parent removal after the entire album save succeeds but the local write fails", async () => {
      const items = Array.from({ length: 101 }, (_, i) => row("album-" + i, "journal", { moment: true }));
      parent("parent", items);
      const ids = items.map(item => item.id + "-file");
      let photos: string[] = [], revision = 1;
      const server = () => ({ id: "mia", name: "Mia", space_id: "fam", revision: 1, today_photos: photos.slice(0, 12), today_more: photos.slice(12), today_revision: revision });
      mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, shared_today: true, children: [server()] };
      mock.baby.api.readBootstrap = vi.fn(async () => ({ ...mock.baby.state.bootstrap, children: [server()] }));
      mock.baby.api.todayPhotos = vi.fn(async (_, { add, after }) => {
        revision++;
        photos.splice(after ? photos.indexOf(after) + 1 : 0, 0, ...add);
        return server();
      });
      await mount();
      await act(async () => { header().props.onPress(); });
      await act(async () => { grid(renderer!.root).props.onPick(ids); });
      mock.baby.commit.mockImplementationOnce(async () => { throw Error("storage full"); });
      await act(async () => { await leftBtn().props.onPress(); });
      expect(photos).toEqual(ids);
      photos = photos.slice(1);
      await act(async () => { await leftBtn().props.onPress(); });
      expect(photos).toEqual(ids.slice(1));
    });

    it.each([[true, false], [false, false], [true, true], [false, true]])("keeps a co-parent removal between the first two replies on manual album retry unless reselected (%s, mixed %s)", async (reselect, mixed) => {
      const items = Array.from({ length: mixed ? 202 : 201 }, (_, i) => row("album-" + i, "journal", { moment: true }));
      parent("parent", items);
      const ids = items.map(item => item.id + "-file");
      const target = ids.length - 1;
      let photos: string[] = mixed ? [ids[target]] : [], revision = 1;
      const server = () => ({ id: "mia", name: "Mia", space_id: "fam", revision: 1, today_photos: photos.slice(0, 12), today_more: photos.slice(12), today_revision: revision });
      mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, shared_today: true, children: [server()] };
      mock.baby.api.readBootstrap = vi.fn(async () => ({ ...mock.baby.state.bootstrap, children: [server()] }));
      mock.baby.api.todayPhotos = vi.fn(async (_, { add, after }) => {
        if (++revision === 3) photos = photos.filter(id => id !== ids[target]);
        if (revision === 4) throw Error("offline");
        photos.splice(after ? photos.indexOf(after) + 1 : 0, 0, ...add);
        return server();
      });
      await mount();
      await act(async () => { header().props.onPress(); });
      await act(async () => { grid(renderer!.root).props.onPick(ids); });
      await act(async () => { await leftBtn().props.onPress(); });
      expect(photos).toEqual(ids.slice(100, target));
      if (reselect) {
        await act(async () => { grid(renderer!.root).props.onPick(ids.slice(0, target)); });
        await act(async () => { grid(renderer!.root).props.onPick(ids); });
      }
      await act(async () => { await leftBtn().props.onPress(); });
      expect(photos).toEqual(reselect ? ids : ids.slice(0, target));
    });

    it.each([true, false])("refreshes after a lost reply and keeps the action when editing a selection (adding %s)", async adding => {
      const items = Array.from({ length: 102 }, (_, i) => row("album-" + i, "journal", { moment: true }));
      parent("parent", items);
      const ids = items.map(item => item.id + "-file");
      let photos = adding ? [] : ids.slice(0, 101), revision = 1;
      const server = () => ({ id: "mia", name: "Mia", space_id: "fam", revision: 1, today_photos: photos.slice(0, 12), today_more: photos.slice(12), today_revision: revision });
      mock.baby.state.bootstrap = { ...mock.baby.state.bootstrap, shared_today: true, children: [server()] };
      mock.baby.api.readBootstrap = vi.fn(async () => ({ ...mock.baby.state.bootstrap, children: [server()] }));
      mock.baby.api.todayPhotos = vi.fn(async (_, { add, remove, after }) => {
        photos = photos.filter(id => !remove.includes(id));
        photos.splice(after ? photos.indexOf(after) + 1 : 0, 0, ...add.filter((id: string) => !photos.includes(id)));
        if (++revision === 2) throw new Error("Lost reply.");
        return server();
      });
      await mount();
      await act(async () => { header().props.onPress(); });
      await act(async () => { grid(renderer!.root).props.onPick(ids.slice(0, 101)); });
      await act(async () => { await leftBtn().props.onPress(); });
      await act(async () => { grid(renderer!.root).props.onPick(adding ? ids : ids.slice(1, 101)); });
      if (!adding) expect(leftBtn().props.title).toBe("Take off Today");
      await act(async () => { await leftBtn().props.onPress(); });
      expect(mock.baby.api.readBootstrap).toHaveBeenCalledOnce();
      expect(photos).toEqual(adding ? ids : []);
    });

    it("shows more on a Today of 30 from an API that keeps more, including past 100 (Dec 14)", async () => {
      parent();
      const ids = Array.from({ length: 30 }, (_, n) => `on-${n}`);
      let server: any = { id: "mia", name: "Mia", space_id: "fam", revision: 1, today_photos: ids.slice(0, 12), today_more: ids.slice(12), today_revision: 1 };
      mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, shared_today: true, children: [server] } };
      mock.baby.api.todayPhotos = vi.fn(async (_child: any, { add = [] }: { add?: string[] }) => {
        const list = [...add, ...server.today_photos, ...server.today_more];
        server = { ...server, today_photos: list.slice(0, 12), today_more: list.slice(12), today_revision: server.today_revision + 1 };
        return server;
      });
      await mount();
      await act(async () => { header().props.onPress(); });
      await act(async () => { tile("moment-file").props.onPress(); tile("journal-file").props.onPress(); tile("milestone-file").props.onPress(); });
      await act(async () => { await leftBtn().props.onPress(); });
      expect(mock.baby.api.todayPhotos).toHaveBeenLastCalledWith(expect.objectContaining({ id: "mia" }), { add: expect.arrayContaining(["moment-file", "journal-file", "milestone-file"]), remove: [] }, 1);
      expect(mock.toast).toHaveBeenLastCalledWith("3 photos on Today.");
      expect([...server.today_photos, ...server.today_more]).toHaveLength(33);
      // Crossing 100 is still one small change.
      const full = Array.from({ length: 99 }, (_, n) => `other-${n}`);
      server = { ...server, today_photos: full.slice(0, 12), today_more: full.slice(12), today_revision: 9 };
      mock.baby.state = { ...mock.baby.state, bootstrap: { ...mock.baby.state.bootstrap, children: [server] } };
      mock.baby.api.todayPhotos.mockClear();
      await act(async () => { renderer!.update(<Photos />); });
      await act(async () => { header().props.onPress(); });
      await act(async () => { tile("moment-file").props.onPress(); tile("journal-file").props.onPress(); });
      await act(async () => { await leftBtn().props.onPress(); });
      expect(mock.toast).toHaveBeenLastCalledWith("2 photos on Today.");
      const saved = mock.baby.state.bootstrap.children[0];
      expect([...saved.today_photos, ...saved.today_more]).toEqual(["moment-file", "journal-file", ...full]);
      expect(mock.baby.api.todayPhotos).toHaveBeenCalledTimes(1);
    });
  });
  it("opens as Photos for Today to choose, from the old link too", async () => {
    parent();
    mock.params = { child: "mia", today: "1" };
    await mount();
    expect(all("Screen")[0].props.title).toBe("Photos for Today");
    expect(all("PressTarget").every((n) => n.props.accessibilityRole === "checkbox")).toBe(true);
  });
});
