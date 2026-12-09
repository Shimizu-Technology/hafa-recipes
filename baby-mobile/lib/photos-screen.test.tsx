import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type RecordData } from "./models";

const mock = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), toast: vi.fn(), params: { child: "mia" } as Record<string, string>, thumbs: [] as string[] }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ router: { push: mock.push }, useLocalSearchParams: () => mock.params }));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/care-format", () => ({ friendlyDate: (value: string) => value }));
vi.mock("../lib/use-events", () => ({ allPages: async (read: (page: object) => Promise<{ items: unknown[] }>) => (await read({ limit: 100 })).items }));
vi.mock("../lib/use-care-summary", () => ({ useDeleted: () => new Set<string>() }));
vi.mock("@/components/saved-thumb", () => ({ SavedThumb: (props: { id: string }) => { mock.thumbs.push(props.id); return React.createElement("SavedThumb", props); } }));
vi.mock("@/components/private-attachment", () => ({ PrivateAttachment: "PrivateAttachment" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", FilterChips: "FilterChips", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget", Row: "Row", Screen: "Screen", Grouped: "Grouped", useToast: () => mock.toast, useColors: () => ({ surface: "#fff" }) }));
import Photos from "../app/photos";
import Photo from "../app/photo";

let renderer: ReactTestRenderer | undefined;
const row = (id: string, kind: BabyRecord["kind"], data: RecordData): BabyRecord => ({ id, kind, title: id, body: "", child_id: "mia",
  occurred_at: "2026-12-01T00:00:00Z", data: { ...data, attachment_ids: [`${id}-file`] }, revision: 1, created_at: "", updated_at: "", space_id: "fam" });
// As an older API would answer, with every file still listed: the screen still shows a caregiver only what they may open.
const read = [row("diaper", "diaper", { type: "dirty" }), row("concern", "journal", { concern: true }), row("journal", "journal", {}),
  row("moment", "journal", { moment: true, caregivers: true }), row("milestone", "milestone", {}), row("visit", "event", { category: "appointment" }),
  row("birth", "event", { birth_record: true })];
function setup(role: "parent" | "caregiver", records: any = vi.fn(async () => ({ items: read, total: read.length, has_more: false }))) {
  const state = { ...emptyState(), bootstrap: { generation: 1, profile: { timezone: "Pacific/Guam" }, children: [{ id: "mia", name: "Mia" }],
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
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); mock.params = { child: "mia" }; mock.thumbs = []; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("asks only for this baby's entries with files, and shows a parent every one", async () => {
  const records = setup("parent");
  await mount();
  expect(records).toHaveBeenCalledWith(expect.objectContaining({ files: true, child_id: "mia", kinds: ["event", "milestone", "diaper", "journal"] }));
  expect(tiles()).toEqual(read.map((one) => `${one.id}-file`));
});
it("never asks for a caregiver's hidden files, even when a read lists them", async () => {
  setup("caregiver");
  await mount();
  expect(tiles()).toEqual(["moment-file"]);
  expect(all("FilterChips")).toHaveLength(1);
});
it("filters Photos, Papers and places, and opens an item with a way to its entry", async () => {
  setup("parent");
  await mount();
  await act(async () => { all("FilterChips")[0].props.onChange("papers"); });
  expect(tiles()).toEqual(["visit-file", "birth-file"]);
  await act(async () => { all("FilterChips")[0].props.onChange("photos"); });
  await act(async () => { all("FilterChips")[1].props.onChange("diaper"); });
  expect(tiles()).toEqual(["diaper-file"]);
  await act(async () => { all("PressTarget")[0].props.onPress(); });
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/photo", params: { id: "diaper-file", record: "diaper", kind: "diaper", source: "diaper", child: "mia" } });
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
    expect(rows.map((n) => n.props.title)).toEqual(["Add photos", "Choose photos for Today"]);
    await act(async () => { rows[0].props.onPress(); });
    expect(mock.push).toHaveBeenCalledWith({ pathname: "/edit", params: { kind: "journal", moment: "1", photo: "many", child: "mia" } });
    // A caregiver in the baby's family keeps no moments.
    setup("caregiver");
    mock.baby.state.bootstrap.children[0].space_id = "fam";
    await act(async () => { renderer!.update(<Photos />); });
    expect(all("Row").map((n) => n.props.title)).toEqual(["Choose photos for Today"]);
  });
  it("puts a photo on Today from its own page, takes it off again, and says when Today is full", async () => {
    setup("parent");
    const account = mock.baby;
    account.commit = vi.fn(async (change: (s: any) => any) => { account.state = change(account.state); });
    account.api.profile = vi.fn(async (change: any) => ({ ...account.state.bootstrap.profile, ...change }));
    mock.params = { id: "moment-file", record: "moment", kind: "journal", source: "moment", child: "mia" };
    await act(async () => { renderer = create(<Photo />); });
    const toggle = () => all("Row").find((n) => /Today/.test(n.props.title))!;
    expect(toggle().props.title).toBe("Show on Today");
    await act(async () => { toggle().props.onPress(); });
    expect(account.api.profile).toHaveBeenCalledWith({ today_photos: [{ id: "moment-file", child: "mia" }] }, 1);
    await act(async () => { renderer!.update(<Photo />); });
    // The same row, in the same place, with its words changed.
    expect(all("Row").map((n) => n.props.title)).toEqual(["Remove from Today", "Go to the entry"]);
    await act(async () => { toggle().props.onPress(); });
    expect(account.state.bootstrap.profile.today_photos).toEqual([]);
    account.state.bootstrap.profile.today_photos = Array.from({ length: 12 }, (_, n) => ({ id: `p${n}`, child: "leo" }));
    await act(async () => { renderer!.update(<Photo />); });
    await act(async () => { toggle().props.onPress(); });
    expect(mock.toast).toHaveBeenLastCalledWith("Today shows up to 12 photos. Take one off in Photos for Today first.");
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
