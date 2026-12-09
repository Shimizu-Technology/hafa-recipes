import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type RecordData, type TodayPhoto } from "./models";
import { expectNothingAboveMoves } from "./expect-ui07";

const mock = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), back: vi.fn(), toast: vi.fn(), params: { child: "mia" } as Record<string, string>,
  reduced: false as boolean | null, read: null as null | (() => Promise<unknown[]>) }));
vi.mock("react-native", () => ({ View: "View", ScrollView: "ScrollView", useWindowDimensions: () => ({ fontScale: 1 }) }));
vi.mock("expo-image", () => ({ Image: "Image" }));
vi.mock("expo-router", async () => {
  const { useEffect } = await import("react");
  return { router: { push: mock.push, back: mock.back }, useLocalSearchParams: () => mock.params, useFocusEffect: (run: () => void) => useEffect(run, [run]) };
});
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/care-format", () => ({ friendlyDate: (value: string) => value }));
vi.mock("./use-events", () => ({ allPages: async (read: (page: object) => unknown) => { read({}); return mock.read ? await mock.read() : []; } }));
vi.mock("./use-care-summary", () => ({ useDeleted: () => new Set<string>() }));
vi.mock("@/components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
vi.mock("../components/motion", () => ({ useReducedMotion: () => mock.reduced }));
const ui = vi.hoisted(() => ({ Button: "Button", Copy: "Copy", Icon: "Icon", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget", Screen: "Screen",
  radii: { tile: 22 }, useColors: () => ({ surface: "#fff", soft: "#eee", addFill: "#a55", scrim: "#0006" }), useToast: () => mock.toast }));
vi.mock("@/components/ui", () => ui);
vi.mock("../components/ui", () => ui);
import { TodayPhotoStrip, turnMs } from "../components/today-photos";
import ChooseTodayPhotos from "../app/today-photos";
import { maxTodayPhotos, withChosen } from "./today-photos";
import { stillThere } from "./use-gallery";
const stillThereForTest = (read: BabyRecord[], state: any) => stillThere(read, new Set(), state);

let renderer: ReactTestRenderer | undefined;
const row = (id: string, kind: BabyRecord["kind"], data: RecordData): BabyRecord => ({ id, kind, title: id, body: "", child_id: "mia",
  occurred_at: "2026-12-01T00:00:00Z", data: { ...data, attachment_ids: [`${id}-file`] }, revision: 1, created_at: "", updated_at: "", space_id: "fam" });
// A moment shown to caregivers, a milestone, a parent-only journal entry, and a visit's paper.
const rows = [row("moment", "journal", { moment: true, caregivers: true }), row("milestone", "milestone", {}), row("journal", "journal", {}),
  row("visit", "event", { category: "appointment" })];
const pick = (...ids: string[]): TodayPhoto[] => ids.map((id) => ({ id: `${id}-file`, child: "mia" }));
function setup(role: "parent" | "caregiver", chosen: TodayPhoto[], read: BabyRecord[] = rows) {
  const state = { ...emptyState(), bootstrap: { generation: 1, profile: { timezone: "Pacific/Guam", display_name: "", ai_consent: false, today_photos: chosen },
    children: [{ id: "mia", name: "Mia" }],
    spaces: [{ id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role, generation: 1, access_version: 1 }] } } as any;
  mock.read = async () => read;
  const account: any = { owner: "owner", state, records: [], current: () => true, latest: () => account.state, getToken: vi.fn(async () => "token"),
    commit: vi.fn(async (change: (s: any) => any) => { account.state = change(account.state); }),
    api: { records: vi.fn(), lease: () => 1, assertLease: () => undefined, attachmentUrl: (id: string) => `https://api/${id}`, fileHeaders: () => ({}),
      profile: vi.fn(async (change: any) => ({ ...account.state.bootstrap.profile, ...change })) } };
  mock.baby = account;
  return account;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const shown = () => all("Image").map((n) => n.props.source.uri.replace("https://api/", ""));
const Today = () => <View><TodayPhotoStrip childId="mia" /><Below /></View>;
const View = "View" as any, Below = "Below" as any;
async function mount(node: React.ReactElement) { await act(async () => { renderer = create(node); }); }
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); mock.params = { child: "mia" }; mock.reduced = false; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

it("isn't there at all until she chooses some", async () => {
  setup("parent", []);
  await mount(<Today />);
  expect(renderer!.root.findAll((n) => n.props.testID === "today-photos")).toHaveLength(0);
  expect(mock.baby.api.records).not.toHaveBeenCalled();
});
it("keeps a fixed slot from the first draw, so nothing under it moves as the photos arrive", async () => {
  setup("parent", pick("moment", "milestone"));
  let land!: (value: BabyRecord[]) => void;
  mock.read = () => new Promise((resolve) => { land = resolve; });
  // Drawn synchronously, before the read or the token: the room is already there.
  act(() => { renderer = create(<Today />); });
  const slot = () => renderer!.root.find((n) => n.props.testID === "today-photos").props.style.height;
  expect(slot()).toBe(128);
  await expectNothingAboveMoves(renderer!, (root) => root.findAll((n) => String(n.type) === "Below")[0], async () => { land(rows); },
    { ignore: ["Image", "PressTarget", "Icon", "Copy", "ScrollView"] });
  expect(slot()).toBe(128);
  expect(shown()).toEqual(["moment-file"]);
});
it("cross-fades through them in her order, and opens the one showing with its entry", async () => {
  vi.useFakeTimers();
  setup("parent", pick("milestone", "moment"));
  await mount(<Today />);
  expect(shown()).toEqual(["milestone-file"]);
  expect(all("Image")[0].props.transition).toMatchObject({ effect: "cross-dissolve" });
  await act(async () => { await vi.advanceTimersByTimeAsync(turnMs); });
  expect(shown()).toEqual(["moment-file"]);
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/photo", params: { id: "moment-file", record: "moment", kind: "journal", source: "moment" } });
});
it("under Reduce Motion never turns by itself: she swipes through them instead", async () => {
  vi.useFakeTimers();
  mock.reduced = true;
  setup("parent", pick("milestone", "moment"));
  await mount(<Today />);
  expect(all("ScrollView")[0].props).toMatchObject({ horizontal: true, pagingEnabled: true });
  expect(shown()).toEqual(["milestone-file", "moment-file"]);
  expect(all("Image").every((n) => n.props.transition === 0)).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(turnMs * 3); });
  expect(shown()).toEqual(["milestone-file", "moment-file"]);
});
it("never shows a caregiver a parent's own photo, a paper, or one that's been deleted", async () => {
  // A copy of her choices from when she could see them all; the journal entry is the parents' alone, the diaper is deleted.
  setup("caregiver", [...pick("journal", "visit", "gone"), ...pick("moment")]);
  await mount(<Today />);
  expect(shown()).toEqual(["moment-file"]);
  // Every one gone: the same room, with a way to choose again, and no photo asked for.
  setup("caregiver", pick("journal", "visit"));
  await act(async () => { renderer!.update(<Today />); });
  await act(async () => undefined);
  expect(shown()).toEqual([]);
  expect(all("Copy")[0].props.children).toBe("Choose photos for Today");
});
it("skips a photo whose file won't open, quietly", async () => {
  setup("parent", pick("moment", "milestone"));
  await mount(<Today />);
  await act(async () => { all("Image")[0].props.onError(); });
  expect(shown()).toEqual(["milestone-file"]);
});
it("offers a journal photo from before the baby had a profile, on no baby", async () => {
  const unassigned = { ...row("early", "journal", {}), child_id: null, space_id: "mine" } as BabyRecord;
  setup("parent", [], [unassigned, ...rows]);
  await mount(<ChooseTodayPhotos />);
  expect(all("PressTarget").map((n) => n.findByType("SavedThumb" as any).props.id)).toEqual(["early-file", "moment-file", "milestone-file", "journal-file"]);
});
it("lets her choose and unchoose photos she can see, only photos, and saves them to her own profile", async () => {
  const account = setup("caregiver", pick("moment"));
  await mount(<ChooseTodayPhotos />);
  // The parents' journal photo and the visit's paper aren't offered.
  const tiles = () => all("PressTarget").map((n) => [n.findByType("SavedThumb" as any).props.id, n.props.accessibilityState.checked]);
  expect(tiles()).toEqual([["moment-file", true]]);
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  expect(tiles()).toEqual([["moment-file", false]]);
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  await act(async () => { await all("Screen")[0].props.footer.props.onPress(); });
  expect(account.api.profile).toHaveBeenCalledWith({ today_photos: pick("moment") }, 1);
  expect(account.state.bootstrap.profile.today_photos).toEqual(pick("moment"));
  expect(mock.back).toHaveBeenCalled();
});
it("drops a choice that's gone once the list is read, and keeps the other babies' choices", async () => {
  const account = setup("parent", [{ id: "other-file", child: "leo" }, ...pick("gone", "milestone")]);
  await mount(<ChooseTodayPhotos />);
  expect(all("Copy")[1].props.children).toBe("1 of 11 chosen");
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  await act(async () => { await all("Screen")[0].props.footer.props.onPress(); });
  expect(account.api.profile).toHaveBeenCalledWith({ today_photos: [{ id: "other-file", child: "leo" }, ...pick("milestone", "moment")] }, 1);
});
it("stops at the most Today shows, across every baby", async () => {
  const others = Array.from({ length: maxTodayPhotos - 1 }, (_, n) => ({ id: `p${n}`, child: "leo" }));
  setup("parent", others);
  await mount(<ChooseTodayPhotos />);
  const words = all("Copy")[0].props.children;
  // Reaching the limit changes only the number on the counter's one line: nothing above the photos moves (UI-07).
  await expectNothingAboveMoves(renderer!, (root) => root.findAll((n) => String(n.type) === "PressTarget")[0],
    () => all("PressTarget")[0].props.onPress(), { ignore: ["Icon"] });
  // Two quick taps can't pass it either: the second counts the first.
  await act(async () => { all("PressTarget")[1].props.onPress(); all("PressTarget")[2].props.onPress(); });
  expect(all("PressTarget").map((n) => n.props.accessibilityState.checked)).toEqual([true, false, false]);
  expect(all("Copy")[0].props.children).toBe(words);
  expect(all("Copy")[1].props).toMatchObject({ children: "1 of 1 chosen", fit: true });
  expect(withChosen(mock.baby.state.bootstrap, "mia", ["a", "b", "c"])).toHaveLength(maxTodayPhotos);
});
it("tells her when saving fails, and stays", async () => {
  const account = setup("parent", []);
  account.api.profile.mockRejectedValueOnce(new Error("offline"));
  await mount(<ChooseTodayPhotos />);
  await act(async () => { await all("Screen")[0].props.footer.props.onPress(); });
  expect(mock.toast).toHaveBeenCalled();
  expect(mock.back).not.toHaveBeenCalled();
});

