import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, optimisticRecord, type DeviceState, type TrashItem } from "./models";

const mock = vi.hoisted(() => ({ baby: null as any, toast: vi.fn(), alert: vi.fn(), announce: vi.fn() }));
vi.mock("react-native", () => ({ View: "View", Text: "Text", Alert: { alert: mock.alert }, AccessibilityInfo: { announceForAccessibility: mock.announce } }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/models", () => import("./models"));
import { friendlyDate } from "./care-format";
vi.mock("../components/album-tile", () => ({ tileCell: {} }));
vi.mock("../components/detail-chrome", () => ({ ActionSheet: "ActionSheet" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", Icon: "Icon", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget",
  Screen: "Screen", fonts: {}, typeScale: { footnote: {} }, useColors: () => ({ surface: "#fff", muted: "#999" }), useToast: () => mock.toast }));
import { startCalendarRead } from "./record-read";
import { currentListRows } from "./changes";
import RecentlyDeleted from "../app/recently-deleted";
import { ApiError } from "./api";
import { clearPhotoCaches } from "./photo-cache";

let renderer: ReactTestRenderer | undefined;
const item = (id: string, more: Partial<TrashItem> = {}): TrashItem => ({ id, kind: "entry", space_id: "fam", record_id: `r-${id}`,
  deleted_at: "2026-12-10T00:00:00Z", purge_after: "2027-01-09T00:00:00Z",
  entry: { kind: "journal", occurred_at: "2026-12-09T00:00:00Z", child_id: null, title: `Moment ${id}`, moment: true },
  files: [{ id: `${id}-photo`, name: "a.webp", mime_type: "image/webp" }], ...more });
function setup({ items = [item("a"), item("b", { files: [] })], role = "parent", days = 30 }: { items?: TrashItem[]; role?: string; days?: number } = {}) {
  const state = { ...emptyState(), bootstrap: { generation: 1, profile: { timezone: "Pacific/Guam" }, recently_deleted: { days },
    spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role, generation: 4, access_version: 1 }] } };
  const api = { record: vi.fn(), lease: () => 1, assertLease: vi.fn(), trash: vi.fn(async (_page?: { limit?: number; before?: string }) => ({ items, days, next: null as string | null })), restoreTrash: vi.fn(async () => ({ record: {} })), deleteTrash: vi.fn(async () => undefined),
    trashFileUrl: (a: string, f: string) => `https://api/trash/${a}/files/${f}`, fileHeaders: () => ({}), attachment: vi.fn(), attachmentUrl: vi.fn() };
  mock.baby = { state, commit: async (fn: (s: DeviceState) => DeviceState) => { mock.baby.state = fn(mock.baby.state); }, latest: () => mock.baby.state, api, getToken: async () => "header.e30.sig", sync: vi.fn(async () => undefined) };
  return api;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const words = () => all("Copy").map((n) => [n.props.children].flat().join(""));
const tiles = () => all("PressTarget");
const sheet = () => all("ActionSheet")[0];
async function mount() { await act(async () => { renderer = create(<RecentlyDeleted />); }); await act(async () => undefined); }
async function choose(index: number, title: string) {
  await act(async () => { tiles()[index].props.onPress(); });
  await act(async () => { await sheet().props.actions.find((one: { title: string }) => one.title === title).onPress(); });
  await act(async () => undefined);
}

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); mock.toast.mockReset(); mock.alert.mockReset(); mock.announce.mockReset(); clearPhotoCaches(); });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

