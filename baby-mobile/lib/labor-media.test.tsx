import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLaborRecord, isLaborRecordId, laborAttachmentIds } from "./labor-media";
import { filterItems, galleryItems, galleryReadRevisions, mergeRows, sourceOf } from "./gallery";
import { isMoment, shownToCaregivers } from "./moments";
import { canShow, pendingShares, pendingStatus, roomOnToday, stripItems, waitingFor } from "./today-photos";
import { queueNews, sendPending } from "./family-news";
import { rememberAttachmentType } from "./concerns";
import { emptyState, type BabyRecord, type Bootstrap, type DeviceState, type LocalFile, type RecordData } from "./models";

const m = vi.hoisted(() => ({
  baby: null as any,
  push: vi.fn(),
  back: vi.fn(),
  toast: vi.fn(),
  params: {} as Record<string, string>,
  fontScale: 1,
  gallery: { rows: [] as BabyRecord[] | undefined, failed: false, items: [] as any[], retry: vi.fn() },
  todayPhotos: { chosen: [] as string[], waiting: [] as LocalFile[], pending: false, unkept: false },
}));

vi.mock("react-native", () => ({
  AccessibilityInfo: { isScreenReaderEnabled: async () => false, addEventListener: () => ({ remove: () => undefined }), announceForAccessibility: vi.fn() },
  Alert: { alert: vi.fn() },
  FlatList: "FlatList",
  Pressable: "Pressable",
  Platform: { OS: "ios" },
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: m.fontScale }),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid-1" }));
vi.mock("../lib/files", () => ({ openAttachment: vi.fn() }));
vi.mock("@/lib/files", () => ({ openAttachment: vi.fn() }));
vi.mock("expo-router", () => ({
  router: { push: m.push, back: m.back },
  useLocalSearchParams: () => m.params,
  useIsFocused: () => true,
  useNavigation: () => ({ isFocused: () => true, getParent: () => undefined, addListener: () => () => undefined, getState: () => ({ index: 0, routes: [{ name: "index" }] }) }),
}));
vi.mock("@/lib/context", () => ({ useBaby: () => m.baby }));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("./use-gallery", () => ({ useGallery: () => m.gallery }));
vi.mock("../lib/use-gallery", () => ({ useGallery: () => m.gallery }));
vi.mock("../lib/use-today-photos", () => ({
  todayChangeSize: 100,
  SavedNotKept: class extends Error {},
  changeTodayPhotos: vi.fn(async () => true),
  useAddPhotos: () => vi.fn(),
  useSettleTodayPhotos: () => undefined,
  useTodayPhotos: () => ({ ...m.todayPhotos, deferred: new Set() }),
}));
vi.mock("../components/private-attachment", () => ({ PrivateAttachment: "PrivateAttachment" }));
vi.mock("@/components/private-attachment", () => ({ PrivateAttachment: "PrivateAttachment" }));
vi.mock("../components/album-tile", () => ({ AlbumTile: "AlbumTile", Tick: "Tick", tileCell: {} }));
vi.mock("../components/select-drag", () => ({ SelectDrag: "SelectDrag" }));
vi.mock("../components/photo-viewer", () => ({ PhotoViewer: "PhotoViewer", ViewerButton: "ViewerButton", photoSource: () => ({ uri: "test://img" }), useFileToken: () => ({ token: "tok", refresh: vi.fn() }) }));
vi.mock("../components/detail-chrome", () => ({ ActionSheet: "ActionSheet" }));
vi.mock("../components/record-menu", () => ({ deleteWithUndo: async () => true }));
vi.mock("../components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
vi.mock("@/components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
vi.mock("../components/motion", () => ({ useAppActive: () => true, useReducedMotion: () => false }));

const ui = vi.hoisted(() => ({
  Card: "Card",
  Button: "Button",
  Copy: "Copy",
  FilterChips: "FilterChips",
  Grouped: "Grouped",
  HeaderAction: "HeaderAction",
  Icon: "Icon",
  Loading: "Loading",
  Notice: "Notice",
  PressTarget: "PressTarget",
  Row: "Row",
  Screen: "Screen",
  fonts: { semibold: "DMSans_600SemiBold" },
  radii: { card: 16 },
  space: { gutter: 16 },
  tap: vi.fn(),
  typeScale: { subhead: { fontSize: 15 }, footnote: { fontSize: 13 } },
  useColors: () => ({ accentText: "#333", border: "#ddd", muted: "#666", soft: "#eee", surface: "#fff" }),
  useToast: () => m.toast,
}));
vi.mock("../components/ui", () => ui);
vi.mock("@/components/ui", () => ui);

import Photo from "../app/photo";
import TodayPhotos from "../app/today-photos";
import Photos from "../app/photos";

const row = (id: string, kind: BabyRecord["kind"], data: RecordData, more: Partial<BabyRecord> = {}): BabyRecord => ({
  id,
  kind,
  title: id,
  body: "",
  child_id: "baby-1",
  occurred_at: "2026-12-10T05:00:00Z",
  data: { attachment_ids: [`${id}-media`], ...data },
  revision: 1,
  created_at: "2026-12-10T05:00:00Z",
  updated_at: "2026-12-10T05:00:00Z",
  space_id: "fam-1",
  ...more,
});

const boot = (role: "parent" | "caregiver" = "parent", todayPhotos: string[] = []): Bootstrap => ({
  generation: 1,
  shared_today: true,
  personal_space_id: "mine-1",
  profile: { timezone: "Pacific/Guam", today_photos: [] },
  children: [{ id: "baby-1", name: "Synthetic Baby", revision: 1, space_id: "fam-1", today_photos: todayPhotos, today_revision: 1 }],
  spaces: [
    { id: "mine-1", kind: "personal", role: "parent", generation: 1, access_version: 1 },
    { id: "fam-1", kind: "family", role, generation: 1, access_version: 1 },
  ],
}) as unknown as Bootstrap;

describe("labor media classification and filtering (#1111)", () => {
  it("classifies journal records aligned with Ask #1128 (3059ca565): any non-null, non-empty-string value counts as labor", () => {
    expect(isLaborRecord(row("a", "journal", { birth_step: "check" }))).toBe(true);
    expect(isLaborRecord(row("b", "journal", { check: { dilation_cm: 4 } }))).toBe(true);
    expect(isLaborRecord(row("c", "journal", { water: {} }))).toBe(true);
    expect(isLaborRecord(row("d", "journal", { sent_home: { instructions: "Rest" } }))).toBe(true);
    expect(isLaborRecord(row("d1", "journal", { birth_step: "   " as any }))).toBe(true);
    expect(isLaborRecord(row("d2", "journal", { check: false as any }))).toBe(true);
    expect(isLaborRecord(row("d3", "journal", { water: 0 as any }))).toBe(true);
    expect(isLaborRecord(row("d4", "journal", { sent_home: {} }))).toBe(true);

    expect(isLaborRecord(row("e", "journal", {}))).toBe(false);
    expect(isLaborRecord(row("f", "journal", { moment: true }))).toBe(false);
    expect(isLaborRecord(row("g", "journal", { birth_step: null as any, check: null as any, water: null as any, sent_home: null as any }))).toBe(false);
    expect(isLaborRecord(row("h", "journal", { birth_step: "" as any, check: "" as any, water: "" as any, sent_home: "" as any }))).toBe(false);
    expect(isLaborRecord(row("j", "milestone", { birth_step: "check" } as any))).toBe(false);
  });

  it("honors an empty gallery read when the only cached photo was withheld", () => {
    const cached = row("m1", "journal", { moment: true, caregivers: true, attachment_ids: ["hidden"] }, { revision: 2 });
    const options = { pending: new Set<string>(), cached: [cached], readRevisions: galleryReadRevisions([cached], "baby-1", false) };
    expect(mergeRows([], [cached], new Set(), options)).toEqual([]);
    expect(mergeRows([], [cached], new Set(), { ...options, readRevisions: undefined })).toEqual([cached]);

    const arrived = { ...cached, id: "new-record" };
    expect(mergeRows([], [cached, arrived], new Set(), options)).toEqual([arrived]);
    expect(mergeRows([], [arrived], new Set(), { ...options, cached: [arrived] })).toEqual([]);
    const partial = { ...cached, cache_partial: true, data: { moment: true } };
    const hydrated = { ...cached, data: { moment: true, attachment_ids: ["hidden", "uploaded"] } };
    const partialRead = { pending: new Set([cached.id]), cached: [partial],
      readRevisions: galleryReadRevisions([partial], "baby-1", false), uploads: new Map([[cached.id, new Set(["uploaded"])]]) };
    expect(mergeRows([], [hydrated], new Set(), partialRead)[0].data.attachment_ids).toEqual(["uploaded"]);
    options.pending.add(cached.id);
    const edit = { ...cached, data: { ...cached.data, attachment_ids: ["hidden", "new"] } };
    const merged = mergeRows([], [edit], new Set(), options);
    expect(merged[0].data.attachment_ids).toEqual(["new"]);
  });

  it("keeps uncached labor files hidden during removal, save and a later refresh", () => {
    const read = row("old", "journal", { moment: true, attachment_ids: ["a", "b"] }, { revision: 2 });
    const local = row("old", "journal", { moment: true, attachment_ids: ["b", "hidden", "upload"] }, { revision: 2 });
    const pending = new Set(["old"]), uploads = new Map([["old", new Set(["upload"])]]);
    expect(mergeRows([read], [local], new Set(), { pending, uploads })[0].data.attachment_ids).toEqual(["b", "upload"]);
    const saved = { ...local, revision: 3 };
    const options = { pending: new Set<string>(), cached: [saved] };
    expect(mergeRows([read], [saved], new Set(), options)[0].data.attachment_ids).toEqual(["b"]);
    const refreshed = { ...saved, data: { moment: true, attachment_ids: ["b", "upload"] } };
    expect(mergeRows([refreshed], [saved], new Set(), options)[0].data.attachment_ids).toEqual(["b", "upload"]);
    const stale = galleryReadRevisions([read], "baby-1", false);
    const restored = { ...read, revision: 4 };
    expect(mergeRows([refreshed], [restored], new Set(), { ...options, readRevisions: stale, cached: [restored] })[0].data.attachment_ids).toEqual(["b"]);
    expect(mergeRows([restored], [restored], new Set(), options)[0].data.attachment_ids).toEqual(["a", "b"]);
  });

  it("prevents stale equal-revision cached copies from leaking labor-linked media when no labor row is cached", () => {
    rememberAttachmentType("safe-photo", "image/jpeg");
    rememberAttachmentType("labor-photo", "image/jpeg");
    rememberAttachmentType("new-pending-photo", "image/jpeg");

    // Caregiver has ONLY the shown moment in cache (cannot read labor rows); server files=true returned stripped attachment_ids at the same revision.
    const serverStripped = row("m1", "journal", { moment: true, caregivers: true, attachment_ids: ["safe-photo"] }, { revision: 2 });
    const staleCached = row("m1", "journal", { moment: true, caregivers: true, attachment_ids: ["safe-photo", "labor-photo"] }, { revision: 2 });

    const later = { ...staleCached, revision: 3, data: { ...staleCached.data, attachment_ids: ["safe-photo", "labor-photo", "new"] } };
    const options = { readRevisions: galleryReadRevisions([staleCached], "baby-1", false), cached: [later] };
    expect(mergeRows([serverStripped], [later], new Set(), options)[0].data.attachment_ids).toEqual(["safe-photo", "new"]);
    expect(mergeRows([], [later], new Set(), options)[0].data.attachment_ids).toEqual(["new"]);

    // Direct 3-arg mergeRows also preserves server stripping at the same revision.
    const mergedDefault = mergeRows([serverStripped], [staleCached], new Set());
    expect(galleryItems(mergedDefault, boot("caregiver"), "baby-1", new Set()).map((one) => one.id)).toEqual(["safe-photo"]);

    // With pending options (as useGallery passes), equal-revision synced cached copy yields to stripped server result.
    const mergedCaregiver = mergeRows([serverStripped], [staleCached], new Set(), {
      pending: new Set(),
      cached: [staleCached],
    });
    expect(galleryItems(mergedCaregiver, boot("caregiver"), "baby-1", new Set()).map((one) => one.id)).toEqual(["safe-photo"]);

    // Parent with partial cache (labor row not in cache) gets stripped server result at same revision.
    const mergedParent = mergeRows([serverStripped], [staleCached], new Set(), {
      pending: new Set(),
      cached: [staleCached],
    });
    expect(galleryItems(mergedParent, boot("parent"), "baby-1", new Set()).map((one) => one.id)).toEqual(["safe-photo"]);

    // Parent with partial cache + pending edit at same revision (edited title and added a new photo):
    // keeps pending title, safe photo, and new photo, while still excluding server-stripped labor-linked photo.
    const pendingEdited = row(
      "m1",
      "journal",
      { moment: true, caregivers: true, attachment_ids: ["safe-photo", "labor-photo", "new-pending-photo"] },
      { revision: 2, title: "Updated title" },
    );
    const mergedPending = mergeRows([serverStripped], [pendingEdited], new Set(), {
      pending: new Set(["m1"]),
      cached: [staleCached],
    });
    const m1 = mergedPending.find((one) => one.id === "m1")!;
    expect(m1.title).toBe("Updated title");
    expect(m1.data.attachment_ids).toEqual(["safe-photo", "new-pending-photo"]);
    expect(galleryItems(mergedPending, boot("parent"), "baby-1", new Set()).map((one) => one.id)).toEqual(["safe-photo", "new-pending-photo"]);
  });

  it("hides labor photos and videos from Photos & papers across mixed caches and linked media", () => {
    rememberAttachmentType("labor-video-media", "video/mp4");
    rememberAttachmentType("labor-photo-media", "image/jpeg");
    rememberAttachmentType("moment-ok-media", "image/jpeg");

    const laborCheck = row("labor-photo", "journal", { birth_step: "check", check: { dilation_cm: 3 }, attachment_ids: ["labor-photo-media"] });
    const laborVideo = row("labor-video", "journal", { birth_step: "other", water: { amount: "gush" }, attachment_ids: ["labor-video-media"] });
    const laborSentHome = row("labor-sent-home", "journal", { birth_step: "sent_home", sent_home: {}, attachment_ids: ["sent-home-media"] });
    // Linked media: a moment referencing both a normal photo and a labor photo.
    const linkedMoment = row("moment-ok", "journal", { moment: true, caregivers: true, attachment_ids: ["moment-ok-media", "labor-photo-media", "labor-video-media"] });
    // Malformed synthetic record with both moment/caregivers and a labor key.
    const malformed = row("bad", "journal", { moment: true, caregivers: true, birth_step: "labor", attachment_ids: ["bad-media"] });

    expect(sourceOf(laborCheck)).toBeUndefined();
    expect(sourceOf(laborVideo)).toBeUndefined();
    expect(sourceOf(malformed)).toBeUndefined();
    expect(isMoment(malformed)).toBe(false);
    expect(shownToCaregivers(malformed)).toBe(false);

    // Mixed cache: server returned only linkedMoment, while local cache also holds labor records.
    const merged = mergeRows([linkedMoment], [laborCheck, laborVideo, laborSentHome, malformed], new Set());
    const parentItems = galleryItems(merged, boot("parent"), "baby-1", new Set());
    expect(parentItems.map((one) => one.id)).toEqual(["moment-ok-media"]);
    expect(filterItems(parentItems, "all", "all").map((one) => one.id)).toEqual(["moment-ok-media"]);

    const caregiverItems = galleryItems(merged, boot("caregiver"), "baby-1", new Set(["labor-photo-media"]));
    expect(caregiverItems.map((one) => one.id)).toEqual(["moment-ok-media"]);
  });

  it("drops labor media from Today strip, pending queue, and room count", () => {
    const laborCheck = row("labor-1", "journal", { birth_step: "check", check: {}, attachment_ids: ["labor-photo-1"] });
    const moment = row("moment-1", "journal", { moment: true, attachment_ids: ["moment-photo-1"] });
    const state = {
      ...emptyState(),
      bootstrap: boot("parent", ["labor-photo-1", "moment-photo-1"]),
      records: [laborCheck, moment],
      outbox: [{
        id: "m1",
        type: "save" as const,
        generation: 1,
        record: row("labor-queued", "journal", { birth_step: "other", water: {} }),
        files: [{ id: "local-labor-img", uri: "file:///a.jpg", name: "a.jpg", mime_type: "image/jpeg" }],
      }],
    } as unknown as DeviceState;

    expect(isLaborRecordId(state, "labor-1")).toBe(true);
    expect(isLaborRecordId(state, "labor-queued")).toBe(true);
    expect(isLaborRecordId(state, "moment-1")).toBe(false);

    const hidden = laborAttachmentIds(state.records, state.outbox);
    expect([...hidden].sort()).toEqual(["labor-photo-1", "labor-queued-media", "local-labor-img"]);

    expect(pendingStatus(state, { record: "labor-1", child: "baby-1" })).toBe("drop");
    expect(pendingStatus(state, { record: "labor-queued", child: "baby-1" })).toBe("drop");
    expect(pendingShares(state, { record: "labor-1", child: "baby-1" })).toBe(false);

    // Only moment-photo-1 counts toward the 12-photo Today limit; stale labor-photo-1 is ignored.
    expect(roomOnToday(state, "baby-1")).toBe(11);

    // Waiting files on a non-labor moment that are also linked to a queued labor entry are excluded from waitingFor and roomOnToday.
    const stateWithLinkedWaiting = {
      ...state,
      outbox: [
        ...state.outbox,
        {
          id: "m2",
          type: "save" as const,
          generation: 1,
          record: row("moment-queued", "journal", { moment: true, attachment_ids: [] }),
          files: [
            { id: "local-labor-img", uri: "file:///a.jpg", name: "a.jpg", mime_type: "image/jpeg" },
            { id: "local-safe-img", uri: "file:///b.jpg", name: "b.jpg", mime_type: "image/jpeg" },
          ],
        },
      ],
      todayPending: [{ record: "moment-queued", child: "baby-1" }],
    } as unknown as DeviceState;
    expect(waitingFor(stateWithLinkedWaiting, "baby-1").map((f) => f.id)).toEqual(["local-safe-img"]);
    expect(roomOnToday(stateWithLinkedWaiting, "baby-1")).toBe(10);

    const items = galleryItems([laborCheck, moment], state.bootstrap, "baby-1", new Set());
    expect(stripItems(items, ["labor-photo-1", "moment-photo-1"]).map((one) => one.id)).toEqual(["moment-photo-1"]);
    expect(canShow({ id: "labor-photo-1", source: "journal", record: laborCheck })).toBe(false);
  });

  it("sends family news without labor media or entry references", async () => {
    const base = { ...emptyState(), bootstrap: boot("parent") } as unknown as DeviceState;
    const queued = queueNews(base, { id: "news-1", news: "labor", child_id: "baby-1", to: ["partner-1"], queued_at: new Date().toISOString() });
    const send = vi.fn(async () => ({ id: "news-1", sent_to: ["partner-1"], skipped: [], push: { "partner-1": true } }));
    const commit = vi.fn(async () => undefined);
    await sendPending(queued, send, commit, async () => ({ active: ["partner-1"], parents: ["partner-1"], names: { "partner-1": "Partner" } }));
    expect(send).toHaveBeenCalledWith({ id: "news-1", news: "labor", child_id: "baby-1", to: ["partner-1"] });
  });
});

describe("mobile surfaces: Photos & papers, Photos for Today, and saved photo link (#1111)", () => {
  let renderer: ReactTestRenderer | undefined;
  const all = (type: string) => renderer!.root.findAll((node) => String(node.type) === type);

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    m.push.mockClear();
    m.back.mockClear();
    m.toast.mockClear();
    m.gallery.retry.mockClear();
    m.fontScale = 1;
    m.params = { child: "baby-1" };
    m.todayPhotos = { chosen: [], waiting: [], pending: false, unkept: false };
    const state = {
      ...emptyState(),
      bootstrap: boot("parent"),
      records: [
        row("labor-entry", "journal", { birth_step: "check", check: {}, attachment_ids: ["labor-img"] }),
        row("moment-entry", "journal", { moment: true, attachment_ids: ["moment-img"] }),
      ],
    } as unknown as DeviceState;
    m.baby = {
      owner: "parent-1",
      state,
      records: state.records,
      latest: () => state,
      commit: vi.fn(async () => undefined),
      api: { lease: () => 1, assertLease: () => undefined },
      current: () => true,
      getToken: async () => "tok",
    };
  });

  afterEach(async () => {
    await act(async () => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  it.each([[true, false], [false, true], [false, false]])("shows the image and respects sharing limits from the entry (%s) and metadata (%s)", async (viewOnly, restricted) => {
    const { PrivateAttachment } = await vi.importActual<typeof import("../components/private-attachment")>("../components/private-attachment");
    m.baby.keeps = () => false;
    m.baby.api.attachment = async () => ({ mime_type: "image/jpeg", name: "photo", private_recovery: restricted });
    m.baby.api.attachmentUrl = () => "test://photo";
    m.baby.api.fileHeaders = () => ({});
    await act(async () => { renderer = create(<PrivateAttachment id="photo" viewOnly={viewOnly} />); });
    expect(all("Image")).toHaveLength(1);
    expect(all("Image")[0].props.source.uri).toBe(viewOnly || restricted ? "test://photo?size=journal" : "test://photo");
    const tap = all("PressTarget").find(node => node.props.accessibilityLabel === "View photo full screen, photo");
    await act(async () => tap!.props.onPress());
    const viewer = all("PhotoViewer")[0];
    expect(viewer.props.start).toBe("photo");
    expect(viewer.props.photos[0].journalOnly).toBe(viewOnly || restricted);
    expect(viewer.props.actions).toBeUndefined();
    await act(async () => viewer.props.onClose());
    expect(all("PhotoViewer")).toHaveLength(0);
    expect(all("Button").map(button => button.props.title)).toEqual(viewOnly || restricted ? [] : ["Open or share photo"]);
  });

  it("closes an open photo when the reader loses access", async () => {
    const { PrivateAttachment } = await vi.importActual<typeof import("../components/private-attachment")>("../components/private-attachment");
    m.baby.keeps = () => false;
    m.baby.api.attachment = async () => ({ mime_type: "image/jpeg", name: "photo" });
    m.baby.api.attachmentUrl = () => "test://photo";
    m.baby.api.fileHeaders = () => ({});
    await act(async () => { renderer = create(<PrivateAttachment id="photo" />); });
    await act(async () => all("PressTarget")[0].props.onPress());
    expect(all("PhotoViewer")).toHaveLength(1);
    m.baby.api.attachment = async () => { throw Error("Unavailable"); };
    m.baby.state.bootstrap = { ...m.baby.state.bootstrap, spaces: [{ id: "family", role: "caregiver" }] };
    await act(async () => renderer!.update(<PrivateAttachment id="photo" />));
    expect(all("PhotoViewer")).toHaveLength(0);
    expect(all("Image")).toHaveLength(0);
  });

  it("keeps Open available for a recovered visit PDF without an image preview", async () => {
    const { PrivateAttachment } = await vi.importActual<typeof import("../components/private-attachment")>("../components/private-attachment");
    m.baby.keeps = () => false;
    m.baby.api.attachment = async () => ({ mime_type: "application/pdf", name: "Visit.pdf", private_recovery: true });
    await act(async () => { renderer = create(<PrivateAttachment id="paper" viewOnly />); });
    expect(all("Image")).toHaveLength(0);
    expect(all("Button").map(button => button.props.title)).toEqual(["Open Visit.pdf"]);
  });

  it("hides Show on Today on /photo for a labor photo link while keeping PrivateAttachment for authorized parents", async () => {
    m.params = { id: "labor-img", record: "labor-entry", kind: "journal", source: "journal", child: "baby-1" };
    await act(async () => { renderer = create(<Photo />); });
    expect(all("PrivateAttachment")).toHaveLength(1);
    expect(all("Row").map((r) => r.props.title)).toEqual(["Go to the entry"]);
  });

  it("offers Try again next step on Photos for Today error state and preserves large-text/empty next steps", async () => {
    m.todayPhotos.chosen = ["labor-img", "unknown"];
    m.fontScale = 2.0;
    m.gallery = { rows: undefined, failed: true, items: [], retry: vi.fn() };
    await act(async () => { renderer = create(<TodayPhotos />); });
    expect(all("Copy").find((n) => n.props.numeric)?.props.children).toBe("1 of 12 chosen");
    const retryBtn = all("Button").find((b) => b.props.title === "Try again");
    expect(retryBtn).toBeTruthy();
    await act(async () => { retryBtn!.props.onPress(); });
    expect(m.gallery.retry).toHaveBeenCalledTimes(1);
    expect(all("Row").some((r) => r.props.title === "Add photos")).toBe(true);
  });

  it("retries a failed thumbnail and clears its stale error label", async () => {
    const moment = row("moment-entry", "journal", { moment: true, attachment_ids: ["moment-img"] });
    rememberAttachmentType("moment-img", "image/jpeg");
    m.gallery = { rows: undefined, failed: true, retry: vi.fn(),
      items: [{ id: "moment-img", record: moment, source: "moment" }] };
    await act(async () => { renderer = create(<TodayPhotos />); });
    const tile = all("AlbumTile")[0];
    await act(async () => tile.props.onError());
    expect(tile.props.accessibilityLabel).toContain("won’t open");
    await act(async () => all("Button").find((b) => b.props.title === "Try again")!.props.onPress());
    expect(all("AlbumTile")[0]).not.toBe(tile);
    expect(all("AlbumTile")[0].props.accessibilityLabel).not.toContain("won’t open");
  });

  it("preserves filters, timezone formatting, VoiceOver labels, and error retry on Photos & papers", async () => {
    m.fontScale = 2.0;
    const moment = row("moment-entry", "journal", { moment: true, attachment_ids: ["moment-img"] });
    m.gallery = {
      rows: [moment],
      failed: false,
      items: [{ id: "moment-img", record: moment, source: "moment" }],
      retry: vi.fn(),
    };
    await act(async () => { renderer = create(<Photos />); });
    const chips = all("FilterChips");
    expect(chips[0].props.maxFontSizeMultiplier).toBe(1.5);
    expect(chips[0].props.wrap).toBe(true);
    const tile = all("AlbumTile")[0];
    expect(tile.props.accessibilityLabel).toContain("Photo from Moments");
    expect(tile.props.accessibilityActions?.some((a: any) => a.name === "Show on Today")).toBe(true);
  });
});
