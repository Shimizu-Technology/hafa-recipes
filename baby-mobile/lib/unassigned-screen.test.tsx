import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, type RecordFilters } from "./api";
import { emptyState, type BabyRecord, type DeviceState, type RecordPage } from "./models";
import { pendingRecords } from "./outbox";

const mock = vi.hoisted(() => ({ baby: null as any, params: {} as Record<string, string>, push: vi.fn() }));
vi.mock("react-native", () => ({ View: "View", Text: "Text" }));
vi.mock("expo-router", async () => ({
  useFocusEffect: (fn: () => () => void) => React.useEffect(fn, [fn]),
  useLocalSearchParams: () => mock.params, router: { push: mock.push, setParams: vi.fn() },
}));
vi.mock("@/lib/context", () => ({ useBaby: () => mock.baby }));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/history", () => import("./history"));
vi.mock("@/components/ui", () => ({ Button: "Button", Copy: "Copy", Empty: "Empty", FilterChips: "FilterChips", Grouped: "Grouped", Loading: "Loading", Notice: "Notice", Section: "Section",
  Screen: ({ children }: { children: unknown }) => children }));
vi.mock("@/components/record-row", () => ({ RecordRow: "RecordRow" }));
vi.mock("@/components/sync-status", () => ({ SyncStatus: "SyncStatus" }));
import Unassigned from "../app/unassigned";

/** A synthetic family: two babies, 210 newer feeds already given one, and an older sleep on no baby the phone doesn't hold. */
const base = { title: "Synthetic", body: "", data: {}, revision: 1, created_at: "", updated_at: "", space_id: "fam", generation: 7 };
const newer: BabyRecord[] = Array.from({ length: 210 }, (_, index) => ({ ...base, id: `feed-${index}`, kind: "feeding", child_id: "older",
  occurred_at: new Date(Date.UTC(2026, 10, 1, index)).toISOString() }));
const old: BabyRecord = { ...base, id: "old-sleep", kind: "sleep", child_id: null, occurred_at: "2025-01-05T00:00:00.000Z" };
const spaces = [{ id: "mine", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "fam", kind: "family", role: "parent", generation: 7, access_version: 1 }];
const bootstrap = { generation: 1, active: true, personal_space_id: "mine", spaces,
  children: [{ id: "older", name: "Synthetic Older", revision: 1, space_id: "fam" }, { id: "newborn", name: "Synthetic Newborn", revision: 1, space_id: "fam" }],
  profile: { display_name: "", timezone: "Pacific/Guam", ai_consent: false } };

let renderer: ReactTestRenderer | undefined;
function setup(records: (filters: RecordFilters) => Promise<RecordPage>) {
  const account: any = {
    owner: "o", online: true, state: { ...emptyState(), records: newer, bootstrap } as unknown as DeviceState,
    get records() { return pendingRecords(account.state); }, latest: () => account.state, current: () => true, sync: vi.fn(async () => {}),
    api: { records: vi.fn(records), lease: () => 1, assertLease: () => undefined },
    commit: vi.fn(async (change: (s: DeviceState) => DeviceState) => { account.state = change(account.state); }),
  };
  mock.baby = account;
  return account;
}
const all = (type: string) => renderer!.root.findAll((n) => String(n.type) === type);
const listed = () => all("RecordRow").map((n) => n.props.record.id);
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
/** Mounts, then lets the focused screen's first read start (it's on a timer, as a search's is). */
const mount = async () => { await act(async () => { renderer = create(React.createElement(Unassigned)); }); await tick(); };
const page = (items: BabyRecord[], has_more = false): RecordPage => ({ items, total: items.length + (has_more ? 30 : 0), has_more });

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); mock.params = {}; });
afterEach(async () => { await act(async () => renderer?.unmount()); renderer = undefined; vi.unstubAllGlobals(); });

it("finds an older entry past 200 newer ones by asking the server, and keeps it for the editor", async () => {
  const b = setup(async () => page([old]));
  await mount();
  expect(b.api.records).toHaveBeenCalledWith(expect.objectContaining({ unassigned: true, offset: 0 }));
  expect(b.api.records.mock.calls[0][0]).not.toHaveProperty("child_id");
  expect(listed()).toEqual(["old-sleep"]);
  // Kept on the phone like any page Journal reads, so its editor opens it with its revision and space.
  expect(b.state.records.find((r: BabyRecord) => r.id === "old-sleep")).toMatchObject({ revision: 1, space_id: "fam", child_id: null });
  all("RecordRow")[0].props.onPress();
  expect(mock.push).toHaveBeenCalledWith({ pathname: "/edit", params: { id: "old-sleep", kind: "sleep", assign: "1" } });
});

it("shows it's loading, then offers older pages one at a time", async () => {
  let release!: (value: RecordPage) => void;
  const b = setup(() => new Promise((resolve) => { release = resolve; }));
  await mount();
  expect(all("Loading")).toHaveLength(1);
  // A page whose entries all have a baby (an older API ignores the filter) says to keep looking, not that there are none.
  await act(async () => release(page([newer[0]], true)));
  expect(all("Empty")[0].props.title).toBe("None found yet");
  const more = all("Button").find((n) => n.props.title === "Load older entries")!;
  await act(async () => { more.props.onPress(); });
  await act(async () => release(page([old])));
  expect(b.api.records).toHaveBeenLastCalledWith(expect.objectContaining({ unassigned: true, offset: 1 }));
  expect(listed()).toEqual(["old-sleep"]);
});

it("says what shows up here once every entry has a baby", async () => {
  setup(async () => page([]));
  await mount();
  expect(all("Empty")[0].props).toMatchObject({ title: "Every entry has a baby", body: "Photos and logs without a baby show up here." });
});

it("offline, says only what's on the phone is shown, and offers to try again", async () => {
  const b = setup(async () => { throw new ApiError("You're offline.", 0); });
  b.state = { ...b.state, records: [...newer, { ...old, id: "cached-sleep" }] };
  await mount();
  expect(listed()).toEqual(["cached-sleep"]);
  expect(String(all("Notice")[0].props.children)).toContain("Only entries already on this phone are shown");
  expect(all("Button").some((n) => n.props.title === "Try loading again")).toBe(true);
});

it("a reply that lands after leaving the screen is dropped", async () => {
  let release!: (value: RecordPage) => void;
  const b = setup(() => new Promise((resolve) => { release = resolve; }));
  await mount();
  await act(async () => renderer?.unmount());
  renderer = undefined;
  await act(async () => release(page([old])));
  expect(b.state.records.some((r: BabyRecord) => r.id === "old-sleep")).toBe(false);
});

it("removed from the family while it loads: the late reply isn't kept, and its entry and link are gone", async () => {
  let release!: (value: RecordPage) => void;
  const b = setup(() => new Promise((resolve) => { release = resolve; }));
  await mount();
  // The family drops from this phone before the reply arrives; the server now refuses the read again.
  b.state = { ...b.state, bootstrap: { ...bootstrap, spaces: [spaces[0]], children: [] } };
  b.api.records.mockImplementation(async () => { throw new ApiError("Not allowed", 403); });
  await act(async () => release(page([old])));
  await tick();
  expect(b.state.records.some((r: BabyRecord) => r.id === "old-sleep")).toBe(false);
  await act(async () => renderer!.update(React.createElement(Unassigned)));
  expect(listed()).toEqual([]);
});