describe("Recently Deleted", () => {
  it("is a grid of what was deleted, each with its days left, a photo or its words, and says who sees it", async () => {
    setup({ days: 21 });
    await mount();
    expect(tiles().map((n) => n.props.accessibilityLabel)).toEqual([expect.stringMatching(/^Moment a, .*days? left$/), expect.stringMatching(/^Moment b, /)]);
    expect(all("Image")).toHaveLength(1);
    expect(words()[0]).toBe("Moments, notes and photos deleted in the last 21 days stay here, then they’re erased. Both parents see what’s deleted from your family.");
    expect(words()).toContain("Moment b");
    // Its strip stays one line and shrinks to fit at the largest text, never "30 days l…".
    const strips = all("Text").filter((n) => /days? left$/.test(String(n.props.children)));
    expect(strips.length).toBeGreaterThan(0);
    expect(strips.every((n) => n.props.numberOfLines === 1 && n.props.adjustsFontSizeToFit === true)).toBe(true);
  });
  it("tells a caregiver they see only their own", async () => {
    setup({ role: "caregiver" });
    await mount();
    expect(words()[0]).toMatch(/You see only what you deleted\.$/);
  });
  it("keys each picture by account, item and photo, never the token, and draws the words if it can't be drawn", async () => {
    setup();
    await mount();
    const image = all("Image")[0];
    expect(image.props.source.uri).toBe("https://api/trash/a/files/a-photo?size=thumb");
    expect(image.props.source.cacheKey).toMatch(/^p\d+:trash:a:a-photo$/);
    expect(image.props.source.cacheKey).not.toContain("header");
    await act(async () => { image.props.onError(); });
    expect(all("Image")).toHaveLength(0);
    expect(words()).toContain("Moment a");
  });
  it.each([["there's no token for the picture", async () => null],
    ["asking for one fails", async () => { throw new Error("offline"); }]])("draws the words when %s", async (_, getToken) => {
    setup();
    mock.baby.getToken = getToken;
    await mount();
    expect(all("Image")).toHaveLength(0);
    expect(words()).toContain("Moment a");
  });
  it("explains why a protected photo cannot come back as a private entry", async () => {
    setup({ items: [item("d", { kind: "file", files: [{ id: "p1", name: "a.webp", mime_type: "image/webp" }],
      entry: { kind: "diaper", occurred_at: null, child_id: null, deleted: true, original_only: true } })] });
    await mount();
    await act(async () => { tiles()[0].props.onPress(); });
    expect(sheet().props.message).toContain("Protected photos can’t be recovered as a separate entry");
    expect(sheet().props.actions.map((one: { title: string }) => one.title)).toEqual(["Delete now"]);
  });
  it("offers a deleted diaper's photos back only as a private entry, with its date and no deleter (#1241)", async () => {
    const diaper = item("d", { kind: "file", files: [{ id: "p1", name: "a.webp", mime_type: "image/webp" }, { id: "p2", name: "b.webp", mime_type: "image/webp" }],
      entry: { kind: "diaper", occurred_at: "2026-12-09T00:00:00Z", child_id: null, deleted: true } });
    const api = setup({ items: [diaper] });
    await mount();
    expect(tiles()[0].props.accessibilityLabel).toMatch(/^Photo from diaper, .*, Deleted .* · \d+ days? left$/);
    await act(async () => { tiles()[0].props.onPress(); });
    expect(sheet().props.message).toMatch(/^The diaper was deleted\. You can still recover these photos as a private entry\.\nDeleted /);
    expect(sheet().props.message).not.toMatch(/caregiver/i);
    expect(sheet().props.actions.map((one: { title: string }) => one.title)).toEqual(["Recover as private photos", "Delete now"]);
    await act(async () => { await sheet().props.actions[0].onPress(); });
    await act(async () => undefined);
    expect(api.restoreTrash).toHaveBeenCalledWith(expect.objectContaining({ id: "d" }), { generation: 4, space_id: "fam" }, { to: "restricted" });
    expect(mock.toast).toHaveBeenCalledWith("Recovered as private photos.");
  });
  it("restores in the item's own space and generation, reads the list again and syncs", async () => {
    const api = setup();
    await mount();
    await choose(0, "Restore");
    expect(api.restoreTrash).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), { generation: 4, space_id: "fam" }, {});
    expect(mock.toast).toHaveBeenCalledWith("Restored.");
    expect(api.trash).toHaveBeenCalledTimes(2);
    expect(mock.baby.sync).toHaveBeenCalled();
  });
  it.each([false, true])("accepts fresh Birth record reads after restore unless another delete won (%s)", async deletedAgain => {
    const api = setup();
    const birth = { ...optimisticRecord({ id: "r-a", child_id: "child", title: "Birth", body: "", kind: "event",
      occurred_at: "2026-12-01T00:00:00Z", data: { birth_record: true } }), space_id: "fam", generation: 4, revision: 3 };
    Object.assign(mock.baby.state, { removed: ["fam:r-a", "fam:other"], laborArrivalVersion: 1 });
    api.restoreTrash.mockImplementationOnce(async () => {
      if (deletedAgain) mock.baby.state = { ...mock.baby.state, laborArrivalVersion: 2 };
      return { record: birth };
    });
    await mount();
    await choose(0, "Restore");
    const state = mock.baby.state;
    expect(currentListRows(state, [birth], 1)).toEqual([]);
    expect(currentListRows(state, [birth], state.laborArrivalVersion)).toEqual(deletedAgain ? [] : [birth]);
    expect(state.removed).toContain("fam:other");
  });
  it.each([true, false])("confirms a paper under the refreshed grant before caching it (online %s)", async online => {
    const api = setup();
    const event = { ...optimisticRecord({ id: "r-a", child_id: "child", title: "Birth", body: "", kind: "event",
      occurred_at: "2026-12-01T00:00:00Z", data: { birth_record: true } }), space_id: "fam", generation: 4, revision: 3 };
    const live = { ...event, revision: 4, data: { ...event.data, attachment_ids: ["paper"] } };
    api.restoreTrash.mockImplementationOnce(async () => {
      const boot = mock.baby.state.bootstrap!;
      mock.baby.state = { ...mock.baby.state, bootstrap: { ...boot, spaces: boot.spaces!.map(
        (space: { id: string }) => space.id === "fam" ? { ...space, access_version: 2 } : space) } };
      return { record: event };
    });
    if (online) api.record.mockResolvedValueOnce(live);
    else api.record.mockRejectedValueOnce(new ApiError("Offline", 0));
    await mount();
    await choose(0, "Restore");
    expect(api.record).toHaveBeenCalledWith(event.id);
    expect(mock.baby.state.records).toEqual(online ? [live] : []);
  });
  it("keeps a restored paper on an uncached event when a different detail finishes first", async () => {
    const api = setup({ items: [item("a", { kind: "file" })] });
    const event = { ...optimisticRecord({ id: "r-a", child_id: "child", title: "Birth", body: "", kind: "event",
      occurred_at: "2026-12-01T00:00:00Z", data: { birth_record: true, attachment_ids: ["paper"] } }), space_id: "fam", generation: 4, revision: 3 };
    api.restoreTrash.mockImplementationOnce(async () => {
      const other = { ...event, id: "other", child_id: "sibling" };
      mock.baby.state.records = [other];
      startCalendarRead(api).keepDetail();
      return { record: event };
    });
    api.record.mockRejectedValueOnce(new ApiError("Offline", 0));
    await mount();
    await choose(0, "Restore photo");
    expect(mock.baby.state.records).toContainEqual(event);
    expect(api.record).not.toHaveBeenCalled();
  });
  it("keeps a restored paper offline across an unchanged calendar snapshot", async () => {
    const api = setup();
    const event = { ...optimisticRecord({ id: "r-a", child_id: "child", title: "Birth", body: "", kind: "event",
      occurred_at: "2026-12-01T00:00:00Z", data: { birth_record: true } }), space_id: "fam", generation: 4, revision: 2 };
    const restored = { ...event, revision: 3, data: { ...event.data, attachment_ids: ["paper"] } };
    mock.baby.state.records = [event];
    api.restoreTrash.mockImplementationOnce(async () => {
      startCalendarRead(api).keepList();
      return { record: restored };
    });
    api.record.mockRejectedValueOnce(new ApiError("Offline", 0));
    await mount();
    await choose(0, "Restore");
    expect(mock.baby.state.records).toEqual([restored]);
  });
  it.each(["POST", "confirmation"])("ignores an old Birth paper restore after a calendar commit during %s", async when => {
    const api = setup();
    const birth = { ...optimisticRecord({ id: "r-a", child_id: "child", title: "Birth", body: "", kind: "event",
      occurred_at: "2026-12-01T00:00:00Z", data: { birth_record: true } }), space_id: "fam", generation: 4, revision: 3 };
    Object.assign(mock.baby.state, { removed: ["fam:r-a"], laborArrivalVersion: 1 });
    api.restoreTrash.mockImplementationOnce(async () => {
      if (when === "POST") startCalendarRead(api).keepList();
      else mock.baby.state = { ...mock.baby.state, laborArrivalVersion: 2 };
      return { record: birth };
    });
    api.record.mockImplementationOnce(async () => {
      if (when === "POST") throw new ApiError("Gone", 404);
      startCalendarRead(api).keepList();
      return birth;
    });
    await mount();
    await choose(0, "Restore");
    expect(api.record).toHaveBeenCalledTimes(1);
    expect(api.record).toHaveBeenCalledWith(birth.id);
    expect(mock.baby.state.records).toEqual([]);
    expect(mock.baby.state.removed).toContain("fam:r-a");
  });
  it.each(["live", "missing", "removed during confirmation", "slow"])("rechecks a delayed feed deletion during restore: %s", async outcome => {
    const api = setup();
    const note = { ...optimisticRecord({ id: "r-a", child_id: "child", title: "Arrival", body: "", kind: "journal",
      occurred_at: "2026-12-01T00:00:00Z", data: { birth_step: "checked_in" } }), space_id: "fam", generation: 4, revision: 3 };
    Object.assign(mock.baby.state, { removed: ["fam:r-a"], laborArrivalVersion: 1 });
    api.restoreTrash.mockImplementationOnce(async () => {
      mock.baby.state = { ...mock.baby.state, laborArrivalVersion: 2, removed: ["fam:r-a", "fam:r-a"] };
      return { record: note };
    });
    api.record.mockImplementationOnce(async () => {
      if (outcome === "slow") return new Promise(() => {});
      if (outcome === "missing") throw new ApiError("Gone", 404);
      if (outcome === "removed during confirmation") mock.baby.state = { ...mock.baby.state, laborArrivalVersion: 3 };
      return note;
    });
    await mount();
    await choose(0, "Restore");
    expect(api.record).toHaveBeenCalledWith(note.id);
    expect(mock.toast).toHaveBeenCalledWith("Restored.");
    expect(mock.baby.sync).toHaveBeenCalled();
    const state = mock.baby.state;
    expect(state.records).toEqual(outcome === "live" ? [note] : []);
    expect(currentListRows(state, [note], state.laborArrivalVersion)).toEqual(outcome === "live" ? [note] : []);
  });
  function splitMilestone() {
    const milestone = item("a", { entry: { ...item("a").entry!, kind: "milestone", moment: false } });
    const api = setup({ items: [milestone, item("b", { kind: "file", record_id: milestone.record_id, files: milestone.files })] });
    return { api, refreshed: { items: [{ ...milestone, files: [] }], days: 30, next: null } };
  }
  it("refreshes the milestone thumbnail after Delete now removes a separate photo", async () => {
    const { api, refreshed } = splitMilestone();
    await mount();
    expect(all("Image")).toHaveLength(2);
    api.trash.mockResolvedValueOnce(refreshed);
    await choose(1, "Delete now");
    const buttons = mock.alert.mock.calls[0][2];
    await act(async () => buttons.find((one: { text: string }) => one.text === "Delete now").onPress());
    expect(tiles()).toHaveLength(1);
    expect(all("Image")).toHaveLength(0);
  });
  it("keeps an erased milestone out of a late photo refresh", async () => {
    const { api, refreshed } = splitMilestone();
    await mount();
    let finish!: () => void;
    api.trash.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(refreshed);
    }));
    for (const index of [1, 0]) {
      await choose(index, "Delete now");
      const buttons = mock.alert.mock.calls.at(-1)![2];
      await act(async () => buttons.find((one: { text: string }) => one.text === "Delete now").onPress());
    }
    expect(tiles()).toHaveLength(0);
    await act(async () => finish());
    expect(tiles()).toHaveLength(0);
  });
  it("asks before Delete now, and erases only when she says so", async () => {
    const api = setup();
    await mount();
    await choose(1, "Delete now");
    const [title, message, buttons] = mock.alert.mock.calls[0];
    expect([title, message]).toEqual(["Delete now?", "This can’t be undone."]);
    expect(api.deleteTrash).not.toHaveBeenCalled();
    await act(async () => { await buttons.find((one: { text: string }) => one.text === "Delete now").onPress(); });
    await act(async () => undefined);
    expect(api.deleteTrash).toHaveBeenCalledWith(expect.objectContaining({ id: "b" }), { generation: 4, space_id: "fam" });
    expect(tiles()).toHaveLength(1);
    expect(mock.toast).toHaveBeenCalledWith("Deleted.");
  });
  it.each([
    ["erased", 410, 1, false],
    ["already_back", 409, 1, true],
    ["no_room", 429, 2, false],
  ])("on %s, says so, and takes the tile away only when it's gone", async (code, status, left, synced) => {
    const api = setup();
    api.restoreTrash.mockRejectedValueOnce(new ApiError(`said ${code}`, status, false, undefined, code));
    await mount();
    await choose(0, "Restore");
    expect(mock.toast).toHaveBeenCalledWith(`said ${code}`);
    expect(tiles()).toHaveLength(left);
    expect(mock.baby.sync).toHaveBeenCalledTimes(synced ? 1 : 0);
  });
  describe("a photo whose entry changed (#1239)", () => {
    const photo = item("p", { kind: "file" });
    const asks = (confirm: string, to: string) => new ApiError("said confirm", 409, false, undefined, "confirm_destination",
      { code: "confirm_destination", reason: "subject", confirm, removed: { child_id: "k", audience: "parents" }, restore_to: { child_id: to, audience: "parents" } });
    const question = () => all("ActionSheet")[1];
    async function pick(title: string) {
      await act(async () => { await question().props.actions.find((one: { title: string }) => one.title === title).onPress(); });
      await act(async () => undefined);
    }
    function withChildren() {
      const api = setup({ items: [photo] });
      mock.baby.state.bootstrap.children = [{ id: "k", name: "Kai", revision: 1 }, { id: "l", name: "Lani", revision: 1 },
        { id: "l2", name: "Lani", birth_date: "2026-03-01", revision: 1 }];
      return api;
    }
    const changed = (revision: number, original_only = false) => new ApiError("changed", 409, false, undefined, "confirm_destination",
        { original_only, reason: "subject", confirm: "token" + revision, removed: { child_id: "k", audience: "parents", child_revision: 1 },
          restore_to: { child_id: "l", audience: "parents", child_revision: revision } });
    it("keeps one pending preview through two profile updates and announces the result", async () => {
      const api = withChildren();
      mock.baby.refresh = vi.fn();
      let finish!: () => void;
      api.restoreTrash.mockRejectedValueOnce(changed(2)).mockImplementationOnce(() => new Promise((_, reject) => {
        finish = () => reject(changed(3));
      }));
      await mount();
      await choose(0, "Restore photo");
      for (const revision of [2, 3]) {
        mock.baby.state.bootstrap.children[1] = { id: "l", name: "Ana", revision };
        await act(async () => renderer!.update(<RecentlyDeleted />));
      }
      await act(async () => finish());
      expect(api.restoreTrash).toHaveBeenCalledTimes(2);
      expect(question().props.message).toContain("Restore to: Ana · Parents");
      expect(mock.announce).toHaveBeenLastCalledWith(question().props.message);
      await pick("Restore to Ana · Parents");
      expect(api.restoreTrash).toHaveBeenLastCalledWith(photo, expect.anything(), { confirm: "token3" });
    });
    it("replaces a stale video comparison when its original entry disappears", async () => {
      const api = withChildren();
      api.trash.mockResolvedValueOnce({ items: [{ ...photo, files: [{ id: "v", name: "clip.mp4", mime_type: "video/mp4" }] }], days: 30, next: null });
      mock.baby.refresh = vi.fn();
      const message = "This file can only go back on its original entry.";
      api.restoreTrash.mockRejectedValueOnce(changed(2, true)).mockRejectedValueOnce(new ApiError(message, 409, false, undefined, "stays_on_entry"));
      await mount();
      await choose(0, "Restore photo");
      expect(question().props.message).toBe(message);
      expect(question().props.actions).toEqual([]);
      expect(mock.announce).toHaveBeenLastCalledWith(message);
    });
    it("keeps recovery available after a retryable preview conflict and accepts later profile sync", async () => {
      const api = withChildren();
      mock.baby.refresh = vi.fn();
      api.restoreTrash.mockRejectedValueOnce(changed(2)).mockRejectedValueOnce(new ApiError("Access changed", 409));
      await mount();
      await choose(0, "Restore photo");
      expect(question().props.actions.map((action: { title: string }) => action.title)).toEqual(["Recover as a private photo"]);
      mock.baby.state.bootstrap.children[1] = { id: "l", name: "Ana", revision: 2 };
      await act(async () => renderer!.update(<RecentlyDeleted />));
      await pick("Restore to Ana · Parents");
      expect(api.restoreTrash).toHaveBeenLastCalledWith(photo, expect.anything(), { confirm: "token2" });
    });
    it.each(["erased", "already_back"])("closes the comparison and removes the tile on preview %s", async code => {
      const api = withChildren();
      mock.baby.refresh = vi.fn();
      api.restoreTrash.mockRejectedValueOnce(changed(2))
        .mockRejectedValueOnce(new ApiError("said " + code, code === "erased" ? 410 : 409, false, undefined, code));
      await mount();
      await choose(0, "Restore photo");
      expect(question().props.visible).toBe(false);
      expect(tiles()).toHaveLength(0);
      expect(mock.toast).toHaveBeenCalledWith("said " + code);
      expect(mock.baby.sync).toHaveBeenCalledTimes(code === "already_back" ? 1 : 0);
    });
    it.each(["erased", "already_back", "refresh"])("ignores %s delivered in the same batch as cancellation", async code => {
      const api = withChildren();
      let finish!: () => void;
      mock.baby.refresh = vi.fn(() => code === "refresh" ? new Promise<void>(resolve => { finish = resolve; }) : Promise.resolve());
      api.restoreTrash.mockRejectedValueOnce(changed(2)).mockImplementationOnce(() => new Promise((_, reject) => {
        finish = () => reject(new ApiError("said " + code, code === "erased" ? 410 : 409, false, undefined, code));
      }));
      await mount();
      await choose(0, "Restore photo");
      await act(async () => {
        question().props.onClose();
        finish();
      });
      expect(question().props.visible).toBe(false);
      expect(tiles()).toHaveLength(1);
      expect(mock.toast).not.toHaveBeenCalled();
      expect(mock.announce).not.toHaveBeenCalled();
      expect(mock.baby.sync).not.toHaveBeenCalled();
      expect(api.restoreTrash).toHaveBeenCalledTimes(code === "refresh" ? 1 : 2);
    });
    it.each([false, true])("refreshes an outdated comparison without restoring (cancel: %s)", async cancel => {
      const api = withChildren();
      mock.baby.refresh = vi.fn(async () => {
        mock.baby.state.bootstrap.children[1] = { id: "l", name: "Ana", revision: 3 };
      });
      let finish!: () => void;
      api.restoreTrash.mockRejectedValueOnce(changed(2)).mockImplementationOnce(() => new Promise((_, reject) => {
        finish = () => reject(changed(3));
      }));
      await mount();
      await choose(0, "Restore photo");
      expect(api.restoreTrash).toHaveBeenLastCalledWith(photo, expect.anything(), { to: "preview" });
      expect(question().props.actions.some((action: { title: string }) => action.title.startsWith("Restore to"))).toBe(false);
      if (cancel) await act(async () => question().props.onClose());
      await act(async () => finish());
      expect(api.restoreTrash).toHaveBeenCalledTimes(2);
      expect(question().props.visible).toBe(!cancel);
      if (!cancel) {
        await pick("Restore to Ana · Parents");
        expect(api.restoreTrash).toHaveBeenLastCalledWith(photo, expect.anything(), { confirm: "token3" });
      }
    });
    it("withholds confirmation until a corrected profile replaces the cached name", async () => {
      const api = withChildren();
      mock.baby.refresh = vi.fn();
      api.restoreTrash.mockRejectedValueOnce(new ApiError("changed", 409, false, undefined, "confirm_destination",
        { reason: "subject", confirm: "fresh", removed: { child_id: "k", audience: "parents", child_revision: 1 },
          restore_to: { child_id: "l", audience: "parents", child_revision: 2 } }));
      await mount();
      await choose(0, "Restore photo");
      expect(mock.baby.refresh).toHaveBeenCalledOnce();
      expect(question().props.message).not.toContain("Lani");
      expect(question().props.actions.map((action: { title: string }) => action.title)).toEqual(["Recover as a private photo"]);
      mock.baby.state.bootstrap.children[1] = { id: "l", name: "Ana", revision: 2 };
      await act(async () => renderer!.update(<RecentlyDeleted />));
      expect(question().props.message).toContain("Restore to: Ana · Parents");
      await pick("Restore to Ana · Parents");
      expect(api.restoreTrash).toHaveBeenLastCalledWith(photo, expect.anything(), { confirm: "fresh" });
    });
    it("distinguishes an unavailable child and offers only the allowed entry destination", async () => {
      const api = setup({ items: [item("a", { kind: "entry" })] });
      api.restoreTrash.mockRejectedValueOnce(new ApiError("changed", 409, false, undefined, "confirm_destination",
        { reason: "subject", confirm: "fresh", original_only: true, removed: { child_id: null, child_unavailable: true, audience: "parents" },
          restore_to: { child_id: null, audience: "parents" } }));
      await mount();
      await choose(0, "Restore");
      expect(question().props.message).toContain("Previous profile unavailable");
      expect(question().props.actions.map((one: { title: string }) => one.title)).toEqual(["Restore to No child assigned · Parents"]);
    });
    it("compares where it was with where it would go, and restores only to that confirmed place", async () => {
      const api = withChildren();
      api.restoreTrash.mockRejectedValueOnce(asks("t1", "l"));
      await mount();
      await choose(0, "Restore photo");
      expect(mock.toast).not.toHaveBeenCalled();
      expect(tiles()).toHaveLength(1);
      expect(question().props.visible).toBe(true);
      expect(question().props.title).toBe("Check where this photo will go");
      expect(question().props.message).toBe("When removed: Kai · Parents\nRestore to: Lani · Parents\nIts entry is now about a different child.");
      expect(question().props.cancelTitle).toBe("Keep in Recently Deleted");
      expect(question().props.actions.map((one: { title: string }) => one.title)).toEqual(["Restore to Lani · Parents", "Recover as a private photo"]);
      await pick("Restore to Lani · Parents");
      expect(api.restoreTrash).toHaveBeenLastCalledWith(expect.objectContaining({ id: "p" }), { generation: 4, space_id: "fam" }, { confirm: "t1" });
      expect(mock.toast).toHaveBeenCalledWith("Restored.");
      expect(question().props.visible).toBe(false);
      expect(api.trash).toHaveBeenCalledTimes(2);
    });
    it("asks again with the new place when the entry changed during confirmation", async () => {
      const api = withChildren();
      api.restoreTrash.mockRejectedValueOnce(asks("t1", "l")).mockRejectedValueOnce(asks("t2", "l2"));
      await mount();
      await choose(0, "Restore photo");
      await pick("Restore to Lani · Parents");
      expect(question().props.title).toBe("Its entry changed again");
      expect(question().props.message).toContain(`Restore to: Lani, born ${friendlyDate("2026-03-01")} · Parents`);
      expect(tiles()).toHaveLength(1);
      await pick("Recover as a private photo");
      expect(api.restoreTrash).toHaveBeenLastCalledWith(expect.objectContaining({ id: "p" }), { generation: 4, space_id: "fam" }, { to: "restricted" });
      expect(mock.toast).toHaveBeenCalledWith("Recovered as a private photo.");
    });
    it("explains a full entry without promising private video recovery", async () => {
      const api = setup({ items: [{ ...photo, files: [{ id: "video", mime_type: "video/mp4", name: "video.mp4" }] }] });
      api.restoreTrash.mockRejectedValueOnce(new ApiError("said", 409, false, undefined, "restricted_only", { reason: "full" }));
      await mount();
      await choose(0, "Restore photo");
      expect(mock.toast).toHaveBeenCalledWith("That entry is full. Remove a file from it first.");
      expect(question().props.visible).toBe(false);
    });
    it("offers only private recovery when its entry was deleted, and Cancel sends nothing", async () => {
      const api = setup({ items: [photo] });
      api.restoreTrash.mockRejectedValueOnce(new ApiError("said", 409, false, undefined, "restricted_only", { code: "restricted_only", reason: "deleted" }));
      await mount();
      await choose(0, "Restore photo");
      expect(question().props.title).toBe("This photo can’t go back on its entry");
      expect(question().props.actions).toEqual([expect.objectContaining({ title: "Recover as a private photo", detail: "Seen only by parents, with no child assigned." })]);
      await act(async () => { question().props.onClose(); });
      expect(question().props.visible).toBe(false);
      expect(api.restoreTrash).toHaveBeenCalledTimes(1);
      expect(tiles()).toHaveLength(1);
    });
  });
  it("sends nothing for an item from a space this phone no longer holds, and reads the list again", async () => {
    const api = setup({ items: [item("a", { space_id: "gone" })] });
    await mount();
    await choose(0, "Restore");
    expect(api.restoreTrash).not.toHaveBeenCalled();
    expect(mock.toast).toHaveBeenCalledWith("You’re no longer in the space this was deleted from.");
    expect(api.trash).toHaveBeenCalledTimes(2);
  });
  it("says when nothing was deleted, and when it can't load, with Try again", async () => {
    const api = setup({ items: [], days: 30 });
    await mount();
    expect(words()).toContain("Nothing deleted in the last 30 days.");
    await act(async () => renderer?.unmount());
    api.trash.mockRejectedValueOnce(new Error("offline"));
    await mount();
    expect(all("Notice")[0].props.children).toBe("Recently Deleted needs a connection to load.");
    await act(async () => { all("Button")[0].props.onPress(); });
    await act(async () => undefined);
    expect(all("Notice")).toHaveLength(0);
    expect(words()).toContain("Nothing deleted in the last 30 days.");
  });
  describe("older items, a page at a time", () => {
    const many = (from: number, count: number) => Array.from({ length: count }, (_, n) => item(`i${from + n}`, { files: [] }));
    /** 130 items served 60 at a time, the way the API pages them: `next` names the last one shown. */
    function paged(total = many(0, 130)) {
      const api = setup({ items: total });
      api.trash.mockImplementation(async ({ limit = 500, before } = {}) => {
        const from = before ? total.findIndex((one) => one.id === before) + 1 : 0, page = total.slice(from, from + limit);
        return { items: page, days: 30, next: from + limit < total.length ? page[page.length - 1].id : null };
      });
      return { api, total };
    }
    const older = () => all("Button").find((n) => /older/.test(n.props.accessibilityLabel));
    const press = async (node = older()) => { await act(async () => { node!.props.onPress(); }); await act(async () => undefined); };

    it("keeps Show older reachable after deleting the only loaded item", async () => {
      const api = setup();
      api.trash.mockResolvedValueOnce({ items: [item("one")], days: 30, next: "more" })
        .mockResolvedValueOnce({ items: [item("two")], days: 30, next: null });
      await mount();
      await choose(0, "Delete now");
      await act(async () => mock.alert.mock.calls[0][2][1].onPress());
      expect(tiles()).toHaveLength(0);
      await press();
      expect(tiles()).toHaveLength(1);
      expect(api.trash).toHaveBeenLastCalledWith({ before: "more", limit: 60 });
    });
    it("clears parent tiles and ignores an older page arriving after demotion", async () => {
      const { api } = paged();
      await mount();
      let finish!: () => void;
      api.trash.mockImplementationOnce(() => new Promise(resolve => {
        finish = () => resolve({ items: [item("private")], days: 30, next: null });
      })).mockResolvedValueOnce({ items: [], days: 30, next: null });
      await press();
      await act(async () => { tiles()[0].props.onPress(); });
      const { state } = mock.baby;
      mock.baby.state = { ...state, bootstrap: { ...state.bootstrap, spaces: state.bootstrap.spaces.map(
        (space: { id: string }) => space.id === "fam" ? { ...space, role: "caregiver", access_version: 2 } : space) } };
      await act(async () => renderer!.update(<RecentlyDeleted />));
      await act(async () => finish());
      expect(sheet().props.visible).toBe(false);
      expect(tiles()).toHaveLength(0);
      expect(older()).toBeUndefined();
    });
    it("shows the newest page, then older ones from Show older until there are no more", async () => {
      const { api } = paged();
      await mount();
      expect(tiles()).toHaveLength(60);
      expect(api.trash).toHaveBeenLastCalledWith({ limit: 60 });
      expect(older()!.props.title).toBe("Show older");
      await press();
      expect(api.trash).toHaveBeenLastCalledWith({ limit: 60, before: "i59" });
      await press();
      expect(tiles().map((n) => n.props.accessibilityLabel.split(",")[0])).toEqual(many(0, 130).map((one) => one.entry.title));
      expect(older()).toBeUndefined();
    });
    it("keeps what's shown when an older page fails, and Try again stays in the same place", async () => {
      const { api } = paged();
      await mount();
      const before = all("Button").indexOf(older()!);
      api.trash.mockRejectedValueOnce(new Error("offline"));
      await press();
      expect(tiles()).toHaveLength(60);
      expect(older()!.props.title).toBe("Try again");
      expect(all("Button").indexOf(older()!)).toBe(before);
      expect(all("Notice")[0].props.children).toMatch(/^Older items need a connection to load\./);
      await press();
      expect(tiles()).toHaveLength(120);
      expect(all("Notice")).toHaveLength(0);
      expect(older()!.props.title).toBe("Show older");
    });
    it("is busy, not gone, while a page loads, and a second tap asks once", async () => {
      const { api } = paged();
      await mount();
      let finish!: () => void;
      const real = api.trash.getMockImplementation()!;
      api.trash.mockImplementationOnce((page) => new Promise((done) => { finish = () => done(real(page)); }));
      await act(async () => { older()!.props.onPress(); });
      expect(older()!.props.busy).toBe(true);
      await act(async () => { older()!.props.onPress(); });
      expect(api.trash).toHaveBeenCalledTimes(2);
      await act(async () => { finish(); });
      await act(async () => undefined);
      expect(tiles()).toHaveLength(120);
    });
    it("reads again as far as she'd opened after a restore, without losing or repeating anything", async () => {
      const { api, total } = paged();
      await mount();
      await press();
      api.restoreTrash.mockImplementationOnce(async () => { total.splice(1, 1); return { record: {} }; });
      await choose(1, "Restore");
      const labels = tiles().map((n) => n.props.accessibilityLabel.split(",")[0]);
      expect(labels).toHaveLength(120);
      expect(new Set(labels).size).toBe(120);
      expect(labels).not.toContain("Moment i1");
      expect(labels.at(-1)).toBe("Moment i120");
      await press();
      expect(tiles()).toHaveLength(129);
      expect(older()).toBeUndefined();
    });
    it("waits for the new cursor when another parent deletes two items during a restore", async () => {
      const { api, total } = paged();
      await mount();
      let finish!: () => void;
      const real = api.trash.getMockImplementation()!;
      api.trash.mockImplementationOnce(page => new Promise(done => { finish = () => done(real(page)); }));
      api.restoreTrash.mockImplementationOnce(async () => {
        total.splice(0, 1);
        total.unshift(...many(130, 2));
        return { record: {} };
      });
      await choose(0, "Restore");
      await press();
      expect(api.trash).toHaveBeenCalledTimes(2);
      expect(older()!.props.busy).toBe(true);
      await act(async () => finish());
      await press();
      expect(api.trash).toHaveBeenLastCalledWith({ limit: 60, before: "i58" });
      await press();
      expect(tiles().map(n => n.props.accessibilityLabel.split(",")[0])).toEqual(total.map(one => one.entry.title));
    });
    it("lets a restore's fresh read win over an older page still loading", async () => {
      const { api, total } = paged();
      await mount();
      let finish!: () => void;
      const real = api.trash.getMockImplementation()!;
      api.trash.mockImplementationOnce((page) => new Promise((done) => { finish = () => done(real(page)); }));
      await act(async () => { older()!.props.onPress(); });
      api.restoreTrash.mockImplementationOnce(async () => { total.splice(0, 1); return { record: {} }; });
      await choose(0, "Restore");
      await act(async () => { finish(); });
      await act(async () => undefined);
      const labels = tiles().map((n) => n.props.accessibilityLabel.split(",")[0]);
      expect(labels).toHaveLength(60);
      expect(labels[0]).toBe("Moment i1");
      expect(older()!.props.busy).toBe(false);
    });
  });
});
