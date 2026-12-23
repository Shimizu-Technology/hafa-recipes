import { readRecord } from "./record-read";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  emptyState,
  optimisticRecord,
  type BabyRecord,
  type Bootstrap,
  type DeviceState,
  type LaborAssociation,
  type RecordPage,
} from "./models";
import { retryMutation } from "./outbox";
import { laborPending } from "./labor-screen";
import { backupState } from "./family-access";
import { LABOR_LINK_REFRESH_BATCH_SIZE, LABOR_LINK_REFRESH_MAX_BATCHES_PER_PASS } from "./labor-link-refresh";

const mock = vi.hoisted(() => ({
  api: {} as any,
  saved: null as DeviceState | null,
  state: null as DeviceState | null,
  user: "user-synth-1",
  lease: 1,
}));

vi.mock("expo-image", () => ({ Image: {} }));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: "ios" },
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove() {} }),
  },
}));
vi.mock("@clerk/expo", () => ({
  useAuth: () => ({ userId: mock.user, sessionId: `session-${mock.user}`, getToken: async () => "token" }),
  useClerk: () => ({
    signOut: vi.fn(),
    get session() {
      return { id: `session-${mock.user}`, user: { id: mock.user } };
    },
  }),
}));
vi.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "when-unlocked-this-device-only",
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid-synth" }));
vi.mock("@react-native-community/netinfo", () => ({
  default: { addEventListener: () => () => {} },
}));
vi.mock("./config", () => ({ configuration: { clerkEnvironment: "test", clerkKey: "test", apiBase: "https://service.example" } }));
vi.mock("./api", async (original) => ({ ...(await original<object>()), createBabyApi: () => mock.api }));
vi.mock("./vault", async (original) => ({
  ...(await original<typeof import("./vault")>()),
  storageKey: () => "key",
  createVault: () => ({
    write: async () => {},
    read: async () => null,
    clear: async () => {},
    retire() {},
  }),
}));
vi.mock("./device-vault", () => ({
  createDeviceVault: () => ({
    read: async () => mock.saved,
    write: async (s: DeviceState) => {
      mock.state = s;
    },
    clear: async () => {},
    retire() {},
  }),
}));
vi.mock("../modules/hafa-baby-share/src", () => ({ clearPendingShares: vi.fn() }));
vi.mock("./care-widget", () => ({
  createCareWidget: () => ({
    publish: vi.fn(async () => {}),
    flush: vi.fn(async () => null),
    clear: vi.fn(async () => {}),
    erase: vi.fn(async () => {}),
    adopt: vi.fn(async () => {}),
    activities: vi.fn(async () => {}),
    visibleFeeds: (_state: unknown, rows: unknown) => rows, stopped: vi.fn(() => false),
  }),
}));
vi.mock("./files", () => ({ wipeDictation: vi.fn(async () => undefined), clearFiles: vi.fn(async () => {}), removeLocal: vi.fn(async () => {}), uploadFile: vi.fn() }));
vi.mock("./reminders", () => ({
  clearReminders: vi.fn(async () => {}),
  reconcileReminders: vi.fn(async () => {}),
  reconcileCopies: vi.fn(async () => {}),
  reconcileMedicineReminders: vi.fn(async () => {}),
  scheduledNotifications: async () => [],
}));
vi.mock("./share-session-state", () => ({ revokeShareSession: vi.fn(async () => {}) }));
vi.mock("./push-native", () => ({
  nativePushDevice: () => ({
    ensure: vi.fn(async () => true),
    end: vi.fn(async () => {}),
    installation: async () => "install-synth",
    forget: vi.fn(),
  }),
}));

