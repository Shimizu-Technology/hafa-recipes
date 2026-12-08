import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { emptyState, type BabyRecord, type RecordData } from "./models";

const mock = vi.hoisted(() => ({ baby: null as any, push: vi.fn(), params: { child: "mia" } as Record<string, string> }));
vi.mock("react-native", () => ({ View: "View" }));
vi.mock("expo-router", () => ({ router: { push: mock.push }, useLocalSearchParams: () => mock.params }));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/care-format", () => ({ friendlyDate: (value: string) => value }));
vi.mock("../lib/use-events", () => ({ allPages: async (read: (page: object) => Promise<{ items: unknown[] }>) => (await read({ limit: 100 })).items }));
vi.mock("../lib/use-care-summary", () => ({ useDeleted: () => new Set<string>() }));
vi.mock("@/components/saved-thumb", () => ({ SavedThumb: "SavedThumb" }));
vi.mock("@/components/private-attachment", () => ({ PrivateAttachment: "PrivateAttachment" }));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", FilterChips: "FilterChips", Loading: "Loading", Notice: "Notice", PressTarget: "PressTarget", Row: "Row", Screen: "Screen", useColors: () => ({ surface: "#fff" }) }));
import Photos from "../app/photos";
import Photo from "../app/photo";

let renderer: ReactTestRenderer | undefined;
const row = (id: string, kind: BabyRecord["kind"], data: RecordData): BabyRecord => ({ id, kind, title: id, body: "", child_id: "mia",
  occurred_at: "2026-12-01T00:00:00Z", data: { ...data, attachment_ids: [`${id}-file`] }, revision: 1, created_at: "", updated_at: "", space_id: "fam" });
// As an older API would answer, with every file still listed: the screen still shows a caregiver only what they may open.
const read = [row("diaper", "diaper", { type: "dirty" }), row("concern", "journal", { concern: true }), row("journal", "journal", {}),
  row("moment", "journal", { moment: true, caregivers: true }), row("milestone", "milestone", {}), row("visit", "event", { category: "appointment" }),
  row("birth", "event", { birth_record: true })];
function setup(role: "parent" | "caregiver", records = vi.fn(async () => ({ items: read, total: read.length, has_more: false }))) {
  const state = { ...emptyState(), bootstrap: { generation: 1, children: [{ id: "mia", name: "Mia" }],
    spaces: [{ id: "mine", kind: "personal", role: "parent" }, { id: "fam", kind: "family", role }] } } as any;
  mock.baby = { owner: "owner", state, records: [], current: () => true, api: { records, lease: () => 1, assertLease: () => undefined } };
  return records;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const tiles = () => all("SavedThumb").map((n) => n.props.id);
async function mount() { await act(async () => { renderer = create(<Photos />); }); }
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); mock.params = { child: "mia" }; });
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
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/photo", params: { id: "diaper-file", record: "diaper", kind: "diaper", source: "diaper" } });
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