it("asks only for this baby's entries and ones on no baby, and never keeps a photo in memory", async () => {
  setup("parent", pick("moment"));
  await mount(<Today />);
  expect(mock.baby.api.records).toHaveBeenCalledWith(expect.objectContaining({ child_id: "mia", include_general: true }));
  expect(all("Image")[0].props.cachePolicy).toBe("none");
});
it("draws no photo until Reduce Motion is known", async () => {
  mock.reduced = null;
  setup("parent", pick("moment", "milestone"));
  await mount(<Today />);
  expect(all("Image")).toHaveLength(0);
  expect(renderer!.root.find((n) => n.props.testID === "today-photos").props.style.height).toBe(128);
});
it("drops a photo taken back from caregivers at once, even while this phone's copy still shows it, and never asks for it", async () => {
  // The read already leaves the moment out. This phone's copy still says caregivers may see it, and the bootstrap is a
  // version ahead of what the last /changes pass applied, so that copy can't be trusted yet.
  const account = setup("caregiver", pick("moment"), []);
  account.records = [rows[0]];
  account.state.bootstrap.spaces[1].access_version = 2;
  account.state.changes = { cursor: {}, access: { fam: 1 } };
  await mount(<Today />);
  expect(shown()).toEqual([]);
  // Once the pass catches up the copy counts again (here it's still shown to caregivers), so a settled phone works offline.
  account.state = { ...account.state, changes: { cursor: {}, access: { fam: 2 } } };
  await act(async () => { renderer!.update(<Today />); });
  expect(shown()).toEqual(["moment-file"]);
});
it("drops a photo a partner moved to Just me, including from a read that was on its way", async () => {
  const account = setup("parent", pick("journal", "milestone"));
  await mount(<Today />);
  expect(shown()).toEqual(["journal-file"]);
  // A read starts (another change came in), and before it lands /changes says the entry left the family, with no new
  // access version. That read still lists it when it lands.
  let land!: (value: BabyRecord[]) => void;
  mock.read = () => new Promise((resolve) => { land = resolve; });
  account.changeTick = 1;
  await act(async () => { renderer!.update(<Today />); });
  const stale = land;
  // The read after the removal fails (no signal), so only what was read before is left to show.
  mock.read = async () => { throw Error("offline"); };
  account.state = { ...account.state, removed: ["fam:journal"] };
  account.changeTick = 2;
  await act(async () => { renderer!.update(<Today />); });
  expect(shown()).toEqual(["milestone-file"]);
  await act(async () => { stale(rows); });
  expect(shown()).toEqual(["milestone-file"]);
  // Even a read that lands still listing it after the removal doesn't bring it back.
  expect(stillThereForTest(rows, account.state)).not.toContainEqual(expect.objectContaining({ id: "journal" }));
  // Shared again: a read started after that removal brings it back.
  mock.read = async () => rows;
  account.changeTick = 3;
  await act(async () => { renderer!.update(<Today />); });
  expect(shown()).toEqual(["journal-file"]);
});
it("won't let her choose a photo whose file won't open, and leaves its tile where it is", async () => {
  setup("parent", []);
  await mount(<ChooseTodayPhotos />);
  await act(async () => { all("SavedThumb")[0].props.onError(); });
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  expect(all("PressTarget")[0].props.accessibilityState).toMatchObject({ checked: false, disabled: true });
  expect(all("PressTarget")).toHaveLength(3);
});
it("shows 24 at a time, and keeps a choice further down when she saves", async () => {
  const many = Array.from({ length: 30 }, (_, n) => row(`p${String(n).padStart(2, "0")}`, "milestone", {}));
  const account = setup("parent", pick("p29"), many);
  await mount(<ChooseTodayPhotos />);
  expect(all("PressTarget")).toHaveLength(24);
  expect(all("Copy")[1].props.children).toBe("1 of 12 chosen");
  await act(async () => { all("Screen")[0].props.footer.props.onPress(); });
  expect(account.api.profile).toHaveBeenCalledWith({ today_photos: pick("p29") }, 1);
  await act(async () => { all("Button").find((n) => n.props.title === "Show more")!.props.onPress(); });
  expect(all("PressTarget")).toHaveLength(30);
});