vi.mock("@/lib/context", () => import("./context"));
vi.mock("@/lib/history", () => import("./history"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("expo-router", async () => ({ useFocusEffect: (fn: () => () => void) => React.useEffect(fn, [fn]) }));
import { applyChanges, confirmedBirthRestore } from "./changes";
import { useHistoryPage } from "./use-history-page";
import { BabyProvider, useBaby } from "./context";
import { ApiError } from "./api";

const OWNER = "owner-synth-1";
const PERSONAL_SPACE = "space-personal-synth";
const FAMILY_SPACE = "space-family-synth";
const CHILD_ID = "child-synth-1";
const ARRIVAL_ID = "arrival-synth-1";

function makeBootstrap(accessVersion = 2, overrides?: Partial<Bootstrap>): Bootstrap {
  return {
    generation: 1,
    active: true,
    personal_space_id: PERSONAL_SPACE,
    spaces: [
      { id: PERSONAL_SPACE, kind: "personal", role: "parent", generation: 1, access_version: 1 },
      { id: FAMILY_SPACE, kind: "family", role: "parent", generation: 2, access_version: accessVersion },
    ],
    children: [
      { id: CHILD_ID, name: "Baby Synth", revision: 1, space_id: FAMILY_SPACE, generation: 2 },
    ],
    ai_available: false,
    labor_links_available: true,
    profile: { display_name: "Parent Synth", timezone: "UTC", ai_consent: false },
    ...overrides,
  };
}

function makeAssociation(overrides?: Partial<LaborAssociation>): LaborAssociation {
  return {
    child_id: CHILD_ID,
    child_space_id: FAMILY_SPACE,
    child_generation: 2,
    access_version: 2,
    revision: 1,
    visit_id: ARRIVAL_ID,
    phase: "pre_delivery",
    time_precision: "exact",
    ...overrides,
  };
}

function makePrivateCheck(id: string, overrides?: Partial<BabyRecord>): BabyRecord {
  return {
    ...optimisticRecord({
      id,
      kind: "journal",
      title: "Synthetic check",
      body: "Private check notes",
      child_id: null,
      occurred_at: "2026-12-13T08:00:00Z",
      data: { birth_step: "check", just_me: true, check: { dilation_cm: 4 } },
    }),
    space_id: PERSONAL_SPACE,
    generation: 1,
    created_by: OWNER,
    revision: 1,
    ...overrides,
  };
}

function makeArrival(): BabyRecord {
  return {
    ...optimisticRecord({
      id: ARRIVAL_ID,
      kind: "journal",
      title: "Arrived at hospital",
      body: "",
      child_id: CHILD_ID,
      occurred_at: "2026-12-13T07:00:00Z",
      data: { birth_step: "checked_in" },
    }),
    space_id: FAMILY_SPACE,
    generation: 2,
    created_by: OWNER,
    revision: 1,
  };
}

const emptyPage: RecordPage = { items: [], total: 0, has_more: false };
const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

let baby!: ReturnType<typeof useBaby>;
let renderer: ReactTestRenderer | undefined;
function Probe() {
  baby = useBaby();
  return null;
}

async function mount() {
  await act(async () => {
    renderer = create(React.createElement(BabyProvider, null, React.createElement(Probe)));
    await settle();
  });
}

describe("BabyProvider bounded labor link refresh sync integration (#1114)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mock.saved = null;
    mock.state = null;
    mock.lease = 1;
    mock.user = "user-synth-1";
  });

  afterEach(async () => {
    if (renderer) {
      await act(async () => {
        renderer!.unmount();
      });
      renderer = undefined;
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function baseApi(boot: () => Bootstrap, overrides: Record<string, unknown> = {}) {
    return {
      identity: vi.fn(async () => ({ id: OWNER })),
      bootstrap: vi.fn(async () => boot()),
      records: vi.fn(async () => emptyPage),
      changes: vi.fn(async () => ({
        spaces: [
          { id: PERSONAL_SPACE, generation: 1, access_version: 1, cursor: 10, has_more: false, reset: false, items: [] },
          { id: FAMILY_SPACE, generation: 2, access_version: boot().spaces![1].access_version, cursor: 5, has_more: false, reset: false, items: [] },
        ],
        cursor: { [PERSONAL_SPACE]: 10, [FAMILY_SPACE]: 5 },
        has_more: false,
        removed_space_ids: [],
      })),
      laborLinksAvailable: vi.fn(() => boot().labor_links_available === true),
      refreshLaborLinks: vi.fn(async (ids: readonly string[]) => ({
        records: ids.map((id) => makePrivateCheck(id, { labor_association: makeAssociation({ access_version: boot().spaces![1].access_version }) })),
        goneIds: [],
      })),
      lease: () => mock.lease,
      assertLease: (captured: number) => {
        if (captured !== mock.lease) throw new ApiError("Lease expired", 410, true);
      },
      ...overrides,
    };
  }

  it.each([409, 502, 422])("tracks whether the arrival edit could have committed after %s", async status => {
    const boot = makeBootstrap(), record = makeArrival();
    mock.saved = { ...emptyState(), bootstrap: boot, records: [record] };
    let during: boolean | undefined;
    const save = vi.fn(async () => {
      during = laborPending(baby.latest(), OWNER, CHILD_ID)[0]?.awaitingSaveReply;
      throw new ApiError("Changed", status);
    });
    mock.api = baseApi(() => boot, { save });
    await mount();
    await act(async () => {
      await baby.queue({ type: "save", id: "arrival-edit", generation: 2, space_id: FAMILY_SPACE, record, files: [] });
      await settle();
      await settle();
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(during).toBe(true);
    expect(baby.latest().outbox[0]).toMatchObject({ conflict: status === 409 });
    expect(laborPending(baby.latest(), OWNER, CHILD_ID)[0].awaitingSaveReply).toBe(status === 502 ? true : undefined);
  });

  it("retains dispatch evidence after a restart before the save reply", async () => {
    const boot = makeBootstrap(), record = { ...makeArrival(), data: { ...makeArrival().data, attachment_ids: ["old"] } };
    mock.saved = { ...emptyState(), bootstrap: boot, records: [record] };
    let persisted: DeviceState;
    const save = vi.fn().mockImplementationOnce(async () => {
      persisted = structuredClone(mock.state!);
      throw new ApiError("Changed", 409);
    }).mockRejectedValueOnce(new ApiError("Changed", 409));
    mock.api = baseApi(() => boot, { save });
    await mount();
    await act(async () => {
      await baby.queue({ type: "save", id: "arrival-edit", generation: 2, space_id: FAMILY_SPACE, record, files: [
        { id: "local", uri: "file:///photo.jpg", name: "photo.jpg", mime_type: "image/jpeg", uploaded_id: "uploaded" },
      ] });
      await settle();
      await settle();
    });
    expect(persisted!.outbox[0]).toMatchObject({ sent: true, uncertainArrivalRevision: record.revision, uncertainArrivalAttachments: ["old", "uploaded"] });
    await act(async () => {
      await baby.commit(() => persisted!);
      await baby.sync();
      await settle();
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(baby.latest().outbox[0]).toMatchObject({ conflict: true });
    expect(laborPending(baby.latest(), OWNER, CHILD_ID)[0]).toMatchObject({ awaitingSaveReply: true, dispatchedAttachments: ["old", "uploaded"] });
  });

  it.each([0, 502])("keeps the uncertain first attempt (%s) when Retry gets a revision conflict", async status => {
    const boot = makeBootstrap(), record = makeArrival();
    mock.saved = { ...emptyState(), bootstrap: boot, records: [record] };
    const save = vi.fn().mockRejectedValueOnce(new ApiError("No reply", status)).mockRejectedValueOnce(new ApiError("Changed", 409));
    mock.api = baseApi(() => boot, { save });
    await mount();
    await act(async () => {
      await baby.queue({ type: "save", id: "arrival-edit", generation: 2, space_id: FAMILY_SPACE, record, files: [] });
      await settle();
      await settle();
    });
    await act(async () => {
      await baby.commit(s => ({ ...s, outbox: s.outbox.map(m => retryMutation(m)) }));
      await baby.sync();
      await settle();
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(baby.latest().outbox[0]).toMatchObject({ conflict: true });
    expect(laborPending(baby.latest(), OWNER, CHILD_ID)[0].awaitingSaveReply).toBe(true);
  });

  it.each(["removal", "reset", "same-version reset", "unrelated edit"])("handles a delayed Journal page across %s", async (change) => {
    const boot = makeBootstrap(2);
    mock.saved = { ...emptyState(), bootstrap: boot, records: change === "unrelated edit" ? [] : [makeArrival()] };
    mock.api = baseApi(() => boot);
    await mount();
    let release!: (page: RecordPage) => void;
    const held = new Promise<RecordPage>((resolve) => { release = resolve; });
    mock.api.records.mockReturnValueOnce(held);
    let journal!: ReturnType<typeof useHistoryPage>;
    function Journal() {
      journal = useHistoryPage("journal", "");
      return null;
    }
    await act(async () => {
      renderer!.update(React.createElement(BabyProvider, null, React.createElement(Probe), React.createElement(Journal)));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(mock.api.records).toHaveLastReturnedWith(held);
    const page = { ...emptyPage, total: 1, items: [makeArrival()] };
    if (change !== "removal") {
      const reset = change.endsWith("reset");
      await act(async () => {
        await baby.commit((state) => applyChanges(state, {
          spaces: [{ id: FAMILY_SPACE, generation: 2, access_version: change === "reset" ? 3 : 2, cursor: 6,
            has_more: reset, reset, items: reset ? [] : [
              { ...makeArrival(), id: "other-arrival", entity: "record", seq: 6 },
            ] }],
          cursor: { [FAMILY_SPACE]: 6 }, has_more: reset, removed_space_ids: [],
        }, () => "uuid-synth").state);
      });
      const filters = mock.api.records.mock.calls.at(-1)[0];
      mock.api.records.mockResolvedValueOnce(reset ? { ...page, items: [{ ...makeArrival(), id: "replacement" }] } : page);
      await act(async () => { release(page); await settle(); });
      expect(baby.state.records.some((row) => row.id === ARRIVAL_ID)).toBe(!reset);
      expect(journal.historyError).toBe("");
      expect(journal.records.map(row => row.id)).toEqual([reset ? "replacement" : ARRIVAL_ID]);
      expect(mock.api.records.mock.calls.at(-1)[0]).toEqual(filters);
      expect(mock.api.records.mock.results.at(-1).value).not.toBe(held);
      return;
    }
    mock.api.changes.mockResolvedValueOnce({
      spaces: [{ id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 6,
        has_more: false, reset: false, items: [{ id: ARRIVAL_ID, removed: true, seq: 6 }] }],
      cursor: { [FAMILY_SPACE]: 6 }, has_more: false, removed_space_ids: [],
    });
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.records.some((row) => row.id === ARRIVAL_ID)).toBe(false);
    await act(async () => { release({ ...emptyPage, total: 1, items: [makeArrival()] }); await settle(); });
    expect(baby.state.records.some((row) => row.id === ARRIVAL_ID)).toBe(false);
  });

  it.each(["empty search", "older page", "split reset"])("restarts a delayed %s when a new arrival sorts first", async (scenario) => {
    const older = scenario !== "empty search";
    const split = scenario === "split reset";
    const boot = makeBootstrap(2);
    mock.saved = { ...emptyState(), bootstrap: boot };
    mock.api = baseApi(() => boot);
    await mount();
    let journal!: ReturnType<typeof useHistoryPage>;
    function Journal() {
      journal = useHistoryPage("journal", older ? "" : "hospital");
      return null;
    }
    const prior = Array.from({ length: 30 }, (_, i) => ({ ...makeArrival(), id: "prior-" + i }));
    if (older) mock.api.records.mockResolvedValueOnce({ items: prior, total: 31, has_more: true });
    let release!: (page: RecordPage) => void;
    const held = new Promise<RecordPage>(resolve => { release = resolve; });
    mock.api.records.mockReturnValueOnce(held);
    await act(async () => {
      renderer!.update(React.createElement(BabyProvider, null, React.createElement(Probe), React.createElement(Journal)));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(351); });
    if (older) await act(async () => { journal.loadMore(); await settle(); });
    expect(mock.api.records).toHaveLastReturnedWith(held);
    expect(mock.api.records.mock.calls.at(-1)[0].offset).toBe(older ? 30 : 0);
    const page = { id: FAMILY_SPACE, generation: 2, access_version: older ? 3 : 2 };
    async function feed(reset: boolean) {
      const cursor = reset ? 0 : 6;
      await act(async () => {
        await baby.commit(state => applyChanges(state, {
          spaces: [{ ...page, reset, cursor, has_more: reset, items: reset ? [] : [
            { ...makeArrival(), entity: "record", seq: 6 },
          ] }],
          cursor: { [FAMILY_SPACE]: cursor }, has_more: reset, removed_space_ids: [],
        }, () => "uuid-synth").state);
      });
    }
    if (older) await feed(true);
    if (!split) await feed(false);
    const fresh = { items: [makeArrival()], total: older ? 2 : 1, has_more: older };
    let finishRetry!: (page: RecordPage) => void;
    if (split) mock.api.records.mockReturnValueOnce(new Promise<RecordPage>(resolve => { finishRetry = resolve; }));
    mock.api.records.mockImplementation(async ({ offset }: { offset: number }) => offset === 0 ? fresh : emptyPage);
    await act(async () => { release(emptyPage); await settle(); });
    if (split) {
      expect(mock.api.records.mock.calls.at(-1)[0].offset).toBe(0);
      await feed(false);
      await act(async () => { finishRetry(fresh); await settle(); });
    }
    expect(journal.historyError).toBe("");
    expect(journal.records.map(row => row.id)).toContain(ARRIVAL_ID);
    expect(mock.api.records.mock.calls.at(-1)[0].offset).toBe(0);
    if (older) {
      await act(async () => { journal.loadMore(); await settle(); });
      expect(mock.api.records.mock.calls.at(-1)[0].offset).toBe(1);
    }
  });

  it("ignores a recent list spanning an arrival deletion until the ordered feed confirms a restore", async () => {
    const boot = makeBootstrap(2);
    mock.saved = { ...emptyState(), bootstrap: boot, records: [makeArrival()] };
    mock.api = baseApi(() => boot);
    await mount();

    let release!: (page: RecordPage) => void;
    const held = new Promise<RecordPage>((resolve) => { release = resolve; });
    mock.api.records.mockReturnValueOnce(held);
    let pending!: Promise<void>;
    await act(async () => { pending = baby.refresh(); await settle(); });
    expect(mock.api.records).toHaveLastReturnedWith(held);

    const feed = (seq: number, item: object) => mock.api.changes.mockResolvedValueOnce({
      spaces: [{ id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: seq,
        has_more: false, reset: false, items: [{ ...item, seq }] }],
      cursor: { [FAMILY_SPACE]: seq }, has_more: false, removed_space_ids: [],
    });
    feed(6, { id: ARRIVAL_ID, removed: true });
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.records.some((row) => row.id === ARRIVAL_ID)).toBe(false);
    const stalePage = { ...emptyPage, total: 1, items: [makeArrival()] };
    await act(async () => { release(stalePage); await pending; await settle(); });
    expect(baby.state.records.some((row) => row.id === ARRIVAL_ID)).toBe(false);

    mock.api.records.mockResolvedValueOnce(stalePage);
    await act(async () => { await baby.refresh(); await settle(); });
    expect(baby.state.records.some((row) => row.id === ARRIVAL_ID)).toBe(false);
    feed(7, { ...makeArrival(), revision: 3, entity: "record" });
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.records.find((row) => row.id === ARRIVAL_ID)?.revision).toBe(3);
  });

  it.each(["departure", "reset"])("honors a family %s during a Journal restore", async kind => {
    const boot = makeBootstrap(2);
    mock.saved = { ...emptyState(), bootstrap: boot, records: [makeArrival()] };
    mock.api = baseApi(() => boot);
    await mount();
    mock.api.changes.mockImplementationOnce(async () => {
      const start = baby.latest();
      await baby.commit(s => confirmedBirthRestore(start, s, { ...makeArrival(), id: "restored" }));
      expect(baby.latest().records.some(row => row.id === "restored")).toBe(true);
      return { spaces: kind === "reset" ? [{ id: FAMILY_SPACE, generation: 2, access_version: 3,
        cursor: 0, has_more: true, reset: true, items: [] }] : [],
        cursor: {}, has_more: false, removed_space_ids: kind === "departure" ? [FAMILY_SPACE] : [] };
    }).mockRejectedValue(new Error("offline"));
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.latest().records.filter(row => row.space_id === FAMILY_SPACE)).toEqual([]);
    if (kind === "departure") expect(baby.latest().bootstrap?.spaces?.some(space => space.id === FAMILY_SPACE)).toBe(false);
    else expect(baby.latest().changes?.resync).toContain(FAMILY_SPACE);
  });

  it.each([true, false])("distinguishes a possible move from a final removal during restore (more=%s)", async more => {
    const boot = makeBootstrap(2);
    const check: BabyRecord = { ...makeArrival(), id: "other-entry", data: more ? {} : { birth_step: "check" } };
    mock.saved = { ...emptyState(), bootstrap: boot, records: [check] };
    mock.api = baseApi(() => boot);
    await mount();
    mock.api.changes.mockImplementationOnce(async () => {
      const start = baby.latest();
      await baby.commit(s => confirmedBirthRestore(start, s, makeArrival()));
      return { spaces: [{ id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 7,
        has_more: more, reset: false, items: [{ id: ARRIVAL_ID, removed: true, seq: 6 },
          { id: check.id, removed: true, seq: 7 }] }],
        cursor: { [FAMILY_SPACE]: 7 }, has_more: more, removed_space_ids: [] };
    }).mockRejectedValue(new Error("offline"));
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.latest().records.some(row => row.id === ARRIVAL_ID)).toBe(true);
    expect(baby.latest().records.some(row => row.id === check.id)).toBe(more);
    expect((baby.latest().removed ?? []).includes(FAMILY_SPACE + ":" + check.id)).toBe(!more);
    expect(baby.latest().changes?.cursor[FAMILY_SPACE]).not.toBe(7);
  });

  it.each([false, true])("honors a child removal during a different restore, including moves (moved=%s)", async moved => {
    const boot = makeBootstrap(2), other = { ...boot.children[0], id: "other-child" };
    boot.children.push(other);
    mock.saved = { ...emptyState(), bootstrap: boot, records: [] };
    mock.api = baseApi(() => boot);
    await mount();
    mock.api.changes.mockImplementationOnce(async () => {
      const start = baby.latest();
      await baby.commit(s => confirmedBirthRestore(start, s, makeArrival()));
      const family = { id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 6,
        has_more: false, reset: false, items: [{ id: other.id, removed: true, seq: 6 }] };
      const personal = { id: PERSONAL_SPACE, generation: 1, access_version: 1, cursor: 7, has_more: false, reset: false,
        items: [{ ...other, entity: "child", space_id: PERSONAL_SPACE, generation: 1, revision: 2, seq: 7 }] };
      return { spaces: moved ? [family, personal] : [family], cursor: {}, has_more: false, removed_space_ids: [] };
    }).mockRejectedValue(new Error("offline"));
    await act(async () => { await baby.sync(); await settle(); });
    const children = baby.latest().bootstrap!.children;
    expect(children.filter(child => child.id === other.id).map(child => child.space_id)).toEqual(moved ? [PERSONAL_SPACE] : []);
    expect(children.some(child => child.id === CHILD_ID)).toBe(true);
    expect(baby.latest().records.some(row => row.id === ARRIVAL_ID)).toBe(true);
  });

  it("rechecks an uncached move on an interrupted partial page without marking the live entry gone", async () => {
    const boot = makeBootstrap(2), moved = makeArrival();
    mock.saved = { ...emptyState(), bootstrap: boot, records: [] };
    mock.api = baseApi(() => boot);
    await mount();
    const start = baby.latest();
    mock.api.changes.mockImplementationOnce(async () => {
      await baby.commit(s => confirmedBirthRestore(start, s, { ...moved, id: "restored" }));
      return { spaces: [{ id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 6,
        has_more: true, reset: false, items: [{ id: moved.id, removed: true, seq: 6 }] }],
        cursor: { [FAMILY_SPACE]: 6 }, has_more: true, removed_space_ids: [] };
    }).mockRejectedValue(new Error("offline"));
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.latest().removalHistoryVersion).not.toBe(start.removalHistoryVersion);
    expect(baby.latest().removed ?? []).not.toContain(FAMILY_SPACE + ":" + moved.id);
    mock.api.record = vi.fn().mockResolvedValue(moved);
    await act(async () => { expect(await readRecord(baby, moved.id)).toBe(true); });
    expect(baby.latest().records.some(row => row.id === moved.id)).toBe(true);
  });

  it.each(["paper", "journal", "uncached"])("applies a whole-event deletion during restore (%s)", async kind => {
    const boot = makeBootstrap(2);
    const event: BabyRecord = { ...makeArrival(), kind: "event", data: { birth_record: true } };
    mock.saved = { ...emptyState(), bootstrap: boot, records: kind === "uncached" ? [] : [event] };
    mock.api = baseApi(() => boot);
    await mount();
    mock.api.changes.mockImplementationOnce(async () => {
      const start = baby.latest();
      await baby.commit(s => confirmedBirthRestore(start, s, kind !== "paper" ? { ...makeArrival(), id: "restored" } : {
        ...event, revision: 3, data: { birth_record: true, attachment_ids: ["paper"] },
      }));
      return { spaces: [{ id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 6,
        has_more: false, reset: false, items: [{ id: event.id, removed: true, seq: 6 }] }],
        cursor: { [FAMILY_SPACE]: 6 }, has_more: false, removed_space_ids: [] };
    });
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.changeTick).toBeGreaterThan(0);
    expect(baby.latest().records.find(row => row.id === event.id)).toBeUndefined();
    expect(baby.latest().removed).toContain(FAMILY_SPACE + ":" + event.id);
  });

  it("keeps a newer synced revision when a late recent list returns an older check", async () => {
    const id = "chk-synth-late";
    const boot = makeBootstrap(2);
    const cursor = { [PERSONAL_SPACE]: 10, [FAMILY_SPACE]: 5 };
    mock.saved = {
      ...emptyState(), bootstrap: boot,
      records: [makeArrival(), makePrivateCheck(id, { revision: 2, body: "Newer" })],
      changes: { cursor, access: { [PERSONAL_SPACE]: 1, [FAMILY_SPACE]: 2 } },
      laborLinkRefresh: { owner: OWNER, generation: 1, record_ids: [id] },
    };
    mock.api = baseApi(() => boot, {
      records: vi.fn().mockResolvedValueOnce({ ...emptyPage, total: 1, items: [makePrivateCheck(id)] }).mockResolvedValue(emptyPage),
      refreshLaborLinks: vi.fn(async () => ({
        records: [makePrivateCheck(id, { revision: 2, labor_association: makeAssociation() })], goneIds: [],
      })),
    });
    await mount();
    expect(baby.state.records.find((r) => r.id === id)).toMatchObject({
      revision: 2, body: "Newer", labor_association: makeAssociation(),
    });
    expect(baby.state.laborLinkRefresh).toBeUndefined();
  });

  it("refetches a cached link omitted by the cold-launch records list with unchanged grants and cursors", async () => {
    const id = "chk-synth-cold";
    const boot = makeBootstrap(2);
    const cursor = { [PERSONAL_SPACE]: 10, [FAMILY_SPACE]: 5 };
    mock.saved = {
      ...emptyState(),
      bootstrap: boot,
      records: [makeArrival(), makePrivateCheck(id, { labor_association: makeAssociation({ access_version: 2 }) })],
      changes: { cursor, access: { [PERSONAL_SPACE]: 1, [FAMILY_SPACE]: 2 } },
    };
    mock.api = baseApi(() => boot, {
      records: vi.fn().mockResolvedValueOnce({ ...emptyPage, total: 1, items: [makePrivateCheck(id)] }).mockResolvedValue(emptyPage),
    });
    await mount();
    expect(mock.api.refreshLaborLinks).toHaveBeenCalledWith([id], 1);
    expect(baby.state.records.find((row) => row.id === id)?.labor_association).toEqual(makeAssociation({ access_version: 2 }));
    expect(baby.state.changes?.cursor).toEqual(cursor);
    expect(baby.state.laborLinkRefresh).toBeUndefined();
  });

  it("runs bounded sequential batches of 25 (max 4 per pass) after pullChanges and finishes remaining work on the next pass", async () => {
    const ids = Array.from({ length: 110 }, (_, i) => `chk-synth-${String(i + 1).padStart(3, "0")}`);
    const boot = makeBootstrap(2);
    const callOrder: string[] = [];
    let inFlight = 0;
    let maxConcurrent = 0;

    mock.saved = {
      ...emptyState(),
      bootstrap: makeBootstrap(1),
      records: [makeArrival(), ...ids.map((id) => makePrivateCheck(id, { labor_association: makeAssociation({ access_version: 1 }) }))],
      changes: { cursor: { [PERSONAL_SPACE]: 10, [FAMILY_SPACE]: 5 }, access: { [PERSONAL_SPACE]: 1, [FAMILY_SPACE]: 1 } },
    };
    mock.api = baseApi(() => boot, {
      changes: vi.fn(async () => {
        callOrder.push("changes");
        return {
          spaces: [
            { id: PERSONAL_SPACE, generation: 1, access_version: 1, cursor: 10, has_more: false, reset: false, items: [] },
            { id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 5, has_more: false, reset: false, items: [] },
          ],
          cursor: { [PERSONAL_SPACE]: 10, [FAMILY_SPACE]: 5 },
          has_more: false,
          removed_space_ids: [],
        };
      }),
      refreshLaborLinks: vi.fn(async (batchIds: readonly string[], gen: number) => {
        expect(gen).toBe(1);
        callOrder.push(`refresh:${batchIds.length}`);
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return {
          records: batchIds.map((id) => makePrivateCheck(id, { labor_association: makeAssociation({ access_version: 2 }) })),
          goneIds: [],
        };
      }),
    });

    await mount();

    // First sync pass runs after mount: pullChanges first, then exactly 4 sequential batches of 25 = 100.
    expect(maxConcurrent).toBe(1);
    expect(callOrder).toEqual([
      "changes",
      `refresh:${LABOR_LINK_REFRESH_BATCH_SIZE}`,
      `refresh:${LABOR_LINK_REFRESH_BATCH_SIZE}`,
      `refresh:${LABOR_LINK_REFRESH_BATCH_SIZE}`,
      `refresh:${LABOR_LINK_REFRESH_BATCH_SIZE}`,
    ]);
    expect(mock.api.refreshLaborLinks).toHaveBeenCalledTimes(LABOR_LINK_REFRESH_MAX_BATCHES_PER_PASS);
    expect(baby.state.laborLinkRefresh?.record_ids).toHaveLength(10);

    // Next sync pass drains the final 10.
    await act(async () => {
      await baby.sync();
      await settle();
    });
    expect(mock.api.refreshLaborLinks).toHaveBeenCalledTimes(LABOR_LINK_REFRESH_MAX_BATCHES_PER_PASS + 1);
    expect(mock.api.refreshLaborLinks.mock.calls[4][0]).toHaveLength(10);
    expect(baby.state.laborLinkRefresh).toBeUndefined();
    expect(baby.state.records.filter((r) => r.labor_association?.access_version === 2)).toHaveLength(110);

    // Identifiers never leak into text backups.
    const backup = JSON.stringify(backupState(baby.state));
    expect(backup).not.toContain("labor_association");
    expect(backup).not.toContain("laborLinkRefresh");
    expect(backup).not.toContain("laborGrantFloor");
  });

  it("skips refresh while labor_links_available is unavailable or while /changes is paging", async () => {
    let boot = makeBootstrap(2, { labor_links_available: false });
    mock.saved = {
      ...emptyState(),
      bootstrap: makeBootstrap(1),
      records: [makeArrival(), makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 1 }) })],
    };
    mock.api = baseApi(() => boot);
    await mount();

    expect(mock.api.refreshLaborLinks).not.toHaveBeenCalled();
    expect(baby.state.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1"]);

    // Enable capability, but /changes reports active paging (has_more: true) -> still skips refresh.
    boot = makeBootstrap(2, { labor_links_available: true });
    mock.api.changes.mockImplementationOnce(async () => ({
      spaces: [{ id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 6, has_more: true, reset: false, items: [] }],
      cursor: { [PERSONAL_SPACE]: 10, [FAMILY_SPACE]: 6 },
      has_more: true,
      removed_space_ids: [],
    }));
    // Second page stalls with same changes so pullChanges exits with changes.more === true.
    mock.api.changes.mockImplementationOnce(async () => ({
      spaces: [{ id: FAMILY_SPACE, generation: 2, access_version: 2, cursor: 6, has_more: true, reset: false, items: [] }],
      cursor: { [PERSONAL_SPACE]: 10, [FAMILY_SPACE]: 6 },
      has_more: true,
      removed_space_ids: [],
    }));
    await act(async () => {
      await baby.sync();
      await settle();
    });
    expect(mock.api.refreshLaborLinks).not.toHaveBeenCalled();
    expect(baby.state.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1"]);
  });

  it("retains stale grant floor via commit, stops further batches, and restores once a later bootstrap catches up", async () => {
    let boot = makeBootstrap(2);
    mock.saved = {
      ...emptyState(),
      bootstrap: makeBootstrap(1),
      records: [makeArrival(), makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 1 }) })],
    };
    mock.api = baseApi(() => boot, {
      refreshLaborLinks: vi.fn(async (ids: readonly string[]) => ({
        records: ids.map((id) => makePrivateCheck(id, { labor_association: makeAssociation({ access_version: 3, revision: 2 }) })),
        goneIds: [],
      })),
    });

    await mount();
    // Stale reply at access_version 3 while bootstrap is at 2: floor is retained, link not applied yet, loop stops after 1 call.
    expect(mock.api.refreshLaborLinks).toHaveBeenCalledTimes(1);
    expect(baby.state.laborGrantFloor?.[FAMILY_SPACE]).toEqual({ generation: 2, version: 3 });
    expect(baby.state.records.find((r) => r.id === "chk-synth-1")?.labor_association).toBeUndefined();
    expect(baby.state.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1"]);

    // Next sync pass brings bootstrap up to access_version 3 -> floor clears and link restores.
    boot = makeBootstrap(3);
    await act(async () => {
      await baby.sync();
      await settle();
    });
    expect(mock.api.refreshLaborLinks).toHaveBeenCalledTimes(2);
    expect(baby.state.laborGrantFloor).toBeUndefined();
    expect(baby.state.records.find((r) => r.id === "chk-synth-1")?.labor_association?.access_version).toBe(3);
    expect(baby.state.laborLinkRefresh).toBeUndefined();
  });

  it("preserves queued work across 409 and 503 failures for a later bootstrap without surfacing an error", async () => {
    const boot = makeBootstrap(2);
    mock.saved = {
      ...emptyState(),
      bootstrap: makeBootstrap(1),
      records: [makeArrival(), makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 1 }) })],
    };
    mock.api = baseApi(() => boot, {
      refreshLaborLinks: vi
        .fn()
        .mockRejectedValueOnce(new ApiError("Baby data changed; refresh before reading", 409))
        .mockRejectedValueOnce(new ApiError("Baby labor link refresh is temporarily unavailable", 503))
        .mockResolvedValueOnce({
          records: [makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 2 }) })],
          goneIds: [],
        }),
    });

    await mount();
    expect(baby.error).toBe("");
    expect(baby.state.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1"]);

    await act(async () => {
      await baby.sync();
      await settle();
    });
    expect(baby.error).toBe("");
    expect(baby.state.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1"]);

    await act(async () => {
      await baby.sync();
      await settle();
    });
    expect(baby.state.laborLinkRefresh).toBeUndefined();
    expect(baby.state.records.find((r) => r.id === "chk-synth-1")?.labor_association?.access_version).toBe(2);
  });

  it("waits for a successful terminal pull and a matching original revision before settling", async () => {
    const id = "chk-synth-1";
    const boot = makeBootstrap(2);
    mock.saved = {
      ...emptyState(), bootstrap: makeBootstrap(1),
      records: [makeArrival(), makePrivateCheck(id, { labor_association: makeAssociation({ access_version: 1 }) })],
    };
    mock.api = baseApi(() => boot);
    mock.api.changes.mockRejectedValueOnce(new ApiError("Unavailable", 503));
    mock.api.refreshLaborLinks.mockResolvedValueOnce({
      records: [makePrivateCheck(id, { revision: 2, labor_association: makeAssociation() })], goneIds: [],
    });
    await mount();
    expect(mock.api.refreshLaborLinks).not.toHaveBeenCalled();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.refreshLaborLinks).toHaveBeenCalledTimes(1);
    expect(baby.state.laborLinkRefresh?.record_ids).toEqual([id]);
    expect(baby.state.records.find((r) => r.id === id)?.labor_association).toBeUndefined();
    const page = await baseApi(() => boot).changes();
    mock.api.changes.mockResolvedValueOnce({
      ...page, spaces: [{ ...page.spaces[0], cursor: 11, items: [
        { ...makePrivateCheck(id, { revision: 2 }), entity: "record", seq: 11 },
      ] }, page.spaces[1]], cursor: { ...page.cursor, [PERSONAL_SPACE]: 11 },
    });
    mock.api.refreshLaborLinks.mockResolvedValueOnce({
      records: [makePrivateCheck(id, { revision: 2, labor_association: makeAssociation() })], goneIds: [],
    });
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.records.find((r) => r.id === id)?.labor_association).toEqual(makeAssociation());
    expect(baby.state.laborLinkRefresh).toBeUndefined();
  });

  it("avoids repeating deferred IDs, stops on no progress, and discards replies if lease changes in flight", async () => {
    const boot = makeBootstrap(2);
    mock.saved = {
      ...emptyState(),
      bootstrap: makeBootstrap(1),
      records: [
        makeArrival(),
        makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 1 }) }),
        makePrivateCheck("chk-synth-2", { labor_association: makeAssociation({ access_version: 1 }) }),
      ],
    };

    // Case 1: no-progress reply (stale revision for both) stops immediately without repeating in the same pass.
    mock.api = baseApi(() => boot, {
      refreshLaborLinks: vi.fn(async () => ({
        records: [
          makePrivateCheck("chk-synth-1", { revision: 0, labor_association: makeAssociation({ access_version: 2 }) }),
          makePrivateCheck("chk-synth-2", { revision: 0, labor_association: makeAssociation({ access_version: 2 }) }),
        ],
        goneIds: [],
      })),
    });
    await mount();
    expect(mock.api.refreshLaborLinks).toHaveBeenCalledTimes(1);

    expect(baby.state.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1", "chk-synth-2"]);

    // Case 2: lease change while in flight discards reply cleanly.
    mock.api.refreshLaborLinks.mockReset().mockImplementation(async (ids: readonly string[]) => {
      mock.lease += 1;
      return {
        records: ids.map((id) => makePrivateCheck(id, { labor_association: makeAssociation({ access_version: 2 }) })),
        goneIds: [],
      };
    });
    await act(async () => {
      await baby.sync();
      await settle();
    });
    expect(baby.state.records.find((r) => r.id === "chk-synth-1")?.labor_association).toBeUndefined();
    expect(baby.state.laborLinkRefresh?.record_ids).toEqual(["chk-synth-1", "chk-synth-2"]);
  });

  it("recovers after grant churn when a same-parent access_version bump follows an association-free reply", async () => {
    let boot = makeBootstrap(2);
    mock.saved = {
      ...emptyState(),
      bootstrap: makeBootstrap(1),
      records: [makeArrival(), makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 1 }) })],
    };
    mock.api = baseApi(() => boot, {
      refreshLaborLinks: vi
        .fn()
        // At v2, server returns association-free reply.
        .mockResolvedValueOnce({ records: [makePrivateCheck("chk-synth-1")], goneIds: [] })
        // After same-parent version bump to v3, server authorizes the link.
        .mockResolvedValueOnce({
          records: [makePrivateCheck("chk-synth-1", { labor_association: makeAssociation({ access_version: 3, revision: 2 }) })],
          goneIds: [],
        }),
    });

    await mount();
    expect(mock.api.refreshLaborLinks).toHaveBeenCalledTimes(1);
    expect(baby.state.laborLinkRefresh).toBeUndefined();
    expect(baby.state.records.find((r) => r.id === "chk-synth-1")?.labor_association).toBeUndefined();

    // Same-parent access_version bump v2 -> v3 re-queues and restores the link.
    boot = makeBootstrap(3);
    await act(async () => {
      await baby.sync();
      await settle();
    });
    expect(mock.api.refreshLaborLinks).toHaveBeenCalledTimes(2);
    expect(baby.state.records.find((r) => r.id === "chk-synth-1")?.labor_association?.access_version).toBe(3);
    expect(baby.state.laborLinkRefresh).toBeUndefined();
  });
});
