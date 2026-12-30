import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import legacy from "./fixtures/legacy-family-39-40.json";
import { emptyState, lockedStorage, messageFor, optimisticRecord, unlockDeviceMessage, type BabyRecord, type DeviceState, type Mutation, type RecordPage } from "./models";
const mock = vi.hoisted(() => ({
  api: {} as any,
  saved: null as DeviceState | null,
  state: null as DeviceState | null,
  user: "user",
  lease: 1,
  foreground: null as null | ((status: string) => void),
  reconcile: vi.fn(),
  clear: vi.fn(),
  clearShares: vi.fn(),
  signOut: vi.fn(),
  revoke: vi.fn(async () => undefined),
  cleanupOwner: null as string | null,
  readCleanup: vi.fn(),
  identityWrite: vi.fn(async (_: unknown) => undefined),
  identityRead: vi.fn(async (): Promise<unknown> => null),
  failWrites: false,
  failNextWrite: null as Error | null,
  /** Every device-vault write fails with this until cleared, like a phone that stays locked. Counts the attempts. */
  lockedVault: null as Error | null,
  lockedWrites: 0,
  beforeWrite: undefined as ((state: DeviceState) => Promise<void>) | undefined,
  alert: vi.fn(),
  scheduled: [] as unknown[],
  copies: vi.fn(async () => undefined),
  cancelCopy: vi.fn(async () => undefined),
  pushEnsure: vi.fn(async () => true),
  pushEnd: vi.fn(async () => undefined),
  pushForget: vi.fn(),
}));
// The account clears its photo caches when it closes (lib/photo-cache.ts).
vi.mock("expo-image", () => ({ Image: {} }));
vi.mock("react-native", () => ({
  Alert: { alert: (...args: unknown[]) => mock.alert(...args) },
  Platform: { OS: "ios" },
  AppState: {
    currentState: "active",
    addEventListener: (_: string, fn: (s: string) => void) => {
      mock.foreground = fn;
      return { remove() {} };
    },
  },
}));
vi.mock("@clerk/expo", () => ({
  useAuth: () => ({ userId: mock.user, sessionId: `session-${mock.user}`, getToken: async () => "token" }),
  useClerk: () => ({
    signOut: mock.signOut,
    get session() { return { id: `session-${mock.user}`, user: { id: mock.user } }; },
  }),
}));
vi.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "when-unlocked-this-device-only",
  getItemAsync: async (key: string) => key.endsWith(".cleanup") ? mock.readCleanup() : null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
vi.mock("expo-crypto", () => ({ randomUUID: vi.fn(() => "uuid") }));
const network = vi.hoisted(() => ({ listener: undefined as ((state: { isConnected: boolean; isInternetReachable: boolean }) => void) | undefined }));
vi.mock("@react-native-community/netinfo", () => ({ default: { addEventListener: (listener: typeof network.listener) => { network.listener = listener; return () => {}; } } }));
vi.mock("./config", () => ({ configuration: { clerkEnvironment: "test", clerkKey: "test", apiBase: "test" } }));
vi.mock("./api", async (original) => ({ ...(await original<object>()), createBabyApi: () => mock.api }));
vi.mock("./vault", async (original) => ({
  ...(await original<typeof import("./vault")>()),
  storageKey: () => "key",
  createVault: () => ({ write: async (value: unknown) => { await mock.identityWrite(value); }, read: async () => mock.identityRead(), clear: async () => {}, retire() {} }),
}));
vi.mock("./device-vault", () => ({
  createDeviceVault: () => ({
    read: async () => mock.saved,
    write: async (s: DeviceState) => {
      if (mock.lockedVault) {
        mock.lockedWrites++;
        throw mock.lockedVault;
      }
      if (mock.failNextWrite) {
        const failure = mock.failNextWrite;
        mock.failNextWrite = null;
        throw failure;
      }
      if (mock.failWrites) throw Error("Device storage unavailable");
      if (mock.beforeWrite) await mock.beforeWrite(s);
      mock.state = s;
    },
    clear: async () => {},
    retire() {},
  }),
}));
vi.mock("../modules/hafa-baby-share/src", () => ({ clearPendingShares: (...args: unknown[]) => mock.clearShares(...args) }));
const care = vi.hoisted(() => ({ order: [] as string[], publish: vi.fn<(state: DeviceState, rows: BabyRecord[], owner: string, alive: () => boolean, confirmedAt: Date | null) => Promise<void>>(async () => {}),
  beginLeaveBackgroundTask: vi.fn(async () => "background-task"),
  endLeaveBackgroundTask: vi.fn(async (_id: string | null) => {}),
  flush: vi.fn(async (_online?: boolean, _owner?: string) => null), clear: vi.fn(async () => {}), erase: vi.fn(async () => {}),
  adopt: vi.fn(async (_owner: string) => {}), activities: vi.fn(async (_state: DeviceState, _rows: BabyRecord[], _owner: string) => true),
  visibleFeeds: (_state: unknown, rows: unknown) => rows, stopped: vi.fn((_recordId: string) => false) }));
vi.mock("./care-widget", () => ({ createCareWidget: () => care }));
vi.mock("./files", () => ({ wipeDictation: vi.fn(async () => undefined), clearFiles: vi.fn(async () => {}), removeLocal: vi.fn(async () => {}), uploadFile: vi.fn() }));
vi.mock("./reminders", () => ({
  clearReminders: (...args: unknown[]) => mock.clear(...args),
  reconcileReminders: (...args: unknown[]) => mock.reconcile(...args),
  reconcileCopies: (owner: string, copies: unknown[]) => (mock.copies as (...args: unknown[]) => Promise<void>)(owner, copies),
  cancelCopy: (owner: string, identity: string) => (mock.cancelCopy as (...args: unknown[]) => Promise<void>)(owner, identity),
  scheduledNotifications: async () => mock.scheduled,
}));

vi.mock("./share-session-state", () => ({ revokeShareSession: mock.revoke }));
vi.mock("./push-native", () => ({ nativePushDevice: () => ({ ensure: mock.pushEnsure, end: mock.pushEnd, installation: async () => "install-1", forget: mock.pushForget }) }));
import { BabyProvider, useBaby } from "./context";
import { ApiError, MovedError } from "./api";
import { vaultProblem } from "./vault";
import { notSentMessage, retryMutation, withoutFamily } from "./outbox";
import { unavailableMessage } from "./spaces";
import { clearFiles, uploadFile, removeLocal } from "./files";
import { runningFeed } from "./feed-reducer";
import { endFeedAt, switchFeed } from "./running-feed";
import { AppState } from "react-native";
import { amendCare, careWrite, deleteAnyway, logCare, queueSleepEnds, keepChanged, removeCare, takeBack, undoDelete, withNewEnd } from "./quick-care";
import { withTimerEnd } from "./contractions";
import { addMutation, changedEndNotice, noticeTitle, refusedEndNotice, replaceRecord } from "./outbox";
import { parentsVisitLine } from "./visits";
import { withoutWaitingPaper } from "./visit-papers";
import { endSetKnows, withSessionAction } from "./session-actions";
import type { SessionAction } from "./models";
import { removePhotos, undoRemoval } from "./album";
import { rememberAttachmentType } from "./concerns";
import { rememberPickedAsset, uploadAsset, uploadDigest } from "./upload-digests";
import { reminderNotificationData } from "./notification-route";
import { routineSchedule } from "./routine-report";
import { goingHomeWrite, hepBWrite } from "./birth-sync";
import * as Crypto from "expo-crypto";
let baby!: ReturnType<typeof useBaby>, renderer: ReactTestRenderer | undefined;
function Probe() {
  baby = useBaby();
  return null;
}
it("retries initial records loading quietly before starting routine sync", async () => {
  mock.api.records.mockRejectedValueOnce(new ApiError("Temporary service failure", 503));
  await mount();
  expect(baby.error).toBe("");
  await act(async () => { await vi.advanceTimersByTimeAsync(300); await settle(); });
  expect(baby.error).toBe(""); expect(baby.state.bootstrap).toEqual(bootstrap);
  expect(mock.api.records.mock.calls.filter(([filters]: any[]) => !filters.kind)).toHaveLength(2);
});
describe("opening with the Keychain failing (F4 review)", () => {
  const raw = () => Error("Call to function 'ExpoSecureStore.getValueWithKeyAsync' has been rejected.\n→ Caused by: User interaction is not allowed.");
  it("says the plain words when the unfinished sign-out mark can't be read", async () => {
    mock.readCleanup.mockImplementation(async () => { throw raw(); });
    await mount();
    expect(baby.error).toBe(vaultProblem);
    expect(baby.owner).toBe("");
  });
  it("says the plain words when a fresh identity can't be kept, and never opens an older one kept before", async () => {
    mock.identityWrite.mockImplementation(async () => { throw raw(); });
    mock.identityRead.mockImplementation(async () => ({ id: "someone-before" }));
    await mount();
    expect(baby.error).toBe(vaultProblem);
    expect(mock.identityRead).not.toHaveBeenCalled();
    expect(baby.owner).toBe("");
  });
  it("opens offline with the identity kept before, and says the plain words when that can't be read", async () => {
    mock.api.identity = vi.fn(async () => { throw new ApiError("Could not connect. You’re offline.", 0); });
    mock.identityRead.mockImplementation(async () => ({ id: "owner" }));
    mock.saved = { ...emptyState(), bootstrap } as unknown as DeviceState;
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); await settle(); });
    expect(baby.owner).toBe("owner");
    expect(mock.identityWrite).not.toHaveBeenCalled();
    await act(async () => renderer!.unmount());
    renderer = undefined;
    mock.identityRead.mockImplementation(async () => { throw raw(); });
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); await settle(); });
    expect(baby.error).toBe(vaultProblem);
  });
});
it("opening with no connection reads as offline, not as a sync problem", async () => {
  const offline = () => new ApiError("Could not connect. You’re offline.", 0);
  mock.api.bootstrap = vi.fn(async () => { throw offline(); });
  mock.saved = { ...emptyState(), bootstrap } as unknown as DeviceState;
  await mount();
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); await settle(); });
  expect(baby.error).toContain("Could not connect");
  expect(baby.unreachable).toBe(true);
});
// #1335's review: away from the app, a routine restore that meets the phone's lock says nothing, but the API refusing it
// does, even when its words ("don't have permission") read like a locked file's.
it.each([
  ["the API's refusal is said", () => new ApiError("You don’t have permission to see these routines.", 403), "You don’t have permission to see these routines."],
  ["a locked file says nothing", () => Object.assign(Error("You don’t have permission to view it."), { code: "NSCocoaErrorDomain 257" }), ""],
])("restoring routines away from the app: %s", async (_label, failure, said) => {
  await mount();
  await act(async () => { await vi.advanceTimersByTimeAsync(300); await settle(); });
  expect(baby.error).toBe("");
  const app = AppState as { currentState: string };
  onTestFinished(() => { app.currentState = "active"; });
  mock.api.records.mockImplementation(async (filters: { kind?: string }) => { if (filters.kind === "routine") throw failure(); return page([]); });
  // On the way out (a pass in the background proper doesn't start): not in front, so the lock's rule applies.
  app.currentState = "inactive";
  const before = mock.api.records.mock.calls.length;
  await act(async () => { await baby.sync(); await settle(); });
  expect(mock.api.records.mock.calls.slice(before).some(([filters]: any[]) => filters.kind === "routine")).toBe(true);
  expect(baby.error).toBe(said);
});
function row(id: string, enabled = true, revision = 1): BabyRecord {
  return {
    ...optimisticRecord({
      id,
      kind: "routine",
      title: id,
      body: "",
      child_id: null,
      occurred_at: "2026-10-20T00:00:00Z",
      data: { enabled, reminder_at: "2027-01-01T10:00:00Z" },
    }),
    revision,
  };
}
const bootstrap = {
  generation: 1,
  children: [],
  ai_available: false,
  profile: { display_name: "", timezone: "UTC", ai_consent: false },
};
const page = (items: BabyRecord[], total = items.length, has_more = false): RecordPage => ({ items, total, has_more });
const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
async function mount() {
  await act(async () => {
    renderer = create(React.createElement(BabyProvider, null, React.createElement(Probe)));
    await settle();
  });
}
describe("a visit paper taken off while it's on its way (#995)", () => {
  const visit = { ...optimisticRecord({ id: "visit", kind: "event", title: "Checkup", body: "", child_id: null, occurred_at: "2026-12-01T00:00:00.000Z", data: { category: "appointment", attachment_ids: ["kept"] } }), revision: 2 },
    file = (id: string) => ({ id, uri: `file:///${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg" }),
    change = { id: "m1", generation: 1, type: "save" as const, record: visit, files: [file("a"), file("b")] },
    takeOff = (id: string) => baby.commit((s) => withoutWaitingPaper(s, "visit", id)),
    sent = () => mock.api.save.mock.calls.map(([r]: any[]) => r.data.attachment_ids);
  beforeEach(() => {
    mock.api = { bootstrap: vi.fn(async () => bootstrap), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined,
      save: vi.fn(async (r: BabyRecord) => ({ ...r, revision: (r.revision ?? 0) + 1 })), releaseAttachment: vi.fn(async () => undefined) };
    vi.mocked(uploadFile).mockReset().mockImplementation(async (_: unknown, f: { id: string }) => ({ id: `server-${f.id}` }) as never);
  });
  it("stays off when taken off while it uploads, and its copy on the server is let go (#996)", async () => {
    vi.mocked(uploadFile).mockImplementationOnce(async () => { await takeOff("a"); return { id: "server-a" } as never; });
    mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [change] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(sent()).toEqual([["kept", "server-b"]]);
    expect(baby.state.outbox).toEqual([]);
    expect(mock.api.releaseAttachment.mock.calls.map(([id]: any[]) => id)).toEqual(["server-a"]);
    expect(baby.state.fileReleases ?? []).toEqual([]);
  });
  it("doesn't fail the save for a paper taken off while its own upload failed (#996)", async () => {
    vi.mocked(uploadFile).mockImplementation(async (_: unknown, f: { id: string }) => {
      if (f.id !== "b") return { id: `server-${f.id}` } as never;
      await takeOff("b");
      throw Error("Choose a file smaller than 25 MB.");
    });
    mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [change] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(sent()).toEqual([["kept", "server-a"]]);
    expect(baby.state.outbox).toEqual([]);
  });
  it("doesn't upload one taken off while earlier ones uploaded, so it can't fail the save (#996)", async () => {
    // Two go at once, so the third is the one still waiting its turn.
    vi.mocked(uploadFile).mockImplementationOnce(async () => { await takeOff("c"); return { id: "server-a" } as never; });
    mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [{ ...change, files: [file("a"), file("b"), file("c")] }] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(vi.mocked(uploadFile).mock.calls.map(([, f]: any[]) => f.id)).toEqual(["a", "b"]);
    expect(sent()).toEqual([["kept", "server-a", "server-b"]]);
    expect(baby.state.outbox).toEqual([]);
  });
  it("uploads two at a time, and saves them in the order she added them whichever lands first", async () => {
    const landing: (() => void)[] = [], going: string[] = [];
    let most = 0;
    vi.mocked(uploadFile).mockImplementation(async (_: unknown, f: { id: string }) => {
      going.push(f.id);
      most = Math.max(most, going.length);
      await new Promise<void>((resolve) => landing.push(resolve));
      going.splice(going.indexOf(f.id), 1);
      return { id: `server-${f.id}` } as never;
    });
    mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [{ ...change, files: ["a", "b", "c", "d"].map(file) }] } as unknown as DeviceState;
    await mount();
    let syncing!: Promise<void>;
    await act(async () => { syncing = baby.sync(); await settle(); });
    expect(going).toEqual(["a", "b"]);
    // The second lands first: the third starts, and the second is kept on its own.
    await act(async () => { landing[1](); await settle(); });
    expect(going).toEqual(["a", "c"]);
    expect(baby.state.fileUploads).toEqual({ b: "server-b" });
    await act(async () => { for (let i = 0; i < 6; i++) { landing.forEach((land) => land()); await settle(); } await syncing; await settle(); });
    expect(most).toBe(2);
    expect(sent()).toEqual([["kept", "server-a", "server-b", "server-c", "server-d"]]);
    expect(baby.state.outbox).toEqual([]);
  });
  it("keeps a photo for manual retry when space must be freed", async () => {
    const record = { ...visit, kind: "journal", data: { moment: true }, revision: 0 };
    vi.mocked(uploadFile).mockRejectedValue(new ApiError("Free up space", 429, false, undefined, "baby_storage_full"));
    mock.saved = { ...emptyState(), bootstrap, outbox: [{ ...change, record, files: [file("a")] }] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.outbox[0]).toMatchObject({ error: "Free up space", files: [file("a")] });
  });
  describe("a new diaper whose photos hit an upload limit", () => {
    const diaper = (id: string, revision = 0) => ({ ...visit, id, kind: "diaper" as const, title: "Diaper", data: { type: "dirty" }, revision });
    it.each([
      ["baby_storage_full", "Baby file storage is full. Free up space and retry, or send the details without photos."],
      ["baby_daily_files", "Today’s photo limit is reached. You can retry tomorrow or send the details without photos."],
    ])("stops only the new diaper with photos on %s, and says what Send without photos does", async (code, words) => {
      vi.mocked(uploadFile).mockRejectedValue(new ApiError("Refused", 429, false, undefined, code));
      const moment = { ...visit, id: "moment", kind: "journal", data: { moment: true }, revision: 0 };
      mock.saved = { ...emptyState(), bootstrap, outbox: [
        { ...change, id: "new", record: diaper("new"), files: [file("a")] },
        { ...change, id: "edit", record: diaper("edit", 3), files: [file("b")] },
        { ...change, id: "moment", record: moment, files: [file("c")] },
      ] } as unknown as DeviceState;
      await mount();
      await act(async () => { await baby.sync(); await settle(); });
      const row = (id: string) => baby.state.outbox.find(m => m.id === id) as Extract<Mutation, { type: "save" }>;
      expect(row("new")).toMatchObject({ error: words, photo_limit: code, files: [file("a")], record: { id: "new", data: { type: "dirty" } } });
      expect(mock.api.save).not.toHaveBeenCalled();
      // An edit keeps the API's words, and a journal moment its own daily retry or manual stop.
      expect(row("edit")).toMatchObject({ error: "Refused" });
      expect(row("edit").photo_limit).toBeUndefined();
      expect(row("moment").photo_limit).toBeUndefined();
      if (code === "baby_daily_files") expect(row("moment")).toMatchObject({ attempts: 1, files: [file("c")] });
      else expect(row("moment")).toMatchObject({ error: "Refused", files: [file("c")] });
    });
    it("keeps a plain 429 without a limit code on the usual error, with no Send without photos", async () => {
      vi.mocked(uploadFile).mockRejectedValue(new ApiError("Slow down", 429));
      mock.saved = { ...emptyState(), bootstrap, outbox: [{ ...change, id: "new", record: diaper("new"), files: [file("a")], photo_limit: "baby_storage_full" }] } as unknown as DeviceState;
      await mount();
      await act(async () => { await baby.sync(); await settle(); });
      const row = baby.state.outbox[0] as Extract<Mutation, { type: "save" }>;
      expect(row.photo_limit).toBeUndefined();
      expect(row.error).not.toMatch(/without photos/);
      expect(mock.api.save).not.toHaveBeenCalled();
    });
    it("still sends the photos on a plain Retry once space is freed", async () => {
      vi.mocked(uploadFile).mockRejectedValue(new ApiError("Full", 429, false, undefined, "baby_storage_full"));
      mock.saved = { ...emptyState(), bootstrap, outbox: [{ ...change, id: "new", record: diaper("new"), files: [file("a")] }] } as unknown as DeviceState;
      await mount();
      await act(async () => { await baby.sync(); await settle(); });
      expect(baby.state.outbox[0]).toMatchObject({ photo_limit: "baby_storage_full" });
      vi.mocked(uploadFile).mockReset().mockImplementation(async (_: unknown, f: { id: string }) => ({ id: `server-${f.id}` }) as never);
      await act(async () => { await baby.commit(s => ({ ...s, outbox: s.outbox.map(retryMutation) })); });
      expect(baby.state.outbox[0]).toMatchObject({ error: undefined, photo_limit: undefined });
      await act(async () => { await baby.sync(); await settle(); });
      expect(mock.api.save).toHaveBeenCalledOnce();
      expect(mock.api.save.mock.calls[0][0]).toMatchObject({ id: "new", data: { type: "dirty", attachment_ids: ["server-a"] } });
      expect(baby.state.outbox).toEqual([]);
    });
  });
  it("pauses the other photo parts on one account quota response", async () => {
    const record = { ...visit, kind: "journal", data: { moment: true }, revision: 0 };
    vi.mocked(uploadFile).mockRejectedValue(new ApiError("Daily limit", 429, false, undefined, "baby_daily_files"));
    mock.saved = { ...emptyState(), bootstrap, outbox: ["a", "b", "c"].map(id => ({
      ...change, id, record: { ...record, id }, files: [file(id)],
    })) } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(baby.state.outbox).toHaveLength(3);
    expect(new Set(baby.state.outbox.map(m => "hold_until" in m && m.hold_until)).size).toBe(1);
  });
  it("retries a photo moment after the daily allowance without losing the local file", async () => {
    const record = { ...visit, kind: "journal", data: { moment: true }, revision: 0 };
    vi.mocked(uploadFile).mockRejectedValue(new ApiError("Allowance reached", 429));
    mock.saved = { ...emptyState(), bootstrap, outbox: [{ ...change, record, files: [file("a")] }] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.outbox[0]).toMatchObject({ attempts: 1, files: [file("a")] });
    expect(baby.state.outbox[0].error).toBeFalsy();
    vi.mocked(uploadFile).mockResolvedValue({ id: "server-a" } as never);
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); await baby.sync(); await settle(); });
    expect(sent()).toEqual([["server-a"]]);
  });
  it("sends one at a time when the API takes only one upload at once (429), and none goes twice", async () => {
    let going = 0;
    vi.mocked(uploadFile).mockImplementation(async (_: unknown, f: { id: string }) => {
      if (going) throw new ApiError("Please wait a moment before trying again.", 429);
      going++;
      await settle();
      going--;
      return { id: `server-${f.id}` } as never;
    });
    mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [{ ...change, files: ["a", "b", "c"].map(file) }] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(vi.mocked(uploadFile).mock.calls.map(([, f]: any[]) => f.id)).toEqual(["a", "b", "b", "c"]);
    expect(sent()).toEqual([["kept", "server-a", "server-b", "server-c"]]);
    expect(baby.state.outbox).toEqual([]);
  });
  it("sends one again when the API refuses it (429) after the one beside it already landed", async () => {
    let landedA!: () => void, refusals = 0;
    const aLanded = new Promise<void>((resolve) => { landedA = resolve; });
    vi.mocked(uploadFile).mockImplementation(async (_: unknown, f: { id: string }) => {
      if (f.id === "a") { landedA(); return { id: "server-a" } as never; }
      // The refusal comes only once the first has landed and been kept.
      await aLanded;
      await settle();
      if (!refusals++) throw new ApiError("Please wait a moment before trying again.", 429);
      return { id: `server-${f.id}` } as never;
    });
    mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [{ ...change, files: ["a", "b"].map(file) }] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(vi.mocked(uploadFile).mock.calls.map(([, f]: any[]) => f.id)).toEqual(["a", "b", "b"]);
    expect(sent()).toEqual([["kept", "server-a", "server-b"]]);
    expect(baby.state.outbox).toEqual([]);
  });
  it("keeps each upload that landed when another fails, and sends only the rest next time", async () => {
    vi.mocked(uploadFile).mockImplementation(async (_: unknown, f: { id: string }) => {
      if (f.id === "a") throw new ApiError("Håfa Baby could not upload this attachment. It is safe on this phone. Retry the upload later.", 503);
      return { id: `server-${f.id}` } as never;
    });
    mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [{ ...change, files: ["a", "b", "c"].map(file) }] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    // The second was already going and is kept; nothing new starts after the failure, and the save waits.
    expect(vi.mocked(uploadFile).mock.calls.map(([, f]: any[]) => f.id)).toEqual(["a", "b"]);
    expect(baby.state.fileUploads).toEqual({ b: "server-b" });
    expect(sent()).toEqual([]);
    vi.mocked(uploadFile).mockClear().mockImplementation(async (_: unknown, f: { id: string }) => ({ id: `server-${f.id}` }) as never);
    // Retry, as from Sync: only the one that didn't land goes up, and the one never started.
    await act(async () => { await baby.commit((s) => ({ ...s, outbox: s.outbox.map(retryMutation) })); await baby.sync(); await settle(); });
    expect(vi.mocked(uploadFile).mock.calls.map(([, f]: any[]) => f.id)).toEqual(["a", "c"]);
    expect(sent()).toEqual([["kept", "server-a", "server-b", "server-c"]]);
    expect(baby.state.outbox).toEqual([]);
  });
  it("notes each uploaded library photo's hash in memory by its saved id, so picking it again for this entry is caught (#1054)", async () => {
    mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [{ ...change, files: [{ ...file("a"), sha256: "sha-a" }, file("b")] }] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(sent()).toEqual([["kept", "server-a", "server-b"]]);
    expect(uploadDigest(baby, baby.state, "server-a")).toBe("sha-a");
    expect(uploadDigest(baby, baby.state, "server-b")).toBeUndefined();
  });
  it("notes the library's name for an uploaded photo picked on this phone, by its saved id, and sends it nowhere (F1)", async () => {
    mock.saved = { ...emptyState(), bootstrap, records: [visit] } as unknown as DeviceState;
    await mount();
    // Picked in the editor, then saved: the change waits with its files until it's sent.
    rememberPickedAsset(baby, baby.state, "a", "LIB-A/L0/001");
    await act(async () => { await baby.commit((s) => ({ ...s, outbox: [{ ...change, files: [{ ...file("a"), sha256: "sha-a" }, file("b")] }] } as DeviceState)); });
    await act(async () => { await baby.sync(); await settle(); });
    expect([uploadAsset(baby, baby.state, "server-a"), uploadDigest(baby, baby.state, "server-a"), uploadAsset(baby, baby.state, "server-b")]).toEqual(["LIB-A/L0/001", "sha-a", undefined]);
    expect(JSON.stringify([mock.api.save.mock.calls, vi.mocked(uploadFile).mock.calls, baby.state])).not.toContain("LIB-A");
  });
  it("comes off again when taken off while the visit's save is on its way", async () => {
    mock.api.save.mockImplementationOnce(async (r: BabyRecord) => { await takeOff("a"); return { ...r, revision: 3 }; });
    mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [change] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); await baby.sync(); await settle(); });
    expect(sent()).toEqual([["kept", "server-a", "server-b"], ["kept", "server-b"]]);
    expect(mock.api.save.mock.calls[1][0]).toMatchObject({ revision: 3 });
    expect(baby.state.outbox).toEqual([]);
  });
});
describe("changing every later date of a repeat", () => {
  const series = { ...optimisticRecord({ id: "class", kind: "event", title: "Class", body: "", child_id: null, occurred_at: "2026-11-02T00:00:00.000Z", data: { timezone: "Pacific/Guam", recurrence: { frequency: "weekly" } } }), revision: 4 },
    ended = { ...series, data: { ...series.data, recurrence: { frequency: "weekly", until: "2026-11-15" } } },
    next = { id: "next", kind: "event" as const, title: "New class", body: "", child_id: null, occurred_at: "2026-11-16T00:00:00.000Z", data: series.data },
    split = { id: "next", generation: 1, type: "event_split" as const, series: { id: "class", kind: "event" as const, title: "Class", body: "", child_id: null, occurred_at: series.occurred_at, data: ended.data, revision: 4 }, event: next, from_start: "2026-11-16T00:00:00.000Z", files: [] },
    answer = { series: { ...ended, revision: 5 }, event: { ...optimisticRecord(next), revision: 1 } },
    flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }),
    rows = () => baby.records.filter((row) => row.kind === "event").map((row) => [row.id, row.data.recurrence?.until ?? null]);
  beforeEach(() => {
    mock.api = { bootstrap: vi.fn(async () => bootstrap), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined,
      save: vi.fn(async () => { throw Error("Each part must not be saved alone"); }), splitEvent: vi.fn(async () => answer) };
    mock.saved = { ...emptyState(), bootstrap, records: [series], outbox: [split] } as unknown as DeviceState;
  });
  it("sends one request holding both parts", async () => {
    await mount(); await flush();
    expect(mock.api.save).not.toHaveBeenCalled();
    expect(mock.api.splitEvent).toHaveBeenCalledExactlyOnceWith("class", { revision: 4, from_start: "2026-11-16T00:00:00.000Z", event: next }, 1);
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records.find((row) => row.id === "class")).toMatchObject({ revision: 5 });
    expect(baby.state.records.find((row) => row.id === "next")).toMatchObject({ revision: 1, title: "New class" });
  });
  it("keeps both on the phone while there's no signal, and sends the same thing later", async () => {
    mock.api.splitEvent = vi.fn().mockRejectedValueOnce(new ApiError("Offline", 0)).mockResolvedValue(answer);
    await mount(); await flush();
    expect(baby.state.outbox.map((m) => m.id)).toEqual(["next"]);
    expect((baby.state.outbox[0] as any).error).toBeUndefined();
    expect(rows()).toEqual(expect.arrayContaining([["class", "2026-11-15"], ["next", null]]));
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.splitEvent.mock.calls[1]).toEqual(mock.api.splitEvent.mock.calls[0]);
    expect(baby.state.outbox).toEqual([]);
  });
  it("tries again by itself after a server error", async () => {
    mock.api.splitEvent = vi.fn().mockRejectedValueOnce(new ApiError("Busy", 503)).mockResolvedValue(answer);
    await mount(); await flush();
    expect(baby.state.outbox[0]).toMatchObject({ attempts: 1 });
    expect((baby.state.outbox[0] as any).error).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); await settle(); });
    await flush();
    expect(baby.state.outbox).toEqual([]);
  });
  it.each([[422, "You can keep up to 200 repeating events"], [409, "Changed"]])("loses nothing when it's refused with a %s, and discarding brings every date back", async (status, words) => {
    mock.api.splitEvent = vi.fn(async () => { throw new ApiError(words, status); });
    await mount(); await flush();
    expect(baby.state.outbox[0]).toMatchObject({ id: "next", conflict: status === 409 });
    expect((baby.state.outbox[0] as any).error).toBeTruthy();
    expect(mock.api.save).not.toHaveBeenCalled();
    expect(baby.state.records.find((row) => row.id === "class")!.data.recurrence!.until).toBeUndefined();
    await act(async () => { await baby.discardQueued("next"); await settle(); });
    expect(baby.state.outbox).toEqual([]);
    expect(rows()).toEqual([["class", null]]);
  });
  it("forgets a split that landed and was removed since, without stopping the queue", async () => {
    mock.api.splitEvent = vi.fn(async () => { throw new ApiError("Removed", 410); });
    await mount(); await flush();
    expect(baby.state.outbox).toEqual([]);
  });
  it("takes the answer when the old series has gone since", async () => {
    mock.api.splitEvent = vi.fn(async () => ({ ...answer, series: null }));
    await mount(); await flush();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records.map((row) => row.id)).toEqual(["next"]);
  });
});
describe("from the review of #543: when the queue meets a failure", () => {
  const dose = { ...optimisticRecord({ id: "dose", kind: "medicine", title: "Tylenol", body: "", child_id: "baby", occurred_at: "2026-11-04T02:00:00.000Z", data: {} }), revision: 1 },
    undo = { id: "undo", generation: 1, type: "delete" as const, record: dose },
    flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }),
    base = () => ({ bootstrap: vi.fn(async () => bootstrap), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined });
  it("15: tries an Undo again after a server error, and doesn't ask her about it", async () => {
    let calls = 0;
    mock.api = { ...base(), remove: vi.fn(async () => { if (!calls++) throw new ApiError("Down", 503); }) };
    mock.saved = { ...emptyState(), bootstrap, records: [dose], outbox: [undo] } as unknown as DeviceState;
    await mount(); await flush();
    expect(mock.api.remove).toHaveBeenCalledTimes(1);
    expect(baby.state.outbox[0]).toMatchObject({ id: "undo", attempts: 1 });
    expect((baby.state.outbox[0] as any).error).toBeUndefined();
    expect(baby.state.outbox[0]).toHaveProperty("hold_until");
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); await settle(); });
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.remove).toHaveBeenCalledTimes(2);
    expect(baby.state.outbox).toEqual([]);
  });
  it("16: lets go of a replayed save whose entry was removed elsewhere, and later doses still go", async () => {
    const write = (id: string) => ({ id: `m-${id}`, generation: 1, type: "save" as const, files: [], record: { id, kind: "medicine" as const, title: id, body: "", child_id: "baby", occurred_at: "2026-11-04T02:00:00.000Z", data: {} } });
    mock.api = { ...base(), save: vi.fn(async (value: any) => { if (value.id === "gone") throw new ApiError("Removed", 410); return { ...optimisticRecord(value), revision: 1 }; }) };
    mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [write("gone"), write("next")] } as unknown as DeviceState;
    await mount(); await flush();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records.map((row) => row.id)).toEqual(["next"]);
  });
  describe("a follow-up whose visit is gone or moved before it syncs (D3a)", () => {
    const followUp = { id: "m-follow", generation: 1, type: "save" as const, files: [], record: { id: "follow", kind: "event" as const, title: "Follow up: Checkup", body: "", child_id: null,
      occurred_at: "2026-11-04T00:00:00.000Z", data: { category: "reminder", all_day: true, from_visit: "visit" } } };
    const later = { ...followUp, id: "m-follow-2", record: { ...followUp.record, title: "Follow up: Checkup, again" } };
    it.each([["moved to the other space", new ApiError("Related", 422, false, "related_space")], ["deleted", new ApiError("Item unavailable", 404)]])(
      "goes again without the visit's link when its visit was %s, still a medical item, and the queue goes on", async (_, refusal) => {
        mock.api = { ...base(), save: vi.fn(async (value: any) => { if ("from_visit" in value.data) throw refusal; return { ...optimisticRecord(value), revision: 1 }; }) };
        mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [followUp, later] } as unknown as DeviceState;
        await mount(); await flush();
        expect(baby.state.outbox).toEqual([]);
        const sent = mock.api.save.mock.calls.filter(([value]: any) => !("from_visit" in value.data)).map(([value]: any) => value);
        expect(sent.map((value: any) => [value.title, value.data.medical_visit])).toEqual([["Follow up: Checkup", true], ["Follow up: Checkup, again", true]]);
      });
    it("keeps the link, and says so, for any other refusal", async () => {
      mock.api = { ...base(), save: vi.fn(async () => { throw new ApiError("Unprocessable", 422); }) };
      mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [followUp] } as unknown as DeviceState;
      await mount(); await flush();
      expect(baby.state.outbox.map((m) => (m as any).record.data.from_visit)).toEqual(["visit"]);
      expect(baby.state.outbox[0].error).toBeTruthy();
      expect(mock.api.save.mock.calls.every(([value]: any) => "from_visit" in value.data)).toBe(true);
    });
  });
  describe("a private visit note the API refuses", () => {
    const note = { id: "m-note", generation: 1, type: "save" as const, files: [], record: { id: "note", kind: "journal" as const, title: "Note", body: "words", child_id: null, occurred_at: "2026-11-04T02:00:00.000Z",
      data: { provenance: "clinician_instruction", just_me: true, own_event_id: "visit" } } };
    const later = { ...note, id: "m-later", record: { ...note.record, body: "more words" } };
    const kept = () => baby.state.outbox.map((m) => (m as any).record.data.own_event_id);
    it("goes again without her own visit link when that's what was refused, and the queue goes on", async () => {
      mock.api = { ...base(), save: vi.fn(async (value: any) => { if ("own_event_id" in value.data) throw new ApiError("Unprocessable", 422); return { ...optimisticRecord(value), revision: 1 }; }) };
      mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [note, later] } as unknown as DeviceState;
      await mount(); await flush();
      expect(baby.state.outbox).toEqual([]);
      expect(mock.api.save.mock.calls.filter(([value]: any) => !("own_event_id" in value.data)).map(([value]: any) => value.body)).toEqual(["words", "more words"]);
    });
    it("goes again without her own link for her numbers from a visit too, so a refused one never sticks (D3b review)", async () => {
      const bp = { ...note, id: "m-bp", record: { ...note.record, id: "bp", kind: "custom" as const, title: "118/76", body: "", data: { label: "Blood pressure", own_event_id: "visit" } } };
      mock.api = { ...base(), save: vi.fn(async (value: any) => { if ("own_event_id" in value.data) throw new ApiError("Unprocessable", 422); return { ...optimisticRecord(value), revision: 1 }; }) };
      mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [bp] } as unknown as DeviceState;
      await mount(); await flush();
      expect(baby.state.outbox).toEqual([]);
      expect(mock.api.save.mock.calls.at(-1)![0]).toMatchObject({ id: "bp", data: { label: "Blood pressure" } });
      expect("own_event_id" in mock.api.save.mock.calls.at(-1)![0].data).toBe(false);
    });
    it("keeps her link queued when the retry without it can't reach the API, so it goes once it can", async () => {
      mock.api = { ...base(), save: vi.fn(async (value: any) => { if ("own_event_id" in value.data) throw new ApiError("Unprocessable", 422); throw new ApiError("Offline", 0, true); }) };
      mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [note, later] } as unknown as DeviceState;
      await mount(); await flush();
      expect(kept()).toEqual(["visit", "visit"]);
      expect(baby.state.outbox[0].error).toBeFalsy();
    });
    it.each([["another refusal", new ApiError("Unprocessable", 422)], ["a related item in another space", new ApiError("Related", 422, false, "related_space")]])(
      "keeps her link when %s is the problem, and says so", async (_, refusal) => {
        mock.api = { ...base(), save: vi.fn(async () => { throw refusal; }) };
        mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [note, later] } as unknown as DeviceState;
        await mount(); await flush();
        expect(kept()).toEqual(["visit", "visit"]);
        expect(baby.state.outbox[0].error).toBeTruthy();
        // Tried without it at most once, and only in memory; never for a related-space refusal.
        const bare = mock.api.save.mock.calls.filter(([value]: any) => !("own_event_id" in value.data)).length;
        expect(bare).toBe(refusal.reason ? 0 : 1);
      });
  });

  it.each([true, false])("keeps a flagged offline vomit when its feed is gone (specific refusal: %s)", async gone => {
    const data = { type: "vomit" as const, size: "most" as const, bile: true, blood: true, feed_id: "undone-feed" };
    const record = optimisticRecord({ id: "vomit", kind: "spit_up", title: "Vomit", body: "", child_id: "baby", occurred_at: "2026-11-04T03:00:00Z", data });
    mock.saved = { ...emptyState(), bootstrap, outbox: [{ id: "m-vomit", type: "save", generation: 1, record, files: [] }] } as DeviceState;
    const save = vi.fn(async (value: BabyRecord) => {
      if (value.data.feed_id) throw new ApiError("Feed unavailable", 422, false, gone ? "spit_up_link" : undefined);
      return { ...optimisticRecord(value), revision: 1 };
    });
    mock.api = { ...base(), save };
    await mount(); await flush();
    if (gone) {
      expect(save.mock.calls.map(([value]) => value.data.feed_id ?? null)).toEqual(["undone-feed", null]);
      expect(baby.state.outbox).toEqual([]);
      expect(baby.state.records.find(row => row.id === "vomit")?.data).toMatchObject({ type: "vomit", size: "most", bile: true, blood: true });
    } else {
      expect(save).toHaveBeenCalledOnce();
      expect(baby.state.outbox[0]).toMatchObject({ record: { data }, error: expect.any(String) });
    }
  });

  describe("a feed from a bottle's leftover (#1291)", () => {
    const feed = (id: string, data: Record<string, unknown>, at = "2026-11-04T02:00:00.000Z") =>
      ({ id: `m-${id}`, generation: 1, type: "save" as const, files: [], record: { id, kind: "feeding" as const, title: "Feeding", body: "", child_id: "baby", occurred_at: at,
        data: { method: "bottle", amount: 30, unit: "ml", contents: "formula", ...data } } });
    const bottle = feed("bottle", { made: { amount: 60, unit: "ml" } }), leftover = feed("leftover", { from_bottle: "bottle" }, "2026-11-04T02:20:00.000Z"),
      again = { ...leftover, id: "m-leftover-2", record: { ...leftover.record, data: { ...leftover.record.data, amount: 20 } } };
    // The API as #1289 has it: a leftover's bottle must already be there, or it's refused with this one 422.
    const server = (refuse?: ApiError) => {
      const kept = new Set<string>();
      return { ...base(), save: vi.fn(async (value: any) => {
        if (value.data.from_bottle && !kept.has(value.data.from_bottle)) throw refuse ?? new ApiError("Choose a formula bottle for the same baby.", 422, false, "bottle_link");
        kept.add(value.id);
        return { ...optimisticRecord(value), revision: 1 };
      }) };
    };
    const sent = () => mock.api.save.mock.calls.map(([value]: any) => [value.id, value.data.from_bottle ?? null]);
    it("goes again without the bottle when its bottle is gone, and only for that refusal", async () => {
      // Any other refusal keeps the link, and says so.
      mock.api = server(new ApiError("Unprocessable", 422));
      mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [leftover] } as unknown as DeviceState;
      await mount(); await flush();
      expect(baby.state.outbox.map((m) => (m as any).record.data.from_bottle)).toEqual(["bottle"]);
      expect(baby.state.outbox[0].error).toBeTruthy();
      await act(async () => renderer!.unmount());
      // Its bottle deleted on the other phone before this synced: what she drank saves, with no link, and so does the queued edit.
      mock.api = server();
      mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [leftover, again] } as unknown as DeviceState;
      await mount(); await flush();
      expect(baby.state.outbox).toEqual([]);
      expect(sent()).toEqual([["leftover", "bottle"], ["leftover", null], ["leftover", null]]);
      expect(baby.state.records.find((row) => row.id === "leftover")!.data).not.toHaveProperty("from_bottle");
    });
    it("an edit whose new bottle is gone says so, and a later edit keeps the bottle it names", async () => {
      const kept = { ...feed("kept", {}).record, revision: 1 }, edit = { ...leftover, record: { ...leftover.record, revision: 1 } },
        later = { ...edit, id: "m-leftover-2", record: { ...edit.record, data: { ...edit.record.data, from_bottle: "kept" } } };
      mock.api = { ...base(), save: vi.fn(async (value: any) => {
        if (value.data.from_bottle === "bottle") throw new ApiError("Choose a formula bottle for the same baby.", 422, false, "bottle_link");
        return { ...optimisticRecord(value), revision: value.revision + 1 };
      }) };
      mock.saved = { ...emptyState(), bootstrap, records: [optimisticRecord(kept as any), optimisticRecord(edit.record as any)], outbox: [edit, later] } as unknown as DeviceState;
      await mount(); await flush();
      // Left out, the API would keep the bottle it was linked to before.
      expect(mock.api.save.mock.calls.map(([value]: any) => value.data.from_bottle)).toEqual(["bottle", null, "kept"]);
      expect(baby.state.outbox).toEqual([]);
    });
    it("a stopped feed from a bottle found to be the rest of another goes again as it was, then to that one", async () => {
      const middle = feed("middle", { from_bottle: "bottle" }), last = { ...feed("last", { from_bottle: "middle" }), error: "Amount is too large." };
      mock.api = { ...base(), save: vi.fn(async (value: any) => {
        if (value.data.from_bottle === "middle") throw new ApiError("Choose a formula bottle for the same baby.", 422, false, "bottle_link");
        return { ...optimisticRecord(value), revision: (value.revision ?? 0) + 1 };
      }) };
      mock.saved = { ...emptyState(), bootstrap, records: [optimisticRecord(bottle.record as any)], outbox: [last, middle] } as unknown as DeviceState;
      await mount(); await flush();
      expect(sent()).toEqual([["middle", "bottle"]]);
      // Unchanged, since the API may already have it: a create sent again with other details is a conflict.
      expect(baby.state.outbox).toMatchObject([{ id: "m-last", error: "Amount is too large.", record: { data: { from_bottle: "middle" } } }]);
      await act(async () => { await baby.commit((s: DeviceState) => ({ ...s, outbox: s.outbox.map((m) => ({ ...m, error: undefined }) as Mutation) })); await baby.sync(); await settle(); });
      expect(sent()).toEqual([["middle", "bottle"], ["last", "middle"], ["last", "bottle"]]);
      expect(baby.state.outbox).toEqual([]);
    });
    it.each([["held for its Undo", {}], ["backing off after a server error", { attempts: 1 }]])("waits for its bottle's save while that's %s, then goes after it with its link", async (_, extra) => {
      mock.api = server();
      const held = { ...bottle, ...extra, hold_until: new Date(Date.now() + 10_000).toISOString() };
      mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [held, leftover] } as unknown as DeviceState;
      await mount(); await flush();
      expect(mock.api.save).not.toHaveBeenCalled();
      expect(baby.state.outbox.map((m) => m.id)).toEqual(["m-bottle", "m-leftover"]);
      await act(async () => { await vi.advanceTimersByTimeAsync(11_000); await settle(); });
      await act(async () => { await baby.sync(); await settle(); });
      expect(sent()).toEqual([["bottle", null], ["leftover", "bottle"]]);
      expect(baby.state.outbox).toEqual([]);
    });
    it("keeps the feed without its link before resending it, so a lost reply settles on the next pass with no conflict", async () => {
      // The API as it checks a create's id first: the same content again settles, different content is a conflict.
      const stored = new Map<string, string>();
      let lose = true;
      mock.api = { ...base(), save: vi.fn(async (value: any) => {
        const content = JSON.stringify(value.data);
        if (stored.has(value.id)) {
          if (stored.get(value.id) !== content) throw new ApiError("This save identity was already used with different content", 409);
          return { ...optimisticRecord(value), revision: 1 };
        }
        if (value.data.from_bottle) throw new ApiError("Choose a formula bottle for the same baby.", 422, false, "bottle_link");
        stored.set(value.id, content);
        if (lose) { lose = false; throw new ApiError("Could not connect. You’re offline.", 0); }
        return { ...optimisticRecord(value), revision: 1 };
      }) };
      mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [leftover] } as unknown as DeviceState;
      await mount(); await flush();
      // Saved on the server, its reply lost: what's queued is already the feed without the link.
      expect(stored.has("leftover")).toBe(true);
      expect(baby.state.outbox.map((m) => (m as any).record.data)).toEqual([expect.not.objectContaining({ from_bottle: expect.anything() })]);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); await settle(); });
      await act(async () => { await baby.sync(); await settle(); });
      expect(baby.state.outbox).toEqual([]);
      expect(sent().at(-1)).toEqual(["leftover", null]);
    });
    it.each([["refused", { error: "Some details need review." }], ["in conflict", { conflict: true, error: "Changed" }], ["kept on this phone", { localOnly: true }], ["for a family she left", { space_id: "fam", left_space: "fam", error: "Not sent." }]])(
      "stops waiting once its bottle's save is %s: what she drank goes, without a link the API can't keep", async (_, stopped) => {
        mock.api = server();
        mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [{ ...bottle, ...stopped }, leftover] } as unknown as DeviceState;
        await mount(); await flush();
        expect(sent()).toEqual([["leftover", "bottle"], ["leftover", null]]);
        expect(baby.state.outbox.map((m) => m.id)).toEqual(["m-bottle"]);
      });
    it("stops waiting behind a later edit of a bottle whose save stopped, since that edit queues behind it for good", async () => {
      mock.api = server();
      const edit = { ...bottle, id: "m-bottle-2", record: { ...bottle.record, data: { ...bottle.record.data, amount: 40 } } };
      mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [{ ...bottle, error: "Some details need review." }, edit, leftover] } as unknown as DeviceState;
      await mount(); await flush();
      expect(sent()).toEqual([["leftover", "bottle"], ["leftover", null]]);
      expect(baby.state.outbox.map((m) => m.id)).toEqual(["m-bottle", "m-bottle-2"]);
    });
    it("shows the refusal of the feed without its bottle, not the bottle refusal that came first", async () => {
      mock.api = { ...base(), save: vi.fn(async (value: any) => {
        throw value.data.from_bottle ? new ApiError("Choose a formula bottle for the same baby.", 422, false, "bottle_link") : new ApiError("Amount is too large.", 422);
      }) };
      mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [leftover] } as unknown as DeviceState;
      await mount(); await flush();
      expect(sent()).toEqual([["leftover", "bottle"], ["leftover", null]]);
      expect(baby.state.outbox[0].error).toContain("Amount is too large.");
      expect((baby.state.outbox[0] as any).record.data).not.toHaveProperty("from_bottle");
    });
    it("Undo on the bottle never takes the leftover feed with it: that saves without its link", async () => {
      mock.api = server();
      const held = { ...bottle, hold_until: new Date(Date.now() + 10_000).toISOString() };
      mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [held, leftover] } as unknown as DeviceState;
      await mount(); await flush();
      let taken = false;
      await act(async () => { taken = await takeBack(baby, ["m-bottle"]); await settle(); });
      expect(taken).toBe(true);
      expect(baby.state.outbox.map((m) => m.id)).toEqual(["m-leftover"]);
      await act(async () => { await baby.sync(); await settle(); });
      expect(sent()).toEqual([["leftover", "bottle"], ["leftover", null]]);
      expect(baby.state.outbox).toEqual([]);
    });
  });
  describe("a caregiver's change to a parent's own visit, which the API refuses for good (Dec 10)", () => {
    const visit = { ...optimisticRecord({ id: "visit", kind: "event", title: "Kami's checkup", body: "", child_id: null, occurred_at: "2026-11-04T00:00:00.000Z",
      data: { timezone: "UTC", category: "appointment" } }), revision: 2 };
    const edit = { id: "m-edit", generation: 1, type: "save" as const, files: [], record: { ...visit, title: "Changed" } },
      again = { ...edit, id: "m-again", record: { ...visit, title: "Changed again" } },
      remove = { id: "m-delete", generation: 1, type: "delete" as const, record: visit },
      log = { id: "m-log", generation: 1, type: "save" as const, files: [], record: { id: "dose", kind: "medicine" as const, title: "Tylenol", body: "", child_id: "baby", occurred_at: "2026-11-04T02:00:00.000Z", data: {} } };
    const refusal = () => new ApiError("Only parents can change their own visits.", 403, false, "parents_visit");
    it("drops each refused change with who can change it, shows the visit as it is, and the queue goes on", async () => {
      // Any other refusal still waits for her, as before.
      const other = { ...edit, id: "m-other", record: { ...visit, id: "other", title: "Dinner" } };
      mock.api = { ...base(), save: vi.fn(async (value: any) => {
        if (value.id === "visit") throw refusal();
        if (value.id === "other") throw new ApiError("This action is unavailable. Check your account and AI permission.", 403);
        return { ...optimisticRecord(value), revision: 1 };
      }), remove: vi.fn(async () => { throw refusal(); }) };
      mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [edit, again, remove, log, other] } as unknown as DeviceState;
      await mount(); await flush();
      expect(baby.state.outbox).toMatchObject([{ id: "m-other", error: "This action is unavailable. Check your account and AI permission." }]);
      expect(baby.state.feedNotices).toEqual(["Only parents can change their own visits."]);
      expect(baby.state.records.find((row) => row.id === "visit")).toMatchObject({ title: "Kami's checkup", revision: 2 });
      expect(mock.api.save).toHaveBeenCalledWith(expect.objectContaining({ id: "dose" }), expect.anything());
      // The later edit and the delete were built on the refused one, so they went with it, unsent.
      expect(mock.api.save.mock.calls.filter(([value]: any) => value.id === "visit")).toHaveLength(1);
      expect(mock.api.remove).not.toHaveBeenCalled();
    });
    it("says so under one title, with the parents' names or without", () => {
      const named = parentsVisitLine({ spaces: [{ id: "fam", kind: "family", role: "caregiver", generation: 1, access_version: 1, parents: ["kami", "leon"] }], people: { kami: "Kami", leon: "Leon" } }, "fam");
      expect(named).toBe("Only Kami and Leon can change their own visits.");
      expect([named, parentsVisitLine(undefined)].map(noticeTitle)).toEqual(["Visit not changed", "Visit not changed"]);
    });
    it("drops a refused split with the edit made to its new dates, and the queue goes on", async () => {
      const split = { id: "m-split", generation: 1, type: "event_split" as const, files: [], from_start: "2026-11-06T00:00:00.000Z",
        series: { ...visit, data: { ...visit.data, recurrence: { frequency: "daily", until: "2026-11-05" } } },
        event: { ...visit, id: "later", occurred_at: "2026-11-06T00:00:00.000Z", revision: undefined } };
      const onLater = { id: "m-later", generation: 1, type: "save" as const, files: [], record: { ...split.event, title: "Moved" } };
      mock.api = { ...base(), splitEvent: vi.fn(async () => { throw refusal(); }),
        save: vi.fn(async (value: any) => ({ ...optimisticRecord(value), revision: 1 })) };
      mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [split, onLater, log] } as unknown as DeviceState;
      await mount(); await flush();
      expect(baby.state.outbox).toEqual([]);
      expect(mock.api.save.mock.calls.map(([value]: any) => value.id)).toEqual(["dose"]);
      expect(baby.state.feedNotices).toEqual(["Only parents can change their own visits."]);
    });
    it("lets go of the uploads only the refused change held, and keeps one a draft still holds", async () => {
      const paper = (id: string) => ({ id: `file-${id}`, uri: `file:///${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg", uploaded_id: `up-${id}` });
      const withPapers = { ...edit, files: [paper("a"), paper("b")] };
      const draft = { id: "note", kind: "journal", title: "", body: "words", child_id: null, occurred_at: "2026-11-04T02:00:00.000Z", data: {}, files: [paper("b")] };
      mock.api = { ...base(), record: vi.fn(async () => visit), save: vi.fn(async () => { throw refusal(); }), releaseAttachment: vi.fn(async () => undefined) };
      mock.saved = { ...emptyState(), bootstrap, records: [visit], outbox: [withPapers], drafts: { "new:journal": draft } } as unknown as DeviceState;
      await mount(); await flush();
      expect(baby.state.outbox).toEqual([]);
      expect(mock.api.releaseAttachment.mock.calls.map(([id]: any) => id)).toEqual(["up-a"]);
    });
  });

  it.each(["matching save", "different note", "newer revision"] as const)("checks a diaper retry conflict against the %s", async (scenario) => {
    const diaper = { ...optimisticRecord({
      id: "diaper", kind: "diaper", title: "Diaper", body: "", child_id: "baby",
      occurred_at: "2026-11-04T02:00:00.000Z", data: { type: "dirty" },
    }), revision: 1 };
    const colored = { ...diaper, data: { type: "dirty", color: "yellow" } } satisfies BabyRecord;
    const server = {
      ...colored,
      body: scenario === "different note" ? "Another parent’s note" : "",
      occurred_at: "2026-11-04T02:00:00+00:00",
      revision: scenario === "newer revision" ? 3 : 2,
    };
    const color = { id: "color", generation: 1, type: "save" as const, files: [], record: colored };
    const note = { ...color, id: "note", base: { after: [color.id] }, record: { ...colored, body: "Local note" } };
    mock.api = { ...base(), record: vi.fn(async () => server),
      save: vi.fn(async (value: BabyRecord) => ({ ...value, revision: 3 }))
        .mockRejectedValueOnce(new ApiError("This item changed on another device; reload before saving", 409)),
    };
    mock.saved = { ...emptyState(), bootstrap, records: [diaper], outbox: [color, note] } as DeviceState;
    await mount(); await flush();
    if (scenario === "matching save") {
      expect(mock.api.save).toHaveBeenNthCalledWith(2, expect.objectContaining({ revision: 2, body: "Local note" }), 1);
      expect(baby.state.outbox).toEqual([]);
    } else {
      expect(mock.api.save).toHaveBeenCalledTimes(1);
      expect(baby.state.outbox[0]).toMatchObject({ id: "color", conflict: true });
      expect(baby.state.outbox[1]).toMatchObject({ id: "note", record: { revision: 1 } });
    }
  });
  it.each([409, 410])("D4: the Birth record's own write of a shot or weight that the API answers %s settles quietly, and what's after it still goes", async (status) => {
    const hep = hepBWrite({ id: "baby" }, "2026-12-08", "UTC"), weight = goingHomeWrite({ id: "baby" }, { discharge_weight_g: 3300, discharge_date: "2026-12-10" }, "UTC"),
      other = { id: "m-other", generation: 1, type: "save" as const, files: [], record: { id: "plain", kind: "medicine" as const, title: "plain", body: "", child_id: "baby", occurred_at: "2026-11-04T02:00:00.000Z", data: {} } };
    mock.api = { ...base(), save: vi.fn(async (value: any) => { if (value.id !== "plain") throw new ApiError("Refused", status); return { ...optimisticRecord(value), revision: 1 }; }) };
    mock.saved = { ...emptyState(), bootstrap, records: [], birthSynced: { [hep.id]: { id: hep.id, child: "baby" }, [weight.id]: { id: weight.id, child: "baby", applied: "3300@2026-12-10" } },
      outbox: [{ id: "m-hep", generation: 1, type: "save", files: [], record: hep, birth_sync: true }, { id: "m-weight", generation: 1, type: "save", files: [], record: weight, birth_sync: true }, other] } as unknown as DeviceState;
    await mount(); await flush();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records.map((row) => row.id)).toEqual(["plain"]);
    // Still done on this phone, so it's never made again from the same details.
    expect(Object.keys(baby.state.birthSynced!)).toEqual([hep.id, weight.id]);
  });
  it("D4: her own edit to the Birth record's shot that meets a 409 goes to review, not away (review #3)", async () => {
    const hep = { ...hepBWrite({ id: "baby" }, "2026-12-08", "UTC"), title: "Hep B (Engerix)", revision: 1 };
    mock.api = { ...base(), save: vi.fn(async () => { throw new ApiError("Changed", 409); }) };
    mock.saved = { ...emptyState(), bootstrap, records: [], birthSynced: { [hep.id]: { id: hep.id, child: "baby" } },
      outbox: [{ id: "m-edit", generation: 1, type: "save", files: [], record: hep }] } as unknown as DeviceState;
    await mount(); await flush();
    expect(baby.state.outbox[0]).toMatchObject({ id: "m-edit", conflict: true });
  });
  it("D4: any other entry's 409 still waits in Sync for her", async () => {
    const write = { id: "m", generation: 1, type: "save" as const, files: [], record: { id: "p", kind: "medicine" as const, title: "p", body: "", child_id: "baby", occurred_at: "2026-11-04T02:00:00.000Z", data: {} } };
    mock.api = { ...base(), save: vi.fn(async () => { throw new ApiError("Changed", 409); }) };
    mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [write] } as unknown as DeviceState;
    await mount(); await flush();
    expect(baby.state.outbox[0]).toMatchObject({ id: "m", conflict: true });
  });
  it("16: still stops at a 410 for a save with a file, where the upload may be what expired", async () => {
    const file = { id: "f", uri: "file://x", name: "x", mime_type: "image/png", uploaded_id: "up" };
    const write = { id: "m", generation: 1, type: "save" as const, files: [file], record: { id: "p", kind: "journal" as const, title: "p", body: "", child_id: null, occurred_at: "2026-11-04T02:00:00.000Z", data: {} } };
    mock.api = { ...base(), save: vi.fn(async () => { throw new ApiError("Upload expired", 410); }) };
    mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [write] } as unknown as DeviceState;
    await mount(); await flush();
    expect(baby.state.outbox.map((m) => m.id)).toEqual(["m"]);
  });
  it("files a share into the category chosen on its share sheet once it lands, and a category that's gone leaves it saved", async () => {
    const write = (id: string, file_into?: string) => ({ id: `share-save:${id}`, generation: 1, type: "save" as const, files: [], ...(file_into ? { file_into } : {}),
      record: { id, kind: "source" as const, title: id, body: "", child_id: null, occurred_at: "2026-11-04T02:00:00.000Z", data: { status: "saved", topics: [] } } });
    const sleep = { id: "sleep", kind: "collection", title: "Sleep", body: "", child_id: null, occurred_at: "2026-11-01T00:00:00.000Z", revision: 4, data: { record_ids: ["old"] } };
    mock.api = { ...base(),
      save: vi.fn(async (value: any) => value.kind === "collection" ? { ...value, revision: value.revision + 1 } : { ...optimisticRecord(value), revision: 1 }),
      record: vi.fn(async (id: string) => { if (id === "sleep") return sleep; throw new ApiError("Item unavailable", 404); }) };
    mock.saved = { ...emptyState(), bootstrap, records: [], outbox: [write("a", "sleep"), write("b", "gone"), write("c")] } as unknown as DeviceState;
    await mount(); await flush();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records.map((row) => row.id).sort()).toEqual(["a", "b", "c", "sleep"]);
    expect(baby.state.records.find((row) => row.id === "sleep")).toMatchObject({ revision: 5, data: { record_ids: ["old", "a"] } });
    expect(mock.api.save).toHaveBeenCalledWith(expect.objectContaining({ id: "sleep", data: { record_ids: ["old", "a"] } }), 1);
    expect(mock.api.record.mock.calls.map((call: unknown[]) => call[0])).toEqual(["sleep", "gone"]);
  });
});
describe("a Buttons & cards switch with no signal", () => {
  const child = { id: "baby", name: "Mia", revision: 3, birth_date: "2026-11-01", details: { sex: "girl", tracking: { kicks: true } } },
    server = { ...bootstrap, children: [child] },
    off = { id: "off", generation: 1, type: "child_tracking" as const, child_id: "baby", tracking: { diaper: false }, previous: { diaper: null } };
  beforeEach(() => {
    mock.api = { bootstrap: vi.fn(async () => server), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined,
      child: vi.fn(async (value: any) => ({ ...child, revision: value.revision + 1, details: { ...child.details, tracking: { ...child.details.tracking, ...value.details.tracking } } })) };
    mock.saved = { ...emptyState(), bootstrap: server, outbox: [off] } as unknown as DeviceState;
  });
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  const shown = () => baby.state.bootstrap!.children[0];
  it("sends only that switch, at the revision the API has", async () => {
    await mount(); await flush();
    expect(mock.api.child).toHaveBeenCalledExactlyOnceWith({ id: "baby", details: { tracking: { diaper: false } }, revision: 3 }, 1);
    expect(baby.state.outbox).toEqual([]);
    expect(shown().details!.tracking).toEqual({ kicks: true, diaper: false });
  });
  it("keeps it through a refresh while the request fails", async () => {
    mock.api.child = vi.fn(async () => { throw new ApiError("Offline", 0); });
    await mount(); await flush();
    await act(async () => { await baby.refresh(); await settle(); });
    expect(shown().details!.tracking).toEqual({ kicks: true, diaper: false });
    expect(baby.state.outbox.map((m) => m.id)).toEqual(["off"]);
  });
  it("sends it again at the new revision after a conflict", async () => {
    let onServer: any = { ...child };
    mock.api.bootstrap = vi.fn(async () => ({ ...server, children: [onServer] }));
    mock.api.child = vi.fn().mockRejectedValueOnce(new ApiError("Changed", 409)).mockImplementation(async (value: any) => (onServer = { ...onServer, revision: value.revision + 1, details: { tracking: { ...onServer.details.tracking, ...value.details.tracking } } }));
    await mount(); await flush();
    expect(baby.state.outbox).toEqual([expect.objectContaining({ id: "off", attempts: 1 })]);
    onServer = { ...child, name: "Mia Rose", revision: 7 };
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); await settle(); });
    await flush();
    expect(mock.api.child).toHaveBeenLastCalledWith({ id: "baby", details: { tracking: { diaper: false } }, revision: 7 }, 1);
    expect(baby.state.outbox).toEqual([]);
    expect(shown()).toMatchObject({ name: "Mia Rose", revision: 8 });
  });
  it("is done without a write when the API already has it", async () => {
    mock.api.bootstrap = vi.fn(async () => ({ ...server, children: [{ ...child, details: { tracking: { diaper: false } } }] }));
    await mount(); await flush();
    expect(mock.api.child).not.toHaveBeenCalled();
    expect(baby.state.outbox).toEqual([]);
  });
  it("an offline switch preserves another phone's different switch", async () => {
    mock.api.bootstrap = vi.fn(async () => ({ ...server, children: [{ ...child, revision: 7, details: { sex: "girl", tracking: { kicks: true, bottle: false } } }] }));
    mock.api.child = vi.fn(async (v: any) => ({ ...child, revision: v.revision + 1, details: { sex: "girl", tracking: { kicks: true, bottle: false, ...v.details.tracking } } }));
    await mount(); await flush();
    expect(shown().details!.tracking).toMatchObject({ diaper: false, bottle: false, kicks: true });
    expect(mock.api.child.mock.calls[0][0]).toMatchObject({ revision: 7, details: { tracking: { diaper: false } } });
  });
  it("says so when the baby's profile has gone", async () => {
    mock.api.bootstrap = vi.fn(async () => ({ ...server, children: [] }));
    await mount(); await flush();
    expect(mock.api.child).not.toHaveBeenCalled();
    expect(baby.state.outbox).toEqual([expect.objectContaining({ id: "off", error: expect.stringContaining("removed") })]);
  });
});
describe("Baby's here with no signal", () => {
  const child = { id: "baby", name: "Mia", revision: 3, due_date: "2026-12-10", birth_date: null },
    server = { ...bootstrap, children: [child] },
    born = { id: "born", generation: 1, type: "child_birth" as const, child_id: "baby", birth_date: "2026-11-05", previous: null };
  beforeEach(() => {
    mock.api = { bootstrap: vi.fn(async () => server), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined,
      child: vi.fn(async (value: any) => ({ ...child, ...value, revision: value.revision + 1 })) };
    mock.saved = { ...emptyState(), bootstrap: server, outbox: [born] } as DeviceState;
  });
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  const shown = () => baby.state.bootstrap!.children[0];
  it("sends only the date at the revision the API has, and care stays on throughout", async () => {
    await mount(); await flush();
    expect(mock.api.child).toHaveBeenCalledExactlyOnceWith({ id: "baby", birth_date: "2026-11-05", revision: 3 }, 1);
    expect(baby.state.outbox).toEqual([]);
    expect(shown()).toMatchObject({ birth_date: "2026-11-05", due_date: "2026-12-10", revision: 4 });
  });
  it("keeps the date through every bootstrap refresh while the request fails", async () => {
    mock.api.child = vi.fn(async () => { throw new ApiError("Offline", 0); });
    await mount(); await flush();
    expect(shown().birth_date).toBe("2026-11-05");
    await act(async () => { await baby.refresh(); await settle(); });
    expect(shown().birth_date).toBe("2026-11-05");
    expect(baby.state.outbox.map((m) => m.id)).toEqual(["born"]);
  });
  it("sends it again at the new revision after a conflict, never losing the date", async () => {
    let onServer = { ...child };
    mock.api.bootstrap = vi.fn(async () => ({ ...server, children: [onServer] }));
    mock.api.child = vi.fn().mockRejectedValueOnce(new ApiError("Changed", 409)).mockImplementation(async (value: any) => (onServer = { ...onServer, ...value, revision: value.revision + 1 }));
    await mount(); await flush();
    expect(baby.state.outbox).toEqual([expect.objectContaining({ id: "born", attempts: 1 })]);
    expect(shown().birth_date).toBe("2026-11-05");
    onServer = { ...child, due_date: "2026-12-11", revision: 7 };
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); await settle(); });
    await flush();
    expect(mock.api.child).toHaveBeenLastCalledWith({ id: "baby", birth_date: "2026-11-05", revision: 7 }, 1);
    expect(baby.state.outbox).toEqual([]);
    expect(shown()).toMatchObject({ birth_date: "2026-11-05", due_date: "2026-12-11", revision: 8 });
  });
  it("is done without a write when the lost request already landed", async () => {
    mock.api.bootstrap = vi.fn(async () => ({ ...server, children: [{ ...child, birth_date: "2026-11-05", revision: 4 }] }));
    await mount(); await flush();
    expect(mock.api.child).not.toHaveBeenCalled();
    expect(baby.state.outbox).toEqual([]);
    expect(shown()).toMatchObject({ birth_date: "2026-11-05", revision: 4 });
  });
  it("sends the birth flow's name, time and weight with the date", async () => {
    mock.saved = { ...mock.saved!, outbox: [{ ...born, name: "Noa", details: { birth_time: "23:40", weight_at_birth_g: 3402 } }] } as DeviceState;
    await mount(); await flush();
    expect(mock.api.child).toHaveBeenCalledExactlyOnceWith({ id: "baby", birth_date: "2026-11-05", revision: 3, name: "Noa",
      details: { birth_time: "23:40", weight_at_birth_g: 3402 } }, 1);
    expect(baby.state.outbox).toEqual([]);
  });
  it("still sends her name and time when the other phone set the same date first", async () => {
    mock.api.bootstrap = vi.fn(async () => ({ ...server, children: [{ ...child, birth_date: "2026-11-05", revision: 4 }] }));
    mock.saved = { ...mock.saved!, outbox: [{ ...born, name: "Noa", details: { birth_time: "23:40" } }] } as DeviceState;
    await mount(); await flush();
    expect(mock.api.child).toHaveBeenCalledExactlyOnceWith({ id: "baby", birth_date: "2026-11-05", revision: 4, name: "Noa", details: { birth_time: "23:40" } }, 1);
  });
  it("doesn't overwrite a different date saved elsewhere; it asks", async () => {
    mock.api.bootstrap = vi.fn(async () => ({ ...server, children: [{ ...child, birth_date: "2026-11-04", revision: 4 }] }));
    await mount(); await flush();
    expect(mock.api.child).not.toHaveBeenCalled();
    expect(baby.state.outbox[0]).toMatchObject({ id: "born" });
    expect((baby.state.outbox[0] as any).error).toContain("different birth date");
  });
  it("retries after a server error rather than asking her", async () => {
    mock.api.child = vi.fn().mockRejectedValueOnce(new ApiError("Busy", 503)).mockImplementation(async (value: any) => ({ ...child, ...value, revision: value.revision + 1 }));
    await mount(); await flush();
    expect(baby.state.outbox[0]).toMatchObject({ attempts: 1 });
    expect((baby.state.outbox[0] as any).error).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); await settle(); });
    await flush();
    expect(baby.state.outbox).toEqual([]);
  });
  it("puts back what it saw when an unsent change is discarded", async () => {
    mock.api.child = vi.fn(async () => { throw new ApiError("Offline", 0); });
    await mount(); await flush();
    await act(async () => { await baby.discardQueued("born"); await settle(); });
    expect(baby.state.outbox).toEqual([]);
    expect(shown().birth_date).toBeNull();
  });
  it("restores what the API says when a sent change is discarded", async () => {
    const landed = { ...child, birth_date: "2026-11-05", revision: 4 };
    mock.api.bootstrap = vi.fn(async () => ({ ...server, children: [landed] }));
    mock.saved = { ...mock.saved!, outbox: [{ ...born, sent: true, error: "Review" }] };
    await mount(); await flush();
    await act(async () => { await baby.discardQueued("born", undefined, landed); await settle(); });
    expect(baby.state.outbox).toEqual([]);
    expect(shown()).toMatchObject({ birth_date: "2026-11-05", revision: 4 });
  });
});
function held() {
  let resolve!: (v: RecordPage) => void;
  const promise = new Promise<RecordPage>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.saved = null;
  mock.state = null;
  mock.failNextWrite = null;
  mock.lockedVault = null;
  mock.lockedWrites = 0;
  mock.beforeWrite = undefined;
  mock.user = "user";
  mock.lease = 1;
  mock.reconcile.mockReset().mockResolvedValue(undefined);
  mock.clear.mockReset().mockResolvedValue(undefined);
  mock.clearShares.mockReset();
  mock.signOut.mockReset().mockResolvedValue(undefined);
  mock.copies.mockClear();
  mock.cancelCopy.mockClear();
  mock.pushEnsure.mockClear();
  mock.pushEnd.mockClear();
  mock.pushForget.mockClear();
  mock.pushEnsure.mockResolvedValue(true);
  mock.scheduled = [];
  mock.revoke.mockClear();
  mock.cleanupOwner = null;
  mock.readCleanup.mockReset().mockImplementation(async () => mock.cleanupOwner);
  mock.identityWrite.mockReset().mockImplementation(async () => undefined);
  mock.identityRead.mockReset().mockImplementation(async () => null);
  mock.api = {
    identity: vi.fn(async () => ({ id: "owner" })),
    bootstrap: vi.fn(async () => bootstrap),
    records: vi.fn(async () => page([])),
    lease: () => mock.lease,
    assertLease: (lease: number) => {
      if (lease !== mock.lease) throw Error("old lease");
    },
    save: vi.fn(async (r: BabyRecord) => ({ ...r, revision: r.revision + 1 })),
    remove: vi.fn(async () => {}),
    erase: vi.fn(async () => {
      mock.lease++;
    }),
  };
});
afterEach(async () => {
  if (renderer)
    await act(async () => {
      renderer!.unmount();
    });
  renderer = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe("a deleted log's Undo window in the sync loop", () => {
  const row = { ...optimisticRecord({ id: "diaper", kind: "diaper", title: "Diaper", body: "", child_id: null, occurred_at: "2026-11-04T12:00:00.000Z", data: { type: "wet" } }), revision: 3, space_id: undefined },
    flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.saved = { ...emptyState(), bootstrap, records: [row] } as DeviceState;
  });
  it("keeps the delete on this phone while Undo shows, so Undo restores the entry and the API never hears of it", async () => {
    await mount(); await flush();
    let undo!: () => Promise<void>;
    await act(async () => { undo = (await removeCare(baby, row, 6500))!; await settle(); });
    await flush();
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); await settle(); });
    expect(mock.api.remove).not.toHaveBeenCalled();
    await act(async () => { await undo(); await settle(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); await baby.sync(); await settle(); });
    expect(mock.api.remove).not.toHaveBeenCalled();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "diaper")).toEqual(row);
  });
  it("marks the delete sent before its request, so a late Undo can't bring back what the API removed", async () => {
    let finish!: () => void;
    mock.api.remove = vi.fn(() => new Promise<void>((done) => { finish = done; }));
    await mount(); await flush();
    let undo!: () => Promise<void>;
    await act(async () => { undo = (await removeCare(baby, row, 6500))!; await settle(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6600); await settle(); });
    expect(mock.api.remove).toHaveBeenCalledOnce();
    expect(baby.state.outbox[0]).toMatchObject({ type: "delete", sent: true });
    let refused: unknown;
    await act(async () => { await undo().catch((e) => { refused = e; }); });
    expect(String(refused)).toContain("already deleted");
    await act(async () => { finish(); await settle(); });
    await flush();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
});
describe("a one-tap new log, with the other phone reading the API", () => {
  // What the other phone can see: whatever the API holds.
  let server: Map<string, BabyRecord>;
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }),
    diaper = () => ({ ...careWrite("diaper", null, { type: "wet" }, new Date("2026-11-04T12:09:00.000Z")), id: "diaper" });
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.saved = { ...emptyState(), bootstrap } as DeviceState;
    server = new Map();
    mock.api.save = vi.fn(async (r: BabyRecord) => { const row = { ...r, revision: (r.revision ?? 0) + 1, created_at: r.occurred_at, updated_at: r.occurred_at }; server.set(row.id, row); return row; });
    mock.api.remove = vi.fn(async (r: BabyRecord) => { server.delete(r.id); });
  });
  it("reaches the other phone at once, and Undo then deletes it there", async () => {
    await mount(); await flush();
    let undo!: () => Promise<unknown>;
    await act(async () => { undo = await logCare(baby, diaper(), undefined, undefined, true); await settle(); });
    await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(server.has("diaper")).toBe(true);
    expect(baby.state.outbox).toEqual([]);
    await act(async () => { await undo(); await settle(); });
    await flush();
    expect(mock.api.remove).toHaveBeenCalledOnce();
    expect(mock.api.remove.mock.calls[0][0]).toMatchObject({ id: "diaper", revision: 1 });
    expect(server.size).toBe(0);
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
  it("Undo while the save is on its way: the save lands, then one delete at the revision it made, so nothing is left", async () => {
    let finish!: () => void;
    const save = mock.api.save;
    mock.api.save = vi.fn((r: BabyRecord) => new Promise((done) => { finish = () => done(save(r)); }));
    // The save and its delete each need their own id, as on a phone.
    let ids = 0;
    vi.mocked(Crypto.randomUUID).mockImplementation(() => `id-${ids++}` as ReturnType<typeof Crypto.randomUUID>);
    onTestFinished(() => { vi.mocked(Crypto.randomUUID).mockImplementation(() => "uuid" as ReturnType<typeof Crypto.randomUUID>); });
    await mount(); await flush();
    let undo!: () => Promise<unknown>;
    await act(async () => { undo = await logCare(baby, diaper(), undefined, undefined, true); await settle(); });
    expect(mock.api.save).toHaveBeenCalledOnce();
    // Marked sent before its request, so Undo knows the API may have it.
    expect(baby.state.outbox[0]).toMatchObject({ type: "save", held_create: true, sent: true });
    // A second tap on the same Undo queues nothing more: it's the same delete.
    await act(async () => { await undo(); await undo(); await settle(); });
    expect(baby.state.outbox.map((m) => m.type)).toEqual(["save", "delete"]);
    // The delete goes on its own once the save lands, in the same pass: nothing else has to start a sync.
    await act(async () => { finish(); await settle(); });
    await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(mock.api.remove).toHaveBeenCalledOnce();
    expect(mock.api.remove.mock.calls[0][0]).toMatchObject({ id: "diaper", revision: 1 });
    expect(server.size).toBe(0);
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
  it("Undo with no signal takes it off this phone, so nothing is left to sync when signal comes back", async () => {
    await mount(); await flush();
    await act(async () => { network.listener!({ isConnected: false, isInternetReachable: false }); await settle(); });
    let undo!: () => Promise<unknown>;
    await act(async () => { undo = await logCare(baby, diaper(), undefined, undefined, true); await settle(); });
    expect(baby.state.outbox).toHaveLength(1);
    await act(async () => { await undo(); await settle(); });
    expect(baby.state.outbox).toEqual([]);
    await act(async () => { network.listener!({ isConnected: true, isInternetReachable: true }); await settle(); });
    await flush();
    expect(mock.api.save).not.toHaveBeenCalled();
    expect(mock.api.remove).not.toHaveBeenCalled();
    expect(server.size).toBe(0);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
});
describe("Undo of a one-tap log through the sync loop, with an API that checks revisions (E2 review)", () => {
  // What the other phone can see: whatever the API holds. A change at a stale revision is refused, as on the API.
  let server: Map<string, BabyRecord>;
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }),
    diaper = () => ({ ...careWrite("diaper", null, { type: "wet" }, new Date("2026-11-04T12:09:00.000Z")), id: "diaper" }),
    /** The other phone changes it on the API, and this phone's next pull brings their change. */
    theyChange = async () => {
      const theirs: BabyRecord = { ...server.get("diaper")!, revision: server.get("diaper")!.revision + 1, data: { type: "both" } };
      server.set("diaper", theirs);
      await act(async () => { await baby.commit((s) => ({ ...s, records: replaceRecord(s.records, theirs) })); await settle(); });
      return theirs;
    },
    /** What reached the API, in order. */
    order: string[] = [];
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.saved = { ...emptyState(), bootstrap } as DeviceState;
    server = new Map();
    order.length = 0;
    mock.api.save = vi.fn(async (r: BabyRecord) => {
      const known = server.get(r.id);
      order.push(`save:${r.revision ?? 0}`);
      // A create sent again after a lost answer is a replay: the API answers with what it has.
      if (!r.revision && known) return known;
      if (r.revision && known?.revision !== r.revision) throw new ApiError("Changed", 409);
      const row = { ...r, revision: (r.revision ?? 0) + 1, created_at: r.occurred_at, updated_at: r.occurred_at };
      server.set(row.id, row);
      return row;
    });
    mock.api.remove = vi.fn(async (r: BabyRecord) => {
      const known = server.get(r.id);
      order.push(`remove:${r.revision}`);
      if (!known) throw new ApiError("Not found", 404);
      if (known.revision !== r.revision) throw new ApiError("Changed", 409);
      server.delete(r.id);
    });
    mock.api.record = vi.fn(async (id: string) => { const known = server.get(id); if (!known) throw new ApiError("Not found", 404); return known; });
    // The save, its follow-ups and the delete each need their own id, as on a phone.
    let ids = 0;
    vi.mocked(Crypto.randomUUID).mockImplementation(() => `id-${ids++}` as ReturnType<typeof Crypto.randomUUID>);
    onTestFinished(() => { vi.mocked(Crypto.randomUUID).mockImplementation(() => "uuid" as ReturnType<typeof Crypto.randomUUID>); });
  });
  describe("a save whose answer was lost (status 0), then Undo, then the retry", () => {
    const lost = (committed: boolean) => {
      const save = mock.api.save;
      let first = true;
      mock.api.save = vi.fn(async (r: BabyRecord) => {
        if (!first) return save(r);
        first = false;
        if (committed) await save(r);
        throw new ApiError("Lost", 0);
      });
    };
    for (const committed of [false, true]) it(committed ? "the API had it: the retry is a replay, then the delete at revision 1" : "the API never had it: the retry makes it, then the delete at revision 1", async () => {
      lost(committed);
      await mount(); await flush();
      let undo!: () => Promise<unknown>;
      await act(async () => { undo = await logCare(baby, diaper(), undefined, undefined, true); await settle(); });
      await flush();
      // Still marked sent: the API may have it.
      expect(baby.state.outbox[0]).toMatchObject({ type: "save", sent: true });
      expect(server.has("diaper")).toBe(committed);
      // Its request began, so Undo deletes it rather than taking it back. Undo's own sync pass sends the save again, then the delete.
      await act(async () => { await undo(); await settle(); });
      await flush();
      // Sent twice, and what reached the API: the replay finds the row there, and the delete goes at the revision the create made.
      expect(mock.api.save).toHaveBeenCalledTimes(2);
      expect(order).toEqual(committed ? ["save:0", "save:0", "remove:1"] : ["save:0", "remove:1"]);
      expect(server.size).toBe(0);
      expect(baby.state.outbox).toEqual([]);
      expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
    });
    it("the API had it and the other phone changed it before the retry: the delete goes at 1, and she's asked", async () => {
      lost(true);
      await mount(); await flush();
      let undo!: () => Promise<unknown>;
      await act(async () => { undo = await logCare(baby, diaper(), undefined, undefined, true); await settle(); });
      await flush();
      const theirs = await theyChange();
      await act(async () => { await undo(); await settle(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(6000); await baby.sync(); await settle(); });
      await flush();
      expect(order.filter((one) => one.startsWith("remove"))).toEqual(["remove:1"]);
      expect(server.get("diaper")).toEqual(theirs);
      expect(baby.state.outbox).toEqual([expect.objectContaining({ type: "delete", label: "Diaper", changed_elsewhere: true, error: "Changed on the other phone. Still delete?" })]);
      expect(baby.records.find((r) => r.id === "diaper")).toEqual(theirs);
    });
  });
  it("a save on its way with a colour queued behind it, then Undo: save, colour, then the delete at the colour's revision", async () => {
    let finish!: () => void;
    const save = mock.api.save;
    mock.api.save = vi.fn((r: BabyRecord) => (r.revision ? save(r) : new Promise((done) => { finish = () => done(save(r)); })));
    await mount(); await flush();
    let undo!: Awaited<ReturnType<typeof logCare>>;
    await act(async () => { undo = await logCare(baby, diaper(), undefined, undefined, true); await settle(); });
    expect(baby.state.outbox[0]).toMatchObject({ type: "save", sent: true });
    // The saved row's colour, as `amend` queues it: Undo knows it as its own.
    await act(async () => { undo.mine.add("colour"); await amendCare(baby, "diaper", (row) => ({ data: { ...row.data, color: "yellow" } }), "colour"); await settle(); });
    await act(async () => { await undo(); await settle(); });
    expect(baby.state.outbox.map((m) => m.id)).toEqual([expect.any(String), "colour", expect.any(String)]);
    await act(async () => { finish(); await settle(); });
    await flush();
    await flush();
    expect(order).toEqual(["save:0", "save:1", "remove:2"]);
    expect(server.size).toBe(0);
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
    // Nothing brings it back on the next pass.
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); await baby.sync(); await settle(); });
    expect(server.size).toBe(0);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
  it("a colour from its saved row that landed, then the other phone's change: Undo deletes at the colour's revision, and she's asked", async () => {
    await mount(); await flush();
    let undo!: Awaited<ReturnType<typeof logCare>>;
    await act(async () => { undo = await logCare(baby, diaper(), undefined, undefined, true); await settle(); });
    await flush();
    await act(async () => { undo.mine.add("colour"); await amendCare(baby, "diaper", (row) => ({ data: { ...row.data, color: "yellow" } }), "colour"); await settle(); });
    await flush();
    expect(server.get("diaper")?.revision).toBe(2);
    const theirs = await theyChange();
    await act(async () => { await undo(); await settle(); });
    await flush();
    expect(order).toEqual(["save:0", "save:1", "remove:2"]);
    expect(server.get("diaper")).toEqual(theirs);
    expect(baby.state.outbox).toEqual([expect.objectContaining({ type: "delete", changed_elsewhere: true })]);
  });
  it("a synced log the other phone changed: Undo's delete gets a 409, she's asked, and Delete removes their version", async () => {
    await mount(); await flush();
    let undo!: () => Promise<unknown>;
    await act(async () => { undo = await logCare(baby, diaper(), undefined, undefined, true); await settle(); });
    await flush();
    expect(server.get("diaper")?.revision).toBe(1);
    const theirs = await theyChange();
    await act(async () => { await undo(); await settle(); });
    await flush();
    expect(order).toEqual(["save:0", "remove:1"]);
    expect(server.get("diaper")).toEqual(theirs);
    expect(baby.state.outbox).toEqual([expect.objectContaining({ type: "delete", label: "Diaper", conflict: true, changed_elsewhere: true })]);
    expect(baby.records.find((r) => r.id === "diaper")).toEqual(theirs);
    await act(async () => { await deleteAnyway(baby, baby.state.outbox[0].id); await settle(); });
    await flush();
    expect(order).toEqual(["save:0", "remove:1", "remove:2"]);
    expect(server.size).toBe(0);
    expect(baby.state.outbox).toEqual([]);
  });
  it("Undo twice with no signal takes it back once: nothing is queued, and nothing is sent when signal comes back", async () => {
    await mount(); await flush();
    await act(async () => { network.listener!({ isConnected: false, isInternetReachable: false }); await settle(); });
    let undo!: () => Promise<unknown>, timers = 0;
    await act(async () => { undo = await logCare(baby, diaper(), undefined, (state) => { timers++; return state; }, true); await settle(); });
    await act(async () => { await undo(); await undo(); await settle(); });
    await act(async () => { await Promise.all([undo(), undo()]); await settle(); });
    expect(baby.state.outbox).toEqual([]);
    expect(timers).toBe(1);
    await act(async () => { network.listener!({ isConnected: true, isInternetReachable: true }); await settle(); });
    await flush();
    expect(order).toEqual([]);
    expect(server.size).toBe(0);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
});
describe("a contraction's new end through the sync loop, with the other phone reading the API", () => {
  let server: Map<string, BabyRecord>;
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }),
    start = "2026-11-04T12:00:00.000Z", at = (seconds: number) => new Date(Date.parse(start) + seconds * 1000).toISOString(),
    timed = { ...withSessionAction({ ...optimisticRecord({ id: "c", kind: "contraction", title: "Contraction", body: "", child_id: null, occurred_at: start, data: {} }), revision: 2 },
      { id: "stop", action: "finish", at: at(60), revision: 2 }), space_id: undefined },
    shown = () => baby.records.find((r) => r.id === "c")!.data.end_at,
    // Every end the contraction has had here or on the API, to show it was never open.
    seen = new Set<string | null | undefined>(),
    /**
     * Exactly what Edit queues for a timed contraction (`withNewEnd`, as edit.tsx calls it): its save, built from the row as
     * this phone shows it with what she changed and the end fields this phone has, and the new end. Then a sync, as Edit does.
     */
    change = (id: string, seconds: number, base: string | null, body?: string) => act(async () => {
      await baby.commit((s) => {
        const { created_at: _, updated_at: __, cache_partial: ___, ...row } = s.records.find((one) => one.id === "c")!;
        return withNewEnd(s, { id: `save-${id}`, generation: 1, type: "save", files: [], base: { after: [] },
          record: { ...row, ...(body === undefined ? {} : { body }), data: withTimerEnd({ ...row.data, end_at: at(seconds) }, row) } }, { id, at: at(seconds), base, hold: 8500 });
      });
      void baby.sync(); await settle();
    }),
    later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); await settle(); seen.add(shown()); });
  /** The API's rules for a new end (`set_session_end` in router.py): in once by its id, refused if built on an end since replaced. */
  function apply(id: string, action: SessionAction) {
    const row = server.get(id)!;
    if (endSetKnows(row.data, action.id)) return row;
    if ((row.data.end_set?.id ?? null) !== (action.base ?? null)) throw new ApiError("This contraction’s end was changed on another phone", 409);
    const next = withSessionAction({ ...row, revision: row.revision + 1 }, action),
      stored = { ...next, data: { ...next.data, end_set: { ...next.data.end_set!, revision: next.revision } } };
    server.set(id, stored);
    seen.add(stored.data.end_at);
    return stored;
  }
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.saved = { ...emptyState(), bootstrap, records: [timed] } as DeviceState;
    server = new Map([["c", timed]]);
    seen.clear();
    mock.api.records = vi.fn(async () => page([...server.values()]));
    mock.api.record = vi.fn(async (id: string) => server.get(id));
    mock.api.sessionAction = vi.fn(async (id: string, action: SessionAction) => apply(id, action));
    // A PATCH as the API takes it: at its own revision, and the end only ever as the actions give it (`session_patch_data`).
    mock.api.save = vi.fn(async (r: BabyRecord) => {
      const row = server.get(r.id)!;
      if (r.revision !== row.revision) throw new ApiError("This entry changed on another device.", 409);
      const { session_actions, end_at, end_set } = row.data, { end_set: _, ...sent } = r.data,
        saved = { ...row, body: r.body, revision: row.revision + 1, data: { ...sent, session_actions, end_at, ...(end_set ? { end_set } : {}) } };
      server.set(r.id, saved);
      return saved;
    });
  });
  afterEach(() => expect(seen.has(null) || seen.has(undefined)).toBe(false));
  it("waits while Undo shows, then goes once, from one end straight to the next", async () => {
    await mount(); await flush();
    await change("e1", 90, null);
    expect(shown()).toBe(at(90));
    await later(8000);
    expect(mock.api.sessionAction).not.toHaveBeenCalled();
    expect(server.get("c")!.data.end_at).toBe(at(60));
    await later(600);
    expect(mock.api.sessionAction).toHaveBeenCalledOnce();
    expect(mock.api.sessionAction.mock.calls[0][1]).toMatchObject({ id: "e1", action: "set_end", at: at(90), base: null });
    expect(server.get("c")).toMatchObject({ revision: 3, data: { end_at: at(90), end_set: { id: "e1", revision: 3 } } });
    // Only the end changed, so nothing else went: one change, once.
    expect(mock.api.save).not.toHaveBeenCalled();
    expect(baby.state.outbox).toEqual([]);
    expect(shown()).toBe(at(90));
  });
  it("with a note too: nothing goes inside Undo's window, then the end and the note land, each once, in that order", async () => {
    await mount(); await flush();
    await change("e1", 90, null, "Strong one");
    expect(baby.state.outbox.map((m) => m.type)).toEqual(["session_action", "save"]);
    await later(8000);
    expect(mock.api.sessionAction).not.toHaveBeenCalled();
    expect(mock.api.save).not.toHaveBeenCalled();
    await later(600);
    await flush();
    expect(mock.api.sessionAction).toHaveBeenCalledOnce();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(mock.api.sessionAction.mock.invocationCallOrder[0]).toBeLessThan(mock.api.save.mock.invocationCallOrder[0]);
    // The note followed the end's revision, so it went in rather than asking for review.
    expect(server.get("c")).toMatchObject({ revision: 4, body: "Strong one", data: { end_at: at(90), end_set: { id: "e1" } } });
    expect(baby.state.outbox).toEqual([]);
    expect(shown()).toBe(at(90));
  });
  it("with a note too, when the other phone's end came first: hers is refused and theirs shows, and the end never waits behind the note", async () => {
    await mount(); await flush();
    await change("mine", 90, null, "Strong one");
    apply("c", { id: "theirs", action: "set_end", at: at(70), base: null });
    await later(8600);
    await flush();
    expect(mock.api.sessionAction).toHaveBeenCalledOnce();
    expect(baby.state.outbox.some((m) => m.id === "mine")).toBe(false);
    expect(baby.state.feedNotices).toContain(changedEndNotice);
    expect(server.get("c")!.data).toMatchObject({ end_at: at(70), end_set: { id: "theirs" } });
    // Her note was written over a row the other phone changed: kept for her to review, as any edit is.
    expect(baby.state.outbox).toEqual([expect.objectContaining({ id: "save-mine", conflict: true })]);
    // Theirs is what shows, under the notice that says so, and what Edit would build on next.
    expect(shown()).toBe(at(70));
    expect(baby.records.find((r) => r.id === "c")!.data.end_set).toMatchObject({ id: "theirs" });
  });
  it("with a note too, a lost answer whose retry comes back with the other phone's newer end shows theirs", async () => {
    mock.api.sessionAction.mockImplementationOnce(async (id: string, action: SessionAction) => {
      apply(id, action);
      apply(id, { id: "theirs", action: "set_end", at: at(70), base: action.id });
      throw new ApiError("Could not connect. You’re offline.", 0);
    });
    await mount(); await flush();
    await change("mine", 90, null, "Strong one");
    await later(8600);
    await later(6000);
    await act(async () => { await baby.sync(); await settle(); });
    await flush();
    expect(mock.api.sessionAction).toHaveBeenCalledTimes(2);
    expect(server.get("c")!.data).toMatchObject({ end_at: at(70), end_set: { id: "theirs" } });
    expect(baby.state.outbox.some((m) => m.id === "mine")).toBe(false);
    expect(shown()).toBe(at(70));
    expect(baby.records.find((r) => r.id === "c")!.data.end_set).toMatchObject({ id: "theirs" });
  });
  it("refused outright (an API without set_end answers 422), it's dropped with a notice and keeps the end it had", async () => {
    mock.api.sessionAction.mockImplementation(async () => { throw new ApiError("Enter valid details for this entry", 422); });
    await mount(); await flush();
    await change("e1", 90, null);
    await later(8600);
    await flush();
    expect(mock.api.sessionAction).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.feedNotices).toContain(refusedEndNotice);
    expect(shown()).toBe(at(60));
  });
  it("refused outright with a note too, the note isn't left waiting behind it: it goes and lands, with the end it had", async () => {
    mock.api.sessionAction.mockImplementation(async () => { throw new ApiError("Enter valid details for this entry", 422); });
    let land!: () => void;
    const save = mock.api.save;
    mock.api.save = vi.fn((r: BabyRecord) => new Promise((done) => { land = () => done(save(r)); }));
    await mount(); await flush();
    await change("e1", 90, null, "Strong one");
    await later(8600);
    await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    // While the note is on its way, the refused end isn't what shows.
    expect(shown()).toBe(at(60));
    expect(baby.records.find((r) => r.id === "c")!.body).toBe("Strong one");
    await act(async () => { land(); await settle(); });
    await flush();
    expect(server.get("c")).toMatchObject({ revision: 3, body: "Strong one", data: { end_at: at(60) } });
    // The refused end went nowhere, not even in the note's copy.
    expect(server.get("c")!.data.end_set).toBeUndefined();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.feedNotices).toContain(refusedEndNotice);
    expect(shown()).toBe(at(60));
  });
  it("leaving the app sends a held new end at once, with what it replaces", async () => {
    await mount(); await flush();
    await change("e1", 90, null);
    await flush();
    expect(mock.api.sessionAction).not.toHaveBeenCalled();
    await act(async () => { mock.foreground!("background"); await settle(); });
    await flush();
    expect(mock.api.sessionAction).toHaveBeenCalledOnce();
    expect(server.get("c")!.data).toMatchObject({ end_at: at(90), end_set: { id: "e1", base: null } });
    expect(baby.state.outbox).toEqual([]);
    expect(shown()).toBe(at(90));
  });
  it("lands on the API though its answer is lost on the way back, and its retry by the same id changes nothing", async () => {
    mock.api.sessionAction.mockImplementationOnce(async (id: string, action: SessionAction) => { apply(id, action); throw new ApiError("Could not connect. You’re offline.", 0); });
    await mount(); await flush();
    await change("e1", 90, null);
    await later(8600);
    expect(mock.api.sessionAction).toHaveBeenCalledOnce();
    // Still here, and marked as begun: Undo can't take back what the API may have.
    expect(baby.state.outbox).toEqual([expect.objectContaining({ id: "e1", sent: true })]);
    expect(shown()).toBe(at(90));
    await later(6000);
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.sessionAction).toHaveBeenCalledTimes(2);
    expect(mock.api.sessionAction.mock.calls[1][1].id).toBe("e1");
    expect(server.get("c")).toMatchObject({ revision: 3, data: { end_at: at(90) } });
    expect(baby.state.outbox).toEqual([]);
    expect(shown()).toBe(at(90));
  });
  it("replayed after the other phone built a newer end on it, it's a no-op and the newer end shows", async () => {
    mock.api.sessionAction.mockImplementationOnce(async (id: string, action: SessionAction) => {
      apply(id, action);
      apply(id, { id: "theirs", action: "set_end", at: at(70), base: action.id });
      throw new ApiError("Could not connect. You’re offline.", 0);
    });
    await mount(); await flush();
    await change("e1", 90, null);
    await later(8600);
    await later(6000);
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.sessionAction).toHaveBeenCalledTimes(2);
    expect(server.get("c")).toMatchObject({ revision: 4, data: { end_at: at(70), end_set: { id: "theirs", earlier: [{ id: "e1", at: at(90), base: null }] } } });
    expect(baby.state.outbox).toEqual([]);
    expect(shown()).toBe(at(70));
    expect(baby.state.feedNotices ?? []).not.toContain(changedEndNotice);
  });
  it("two phones changing it at once: the one built on an end already replaced is refused, and the newer end shows", async () => {
    await mount(); await flush();
    // Both chose from the stopped end. The other phone's lands while this one's still waits on its Undo.
    await change("mine", 90, null);
    apply("c", { id: "theirs", action: "set_end", at: at(70), base: null });
    await later(8600);
    expect(mock.api.sessionAction).toHaveBeenCalledOnce();
    expect(mock.api.record).toHaveBeenCalledWith("c");
    expect(server.get("c")).toMatchObject({ revision: 3, data: { end_at: at(70), end_set: { id: "theirs" } } });
    expect(baby.state.outbox).toEqual([]);
    expect(shown()).toBe(at(70));
    expect(baby.state.feedNotices).toContain(changedEndNotice);
  });
});
describe("leaving the app inside an Undo window", () => {
  let server: Map<string, BabyRecord>;
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }),
    nap = { ...optimisticRecord({ id: "nap", kind: "diaper", title: "Diaper", body: "", child_id: null, occurred_at: "2026-11-04T12:00:00.000Z", data: { type: "wet" } }), revision: 3, space_id: undefined };
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.saved = { ...emptyState(), bootstrap, records: [nap] } as DeviceState;
    server = new Map([[nap.id, nap]]);
    mock.api.save = vi.fn(async (r: BabyRecord) => { const row = { ...r, revision: (r.revision ?? 0) + 1, created_at: r.occurred_at, updated_at: r.occurred_at }; server.set(row.id, row); return row; });
    mock.api.remove = vi.fn(async (r: BabyRecord) => { server.delete(r.id); });
  });
  it("sends a held delete as the phone locks, so the other phone isn't kept waiting; a new log has already gone", async () => {
    await mount(); await flush();
    await act(async () => { await logCare(baby, { ...careWrite("diaper", null, { type: "dirty" }), id: "new" }, undefined, undefined, true); await settle(); });
    await act(async () => { await removeCare(baby, nap, 8500, "Diaper", "gone"); await settle(); });
    await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(mock.api.remove).not.toHaveBeenCalled();
    await act(async () => { mock.foreground!("background"); await settle(); });
    await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(mock.api.remove).toHaveBeenCalledOnce();
    expect(server.has("new")).toBe(true);
    expect(server.has("nap")).toBe(false);
    expect(baby.state.outbox).toEqual([]);
  });
  it("releases nothing while the phone is still starting up, since nothing could send yet", async () => {
    const hold = new Date(Date.now() + 8500).toISOString();
    mock.saved = { ...emptyState(), bootstrap, records: [nap], outbox: [{ id: "gone", generation: 1, type: "delete", record: nap, label: "Diaper", hold_until: hold }] } as DeviceState;
    // Start-up waits on the account's first read.
    mock.api.bootstrap = vi.fn(() => new Promise(() => undefined));
    await mount(); await flush();
    expect(baby.state.outbox).toHaveLength(1);
    await act(async () => { mock.foreground!("background"); await settle(); });
    await flush();
    expect(baby.state.outbox[0]).toMatchObject({ id: "gone", hold_until: hold });
  });
  it("does nothing on leaving when nothing is held: no write, no extra pass", async () => {
    await mount(); await flush();
    const before = baby.state, passes = mock.api.bootstrap.mock.calls.length;
    await act(async () => { mock.foreground!("background"); await settle(); });
    await flush();
    expect(mock.api.bootstrap.mock.calls.length).toBe(passes);
    expect(baby.state).toBe(before);
  });
  it("keeps holds with no signal, so coming back inside the window, Undo still works", async () => {
    await mount(); await flush();
    await act(async () => { network.listener!({ isConnected: false, isInternetReachable: false }); await settle(); });
    let undo!: () => Promise<void>;
    await act(async () => { undo = (await removeCare(baby, nap, 8500, "Diaper", "gone"))!; await settle(); });
    await act(async () => { mock.foreground!("background"); await settle(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); mock.foreground!("active"); await settle(); });
    await act(async () => { await undo(); await settle(); });
    expect(baby.state.outbox).toEqual([]);
    await act(async () => { network.listener!({ isConnected: true, isInternetReachable: true }); await settle(); });
    await flush();
    expect(mock.api.remove).not.toHaveBeenCalled();
    expect(server.has("nap")).toBe(true);
  });
  it("leaves nothing behind that lets a later pass run in the background", async () => {
    await mount(); await flush();
    await act(async () => { network.listener!({ isConnected: false, isInternetReachable: false }); await settle(); });
    await act(async () => { await logCare(baby, { ...careWrite("diaper", null, { type: "dirty" }), id: "new" }, undefined, undefined, true); await settle(); });
    (AppState as { currentState: string }).currentState = "background";
    try {
      await act(async () => { mock.foreground!("background"); await settle(); });
      // Signal comes back while the phone is still locked.
      await act(async () => { await vi.advanceTimersByTimeAsync(9000); network.listener!({ isConnected: true, isInternetReachable: true }); await settle(); });
      await flush();
      expect(mock.api.save).not.toHaveBeenCalled();
    } finally { (AppState as { currentState: string }).currentState = "active"; }
  });
});
describe("a care log behind a backlog of photos, with the other phone reading the API (Build 86)", () => {
  let server: Map<string, BabyRecord>, landing: Map<string, () => void>, sends: string[];
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }),
    file = (id: string) => ({ id, uri: `file:///${id}.jpg`, name: `${id}.jpg`, mime_type: "image/jpeg" }),
    album = { ...optimisticRecord({ id: "album", kind: "journal", title: "First bath", body: "", child_id: null, occurred_at: "2026-11-04T11:00:00.000Z", data: {} }), revision: 0 },
    backlog = { id: "photos", generation: 1, type: "save" as const, record: album, files: ["p1", "p2", "p3", "p4"].map(file) },
    feed = () => ({ ...careWrite("feeding", null, { method: "bottle" }, new Date("2026-11-04T12:09:00.000Z")), id: "feed" }),
    land = (id: string) => act(async () => { landing.get(id)!(); await settle(); });
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    server = new Map();
    landing = new Map();
    sends = [];
    mock.api.save = vi.fn(async (r: BabyRecord) => { sends.push(`save ${r.id}`); const row = { ...r, revision: (r.revision ?? 0) + 1, created_at: r.occurred_at, updated_at: r.occurred_at }; server.set(row.id, row); return row; });
    mock.api.releaseAttachment = vi.fn(async () => undefined);
    // A slow connection: each photo lands only when the test says so.
    vi.mocked(uploadFile).mockReset().mockImplementation((_: unknown, f: { id: string }) => {
      sends.push(`upload ${f.id}`);
      return new Promise((done) => landing.set(f.id, () => done({ id: `server-${f.id}` } as never)));
    });
  });
  const lockedRead = "FunctionCallException: Calling the 'getValueWithKeyAsync' function has failed.\n→ Caused by: KeyChainException: User interaction is not allowed. (at ExpoSecureStore/SecureStoreModule.swift:168)";
  it("keeps a feed eligible for the next sync when secure storage locks during a send", async () => {
    const record = feed();
    mock.saved = { ...emptyState(), bootstrap, outbox: [{ id: "queued", type: "save", generation: 1, files: [], record }] } as unknown as DeviceState;
    mock.api.save.mockRejectedValueOnce(Error(lockedRead));
    await mount(); await flush();
    expect(baby.error).toBe("");
    expect(baby.state.outbox[0].error).toBeUndefined();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.save.mock.calls.map(([r]: any[]) => r.id)).toEqual([record.id, record.id]);
    expect(baby.state.outbox).toEqual([]);
    expect(baby.error).toBe("");
  });
  it("leaves a non-feeding change on the usual failure path when secure storage locks during its send", async () => {
    const diaper = { ...careWrite("diaper", null, { type: "wet" }, new Date("2026-11-04T12:09:00.000Z")), id: "diaper" };
    mock.saved = { ...emptyState(), bootstrap, outbox: [{ id: "queued", type: "save", generation: 1, files: [], record: diaper }] } as unknown as DeviceState;
    mock.api.save.mockRejectedValueOnce(Error(lockedRead));
    await mount(); await flush();
    expect(baby.state.outbox[0].error).toBeTruthy();
  });
  it("leaves a feed edit for Retry when secure storage locks during its send, since its revision may already be taken", async () => {
    const record = { ...feed(), revision: 2 };
    mock.saved = { ...emptyState(), bootstrap, outbox: [{ id: "queued", type: "save", generation: 1, files: [], record }] } as unknown as DeviceState;
    mock.api.save.mockRejectedValueOnce(Error(lockedRead));
    await mount(); await flush();
    expect(baby.state.outbox[0].error).toBeTruthy();
  });
  it("replays the same feed when the vault locks after the server accepted it", async () => {
    const record = feed();
    mock.saved = { ...emptyState(), bootstrap, outbox: [{ id: "queued", type: "save", generation: 1, files: [], record }] } as unknown as DeviceState;
    mock.api.save.mockImplementationOnce(async (r: BabyRecord) => {
      const saved = { ...r, revision: 1, created_at: r.occurred_at, updated_at: r.occurred_at };
      server.set(r.id, saved);
      mock.lockedVault = Error(lockedRead);
      return saved;
    });
    await mount(); await flush();
    // The pass stops at the one locked write: no routine restore or queued rerun writes to the locked vault again.
    expect(mock.lockedWrites).toBe(1);
    expect(baby.error).toBe("");
    expect(baby.state.outbox[0].id).toBe("queued");
    expect(baby.state.outbox[0].error).toBeUndefined();
    mock.lockedVault = null; // The phone unlocks.
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); await settle(); });
    expect(baby.error).toBe("");
    expect(mock.api.save.mock.calls.map(([r]: any[]) => r.id)).toEqual([record.id, record.id]);
    expect(server.size).toBe(1);
    expect(baby.state.outbox).toEqual([]);
  });
  it("resumes a feeding blocked by an older build without asking for a new entry", async () => {
    mock.saved = { ...emptyState(), bootstrap, outbox: [{ id: "queued", type: "save", generation: 1,
      files: [], record: feed(), error: lockedRead, sent: true }] } as unknown as DeviceState;
    await mount(); await flush();
    expect(sends).toEqual(["save feed"]);
    expect(baby.state.outbox).toEqual([]);
  });
  it("retries a refused finished feed with its original ID and timer protection after the timer ends", async () => {
    const record = { ...careWrite("feeding", null, { method: "breast", side: "left", duration_minutes: 5 }),
      preserve_running_feed: true as const };
    mock.saved = { ...emptyState(), bootstrap, outbox: [{ id: "backfill", type: "save", generation: 1, files: [], record }] } as unknown as DeviceState;
    const refusal = new ApiError("End the timer before retrying.", 409, false, undefined, "feed_running");
    mock.api.save.mockRejectedValueOnce(refusal).mockRejectedValueOnce(refusal);
    await mount(); await flush();
    const retry = () => act(async () => {
      await baby.commit(s => ({ ...s, outbox: s.outbox.map(retryMutation) }));
      await baby.sync(); await settle();
    });
    for (let attempt = 1; attempt <= 2; attempt++) {
      expect(mock.api.save).toHaveBeenCalledTimes(attempt);
      expect(baby.state.outbox[0]).toMatchObject({ error: refusal.message, conflict: false });
      await retry();
    }
    expect(baby.state.outbox).toEqual([]);
    expect(mock.api.save.mock.calls.map(([r]: any[]) => [r.id, r.preserve_running_feed])).toEqual(
      Array(3).fill([record.id, true]));
  });
  it("sends a waiting care log before the photos queued ahead of it", async () => {
    const waiting = { id: "care", generation: 1, type: "save" as const, record: optimisticRecord(feed()), files: [] };
    mock.saved = { ...emptyState(), bootstrap, records: [album], outbox: [backlog, waiting] } as unknown as DeviceState;
    await mount(); await flush();
    expect(sends[0]).toBe("save feed");
    expect(server.has("feed")).toBe(true);
    for (const id of ["p1", "p2", "p3", "p4"]) { if (landing.has(id)) await land(id); await flush(); }
    expect(server.has("album")).toBe(true);
    expect(baby.state.outbox).toEqual([]);
  });
  it("doesn't keep a feed logged mid-backlog waiting for every photo: it goes once the uploads in flight land", async () => {
    mock.saved = { ...emptyState(), bootstrap, records: [album], outbox: [backlog] } as unknown as DeviceState;
    await mount(); await flush();
    expect(sends).toEqual(["upload p1", "upload p2"]);
    await act(async () => { await logCare(baby, feed(), undefined, undefined, true); await settle(); });
    expect(server.has("feed")).toBe(false);
    await land("p1"); await land("p2"); await flush();
    expect(server.has("feed")).toBe(true);
    expect(sends.indexOf("save feed")).toBeLessThan(sends.indexOf("upload p3"));
    // The photos carry on from where they were, none sent twice, and land as one save.
    for (const id of ["p3", "p4"]) { await flush(); if (landing.has(id)) await land(id); }
    await flush();
    expect(sends.filter((s) => s.startsWith("upload")).sort()).toEqual(["upload p1", "upload p2", "upload p3", "upload p4"]);
    expect(mock.api.save.mock.calls.filter(([r]: any[]) => r.id === "feed")).toHaveLength(1);
    expect(server.get("album")?.data.attachment_ids).toEqual(["server-p1", "server-p2", "server-p3", "server-p4"]);
    expect(baby.state.outbox).toEqual([]);
  });
  it("sends a feed logged mid-backlog as the phone locks, not when the phone is next opened", async () => {
    mock.saved = { ...emptyState(), bootstrap, records: [album], outbox: [backlog] } as unknown as DeviceState;
    await mount(); await flush();
    await act(async () => { await logCare(baby, feed(), undefined, undefined, true); await settle(); });
    expect(server.has("feed")).toBe(false);
    (AppState as { currentState: string }).currentState = "background";
    try {
      await act(async () => { mock.foreground!("background"); await settle(); });
      await land("p1"); await land("p2"); await flush();
      expect(server.has("feed")).toBe(true);
    } finally { (AppState as { currentState: string }).currentState = "active"; }
  });
  it("sends ready care before saving an album when its final two uploads land", async () => {
    mock.saved = { ...emptyState(), bootstrap, records: [album], outbox: [{ ...backlog, files: backlog.files.slice(0, 2) }] } as unknown as DeviceState;
    await mount(); await flush();
    await act(async () => { await logCare(baby, feed(), undefined, undefined, true); await settle(); });
    await land("p1"); await land("p2"); await flush();
    expect(sends).toEqual(["upload p1", "upload p2", "save feed", "save album"]);
  });
  it("sends a retry that became ready while one of two photo uploads failed", async () => {
    const retry = { id: "retry", generation: 1, type: "save", record: optimisticRecord(feed()), files: [],
      attempts: 1, hold_until: new Date(Date.now() + 1000).toISOString() };
    mock.saved = { ...emptyState(), bootstrap, records: [album], outbox: [retry, backlog] } as unknown as DeviceState;
    let fail!: (e: Error) => void;
    vi.mocked(uploadFile).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await mount(); await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    await land("p2");
    await act(async () => { fail(new ApiError("Too large", 413)); await settle(); });
    await flush();
    expect(server.has("feed")).toBe(true);
    expect(baby.state.outbox).toMatchObject([{ id: "photos", error: expect.any(String) }]);
  });
  it("takes back a feed still waiting behind the backlog when she taps Undo, so it never reaches the API", async () => {
    mock.saved = { ...emptyState(), bootstrap, records: [album], outbox: [backlog] } as unknown as DeviceState;
    await mount(); await flush();
    let undo!: () => Promise<unknown>;
    await act(async () => { undo = await logCare(baby, feed(), undefined, undefined, true); await settle(); });
    expect(server.has("feed")).toBe(false);
    await act(async () => { await undo(); await settle(); });
    await land("p1"); await land("p2"); await flush();
    for (const id of ["p3", "p4"]) { await flush(); if (landing.has(id)) await land(id); }
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); await settle(); });
    expect(mock.api.save.mock.calls.some(([r]: any[]) => r.id === "feed")).toBe(false);
    expect(server.has("album")).toBe(true);
  });
});
describe("a deleted log that the API answers awkwardly", () => {
  const row = { ...optimisticRecord({ id: "diaper", kind: "diaper", title: "Diaper", body: "", child_id: null, occurred_at: "2026-11-04T12:00:00.000Z", data: { type: "wet" } }), revision: 3, space_id: undefined },
    theirs = { ...row, revision: 4, data: { type: "both" } },
    flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }),
    deleted = async () => { await act(async () => { await removeCare(baby, row, 6500, "Diaper"); await settle(); }); await act(async () => { await vi.advanceTimersByTimeAsync(6600); await settle(); }); };
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.saved = { ...emptyState(), bootstrap, records: [row] } as DeviceState;
  });
  it("counts a 404 on a retry after a lost response as deleted, and drops the row", async () => {
    let calls = 0;
    mock.api.remove = vi.fn(async () => { if (!calls++) throw new ApiError("Lost", 0); throw new ApiError("Not found", 404); });
    await mount(); await flush();
    await deleted();
    expect(mock.api.remove).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toHaveLength(1);
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.remove).toHaveBeenCalledTimes(2);
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
  it("keeps an unavailable recovery retryable without asking about a change on another phone", async () => {
    const message = "Recently Deleted is unavailable. This entry wasn’t deleted. Try again later.";
    mock.api.remove = vi.fn(async () => { throw new ApiError(message, 409, false, undefined, "recovery_unavailable"); });
    mock.api.record = vi.fn(async () => theirs);
    await mount(); await flush();
    await deleted();
    expect(mock.api.record).not.toHaveBeenCalledWith("diaper");
    expect(baby.state.outbox).toMatchObject([{ type: "delete", conflict: false, error: message }]);
    expect(baby.state.outbox[0]).not.toMatchObject({ changed_elsewhere: true });
  });
  it("shows a log the other phone changed again, asks, and Delete sends it again at their revision", async () => {
    let calls = 0;
    mock.api.remove = vi.fn(async () => { if (!calls++) throw new ApiError("Changed", 409); });
    mock.api.record = vi.fn(async () => theirs);
    await mount(); await flush();
    await deleted();
    expect(mock.api.record).toHaveBeenCalledWith("diaper");
    expect(baby.records.find((r) => r.id === "diaper")).toEqual(theirs);
    expect(baby.state.outbox).toEqual([expect.objectContaining({ type: "delete", conflict: true, changed_elsewhere: true, error: "Changed on the other phone. Still delete?" })]);
    // It waits for her answer rather than going again by itself.
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); await baby.sync(); await settle(); });
    expect(mock.api.remove).toHaveBeenCalledOnce();
    await act(async () => { await deleteAnyway(baby, baby.state.outbox[0].id); await settle(); });
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.remove).toHaveBeenCalledTimes(2);
    expect((mock.api.remove.mock.calls[1] as any)[0]).toMatchObject({ id: "diaper", revision: 4 });
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
  it("Keep leaves the other phone's change and sends nothing", async () => {
    mock.api.remove = vi.fn(async () => { throw new ApiError("Changed", 409); });
    mock.api.record = vi.fn(async () => theirs);
    await mount(); await flush();
    await deleted();
    await act(async () => { await keepChanged(baby, baby.state.outbox[0].id); await settle(); });
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.remove).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "diaper")).toEqual(theirs);
  });
  it("treats a 409 as deleted when reading it says it's gone", async () => {
    mock.api.remove = vi.fn(async () => { throw new ApiError("Changed", 409); });
    mock.api.record = vi.fn(async () => { throw new ApiError("Not found", 404); });
    await mount(); await flush();
    await deleted();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
  it("after a relaunch inside the window, still holds the delete and Undo works as before", async () => {
    await mount(); await flush();
    const id = "held-delete";
    await act(async () => { await removeCare(baby, row, 6500, "Diaper", id); await settle(); });
    const kept = baby.state;
    await act(async () => { renderer!.unmount(); });
    mock.saved = kept;
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await mount(); await flush();
    expect(baby.state.outbox).toEqual([expect.objectContaining({ id, type: "delete", label: "Diaper" })]);
    expect(mock.api.remove).not.toHaveBeenCalled();
    await act(async () => { await undoDelete(baby, id); await settle(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); await baby.sync(); await settle(); });
    expect(mock.api.remove).not.toHaveBeenCalled();
    expect(baby.records.find((r) => r.id === "diaper")).toEqual(row);
  });
});
describe("a log that leaves its space while this phone holds or asks about its delete", () => {
  const family = { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 },
    live = { ...bootstrap, active: true, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, family] },
    outOfFamily = { ...live, spaces: [live.spaces[0]] },
    row = { ...optimisticRecord({ id: "diaper", kind: "diaper", title: "Diaper", body: "", child_id: null, occurred_at: "2026-11-04T12:00:00.000Z", data: { type: "wet" } }), revision: 3, space_id: "p" },
    page = (id: string, cursor: number, items: any[] = []) => ({ id, generation: id === "f" ? 2 : 1, access_version: 1, cursor, has_more: false, reset: false, items }),
    quiet = { spaces: [page("p", 3), page("f", 3)], cursor: { p: 3, f: 3 }, has_more: false, removed_space_ids: [] },
    // The same marker for a deletion and for a move out of the personal space.
    left = { ...quiet, cursor: { p: 4, f: 3 }, spaces: [page("p", 4, [{ id: "diaper", seq: 4, removed: true }]), page("f", 3)] },
    flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }),
    asked = async () => {
      await act(async () => { await removeCare(baby, row, 6500, "Diaper", "del"); await settle(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(6600); await settle(); });
      await flush();
      expect(baby.state.outbox).toEqual([expect.objectContaining({ id: "del", changed_elsewhere: true, conflict: true })]);
    };
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.api = { ...mock.api, bootstrap: vi.fn(async () => live), changes: vi.fn(async () => quiet),
      remove: vi.fn(async () => { throw new ApiError("Changed", 409); }), record: vi.fn(async () => ({ ...row, revision: 4, data: { type: "both" } })) };
    mock.saved = { ...emptyState(), bootstrap: live, records: [row] } as unknown as DeviceState;
  });
  it("reads the parents of a family she's a parent of, so any visit form names them offline later (D3b review)", async () => {
    mock.api.familyMembers = vi.fn(async () => ({ items: [{ app_user_id: "leon", role: "parent", status: "active", access_version: 1, display_name: "Leon" },
      { app_user_id: "lola", role: "caregiver", status: "active", access_version: 1, display_name: "Lola" }] }));
    await mount(); await flush();
    expect(mock.api.familyMembers).toHaveBeenCalledWith("f");
    expect(baby.state.familyParents).toEqual({ "f:2": [{ id: "leon", name: "Leon" }] });
  });
  it("leaves a delete still in its Undo window alone when the marker arrives, and sends it as usual", async () => {
    mock.api.remove = vi.fn(async () => {});
    await mount(); await flush();
    await act(async () => { await removeCare(baby, row, 6500, "Diaper", "held"); await settle(); });
    mock.api.changes.mockResolvedValueOnce(left);
    await act(async () => { await baby.sync(); await settle(); });
    await flush();
    expect(baby.state.outbox).toEqual([expect.objectContaining({ id: "held", type: "delete", label: "Diaper" })]);
    expect(baby.state.outbox[0]).not.toHaveProperty("sent");
    expect(mock.api.record).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(6600); await settle(); });
    await flush();
    expect(mock.api.remove).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
  });
  it("keeps asking about a log that moved to the family, with the fresh row, and Delete goes where it lives now", async () => {
    await mount(); await flush();
    await asked();
    const moved = { ...row, revision: 5, space_id: "f", data: { type: "both" } };
    mock.api.record.mockResolvedValue(moved);
    mock.api.changes.mockResolvedValueOnce(left);
    await act(async () => { await baby.sync(); await settle(); });
    await flush();
    expect(baby.state.outbox).toEqual([expect.objectContaining({ id: "del", changed_elsewhere: true, conflict: true, space_id: "f", generation: 2 })]);
    expect(baby.state.outbox[0]).not.toHaveProperty("recheck");
    expect(baby.records.find((r) => r.id === "diaper")).toEqual(moved);
    mock.api.remove = vi.fn(async () => {});
    await act(async () => { await deleteAnyway(baby, "del"); await settle(); });
    await act(async () => { await baby.sync(); await settle(); });
    expect((mock.api.remove.mock.calls[0] as any)[0]).toMatchObject({ id: "diaper", revision: 5, space_id: "f" });
    expect(baby.state.outbox).toEqual([]);
  });
  it("clears the question once a reread shows a real deletion", async () => {
    await mount(); await flush();
    await asked();
    mock.api.record.mockRejectedValue(new ApiError("Not found", 404));
    mock.api.changes.mockResolvedValueOnce(left);
    await act(async () => { await baby.sync(); await settle(); });
    await flush();
    expect(mock.api.remove).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
  it("drops the question, and brings nothing in, when the log now lives in a family this phone didn't hold when the read began", async () => {
    await mount(); await flush();
    await asked();
    // A family she joins while the read is out: it comes in with a fresh bootstrap, not through this answer.
    const joined = { id: "g", kind: "family" as const, role: "parent" as const, generation: 7, access_version: 1 };
    let answer!: (row: BabyRecord) => void;
    mock.api.record.mockImplementation(() => new Promise((done) => { answer = done; }));
    mock.api.changes.mockResolvedValueOnce(left);
    let syncing!: Promise<void>;
    await act(async () => { syncing = baby.sync(); await settle(); });
    await act(async () => { await baby.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: [...s.bootstrap!.spaces!, joined] } })); await settle(); });
    await act(async () => { answer({ ...row, revision: 5, space_id: "g", generation: 7 }); await syncing; await settle(); });
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
  it("keeps nothing of the family's when access is lost while an End is out and the API then answers 404", async () => {
    const theirs = { ...row, id: "nap", kind: "sleep" as const, title: "Sleep", body: "Their note", data: {}, space_id: "f", generation: 2 };
    mock.saved = { ...mock.saved!, records: [theirs] };
    mock.api.save = vi.fn(async () => {
      // Removed from the family while the request is out, and the API says so from then on.
      mock.api.bootstrap.mockResolvedValue(outOfFamily);
      await baby.commit((s) => withoutFamily(s, "f", () => "left"));
      throw new ApiError("Item unavailable", 404);
    });
    await mount(); await flush();
    await act(async () => { await queueSleepEnds(baby, [theirs.id], new Date("2026-11-04T12:10:00.000Z"), 0); await settle(); });
    await act(async () => { await baby.sync(); await settle(); });
    await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "nap")).toBeUndefined();
  });
  it("removes a family's End, with its copy of the sleep, when access goes during the Undo window", async () => {
    const nap = { ...row, id: "nap", kind: "sleep" as const, title: "Sleep", body: "The other parent's note", data: {}, space_id: "f", generation: 2 };
    mock.saved = { ...mock.saved!, records: [nap] };
    mock.api.save = vi.fn(async (r: any) => ({ ...r, revision: r.revision + 1 }));
    await mount(); await flush();
    await act(async () => { await queueSleepEnds(baby, [nap.id], new Date("2026-11-04T12:10:00.000Z"), 6500); await settle(); });
    expect(baby.state.outbox).toEqual([expect.objectContaining({ type: "save", sleep_end: true, space_id: "f" })]);
    mock.api.bootstrap.mockResolvedValue(outOfFamily);
    await act(async () => { await baby.commit((s) => withoutFamily(s, "f", () => "left")); await settle(); });
    expect(baby.state.outbox).toEqual([]);
    expect(JSON.stringify(baby.state)).not.toContain("The other parent's note");
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); await baby.sync(); await settle(); });
    expect(mock.api.save).not.toHaveBeenCalled();
  });
  it.each([
    ["her place in the family goes", "purge"],
    ["the family begins again at another generation", "generation"],
    ["her access there changes", "access"],
  ] as const)("queues no End, and brings back no note, when %s between the tap and the End being queued", async (_what, change) => {
    const naps = ["nap", "nap2"].map((id, at) => ({ ...row, id, kind: "sleep" as const, title: "Sleep", body: "The other parent's note", data: {}, space_id: "f", generation: 2, occurred_at: `2026-11-04T1${at}:00:00.000Z` }));
    mock.saved = { ...mock.saved!, records: naps };
    await mount(); await flush();
    // What the card holds when she taps.
    const before = baby.state.bootstrap!.spaces;
    if (change === "purge") {
      mock.api.bootstrap.mockResolvedValue(outOfFamily);
      await act(async () => { await baby.commit((s) => withoutFamily(s, "f", () => "left")); await settle(); });
    } else await act(async () => { await baby.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: s.bootstrap!.spaces!.map((one) => (one.id !== "f" ? one
      : change === "generation" ? { ...one, generation: 3 } : { ...one, access_version: 2 })) } })); await settle(); });
    // End, and End both.
    for (const ids of [["nap"], ["nap", "nap2"]]) {
      let queued: string[] | null = [];
      await act(async () => { queued = await queueSleepEnds(baby, ids, new Date("2026-11-04T12:10:00.000Z"), 6500, before); await settle(); });
      expect(queued).toBeNull();
    }
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.some((r) => r.data.end_at)).toBe(false);
    if (change === "purge") expect(JSON.stringify(baby.records)).not.toContain("The other parent's note");
    expect(mock.api.save).not.toHaveBeenCalled();
  });
  it("ends neither when End both has one sleep in a family she's just lost and one of her own", async () => {
    const theirs = { ...row, id: "nap", kind: "sleep" as const, title: "Sleep", body: "The other parent's note", data: {}, space_id: "f", generation: 2 },
      mine = { ...theirs, id: "mine", body: "", space_id: "p", generation: 1 };
    mock.saved = { ...mock.saved!, records: [theirs, mine] };
    await mount(); await flush();
    const before = baby.state.bootstrap!.spaces;
    mock.api.bootstrap.mockResolvedValue(outOfFamily);
    await act(async () => { await baby.commit((s) => withoutFamily(s, "f", () => "left")); await settle(); });
    let queued: string[] | null = [];
    await act(async () => { queued = await queueSleepEnds(baby, ["nap", "mine"], new Date("2026-11-04T12:10:00.000Z"), 6500, before); await settle(); });
    expect(queued).toBeNull();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "mine")?.data.end_at).toBeUndefined();
  });
  it.each([["already ended", { end_at: "2026-11-04T12:05:00.000Z" }], ["still running", {}]])("brings no family sleep back when the family is purged while an End's reread is out and the answer says %s", async (_branch, data) => {
    const nap = { ...row, id: "nap", kind: "sleep" as const, title: "Sleep", data: {}, space_id: "f", generation: 2 };
    mock.saved = { ...mock.saved!, records: [nap] };
    mock.api.save = vi.fn(async () => { throw new ApiError("Changed", 409); });
    let answer!: (row: BabyRecord) => void;
    mock.api.record.mockImplementation(() => new Promise((done) => { answer = done; }));
    await mount(); await flush();
    await act(async () => { await queueSleepEnds(baby, [nap.id], new Date("2026-11-04T12:10:00.000Z"), 0); await settle(); });
    let syncing!: Promise<void>;
    await act(async () => { syncing = baby.sync(); await settle(); });
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(mock.api.record).toHaveBeenCalledWith("nap");
    mock.api.bootstrap.mockResolvedValue(outOfFamily);
    await act(async () => { await baby.commit((s) => withoutFamily(s, "f", () => "left")); await settle(); });
    await act(async () => { answer({ ...nap, revision: 3, data }); await syncing; await settle(); });
    await flush();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records.find((r) => r.id === "nap")).toBeUndefined();
    expect(baby.records.find((r) => r.id === "nap")).toBeUndefined();
    expect(mock.api.save).toHaveBeenCalledOnce();
  });
  it("drops an End, and brings nothing in, when the sleep now lives in a family this phone didn't hold when the read began", async () => {
    const nap = { ...row, id: "nap", kind: "sleep" as const, title: "Sleep", data: {}, space_id: "p", generation: 1 };
    mock.saved = { ...mock.saved!, records: [nap] };
    mock.api.save = vi.fn(async () => { throw new ApiError("Changed", 409); });
    let answer!: (row: BabyRecord) => void;
    mock.api.record.mockImplementation(() => new Promise((done) => { answer = done; }));
    await mount(); await flush();
    await act(async () => { await queueSleepEnds(baby, [nap.id], new Date("2026-11-04T12:10:00.000Z"), 0); await settle(); });
    let syncing!: Promise<void>;
    await act(async () => { syncing = baby.sync(); await settle(); });
    const joined = { id: "g", kind: "family" as const, role: "parent" as const, generation: 7, access_version: 1 };
    await act(async () => { await baby.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: [...s.bootstrap!.spaces!, joined] } })); await settle(); });
    await act(async () => { answer({ ...nap, revision: 3, space_id: "g", generation: 7, body: "Moved into the new family" }); await syncing; await settle(); });
    expect(baby.state.outbox.filter((m) => m.type === "save")).toEqual([]);
    expect(baby.state.records.find((r) => r.id === "nap")).toBeUndefined();
  });
  it("drops an End, and the copy here, when the API says its sleep moved, rather than sending it where the sleep went", async () => {
    const nap = { ...row, id: "nap", kind: "sleep" as const, title: "Sleep", data: {}, space_id: "p", generation: 1 };
    mock.saved = { ...mock.saved!, records: [nap] };
    mock.api.save = vi.fn(async () => { throw new MovedError({ space_id: "f", generation: 2, revision: 3, record: { ...nap, space_id: "f", revision: 3 } }); });
    await mount(); await flush();
    await act(async () => { await queueSleepEnds(baby, [nap.id], new Date("2026-11-04T12:10:00.000Z"), 0); await settle(); });
    await act(async () => { await baby.sync(); await settle(); });
    await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records.find((r) => r.id === "nap")).toBeUndefined();
  });
  it("drops an End whose access to its family changed while its reread was out, and brings nothing back", async () => {
    const nap = { ...row, id: "nap", kind: "sleep" as const, title: "Sleep", data: {}, space_id: "f", generation: 2 };
    mock.saved = { ...mock.saved!, records: [nap] };
    mock.api.save = vi.fn(async () => { throw new ApiError("Changed", 409); });
    let answer!: (row: BabyRecord) => void;
    mock.api.record.mockImplementation(() => new Promise((done) => { answer = done; }));
    await mount(); await flush();
    await act(async () => { await queueSleepEnds(baby, [nap.id], new Date("2026-11-04T12:10:00.000Z"), 0); await settle(); });
    let syncing!: Promise<void>;
    await act(async () => { syncing = baby.sync(); await settle(); });
    // Her access there changed while the read was out: same family, another access version.
    await act(async () => { await baby.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: s.bootstrap!.spaces!.map((one) => (one.id === "f" ? { ...one, access_version: 2 } : one)) } })); await settle(); });
    await act(async () => { answer({ ...nap, revision: 3 }); await syncing; await settle(); });
    expect(baby.state.outbox.filter((m) => m.type === "save")).toEqual([]);
    expect(baby.state.records.find((r) => r.id === "nap")).toBeUndefined();
  });
  it("brings nothing back when the family is purged while the reread is out and the stale answer then arrives", async () => {
    await mount(); await flush();
    await asked();
    let answer!: (row: BabyRecord) => void;
    mock.api.record.mockImplementation(() => new Promise((done) => { answer = done; }));
    mock.api.changes.mockResolvedValueOnce(left);
    let syncing!: Promise<void>;
    await act(async () => { syncing = baby.sync(); await settle(); });
    expect(mock.api.record).toHaveBeenCalledTimes(2);
    // The log moved into the family, and she's taken out of the family before the read answers.
    mock.api.bootstrap.mockResolvedValue(outOfFamily);
    await act(async () => { await baby.commit((s) => withoutFamily(s, "f", () => "left")); await settle(); });
    await act(async () => { answer({ ...row, revision: 5, space_id: "f", generation: 2 }); await syncing; await settle(); });
    await flush();
    expect(baby.state.outbox.filter((m) => m.type === "delete")).toEqual([]);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
    expect(baby.state.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
  it("drops a family's pending delete and its question when she's out of it, whatever space the delete was first scoped to", async () => {
    await mount(); await flush();
    await asked();
    const moved = { ...row, revision: 5, space_id: "f", generation: 2 };
    mock.api.record.mockResolvedValue(moved);
    mock.api.changes.mockResolvedValueOnce(left);
    await act(async () => { await baby.sync(); await settle(); });
    await flush();
    // Asked about where it lives now, in the family; it was first scoped to her own space.
    expect(baby.state.outbox).toEqual([expect.objectContaining({ id: "del", space_id: "f", changed_elsewhere: true })]);
    mock.api.bootstrap.mockResolvedValue(outOfFamily);
    await act(async () => { await baby.commit((s) => withoutFamily(s, "f", () => "left")); await settle(); });
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
  });
});
describe("#920: a reread or a refused save brings no family content back", () => {
  const family = { id: "f", kind: "family" as const, role: "parent" as const, generation: 2, access_version: 1 },
    live = { ...bootstrap, active: true, personal_space_id: "p", spaces: [{ id: "p", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 }, family] },
    outOfFamily = { ...live, spaces: [live.spaces[0]] },
    page = (id: string) => ({ id, generation: id === "f" ? 2 : 1, access_version: 1, cursor: 3, has_more: false, reset: false, items: [] }),
    quiet = { spaces: [page("p"), page("f")], cursor: { p: 3, f: 3 }, has_more: false, removed_space_ids: [] },
    feed = { ...optimisticRecord({ id: "feed", kind: "feeding", title: "Feed", body: "Their note", child_id: null, occurred_at: "2026-11-04T12:00:00.000Z", data: { state: "running", actions: [] } }), revision: 3, space_id: "f", generation: 2 },
    tap = { id: "tap", generation: 2, space_id: "f", type: "feed_action" as const, record_id: "feed", action: { id: "tap", action: "finish", at: "2026-11-04T12:05:00.000Z" } },
    diaper = { ...optimisticRecord({ id: "diaper", kind: "diaper", title: "Diaper", body: "Their note", child_id: null, occurred_at: "2026-11-04T12:00:00.000Z", data: { type: "wet" } }), revision: 1, space_id: "f", generation: 2 },
    color = { id: "color", generation: 2, space_id: "f", type: "save" as const, files: [], record: { ...diaper, data: { type: "wet" as const, color: "yellow" as const } } },
    flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }),
    pending = () => { let answer!: (row: BabyRecord) => void; mock.api.record = vi.fn(() => new Promise((done) => { answer = done; })); return (row: BabyRecord) => answer(row); },
    purge = () => act(async () => { mock.api.bootstrap.mockResolvedValue(outOfFamily); await baby.commit((s) => withoutFamily(s, "f", () => "left")); await settle(); }),
    reaccess = () => act(async () => { await baby.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: s.bootstrap!.spaces!.map((one) => (one.id === "f" ? { ...one, access_version: 2 } : one)) } })); await settle(); }),
    join = () => act(async () => { await baby.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: [...s.bootstrap!.spaces!, { id: "g", kind: "family", role: "parent", generation: 7, access_version: 1 }] } })); await settle(); });
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.api = { ...mock.api, bootstrap: vi.fn(async () => live), changes: vi.fn(async () => quiet),
      feedAction: vi.fn(async () => { throw new ApiError("Changed", 409); }), save: vi.fn(async () => { throw new ApiError("Changed", 409); }) };
  });
  it("strips the family record reinstalled by discard after a purge", async () => {
    const personalTap = { ...tap, action: { ...tap.action, action: "finish" as const }, space_id: "p", generation: 1, sent: true, error: "review" };
    mock.saved = { ...emptyState(), bootstrap: live };
    await mount(); await flush();
    await act(async () => { await baby.commit((s) => ({ ...s, outbox: [personalTap] })); });
    await purge();
    expect(baby.state.outbox).toMatchObject([{ id: tap.id, space_id: "p" }]);
    // Inspect the discard itself before another bootstrap can independently purge the row.
    mock.api.bootstrap.mockRejectedValueOnce(new ApiError("Offline", 0));
    await act(async () => { await baby.discardQueued(tap.id, feed); });
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records).not.toContainEqual(feed);
    expect(mock.state?.records).not.toContainEqual(feed);
  });

  it("strips a stale retry even after the retry clears left_space", async () => {
    mock.saved = { ...emptyState(), bootstrap: live };
    await mount(); await flush(); await purge();
    const { retryMutation } = await import("./outbox");
    const retried = retryMutation({ ...color, left_space: "f", error: "Not sent" });
    await act(async () => { await baby.commit((s) => ({ ...s, outbox: [...s.outbox, retried] })); });
    expect(baby.state.outbox).toEqual([]);
    expect(mock.state?.outbox).toEqual([]);
  });

  it("drops a source returned by import polling after the family is purged", async () => {
    const job = { id: "import", status: "queued", space_id: "f", generation: 2 };
    mock.saved = { ...emptyState(), bootstrap: live, imports: [job] };
    const answer = pending();
    mock.api.job = vi.fn(async () => ({ ...job, status: "completed", record_id: diaper.id }));
    await mount(); await flush();
    expect(mock.api.record).toHaveBeenCalledWith(diaper.id);
    await purge();
    await act(async () => { answer(diaper); await settle(); });
    await flush();
    expect(baby.state.imports).toEqual([]);
    expect(baby.state.records).not.toContainEqual(diaper);
  });

  it("drops a normal save response after the family is purged", async () => {
    let answer!: (row: BabyRecord) => void;
    mock.api.save = vi.fn(() => new Promise((done) => { answer = done; }));
    mock.saved = { ...emptyState(), bootstrap: live, records: [diaper], outbox: [color] };
    await mount(); await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    await purge();
    await act(async () => { answer({ ...diaper, revision: 2 }); await settle(); });
    await flush();
    expect(baby.state.records).toEqual([]);
    expect(mock.state?.records).toEqual([]);
  });

  describe("a feed tap's reread (item 4)", () => {
    const answers = [["the tap landed", { state: "finished", actions: [{ id: "tap", action: "finish", at: tap.action.at }] }], ["it's still settling", { state: "running", actions: [{ id: "other", action: "pause", at: tap.action.at }] }]] as const;
    it.each(answers)("installs nothing of the family's when it's purged while the read is out and the answer says %s", async (_what, data) => {
      mock.saved = { ...emptyState(), bootstrap: live, records: [feed], outbox: [tap] } as unknown as DeviceState;
      const answer = pending();
      await mount(); await flush();
      expect(mock.api.record).toHaveBeenCalledWith("feed");
      await purge();
      await act(async () => { answer({ ...feed, revision: 5, body: "Their later note", data: data as any }); await settle(); });
      await flush();
      expect(baby.state.records.find((r) => r.id === "feed")).toBeUndefined();
      expect(JSON.stringify(baby.state.records)).not.toContain("Their later note");
    });
    it("installs nothing when her access there changed while the read was out, and the tap waits to go again", async () => {
      mock.saved = { ...emptyState(), bootstrap: live, records: [feed], outbox: [tap] } as unknown as DeviceState;
      const answer = pending();
      await mount(); await flush();
      await reaccess();
      await act(async () => { answer({ ...feed, revision: 5, body: "Their later note", data: answers[0][1] as any }); await settle(); });
      await flush();
      expect(baby.state.records.find((r) => r.id === "feed")?.body).toBe("Their note");
      expect(baby.state.outbox.map((m) => m.id)).toEqual(["tap"]);
    });
    it("installs nothing from a family that arrived while the read was out", async () => {
      const own = { ...feed, space_id: "p", generation: 1, body: "" };
      mock.saved = { ...emptyState(), bootstrap: live, records: [own], outbox: [{ ...tap, space_id: "p", generation: 1 }] } as unknown as DeviceState;
      const answer = pending();
      await mount(); await flush();
      await join();
      await act(async () => { answer({ ...own, revision: 5, space_id: "g", generation: 7, body: "Moved into the new family", data: answers[0][1] as any }); await settle(); });
      await flush();
      expect(JSON.stringify(baby.state.records)).not.toContain("Moved into the new family");
    });
  });
  describe("a diaper edit's 409 check (item 5)", () => {
    const saved = () => ({ ...color.record, revision: 2, occurred_at: "2026-11-04T12:00:00+00:00" }) as BabyRecord;
    it("installs nothing of the family's when it's purged while the read is out", async () => {
      mock.saved = { ...emptyState(), bootstrap: live, records: [diaper], outbox: [color] } as unknown as DeviceState;
      const answer = pending();
      await mount(); await flush();
      expect(mock.api.record).toHaveBeenCalledWith("diaper");
      await purge();
      await act(async () => { answer(saved()); await settle(); });
      await flush();
      expect(baby.state.records.find((r) => r.id === "diaper")).toBeUndefined();
      expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
    });
    it("installs nothing when her access there changed while the read was out, and the edit goes again", async () => {
      mock.saved = { ...emptyState(), bootstrap: live, records: [diaper], outbox: [color] } as unknown as DeviceState;
      const answer = pending();
      await mount(); await flush();
      await reaccess();
      await act(async () => { answer(saved()); await settle(); });
      await flush();
      expect(baby.state.records.find((r) => r.id === "diaper")?.revision).toBe(1);
      expect(baby.state.outbox).toEqual([expect.objectContaining({ id: "color" })]);
      expect((baby.state.outbox[0] as any).error).toBeUndefined();
    });
  });
  describe("an edit to a log the other phone deleted (item 6)", () => {
    const note = { ...color, id: "note", base: { after: ["color"] }, record: { ...color.record, body: "My note" } };
    beforeEach(() => {
      mock.api.save = vi.fn(async () => { throw new ApiError(unavailableMessage, 404); });
      mock.api.record = vi.fn(async () => { throw new ApiError(unavailableMessage, 404); });
    });
    it("waits in Sync with its error, and the deleted log doesn't show again from it or what's queued after it", async () => {
      mock.saved = { ...emptyState(), bootstrap: live, records: [diaper], outbox: [color, note] } as unknown as DeviceState;
      await mount(); await flush();
      expect(mock.api.save).toHaveBeenCalledOnce();
      expect(baby.state.outbox.map((m) => m.id)).toEqual(["color", "note"]);
      expect(baby.state.outbox[0]).toMatchObject({ error: unavailableMessage, gone: true });
      expect(baby.state.records.find((r) => r.id === "diaper")).toBeUndefined();
      expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
    });
    it("keeps the newer cached log if the mutation is removed before its 404 arrives", async () => {
      let rejectSave!: (failure: Error) => void;
      mock.api.save = vi.fn(() => new Promise((_resolve, reject) => { rejectSave = reject; }));
      mock.saved = { ...emptyState(), bootstrap: live, records: [diaper], outbox: [color] } as unknown as DeviceState;
      await mount(); await flush();
      expect(mock.api.save).toHaveBeenCalledOnce();
      const newer = { ...diaper, revision: 3 };
      await act(async () => { await baby.commit((s) => ({ ...s, records: [newer], outbox: [] })); });
      await act(async () => { rejectSave(new ApiError(unavailableMessage, 404)); await settle(); });
      await flush();
      expect(baby.state.records).toContainEqual(newer);
    });
    it("goes from this phone, with its queued successors, once she's out of the family", async () => {
      mock.saved = { ...emptyState(), bootstrap: live, records: [diaper], outbox: [color, note] } as unknown as DeviceState;
      await mount(); await flush();
      expect(baby.state.outbox[0]).toMatchObject({ gone: true });
      expect(baby.state.outbox.map((m) => m.id)).toEqual(["color", "note"]);
      await purge();
      expect(baby.state.outbox).toEqual([]);
      expect(JSON.stringify(baby.state)).not.toContain("Their note");
    });
    it("still shows a new entry the API refused, since there was no log to be gone", async () => {
      const made = { ...color, id: "made", record: { ...color.record, id: "new-log", revision: undefined } };
      mock.saved = { ...emptyState(), bootstrap: live, records: [], outbox: [made] } as unknown as DeviceState;
      await mount(); await flush();
      expect(baby.state.outbox[0]).toMatchObject({ error: unavailableMessage });
      expect(baby.state.outbox[0]).not.toHaveProperty("gone");
      expect(baby.records.find((r) => r.id === "new-log")).toBeDefined();
    });
    it("keeps the cached record and does not mark gone when a follow-up read still returns the record (e.g. missing attachment 404)", async () => {
      mock.api.record = vi.fn(async () => diaper);
      mock.saved = { ...emptyState(), bootstrap: live, records: [diaper], outbox: [color] } as unknown as DeviceState;
      await mount(); await flush();
      expect(mock.api.save).toHaveBeenCalledOnce();
      expect(mock.api.record).toHaveBeenCalledWith("diaper");
      expect(baby.state.outbox[0]).toMatchObject({ id: "color", error: unavailableMessage });
      expect(baby.state.outbox[0]).not.toHaveProperty("gone");
      expect(baby.state.records.find((r) => r.id === "diaper")).toBeDefined();
      expect(baby.records.find((r) => r.id === "diaper")).toBeDefined();
    });
    it("marks gone and removes the cached record when the follow-up read returns 410", async () => {
      mock.api.record = vi.fn(async () => { throw new ApiError(unavailableMessage, 410); });
      mock.saved = { ...emptyState(), bootstrap: live, records: [diaper], outbox: [color] } as unknown as DeviceState;
      await mount(); await flush();
      expect(mock.api.record).toHaveBeenCalledWith("diaper");
      expect(baby.state.outbox[0]).toMatchObject({ id: "color", error: unavailableMessage, gone: true });
      expect(baby.state.records.find((r) => r.id === "diaper")).toBeUndefined();
      expect(baby.records.find((r) => r.id === "diaper")).toBeUndefined();
    });
  });
});
describe("two phones ending the same sleep", () => {
  const nap = { ...optimisticRecord({ id: "nap", kind: "sleep", title: "Sleep", body: "", child_id: null, occurred_at: "2026-11-04T11:00:00.000Z", data: {} }), revision: 2, space_id: undefined },
    flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.saved = { ...emptyState(), bootstrap, records: [nap] } as DeviceState;
    mock.api.save = vi.fn(async () => { throw new ApiError("Changed", 409); });
  });
  const ended = async () => {
    let id = "";
    await act(async () => { [id] = (await queueSleepEnds(baby, [nap.id], new Date("2026-11-04T12:10:00.000Z"), 6500))!; await settle(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6600); await settle(); });
    await flush();
    return id;
  };
  it("lets the other phone's end stand: adopts it, drops this End, and leaves nothing to undo or queue behind", async () => {
    const theirs = { ...nap, revision: 3, data: { end_at: "2026-11-04T12:05:00.000Z" } };
    mock.api.record = vi.fn(async () => theirs);
    await mount(); await flush();
    const id = await ended();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "nap")).toEqual(theirs);
    let taken = true;
    await act(async () => { taken = await takeBack(baby, [id]); });
    expect(taken).toBe(false);
    expect(baby.state.outbox).toEqual([]);
  });
  it("sends the End again on a version changed some other way, keeping their start and only setting end_at", async () => {
    const theirs = { ...nap, revision: 3, occurred_at: "2026-11-04T11:05:00.000Z", body: "Contact nap" };
    let calls = 0;
    mock.api.save = vi.fn(async (r: any) => { if (!calls++) throw new ApiError("Changed", 409); return { ...r, revision: r.revision + 1 }; });
    mock.api.record = vi.fn(async () => theirs);
    await mount(); await flush();
    await ended();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.save).toHaveBeenCalledTimes(2);
    expect((mock.api.save.mock.calls[1] as any)[0]).toMatchObject({ id: "nap", revision: 3, occurred_at: "2026-11-04T11:05:00.000Z", body: "Contact nap", data: { end_at: "2026-11-04T12:10:00.000Z" } });
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "nap")?.data.end_at).toBe("2026-11-04T12:10:00.000Z");
  });
  it("tries the End again later when the row can't be read just then, rather than leaving it for Sync", async () => {
    const theirs = { ...nap, revision: 3, data: { end_at: "2026-11-04T12:05:00.000Z" } };
    let reads = 0;
    mock.api.record = vi.fn(async () => { if (!reads++) throw new ApiError("Down", 503); return theirs; });
    await mount(); await flush();
    await ended();
    expect(baby.state.outbox).toEqual([expect.objectContaining({ type: "save", sleep_end: true, sent: false, attempts: 1 })]);
    expect((baby.state.outbox[0] as any).error).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); await baby.sync(); await settle(); });
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "nap")).toEqual(theirs);
  });
  it("backs off when every End meets a 409 on a sleep that's still running, so it never spins", async () => {
    let revision = 3;
    mock.api.record = vi.fn(async () => ({ ...nap, revision: ++revision, body: `changed ${revision}` }));
    await mount(); await flush();
    await ended();
    // The first refusal goes again at once on the new version; after that it waits 5, 10, 20, 40 seconds and so on.
    expect(mock.api.save).toHaveBeenCalledTimes(2);
    for (let second = 0; second < 120; second++) await act(async () => { await vi.advanceTimersByTimeAsync(1000); await settle(); });
    expect(mock.api.save.mock.calls.length).toBeLessThanOrEqual(7);
    expect(mock.api.bootstrap.mock.calls.length).toBeLessThan(20);
    expect(baby.state.outbox).toEqual([expect.objectContaining({ type: "save", sleep_end: true, sent: false })]);
    expect((baby.state.outbox[0] as any).error).toBeUndefined();
    expect((baby.state.outbox[0] as any).rebased).toBe(mock.api.save.mock.calls.length);
  });
  it.each([503, 429])("retries an End that meets a %i by itself, and never leaves it errored for Sync", async (status) => {
    let calls = 0;
    mock.api.save = vi.fn(async (r: any) => { if (!calls++) throw new ApiError("Busy", status); return { ...r, revision: r.revision + 1 }; });
    await mount(); await flush();
    await ended();
    expect(baby.state.outbox).toEqual([expect.objectContaining({ type: "save", sleep_end: true, attempts: 1 })]);
    expect((baby.state.outbox[0] as any).error).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(5100); await settle(); });
    await flush();
    expect(mock.api.save).toHaveBeenCalledTimes(2);
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "nap")?.data.end_at).toBe("2026-11-04T12:10:00.000Z");
  });
  it("drops the End and the sleep when the other phone deleted it during the hold", async () => {
    mock.api.save = vi.fn(async () => { throw new ApiError("Not found", 404); });
    await mount(); await flush();
    await ended();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "nap")).toBeUndefined();
  });
  it("Undo inside the window takes the End back before anything is sent", async () => {
    await mount(); await flush();
    let id = "";
    await act(async () => { [id] = (await queueSleepEnds(baby, [nap.id], new Date("2026-11-04T12:10:00.000Z"), 6500))!; await settle(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); await settle(); });
    let taken = false;
    await act(async () => { taken = await takeBack(baby, [id]); });
    expect(taken).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); await baby.sync(); await settle(); });
    expect(mock.api.save).not.toHaveBeenCalled();
    expect(baby.records.find((r) => r.id === "nap")).toEqual(nap);
  });
});
describe("feed actions in the sync loop", () => {
  const start = { id: "s", action: "start" as const, at: "2026-11-04T12:00:00.000Z", side: "left" as const },
    write = { id: "feed", kind: "feeding" as const, title: "Feeding", body: "", child_id: null, occurred_at: start.at, data: { method: "breast" as const, side: "left" as const, state: "running" as const, actions: [start] } },
    create = { id: "create", generation: 1, type: "save" as const, record: write, files: [] },
    action = (id: string, hold?: string) => ({ id, generation: 1, type: "feed_action" as const, record_id: "feed", ...(hold ? { hold_until: hold } : {}),
      action: { id, action: "finish" as const, at: "2026-11-04T12:09:00.000Z" } });
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.api.save = vi.fn(async (r: any) => ({ ...optimisticRecord(r), revision: 1 }));
    mock.api.feedAction = vi.fn(async (_id: string, value: any) => ({ ...optimisticRecord(write), revision: 2, data: { ...write.data, state: "finished", actions: [start, value] } }));
    mock.saved = { ...emptyState(), bootstrap } as DeviceState;
  });
  const queued = () => baby.state.outbox.map((m) => m.id);
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });

  it.each([true, false])("awaits an accepted feed Start and publication before ending the leave assertion (activities finish: %s)", async (completed) => {
    await mount(); await flush();
    const app = AppState as { currentState: string };
    const originalActivities = care.activities.getMockImplementation()!;
    let finishActivities!: (complete: boolean) => void, finishPublish!: () => void;
    const activities = new Promise<boolean>(resolve => { finishActivities = resolve; });
    const publishing = new Promise<void>(resolve => { finishPublish = resolve; });
    onTestFinished(() => {
      app.currentState = "active";
      care.activities.mockImplementation(originalActivities);
      finishActivities(true);
      finishPublish();
    });
    const startNow = { ...start, at: new Date().toISOString() };
    const record = { ...write, occurred_at: startNow.at, data: { ...write.data, actions: [startNow] } };
    let accept!: (row: BabyRecord) => void;
    mock.api.save.mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
    await act(async () => { await baby.commit(s => addMutation(s, { ...create, record })); });
    expect(care.activities.mock.calls.at(-1)?.[1]).toContainEqual(expect.objectContaining({ id: record.id, revision: 0 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); await settle(); });

    care.activities.mockClear();
    care.publish.mockClear();
    care.endLeaveBackgroundTask.mockClear();
    const acceptedRow = (row: BabyRecord) => row.id === record.id && row.revision === 1;
    care.activities.mockImplementation((_state, rows) => rows.some(acceptedRow) ? activities : Promise.resolve(true));
    care.publish.mockImplementationOnce(() => publishing);
    app.currentState = "background";
    await act(async () => { mock.foreground!("background"); await settle(); });
    expect(accept).toBeTypeOf("function");
    expect(care.publish).not.toHaveBeenCalled();
    await act(async () => { accept({ ...optimisticRecord(record), revision: 1 }); await settle(); });
    await flush();
    const acceptedCalls = () => care.activities.mock.calls.filter(([, rows]) => rows.some(acceptedRow)).length;
    const before = acceptedCalls();
    expect(before).toBeGreaterThan(0);
    expect(care.publish).not.toHaveBeenCalled();
    expect(care.endLeaveBackgroundTask).not.toHaveBeenCalled();

    await act(async () => { finishActivities(completed); await settle(); });
    await flush();
    expect(acceptedCalls()).toBe(before + (completed ? 0 : 1));
    expect(care.publish.mock.calls[0]?.[1]).toContainEqual(expect.objectContaining({ id: record.id, revision: 1 }));
    expect(care.endLeaveBackgroundTask).not.toHaveBeenCalled();

    await act(async () => { finishPublish(); await settle(); });
    expect(care.endLeaveBackgroundTask).toHaveBeenCalled();
    if (!completed) {
      app.currentState = "active";
      care.activities.mockClear().mockResolvedValue(true);
      care.publish.mockClear();
      await act(async () => { await baby.sync(); await settle(); });
      expect(acceptedCalls()).toBeGreaterThan(0);
      expect(care.activities.mock.invocationCallOrder[0]).toBeLessThan(care.publish.mock.invocationCallOrder[0]);
    }
  });

  it("keeps Juniper's Stop off the wire when Undo is writing as the app backgrounds", async () => {
    mock.saved = { ...mock.saved!, records: [optimisticRecord({ ...write, title: "Juniper" })] };
    await mount(); await flush();
    let undo!: () => Promise<void>;
    await act(async () => { ({ undo } = await endFeedAt(baby, write.id, new Date().toISOString())); });
    let finishWrite: (() => void) | undefined;
    mock.beforeWrite = s => s.outbox.length ? Promise.resolve() : new Promise(resolve => { finishWrite = resolve; });
    let undone!: Promise<void>;
    await act(async () => { undone = undo(); await settle(); });
    expect(finishWrite).toBeTypeOf("function");
    try {
      await act(async () => { mock.foreground!("background"); await settle(); });
      expect(mock.api.feedAction).not.toHaveBeenCalled();
    } finally {
      mock.beforeWrite = undefined;
      await act(async () => { finishWrite!(); await undone; await settle(); });
    }
    expect(queued()).toEqual([]);
  });

  it("keeps Juniper's held Stop undoable while Control Center is open", async () => {
    const stop = action("juniper-stop", "2026-11-04T12:10:20.500Z");
    mock.saved = { ...mock.saved!, records: [optimisticRecord({ ...write, title: "Juniper" })], outbox: [stop] };
    await mount(); await flush();
    await act(async () => { mock.foreground!("inactive"); await settle(); });
    await act(async () => { mock.foreground!("active"); await settle(); });
    expect(mock.api.feedAction).not.toHaveBeenCalled();
    expect(baby.state.outbox).toEqual([stop]);
  });

  it("does not release Juniper's new hold when an old leave finishes in the foreground", async () => {
    const stop = action("juniper-stop", "2026-11-04T12:10:08.500Z");
    mock.saved = { ...mock.saved!, records: [optimisticRecord({ ...write, title: "Juniper" })], outbox: [stop] };
    await mount(); await flush();
    let begin!: (id: string) => void;
    care.beginLeaveBackgroundTask.mockImplementationOnce(() => new Promise(resolve => { begin = resolve; }));
    await act(async () => { mock.foreground!("background"); await settle(); });
    const next = { ...action("juniper-next", "2026-11-04T12:10:20.500Z"), record_id: "another-feed" };
    await act(async () => {
      mock.foreground!("active");
      await baby.commit(s => addMutation(s, next));
      begin("background-task");
      await settle();
    });
    expect(mock.api.feedAction).not.toHaveBeenCalled();
    expect(baby.state.outbox).toContainEqual(next);
  });

  it("retries Juniper's failed inactive Stop while locked without resending the acknowledged Pause", async () => {
    const stop = action("juniper-stop");
    const pause = { ...stop, id: "juniper-pause",
      action: { id: "juniper-pause", action: "pause" as const, at: "2026-11-04T12:08:00.000Z" } };
    mock.saved = { ...mock.saved!, records: [optimisticRecord({ ...write, title: "Juniper" })] };
    await mount(); await flush();
    await act(async () => { await baby.commit(s => ({ ...s, outbox: [pause, stop] })); });
    mock.api.feedAction.mockImplementationOnce(async () => ({ ...optimisticRecord(write), revision: 2 }))
      .mockRejectedValueOnce(new ApiError("Offline", 0));
    mock.lockedVault = Error("KeyChainException: User interaction is not allowed.");
    await act(async () => { mock.foreground!("inactive"); await settle(); });
    expect(mock.api.feedAction.mock.calls.map(([, tap]: [string, { id: string }]) => tap.id)).toEqual([pause.id, stop.id]);
    await act(async () => { mock.foreground!("background"); await settle(); });
    expect(mock.api.feedAction.mock.calls.map(([, tap]: [string, { id: string }]) => tap.id)).toEqual([pause.id, stop.id, stop.id]);
  });

  it.each([false, true])("keeps Juniper's moved Stop until bootstrap confirms the destination generation (known %s)", async known => {
    const personal = { id: "personal", kind: "personal" as const, generation: 1, access_version: 1, role: "parent" as const };
    const family = { ...personal, id: "family", kind: "family" as const };
    // An unknown family used to drop the tap. A newer personal generation passed sanitization but failed vault validation.
    const from = known ? family : personal, to = { ...(known ? personal : family), generation: 2 };
    const live = { ...bootstrap, personal_space_id: personal.id, spaces: known ? [personal, family] : [personal] };
    const stop = { ...action("juniper-stop", "2026-11-04T12:10:08.500Z"), space_id: from.id };
    const record = { ...optimisticRecord({ ...write, title: "Juniper" }), space_id: from.id, generation: 1, revision: 2 };
    const movedRecord = { ...record, generation: to.generation, space_id: to.id, revision: 3 };
    const moved = new MovedError({ space_id: to.id, generation: to.generation, revision: 3, record: movedRecord });
    mock.api.bootstrap.mockResolvedValue(live);
    mock.api.changes = vi.fn(async () => ({ spaces: [], cursor: {}, has_more: false, removed_space_ids: [] }));
    mock.saved = { ...mock.saved!, version: 2, bootstrap: live, records: [record], outbox: [stop] };
    await mount(); await flush();
    let confirm!: (value: unknown) => void;
    mock.api.bootstrap.mockImplementationOnce(() => new Promise(resolve => { confirm = resolve; }));
    mock.api.feedAction.mockRejectedValueOnce(moved).mockRejectedValueOnce(moved)
      .mockResolvedValue({ ...movedRecord, revision: 4, data: { ...write.data, actions: [start, stop.action] } });
    await act(async () => { mock.foreground!("background"); await settle(); });
    await act(async () => { await expect(baby.commit(s => s)).resolves.toBeUndefined(); });
    expect(baby.state.outbox).toEqual([expect.objectContaining({ id: stop.id, space_id: from.id, hold_until: undefined })]);
    expect(confirm).toBeTypeOf("function");
    await act(async () => { confirm({ ...live, generation: known ? 2 : 1, spaces: [from, to] }); await settle(); });
    await flush();
    expect(mock.api.feedAction).toHaveBeenLastCalledWith("feed", stop.action, { generation: to.generation, space_id: to.id });
    expect(queued()).toEqual([]);
  });

  it("sends Juniper's ready Stop on inactive before flushing care or bootstrapping", async () => {
    const stop = action("juniper-stop");
    mock.saved = { ...mock.saved!, records: [optimisticRecord({ ...write, title: "Juniper" })] };
    await mount(); await flush();
    await act(async () => { await baby.commit(s => addMutation(s, stop)); });
    care.flush.mockClear();
    care.beginLeaveBackgroundTask.mockClear();
    care.endLeaveBackgroundTask.mockClear();
    mock.api.bootstrap.mockClear();
    await act(async () => { mock.foreground!("inactive"); await settle(); });
    await flush();
    expect(mock.api.feedAction).toHaveBeenCalledWith("feed", stop.action, 1);
    expect(mock.api.feedAction.mock.invocationCallOrder[0]).toBeLessThan(care.flush.mock.invocationCallOrder[0]!);
    expect(mock.api.feedAction.mock.invocationCallOrder[0]).toBeLessThan(mock.api.bootstrap.mock.invocationCallOrder[0]!);
    expect(care.beginLeaveBackgroundTask.mock.invocationCallOrder[0]).toBeLessThan(mock.api.feedAction.mock.invocationCallOrder[0]!);
    expect(care.endLeaveBackgroundTask).toHaveBeenCalledWith("background-task");
  });

  it("posts Juniper's Stop while the vault is locked, then persists it after unlocking", async () => {
    const stop = action("juniper-stop", "2026-11-04T12:10:08.500Z");
    mock.saved = { ...mock.saved!, records: [optimisticRecord({ ...write, title: "Juniper" })], outbox: [stop] };
    await mount(); await flush();
    mock.lockedVault = Error("KeyChainException: User interaction is not allowed.");
    await act(async () => { mock.foreground!("background"); await settle(); });
    await flush();
    expect(mock.api.feedAction).toHaveBeenCalledOnce();
    expect(queued()).toEqual([stop.id]);
    mock.lockedVault = null;
    await act(async () => { mock.foreground!("active"); await settle(); });
    await flush();
    expect(queued()).toEqual([]);
    expect(mock.state?.records.find(row => row.id === "feed")?.data.actions).toContainEqual(stop.action);
  });

  it("sends Juniper's Stop before the busy pass's bootstrap returns", async () => {
    const stop = action("juniper-stop", "2026-11-04T12:10:08.500Z");
    mock.saved = { ...mock.saved!, records: [optimisticRecord({ ...write, title: "Juniper" })], outbox: [stop] };
    await mount(); await flush();
    care.beginLeaveBackgroundTask.mockClear();
    care.endLeaveBackgroundTask.mockClear();
    let releaseBootstrap!: (value: typeof bootstrap) => void;
    mock.api.bootstrap.mockImplementationOnce(() => new Promise(resolve => { releaseBootstrap = resolve; }));
    await act(async () => { void baby.sync(); await settle(); });
    expect(releaseBootstrap).toBeTypeOf("function");
    try {
      await act(async () => { mock.foreground!("background"); await settle(); });
      await flush();
      expect(mock.api.feedAction).toHaveBeenCalledWith("feed", stop.action, 1);
    } finally {
      await act(async () => { releaseBootstrap(bootstrap); await settle(); });
    }
    await flush();
    expect(care.beginLeaveBackgroundTask).toHaveBeenCalledTimes(2);
    expect(care.endLeaveBackgroundTask).toHaveBeenCalledTimes(2);
  });

  it("posts Juniper's queued Pause and Stop in order even when neither can be saved back to the locked vault", async () => {
    const stop = action("juniper-stop", "2026-11-04T12:10:08.500Z");
    const pause = { ...stop, id: "juniper-pause",
      action: { id: "juniper-pause", action: "pause" as const, at: "2026-11-04T12:08:00.000Z" } };
    mock.saved = { ...mock.saved!, records: [optimisticRecord({ ...write, title: "Juniper" })], outbox: [pause, stop] };
    await mount(); await flush();
    mock.lockedVault = Error("KeyChainException: User interaction is not allowed.");
    await act(async () => { mock.foreground!("background"); await settle(); });
    await flush();
    expect(mock.api.feedAction.mock.calls.map(([, tap]: [string, { id: string }]) => tap.id)).toEqual([pause.id, stop.id]);
  });

  it("sends the record's create first, then its action, and the action only after its create landed", async () => {
    mock.saved = { ...mock.saved!, outbox: [create, action("end")] };
    await mount(); await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(mock.api.feedAction.mock.invocationCallOrder[0]).toBeGreaterThan(mock.api.save.mock.invocationCallOrder[0]);
    expect(mock.api.feedAction).toHaveBeenCalledWith("feed", action("end").action, 1);
    expect(queued()).toEqual([]);
    expect(baby.state.records.find((r) => r.id === "feed")?.data.state).toBe("finished");
  });
  it("holds an action back if its create is rejected, and does not send it", async () => {
    mock.api.save = vi.fn(async () => { throw new ApiError("Review", 422); });
    mock.saved = { ...mock.saved!, outbox: [create, action("end")] };
    await mount(); await flush();
    expect(mock.api.feedAction).not.toHaveBeenCalled();
    expect(queued()).toEqual(["create", "end"]);
  });
  it("keeps an action on this phone through its Undo window, and sends it straight after without waiting for the 15-second pass", async () => {
    mock.saved = { ...mock.saved!, outbox: [action("end", "2026-11-04T12:10:06.500Z")] };
    await mount(); await flush();
    expect(mock.api.feedAction).not.toHaveBeenCalled();
    expect(queued()).toEqual(["end"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(6400); await settle(); });
    expect(mock.api.feedAction).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); await settle(); });
    expect(mock.api.feedAction).toHaveBeenCalledOnce();
    await flush();
    expect(queued()).toEqual([]);
  });
  it("retries after a dropped connection with the same action id, so it applies once", async () => {
    mock.api.feedAction.mockRejectedValueOnce(new ApiError("Offline", 0));
    mock.saved = { ...mock.saved!, outbox: [action("end")] };
    await mount(); await flush();
    expect(queued()).toEqual(["end"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); await settle(); });
    expect(mock.api.feedAction.mock.calls.map((call: any[]) => call[1].id)).toEqual(["end", "end"]);
    await flush();
    expect(queued()).toEqual([]);
  });
  const gone = () => { throw new ApiError("Gone", 404); };
  const timed = (over: object = {}) => ({ ...optimisticRecord(write), revision: 2, ...over });
  const plain = (over: object = {}) => ({ ...optimisticRecord({ ...write, data: { method: "breast" as const, side: "left" as const, state: "finished" as const } }), revision: 3, ...over });
  it("reads the record before dropping a tap, drops it only once it's known gone, and says so", async () => {
    mock.api.feedAction.mockRejectedValueOnce(new ApiError("Gone", 404));
    mock.api.record = vi.fn(async () => gone());
    mock.saved = { ...mock.saved!, records: [timed()], outbox: [action("end")] };
    await mount(); await flush();
    expect(mock.api.record).toHaveBeenCalledWith("feed");
    expect(queued()).toEqual([]);
    expect(baby.state.records).toEqual([]);
    expect(baby.state.feedNotices?.[0]).toContain("removed");
    expect(baby.state.settled).toMatchObject({ end: { discarded: true, gone: true } });
  });
  it("drops a tap on a feed made plain by hand, keeps that record, and says so", async () => {
    mock.api.feedAction.mockRejectedValueOnce(new ApiError("Edited", 409));
    mock.api.record = vi.fn(async () => plain());
    mock.saved = { ...mock.saved!, outbox: [action("end")] };
    await mount(); await flush();
    expect(queued()).toEqual([]);
    expect(baby.state.records.find((r) => r.id === "feed")?.revision).toBe(3);
    expect(baby.state.feedNotices?.[0]).toContain("changed");
    expect(baby.state.settled).toMatchObject({ end: { discarded: true } });
  });
  it("consumes a tap the API already has, with nothing to tell her", async () => {
    mock.api.feedAction.mockRejectedValueOnce(new ApiError("Used", 409));
    mock.api.record = vi.fn(async () => timed({ data: { ...write.data, actions: [start, action("end").action] } }));
    mock.saved = { ...mock.saved!, outbox: [action("end")] };
    await mount(); await flush();
    expect(queued()).toEqual([]);
    expect(baby.state.feedNotices).toBeUndefined();
  });
  it("keeps a tap when the record can't be read, or the feed still takes taps, and asks her only if it never clears", async () => {
    mock.api.feedAction.mockRejectedValue(new ApiError("Edited", 409));
    mock.api.record = vi.fn(async () => { throw new ApiError("Service", 503); });
    mock.saved = { ...mock.saved!, outbox: [action("end")] };
    await mount(); await flush();
    expect(queued()).toEqual(["end"]);
    expect(baby.state.outbox[0]).toMatchObject({ attempts: 1 });
    expect(baby.state.outbox[0].error).toBeUndefined();
    mock.api.record = vi.fn(async () => timed());
    for (let i = 0; i < 6; i++) await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); await settle(); });
    expect(queued()).toEqual(["end"]);
    expect(baby.state.outbox[0].error).toContain("couldn’t be added");
    expect(baby.state.feedNotices).toBeUndefined();
  });
  it("keeps both notices when two taps fail, so one can't hide the other", async () => {
    mock.api.feedAction.mockRejectedValue(new ApiError("Gone", 404));
    mock.api.record = vi.fn(async () => gone());
    const plainTap = { ...action("second"), record_id: "other" };
    mock.saved = { ...mock.saved!, outbox: [action("end"), plainTap] };
    mock.api.record.mockImplementation(async (id: string) => { if (id === "feed") return gone(); return plain({ id: "other" }); });
    await mount(); await flush();
    expect(baby.state.feedNotices).toEqual(["This feed was removed.", "This feed was changed, and the saved one stands."]);
  });
  it("sends a stale edit at its own revision when a lost tap is replayed, so the API refuses it and nothing is overwritten", async () => {
    const answered = timed({ revision: 6, body: "From the other phone", data: { ...write.data, state: "finished", actions: [start, { ...action("end").action, revision: 5 }] } });
    mock.api.feedAction = vi.fn(async () => answered);
    mock.api.save = vi.fn(async () => { throw new ApiError("Changed", 409); });
    const stale = { id: "edit", generation: 1, type: "save" as const, files: [], record: { ...optimisticRecord(write), revision: 5, body: "Mine" } };
    mock.saved = { ...mock.saved!, records: [{ ...optimisticRecord(write), revision: 5 }], outbox: [action("end"), stale] };
    await mount(); await flush();
    expect(mock.api.save.mock.calls[0][0]).toMatchObject({ id: "feed", revision: 5, body: "Mine" });
    expect(baby.state.outbox[0]).toMatchObject({ id: "edit", conflict: true });
    expect(baby.state.records.find((r) => r.id === "feed")?.body).toBe("From the other phone");
  });
  it("moves a waiting edit by exactly the revision the tap made", async () => {
    mock.api.feedAction = vi.fn(async () => timed({ revision: 5, data: { ...write.data, state: "finished", actions: [start, { ...action("end").action, revision: 5 }] } }));
    mock.api.save = vi.fn(async (r: any) => ({ ...optimisticRecord(r), revision: 6 }));
    const waiting = { id: "edit", generation: 1, type: "save" as const, files: [], record: { ...optimisticRecord(write), revision: 4, body: "Mine" } };
    mock.saved = { ...mock.saved!, outbox: [action("end"), waiting] };
    await mount(); await flush();
    expect(mock.api.save.mock.calls[0][0]).toMatchObject({ revision: 5, body: "Mine" });
    expect(queued()).toEqual([]);
  });
  describe("when a queued change before another is discarded", () => {
    const running = (over: object = {}) => timed({ revision: 1, data: { ...write.data, state: "running", side: "left", actions: [start] }, ...over });
    const swap = { id: "swap", generation: 1, type: "feed_action" as const, record_id: "feed", action: { id: "swap", action: "switch" as const, at: "2026-11-04T12:05:00.000Z", side: "right" as const } };
    /** A note saved on the copy she sees, as the editor and quick log build it. */
    const noted = async (body: string, id = "note") => {
      const shown = baby.records.find((r) => r.id === "feed")!;
      await act(async () => { await baby.queue({ id, generation: 1, type: "save", files: [], record: { ...shown, body } }); await settle(); });
    };
    const offline = () => {
      mock.api.feedAction = vi.fn(async () => { throw new ApiError("Offline", 0); });
      mock.saved = { ...mock.saved!, records: [running()], outbox: [] };
    };
    const saved = (over: object = {}) => mock.api.save = vi.fn(async (r: any) => ({ ...optimisticRecord(r), revision: r.revision + 1, ...over }));
    const held = { ...swap, hold_until: "2030-01-01T00:00:00.000Z" };
    it("Switch, a note, then discard the Switch: both go, the row is as last synced and still running, and nothing is sent", async () => {
      offline(); saved();
      await mount(); await flush();
      await act(async () => { await baby.queue(held); await settle(); });
      expect(baby.records.find((r) => r.id === "feed")?.data.side).toBe("both");
      await noted("Sleepy today");
      await act(async () => { await baby.discardQueued("swap"); await settle(); });
      await flush();
      expect(queued()).toEqual([]);
      expect(baby.records.find((r) => r.id === "feed")).toEqual(running());
      expect(mock.api.save).not.toHaveBeenCalled();
      expect(mock.api.feedAction).not.toHaveBeenCalled();
    });
    it("sends a draft built on that Switch without anything that could finish the feed", async () => {
      offline(); saved();
      await mount(); await flush();
      await act(async () => { await baby.queue(held); await settle(); });
      const shown = baby.records.find((r) => r.id === "feed")!;
      await act(async () => { await baby.discardQueued("swap"); await settle(); });
      await act(async () => { await baby.queue({ id: "draft", generation: 1, type: "save", files: [], base: { after: [] }, record: { ...shown, body: "Typed on the old copy" } }); await settle(); });
      await flush();
      const sent = mock.api.save.mock.calls[0][0];
      expect(sent).toMatchObject({ revision: 1, body: "Typed on the old copy" });
      for (const key of ["actions", "state", "side", "duration_minutes", "end_at"]) expect(sent.data).not.toHaveProperty(key);
    });
    it("sends a side she changed by hand, since that is the correction", async () => {
      offline(); saved();
      await mount(); await flush();
      await act(async () => { await baby.queue({ id: "fix", generation: 1, type: "save", files: [], record: { ...running(), data: { ...running().data, side: "right" } } }); await settle(); });
      await flush();
      expect(mock.api.save.mock.calls[0][0].data.side).toBe("right");
    });
    it("leaves an earlier save to sync, and doesn't send what followed the one discarded", async () => {
      offline(); mock.api.save = vi.fn(async () => { throw new ApiError("Offline", 0); });
      await mount(); await flush();
      await noted("A", "a");
      await noted("A then B", "b");
      await noted("A then B then C", "c");
      saved();
      await act(async () => { await baby.discardQueued("b"); await settle(); });
      await flush();
      expect(mock.api.save.mock.calls.map(([r]: any[]) => r.body)).toEqual(["A"]);
      expect(queued()).toEqual([]);
    });
    it("removes the whole chain behind a conflict when she keeps the version she reviewed", async () => {
      const reviewed = running({ revision: 4, title: "From the other phone" });
      mock.api.save = vi.fn(async () => { throw new ApiError("Changed", 409); });
      mock.saved = { ...mock.saved!, records: [running()], outbox: [] };
      await mount(); await flush();
      await noted("Mine, first", "first");
      await flush();
      expect(baby.state.outbox[0]).toMatchObject({ id: "first", conflict: true });
      await noted("Mine, second", "second");
      await act(async () => { await baby.discardQueued("first", reviewed); await settle(); });
      await flush();
      expect(queued()).toEqual([]);
      expect(baby.records.find((r) => r.id === "feed")).toEqual(reviewed);
    });
    it("remembers what a landed tap made, for an editor opened before it landed", async () => {
      mock.api.feedAction = vi.fn(async () => timed({ revision: 2, data: { ...write.data, side: "both", actions: [start, { ...swap.action, revision: 2 }] } }));
      mock.saved = { ...mock.saved!, records: [running()], outbox: [swap] };
      await mount(); await flush();
      expect(baby.state.settled?.swap).toEqual({ made: 2 });
    });
    it("Undo of a tap with nothing after it asks nothing", async () => {
      offline(); saved(); mock.alert.mockClear();
      await mount(); await flush();
      let undo = async () => {};
      await act(async () => { undo = await switchFeed(baby, runningFeed(baby.records, null)!); await settle(); });
      await act(async () => { await undo(); await settle(); });
      expect(mock.alert).not.toHaveBeenCalled();
      expect(queued()).toEqual([]);
    });
    it("Undo of a tap says what else goes, and removes the chain once she agrees", async () => {
      offline(); saved(); mock.alert.mockReset();
      mock.alert.mockImplementation((_t: string, _m: string, buttons: { text: string; onPress: () => void }[]) => buttons.find((b) => b.text === "Undo")!.onPress());
      await mount(); await flush();
      let undo = async () => {};
      await act(async () => { undo = await switchFeed(baby, runningFeed(baby.records, null)!); await settle(); });
      await noted("Sleepy today");
      await act(async () => { await undo(); await settle(); });
      expect(mock.alert.mock.calls[0][1]).toBe("This also removes 1 later change to this entry.");
      expect(queued()).toEqual([]);
      await act(async () => { await vi.advanceTimersByTimeAsync(15000); await settle(); });
      expect(mock.api.save).not.toHaveBeenCalled();
      expect(mock.api.feedAction).not.toHaveBeenCalled();
    });
    it("Undo leaves everything in place when she decides to keep it, and doesn't count as a switch back", async () => {
      offline(); saved(); mock.alert.mockReset();
      mock.alert.mockImplementation((_t: string, _m: string, buttons: { text: string; onPress: () => void }[]) => buttons.find((b) => b.text === "Keep it")!.onPress());
      await mount(); await flush();
      let undo = async () => {};
      await act(async () => { undo = await switchFeed(baby, runningFeed(baby.records, null)!); await settle(); });
      await noted("Sleepy today");
      const before = queued();
      await act(async () => { await expect(undo()).rejects.toThrow("Nothing was undone."); await settle(); });
      expect(queued()).toEqual(before);
    });
    it("commits as one write: a failed write leaves the chain whole, and a relaunch finds it whole or gone, never half", async () => {
      offline(); saved();
      await mount(); await flush();
      await act(async () => { await baby.queue(held); await settle(); });
      await noted("Sleepy today");
      const whole = mock.state!, writes: DeviceState[] = [];
      expect(whole.outbox.map((m) => m.id)).toEqual(["swap", "note"]);
      mock.failWrites = true;
      await act(async () => { await baby.discardQueued("swap").catch(() => undefined); await settle(); });
      mock.failWrites = false;
      expect(queued()).toEqual(["swap", "note"]);
      expect(mock.state).toBe(whole);
      expect(mock.api.save).not.toHaveBeenCalled();
      await act(async () => { await baby.discardQueued("swap"); await settle(); });
      writes.push(mock.state!);
      await act(async () => renderer?.unmount()); renderer = undefined;
      mock.saved = writes[0];
      await mount(); await flush();
      expect(queued()).toEqual([]);
      expect(baby.records.find((r) => r.id === "feed")).toEqual(running());
      expect(mock.api.save).not.toHaveBeenCalled();
    });
    it("loads a queue from an earlier test build with the longer form of base, and it still syncs", async () => {
      saved();
      const old = { id: "old", generation: 1, type: "save" as const, files: [], record: { ...write, body: "Kept", revision: 1 },
        base: { record: { title: "Feeding", body: "", child_id: null, occurred_at: start.at, data: {} }, after: [], files: [] } };
      mock.saved = { ...mock.saved!, records: [running()], outbox: [old], settled: { gone: { files: ["x"] }, landed: { made: 2 } } } as never;
      await mount(); await flush();
      expect(mock.api.save.mock.calls[0][0]).toMatchObject({ body: "Kept", revision: 1 });
      expect(mock.api.save.mock.calls[0][0]).not.toHaveProperty("base");
      expect(queued()).toEqual([]);
    });
    it("loads a queue from build 32 with no base or outcomes, and it still syncs", async () => {
      saved();
      const old = { id: "old", generation: 1, type: "save" as const, files: [], record: { ...write, body: "Kept", revision: 1 } };
      mock.saved = { ...mock.saved!, records: [running()], outbox: [old] };
      await mount(); await flush();
      expect(mock.api.save.mock.calls[0][0]).toMatchObject({ body: "Kept", revision: 1 });
      expect(queued()).toEqual([]);
    });
    it.each([
      ["journal", { kind: "journal", title: "Journal entry", data: {} }],
      ["question", { kind: "question", title: "Ask the midwife", data: {} }],
      ["saved post", { kind: "source", title: "A saved post", data: { url: "https://example.com/post", source_text: "A tip" } }],
      ["routine", { kind: "routine", title: "Vitamins", data: { enabled: false, cadence: "daily" } }],
    ])("takes an ordinary %s through conflict review: kept, reviewed, discarded with what followed", async (_name, shape: any) => {
      const row = { ...optimisticRecord({ id: "plain", body: "Saved", child_id: null, occurred_at: start.at, ...shape }), revision: 1 };
      const reviewed = { ...row, revision: 3, body: "From the other phone" };
      const edit = (id: string, body: string) => ({ id, generation: 1, type: "save" as const, files: [], record: { ...row, body } });
      mock.api.save = vi.fn(async () => { throw new ApiError("Changed", 409); });
      mock.saved = { ...mock.saved!, records: [row], outbox: [] };
      // Routines come back from a full read after each sync, so the API has to hold them too.
      mock.api.records = vi.fn(async () => (page(shape.kind === "routine" ? [reviewed] : [])));
      await mount(); await flush();
      await act(async () => { await baby.queue(edit("first", "Mine")); await settle(); });
      await flush();
      expect(baby.state.outbox[0]).toMatchObject({ id: "first", conflict: true });
      await act(async () => { await baby.queue(edit("second", "Mine again")); await settle(); });
      expect(queued()).toEqual(["first", "second"]);
      const calls = mock.api.save.mock.calls.length;
      await flush();
      expect(mock.api.save.mock.calls.length).toBe(calls);
      await act(async () => { await baby.discardQueued("first", reviewed); await settle(); });
      await flush();
      expect(queued()).toEqual([]);
      expect(baby.state.records.find((r) => r.id === "plain")).toEqual(reviewed);
      expect(mock.api.save.mock.calls.length).toBe(calls);
    });
    it.each(["journal", "question", "source", "routine"])("lets a reviewed %s save go at the version she reviewed", async (kind) => {
      const row = { ...optimisticRecord({ id: "plain", kind: kind as never, title: "Mine", body: "Saved", child_id: null, occurred_at: start.at, data: {} }), revision: 1 };
      mock.api.save = vi.fn(async (r: any) => { if (r.revision !== 3) throw new ApiError("Changed", 409); return { ...optimisticRecord(r), revision: 4 }; });
      mock.saved = { ...mock.saved!, records: [row], outbox: [] };
      mock.api.records = vi.fn(async () => (page(kind === "routine" ? [{ ...row, body: "Mine", revision: 4 }] : [])));
      await mount(); await flush();
      await act(async () => { await baby.queue({ id: "first", generation: 1, type: "save", files: [], record: { ...row, body: "Mine" } }); await settle(); });
      await flush();
      expect(baby.state.outbox[0]).toMatchObject({ id: "first", conflict: true });
      await act(async () => { await baby.commit((s) => ({ ...s, outbox: s.outbox.map((m: any) => ({ ...m, conflict: false, error: undefined, record: { ...m.record, revision: 3 } })) })); await baby.sync(); await settle(); });
      await flush();
      expect(queued()).toEqual([]);
      expect(baby.state.records.find((r) => r.id === "plain")).toMatchObject({ body: "Mine", revision: 4 });
    });
  });
  it("sends a session's tap by its own id, keeps it through a lost answer, and says so if the entry is gone", async () => {
    const tap = { id: "tap", generation: 1, type: "session_action" as const, record_id: "kicks", action: { id: "tap", action: "tap" as const, at: "2026-11-04T12:10:00.000Z" } };
    mock.api.sessionAction = vi.fn().mockRejectedValueOnce(new ApiError("Offline", 0)).mockImplementation(async (_id: string, value: any) => ({
      ...optimisticRecord({ id: "kicks", kind: "kick_session", title: "Kick count", body: "", child_id: null, occurred_at: value.at, data: { count: 2, session_actions: [value] } }), revision: 2 }));
    mock.saved = { ...mock.saved!, outbox: [tap] };
    await mount(); await flush();
    expect(queued()).toEqual(["tap"]);
    expect(baby.state.outbox[0]).toMatchObject({ sent: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); await settle(); });
    expect(mock.api.sessionAction.mock.calls.map((call: any[]) => call[1].id)).toEqual(["tap", "tap"]);
    await flush();
    expect(queued()).toEqual([]);
    expect(baby.state.records.find((r) => r.id === "kicks")?.data.count).toBe(2);
    mock.api.sessionAction = vi.fn(async () => { throw new ApiError("Gone", 404); });
    mock.api.record = vi.fn(async () => gone());
    await act(async () => { await baby.queue({ ...tap, id: "late", action: { ...tap.action, id: "late" } }); await settle(); });
    await flush();
    expect(baby.state.feedNotices?.[0]).toContain("entry was removed");
  });
  it("reads the record before discarding a sent tap, so a finished feed doesn't come back as running", async () => {
    mock.saved = { ...mock.saved!, records: [timed()], outbox: [{ ...action("end"), sent: true, error: "Needs review" }] };
    await mount(); await flush();
    const finished = timed({ revision: 3, data: { ...write.data, state: "finished", end_at: "2026-11-04T12:09:00.000Z" } });
    await act(async () => { await baby.discardQueued("end", finished); await settle(); });
    expect(queued()).toEqual([]);
    expect(baby.records.find((r) => r.id === "feed")?.data.state).toBe("finished");
  });
  it("forgets the row when the read says the record is gone", async () => {
    mock.saved = { ...mock.saved!, records: [timed()], outbox: [{ ...action("end"), sent: true, error: "Needs review" }] };
    await mount(); await flush();
    await act(async () => { await baby.discardQueued("end", null); await settle(); });
    expect(baby.records.find((r) => r.id === "feed")).toBeUndefined();
  });
  it.each(["switch", "pause", "resume"] as const)("tells her when a %s landed after the feed had already finished", async (action) => {
    const late = { id: "tap", generation: 1, type: "feed_action" as const, record_id: "feed",
      action: { id: "tap", action, at: "2026-11-04T12:09:30.000Z", ...(action === "switch" ? { side: "right" as const } : {}) } };
    mock.api.feedAction = vi.fn(async () => timed({ revision: 3, data: { ...write.data, state: "finished", end_at: "2026-11-04T12:09:00.000Z" } }));
    mock.saved = { ...mock.saved!, outbox: [late] };
    await mount(); await flush();
    expect(baby.state.feedNotices?.[0]).toContain("already finished");
  });
  it.each([408, 429, 500, 503])("waits and retries the same tap after a %i, and later changes follow", async (status) => {
    mock.api.feedAction.mockRejectedValueOnce(new ApiError("Busy", status));
    const later = { id: "note", generation: 1, type: "save" as const, files: [], record: { ...write, body: "note", revision: 1 } };
    mock.api.save = vi.fn(async (r: any) => ({ ...optimisticRecord(r), revision: r.revision + 1 }));
    mock.saved = { ...mock.saved!, outbox: [action("end"), later] };
    await mount(); await flush();
    expect(baby.state.outbox[0]).toMatchObject({ id: "end", attempts: 1, sent: true });
    expect(baby.state.outbox[0].error).toBeUndefined();
    expect(mock.api.save).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(5100); await settle(); });
    expect(mock.api.feedAction.mock.calls.map((call: any[]) => call[1].id)).toEqual(["end", "end"]);
    expect(queued()).toEqual([]);
    expect(mock.api.save).toHaveBeenCalledOnce();
  });
  it("keeps a contraction queued while the API's flag is off, and sends it when it answers", async () => {
    const write2 = { id: "c", kind: "contraction" as const, title: "Contraction", body: "", child_id: null, occurred_at: start.at, data: {} };
    mock.api.save = vi.fn(async (r: any) => ({ ...optimisticRecord(r), revision: 1 }));
    mock.api.save.mockRejectedValueOnce(new ApiError("This can't be saved yet", 503));
    mock.saved = { ...mock.saved!, outbox: [{ id: "c-save", generation: 1, type: "save" as const, record: write2, files: [] }] };
    await mount(); await flush();
    expect(baby.state.outbox[0]).toMatchObject({ id: "c-save", attempts: 1 });
    expect(baby.state.outbox[0].error).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(5100); await settle(); });
    expect(queued()).toEqual([]);
  });
  it("still asks for review on an ordinary save the API rejects with a 500", async () => {
    mock.api.save = vi.fn(async () => { throw new ApiError("Failed", 500); });
    mock.saved = { ...mock.saved!, outbox: [create] };
    await mount(); await flush();
    expect(baby.state.outbox[0].error).toBe("Failed");
  });
  it("sends a waiting edit at its own revision when someone else wrote first, so the API can stop it", async () => {
    // The tap lands at revision 3 on a record this phone knew at 1: another phone wrote revision 2.
    mock.api.feedAction = vi.fn(async () => timed({ revision: 3 }));
    const edit = { id: "note", generation: 1, type: "save" as const, files: [], record: { ...write, body: "mine", revision: 1 } };
    mock.api.save = vi.fn(async (r: any) => { if (r.revision !== 3) throw new ApiError("Changed", 409); return { ...optimisticRecord(r), revision: 4 }; });
    mock.saved = { ...mock.saved!, outbox: [action("end"), edit] };
    await mount(); await flush();
    expect(mock.api.save).toHaveBeenCalledWith(expect.objectContaining({ body: "mine", revision: 1 }), 1);
    expect(baby.state.outbox[0]).toMatchObject({ id: "note", conflict: true });
  });
  it("marks a tap sent before its request, and doesn't send one Undo took first", async () => {
    let release!: () => void;
    mock.api.feedAction = vi.fn(() => new Promise((yes) => { release = () => yes(timed({ revision: 2 })); }));
    mock.saved = { ...mock.saved!, outbox: [action("end")] };
    await mount(); await flush();
    expect(baby.state.outbox[0]).toMatchObject({ sent: true });
    await act(async () => { release(); await settle(); });
    expect(queued()).toEqual([]);
  });
  it("marks any other rejection for review, without losing it", async () => {
    mock.api.feedAction.mockRejectedValueOnce(new ApiError("Review", 422));
    mock.saved = { ...mock.saved!, outbox: [action("end")] };
    await mount(); await flush();
    expect(baby.state.outbox[0]).toMatchObject({ id: "end", error: "Review" });
  });
  it("keeps queued actions showing on a record the server has just replaced", async () => {
    mock.saved = { ...mock.saved!, outbox: [create, action("end", "2026-11-04T12:10:06.500Z")] };
    await mount(); await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(baby.records.find((r) => r.id === "feed")?.data).toMatchObject({ state: "finished", duration_minutes: 9 });
  });
});
describe("provider routine restore integration", () => {
  it("a phone whose push cleanup hangs at every step still finishes signing out", async () => {
    const { createPushDevice } = await vi.importActual<typeof import("./push-device")>("./push-device");
    const never = () => new Promise<never>(() => {});
    const hung = createPushDevice({
      platform: "ios", binding: "b", online: () => true, granted: async () => true, token: never, installation: never,
      read: async () => JSON.stringify({ installation: "i", registration: "1", token: "t" }), write: never, erase: never, put: never,
      remove: never, stopDelivery: never, readRevocation: never, writeRevocation: never, now: () => 0,
    });
    await mount();
    mock.pushEnd.mockImplementationOnce(() => hung.end(50).then(() => undefined));
    await act(async () => {
      const out = baby.signOut();
      await vi.advanceTimersByTimeAsync(60);
      await out;
    });
    expect(mock.signOut).toHaveBeenCalledOnce();
    expect(baby.error).toBeFalsy();
  });
  it("retries failed live sign-out cleanup without reopening the Baby space", async () => {
    await mount();
    const bootstrapCalls = mock.api.bootstrap.mock.calls.length;
    mock.clearShares.mockImplementationOnce(() => { throw Error("native cleanup unavailable"); });
    await act(async () => { await expect(baby.signOut()).rejects.toThrow("native cleanup unavailable"); });
    expect(baby.ready).toBe(false);
    expect(mock.signOut).not.toHaveBeenCalled();
    await act(async () => { await baby.refresh(); });
    expect(mock.signOut, baby.error).toHaveBeenCalledOnce();
    expect(mock.api.bootstrap).toHaveBeenCalledTimes(bootstrapCalls);
    expect(baby.ready).toBe(false);
    expect(baby.state.bootstrap).toBeUndefined();
  });
  it("does not reopen or write from a held bootstrap after sign-out cleanup fails", async () => {
    await mount();
    let resolve!: (value: typeof bootstrap) => void;
    mock.api.bootstrap.mockReturnValueOnce(new Promise((yes) => { resolve = yes; }));
    let syncing!: Promise<void>;
    await act(async () => { syncing = baby.sync(); await settle(); });
    const previous = mock.state;
    mock.clearShares.mockImplementationOnce(() => { throw Error("native cleanup unavailable"); });
    await act(async () => { await expect(baby.signOut()).rejects.toThrow("native cleanup unavailable"); });
    await act(async () => { resolve(bootstrap); await syncing; });
    expect(baby.ready).toBe(false);
    expect(mock.state).toBe(previous);
    expect(mock.signOut).not.toHaveBeenCalled();
  });
  it("does not clear global native captures when a retired initializer finishes reading its cleanup marker", async () => {
    let resolve!: (owner: string) => void;
    mock.readCleanup.mockReturnValueOnce(new Promise((yes) => { resolve = yes; }));
    await mount();
    await act(async () => { renderer!.unmount(); });
    await act(async () => { resolve("previous-owner"); await settle(); });
    expect(mock.clearShares).not.toHaveBeenCalled();
    expect(mock.signOut).not.toHaveBeenCalled();
  });
  it("clears native pending captures when erasing Baby without deleting the shared account", async () => {
    await mount();
    mock.clearShares.mockClear();
    mock.api.bootstrap.mockResolvedValue({ ...bootstrap, generation: 2, active: false });
    care.erase.mockClear();
    care.clear.mockClear();
    await act(async () => { await baby.erase(); });
    expect(mock.clearShares).toHaveBeenCalled();
    // The widgets' snapshot, taps and token go too, without signing the widget out for good.
    expect(care.erase).toHaveBeenCalledTimes(1);
    expect(care.clear).not.toHaveBeenCalled();
    expect(mock.signOut).not.toHaveBeenCalled();
    expect(baby.state.bootstrap).toMatchObject({ generation: 2, active: false });
  });
  it("keeps a new generation closed until pending-share cleanup succeeds on retry", async () => {
    await mount();
    mock.api.bootstrap.mockResolvedValue({ ...bootstrap, generation: 2 });
    mock.clearShares.mockImplementationOnce(() => { throw Error("native cleanup unavailable"); });
    await act(async () => { await baby.refresh(); });
    expect(baby.ready).toBe(false);
    expect(baby.state.bootstrap?.generation).toBe(1);
    await act(async () => { await baby.refresh(); });
    expect(baby.ready).toBe(true);
    expect(baby.state.bootstrap?.generation).toBe(2);
  });
  it("offers closed-space cleanup recovery after remote erasure already succeeded", async () => {
    await mount();
    mock.api.bootstrap.mockResolvedValue({ ...bootstrap, generation: 2, active: false });
    mock.clearShares.mockImplementationOnce(() => { throw Error("native cleanup unavailable"); });
    await act(async () => { await expect(baby.erase()).rejects.toThrow(); });
    expect(baby.ready).toBe(false);
    expect(baby.error).toContain("cleanup");
    await act(async () => { await baby.refresh(); });
    expect(baby.ready).toBe(true);
    expect(baby.state.bootstrap).toMatchObject({ generation: 2, active: false });
  });
  it("retires captures on an inactive cold restore even with the same saved generation", async () => {
    const inactive = { ...bootstrap, generation: 2, active: false };
    mock.saved = { ...emptyState(), bootstrap: inactive };
    mock.api.bootstrap.mockResolvedValue(inactive);
    await mount();
    expect(mock.clearShares).toHaveBeenCalled();
    expect(baby.ready).toBe(true);
  });
  it("retries native share cleanup before completing interrupted sign-out recovery", async () => {
    mock.cleanupOwner = "owner";
    mock.clearShares.mockImplementationOnce(() => { throw Error("native cleanup unavailable"); });
    await mount();
    expect(mock.signOut).not.toHaveBeenCalled();
    expect(baby.ready).toBe(false);
    await act(async () => { await baby.refresh(); });
    expect(mock.clearShares).toHaveBeenCalledTimes(2);
    expect(mock.signOut).toHaveBeenCalledOnce();
  });
  it("clears a removed child's saved filter on cold restoration without discarding retained records", async () => {
    const record = { ...row("retained"), kind: "journal" as const };
    mock.saved = { ...emptyState(), bootstrap, selectedChild: "removed-child", records: [record] };
    await mount();
    expect(baby.state.selectedChild).toBeNull();
    expect(mock.state?.selectedChild).toBeNull();
    expect(baby.records).toContainEqual(record);
  });
  it("preserves a valid child filter and clears it after an authoritative child removal", async () => {
    const child = { id: "child", name: "Child", birth_date: null, due_date: null, revision: 1 };
    const withChild = { ...bootstrap, children: [child] };
    mock.saved = { ...emptyState(), bootstrap: withChild, selectedChild: child.id };
    mock.api.bootstrap.mockResolvedValue(withChild);
    await mount();
    expect(baby.state.selectedChild).toBe(child.id);
    mock.api.bootstrap.mockResolvedValue(bootstrap);
    await act(async () => { await baby.refresh(); });
    expect(baby.state.selectedChild).toBeNull();
    expect(mock.state?.selectedChild).toBeNull();
  });
  it("restores an old routine on first open and refreshes remote edits/disables/deletes periodically and on foreground", async () => {
    let remote = [row("old-behind-history")];
    const mixed = Array.from({ length: 100 }, (_, i) => ({ ...row("source" + i), kind: "source" as const }));
    mock.api.records.mockImplementation(async (filters: any) => page(filters.kind === "routine" ? remote : mixed));
    await mount();
    expect(baby.records.some((r) => r.id === "old-behind-history")).toBe(true);
    expect(baby.state.routine_sync).toMatchObject({ complete: true, owner: "owner", generation: 1 });
    remote = [{ ...row("old-behind-history", false, 2), title: "edited remotely" }];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
      await settle();
    });
    expect(baby.records.find((r) => r.id === "old-behind-history")).toMatchObject({
      title: "edited remotely",
      data: { enabled: false },
    });
    remote = [];
    await act(async () => {
      mock.foreground!("active");
      await settle();
    });
    expect(baby.records.some((r) => r.kind === "routine")).toBe(false);
  });
  it("preserves the full previous snapshot after a later-page failure", async () => {
    mock.saved = {
      ...emptyState(),
      bootstrap,
      records: [row("keep")],
      routine_sync: { owner: "owner", generation: 1, complete: true, managed_ids: [] },
    };
    mock.api.records.mockImplementation(async (f: any) => {
      if (!f.kind) return page([]);
      if (!f.offset) return page([row("partial")], 2, true);
      throw Error("offline");
    });
    await mount();
    expect(baby.records.map((r) => r.id)).toEqual(["keep"]);
    expect(baby.state.routine_sync?.complete).toBe(true);
  });
  it("discards a held snapshot after an accepted local write, and retries successfully next sync", async () => {
    await mount();
    const delayed = held();
    let first = true;
    mock.api.records.mockImplementation(async (filters: any) => {
      if (!filters.kind) return page([]);
      if (first) {
        first = false;
        return delayed.promise;
      }
      return page([row("local", false, 2)]);
    });
    let reading!: Promise<void>;
    await act(async () => {
      reading = baby.refresh();
      await settle();
    });
    await act(async () => {
      await baby.queue({ id: "edit", type: "save", generation: 1, record: row("local", false), files: [] });
      await settle();
    });
    // The real outbox save is acknowledged while an independent refresh is held.
    expect(mock.api.save).toHaveBeenCalledTimes(1);
    expect(baby.state.outbox).toEqual([]);
    expect(baby.records.find((r) => r.id === "local")?.revision).toBe(2);
    await act(async () => {
      delayed.resolve(page([row("stale", true)]));
      await reading;
      await settle();
    });
    expect(baby.records.map((r) => r.id)).toEqual(["local"]);
    await act(async () => {
      await baby.sync();
    });
    expect(baby.records.map((r) => r.id)).toEqual(["local"]);
    expect(baby.state.routine_sync?.complete).toBe(true);
  });
  it("still restores remote routines when an unrelated attachment release fails", async () => {
    mock.api.records.mockImplementation(async (filters: any) => page(filters.kind ? [row("removed-remotely")] : []));
    await mount();
    await act(async () => {
      await baby.commit((s) => ({ ...s, fileReleases: ["retry-release"] }));
    });
    mock.api.releaseAttachment = vi.fn(async () => {
      throw Error("offline upload cleanup");
    });
    mock.api.records.mockResolvedValue(page([]));
    await act(async () => {
      await baby.sync();
    });
    expect(baby.records.some((r) => r.kind === "routine")).toBe(false);
    expect(baby.state.fileReleases).toEqual(["retry-release"]);
  });
  it("does not repopulate a deleted Baby generation from a held routine page", async () => {
    await mount();
    const delayed = held();
    mock.api.records.mockReturnValueOnce(delayed.promise);
    let reading!: Promise<void>;
    await act(async () => {
      reading = baby.sync();
      await settle();
    });
    mock.api.bootstrap.mockResolvedValue({ ...bootstrap, generation: 2, active: false });
    await act(async () => {
      await baby.erase();
    });
    await act(async () => {
      delayed.resolve(page([row("erased")]));
      await reading;
    });
    expect(baby.records).toEqual([]);
    expect(baby.state.routine_sync).toBeUndefined();
  });
  it("does not install a held account response after unmount", async () => {
    await mount();
    const delayed = held();
    mock.api.records.mockReturnValueOnce(delayed.promise);
    let reading!: Promise<void>;
    await act(async () => {
      reading = baby.sync();
      await settle();
      renderer!.unmount();
    });
    const previous = mock.state;
    delayed.resolve(page([row("previous-owner")]));
    await reading;
    expect(mock.state).toBe(previous);
  });
});


it("waits for a conflicted original save before admitting its automatic import", async () => {
  const profile = { ...bootstrap.profile, ai_consent: true, auto_process_shares: true };
  mock.api.bootstrap.mockResolvedValue({ ...bootstrap, profile });
  const source = { ...row("shared-source"), kind: "source" as const, data: { status: "saved" } };
  mock.saved = { ...emptyState(), bootstrap: { ...bootstrap, profile }, outbox: [
    { id: "save-original", generation: 1, type: "save", record: source, files: [], error: "Try again", conflict: true },
    { id: "automatic-import", generation: 1, type: "import", record_id: source.id, files: [], automatic: true },
  ] };
  mock.api.import = vi.fn(async () => ({ id: "automatic-import", record_id: source.id, status: "queued" }));
  await mount();
  expect(mock.api.import).not.toHaveBeenCalled();
  expect(baby.state.outbox).toHaveLength(2);
  await act(async () => { await baby.commit(s => ({ ...s, outbox: s.outbox.map(m => ({ ...m, error: undefined, conflict: false })) })); });
  await act(async () => { await baby.sync(); });
  expect(mock.api.save).toHaveBeenCalledOnce();
  expect(mock.api.import).toHaveBeenCalledOnce();
  expect(mock.api.save.mock.invocationCallOrder[0]).toBeLessThan(mock.api.import.mock.invocationCallOrder[0]);
  expect(mock.api.import.mock.calls[0][0]).toMatchObject({ id: "automatic-import", record_id: source.id, automatic: true });
});
it("drops withdrawn automatic work but keeps the original and explicit manual work", async () => {
  mock.saved = { ...emptyState(), bootstrap, outbox: [
    { id: "automatic-import", generation: 1, type: "import", record_id: "original", files: [], automatic: true },
    { id: "manual-import", generation: 1, type: "import", record_id: "manual", files: [], error: "retry manually" },
  ] };
  mock.api.import = vi.fn();
  await mount();
  expect(mock.api.import).not.toHaveBeenCalled();
  expect(baby.state.outbox.map(m => m.id)).toEqual(["manual-import"]);
});
it("revokes native authority before signing out or erasing server data", async () => {
  await mount();
  await act(async () => { await baby.erase(); });
  expect(mock.revoke.mock.invocationCallOrder[0]).toBeLessThan(mock.api.erase.mock.invocationCallOrder[0]);
  mock.revoke.mockClear();
  await act(async () => { await baby.signOut(); });
  expect(mock.revoke.mock.invocationCallOrder[0]).toBeLessThan(mock.signOut.mock.invocationCallOrder[0]);
});

it("does not revive an offline automatic import after remote permission off and on", async () => {
  mock.saved = { ...emptyState(), bootstrap, outbox: [
    { id: "old-automatic", generation: 1, type: "import", record_id: "original", files: [], automatic: true, automatic_epoch: 0 },
  ] };
  mock.api.bootstrap.mockResolvedValue({ ...bootstrap, profile: { ...bootstrap.profile,
    ai_consent: true, auto_process_shares: true, auto_process_epoch: 1 } });
  mock.api.import = vi.fn();
  await mount();
  expect(mock.api.import).not.toHaveBeenCalled();
  expect(baby.state.outbox).toHaveLength(0);
});

it("continues original and journal saves when automatic imports hit a quota", async () => {
  const { ApiError } = await import("./api");
  const profile = { ...bootstrap.profile, ai_consent: true, auto_process_shares: true, auto_process_epoch: 1 };
  mock.api.bootstrap.mockResolvedValue({ ...bootstrap, profile });
  const source = (id: string) => ({ ...row(id), kind: "source" as const, data: { status: "saved" } });
  mock.saved = { ...emptyState(), bootstrap: { ...bootstrap, profile }, outbox: [
    { id: "save-A", generation: 1, type: "save", record: source("A"), files: [] },
    { id: "import-A", generation: 1, type: "import", record_id: "A", files: [], automatic: true, automatic_epoch: 1 },
    { id: "save-B", generation: 1, type: "save", record: source("B"), files: [] },
    { id: "import-B", generation: 1, type: "import", record_id: "B", files: [], automatic: true, automatic_epoch: 1 },
    { id: "journal-save", generation: 1, type: "save", record: { ...row("journal"), kind: "journal" }, files: [] },
  ] };
  mock.api.import = vi.fn().mockRejectedValue(new ApiError("Daily allowance reached", 429));
  await mount();
  expect(mock.api.import).toHaveBeenCalledTimes(2);
  expect(baby.state.outbox.every(m => m.error === "Daily allowance reached")).toBe(true);
  expect(mock.api.save.mock.calls.map(([record]: [BabyRecord]) => record.id)).toEqual(["A", "B", "journal"]);
  expect(baby.state.outbox.map(m => m.id)).toEqual(["import-A", "import-B"]);
});
it("refreshes persisted native progress and its source when processing finishes", async () => {
  mock.saved = { ...emptyState(), bootstrap, imports: [{ id: "capture", record_id: "source", status: "queued" }] };
  mock.api.job = vi.fn(async () => ({ id: "capture", record_id: "source", status: "ready" }));
  mock.api.record = vi.fn(async () => ({ ...row("source"), kind: "source", data: { status: "ready", summary: "Extracted takeaway" } }));
  await mount();
  expect(baby.state.imports[0].status).toBe("ready");
  expect(baby.records.find(r => r.id === "source")?.data.summary).toBe("Extracted takeaway");
});
it("retains terminal polling until the updated source is safely persisted", async () => {
  const { ApiError } = await import("./api");
  const original = { ...row("source"), kind: "source" as const, data: { status: "queued" } };
  mock.saved = { ...emptyState(), bootstrap, records: [original],
    imports: [{ id: "capture", record_id: "source", status: "queued" }] };
  mock.api.job = vi.fn(async () => ({ id: "capture", record_id: "source", status: "ready" }));
  mock.api.record = vi.fn().mockRejectedValueOnce(new ApiError("Temporary failure", 503))
    .mockResolvedValue({ ...original, revision: 3, data: { status: "ready", summary: "Useful result" } });
  await mount();
  expect(baby.state.imports[0].status).toBe("queued");
  expect(baby.records.find(r => r.id === "source")?.data.summary).toBeUndefined();
  await act(async () => { await baby.sync(); });
  expect(baby.state.imports[0].status).toBe("ready");
  expect(baby.records.find(r => r.id === "source")?.data.summary).toBe("Useful result");
});

describe("independent durable outbox records", () => {
  it.each([403, 422, 429, 500, 503])("persists HTTP %i failure while care, source and reminder records continue", async (status) => {
    await mount();
    const journal = { ...row("photo"), kind: "journal" as const };
    const rows = [journal, { ...row("care"), kind: "diaper" as const }, { ...row("source"), kind: "source" as const }, row("reminder")];
    mock.api.save.mockImplementation(async (r: BabyRecord) => {
      if (r.id === journal.id) throw new ApiError("Could not save this change", status);
      return { ...r, revision: (r.revision ?? 0) + 1 };
    });
    await act(async () => { await baby.commit(s => ({ ...s, outbox: rows.map(record => ({ id: record.id, type: "save", generation: 1, record, files: [] })) })); });
    await act(async () => { await baby.sync(); });
    // Care goes first (Build 86); the rest in the order they were made.
    expect(mock.api.save.mock.calls.map(([r]: any[]) => r.id)).toEqual(["care", "photo", "source", "reminder"]);
    expect(mock.state?.outbox).toMatchObject([{ id: "photo", error: "Could not save this change" }]);
    await act(async () => { await baby.sync(); });
    expect(mock.api.save).toHaveBeenCalledTimes(4);
    // A cold provider restores the exact failed mutation; it never retries silently.
    mock.saved = mock.state;
    await act(async () => { renderer!.unmount(); });
    await mount();
    expect(baby.state.outbox[0].error).toBe("Could not save this change");
    expect(mock.api.save).toHaveBeenCalledTimes(4);
  });
  it("holds a later edit/delete behind failure, then advances revisions in order after Retry", async () => {
    await mount();
    const record = { ...row("journal", false, 1), kind: "journal" as const };
    await act(async () => { await baby.commit(s => ({ ...s, outbox: [
      { id: "first", type: "save", generation: 1, record, files: [], error: "Upload failed" },
      { id: "edit", type: "save", generation: 1, record: { ...record, body: "Updated" }, files: [] },
      { id: "delete", type: "delete", generation: 1, record },
    ] })); });
    await act(async () => { await baby.sync(); });
    expect(mock.api.save).not.toHaveBeenCalled(); expect(mock.api.remove).not.toHaveBeenCalled();
    await act(async () => { await baby.commit(s => ({ ...s, outbox: s.outbox.map(m => m.id === "first" ? { ...m, error: undefined } : m) })); });
    await act(async () => { await baby.sync(); });
    expect(mock.api.save.mock.calls.map(([r]: any[]) => r.revision)).toEqual([1, 2]);
    expect(mock.api.remove.mock.calls[0][0].revision).toBe(3);
    expect(mock.state?.outbox).toEqual([]);
  });
  it.each([0, 401])("pauses the whole pass on network/auth %i without marking records rejected", async (status) => {
    await mount();
    mock.api.save.mockRejectedValueOnce(new ApiError("Connection or sign in needed", status));
    await act(async () => { await baby.commit(s => ({ ...s, outbox: [row("first"), row("other")].map(record => ({ id: record.id, type: "save", generation: 1, record, files: [] })) })); });
    await act(async () => { await baby.sync(); });
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(mock.state?.outbox).toHaveLength(2);
    expect(mock.state?.outbox.every(m => !m.error)).toBe(true);
  });
});

it("keeps local file preparation failures on that entry while unrelated care syncs", async () => {
  await mount();
  vi.mocked(uploadFile).mockRejectedValueOnce(Error("Choose a file smaller than 25 MB."));
  const file = { id: "photo", uri: "file:///large.jpg", name: "large.jpg", mime_type: "image/jpeg" };
  await act(async () => { await baby.commit(s => ({ ...s, outbox: [
    { id: "photo", type: "save", generation: 1, record: { ...row("photo"), kind: "journal" }, files: [file] },
    { id: "care", type: "save", generation: 1, record: { ...row("diaper"), kind: "diaper" }, files: [] },
  ] })); });
  await act(async () => { await baby.sync(); });
  expect(mock.state?.outbox).toMatchObject([{ id: "photo", error: "Choose a file smaller than 25 MB.", files: [file] }]);
  expect(mock.api.save.mock.calls.map(([r]: any[]) => r.id)).toEqual(["diaper"]);
  expect(baby.error).toBe("");
});
it("holds source edits until a terminal import and rebases them before sending", async () => {
  const source = { ...row("source", false, 1), kind: "source" as const };
  mock.saved = { ...emptyState(), bootstrap, records: [source],
    imports: [{ id: "job", record_id: source.id, status: "queued", baseline: source }], outbox: [
      { id: "edit", type: "save", generation: 1, record: { ...source, body: "My later edit" }, files: [] },
    ] };
  mock.api.job = vi.fn(async () => ({ id: "job", record_id: source.id, status: "processing" }));
  mock.api.record = vi.fn(async () => ({ ...source, revision: 2 }));
  await mount();
  expect(mock.api.save).not.toHaveBeenCalled();
  expect(baby.state.outbox[0]).toMatchObject({ id: "edit", record: { revision: 1, body: "My later edit" } });
  mock.api.job.mockResolvedValue({ id: "job", record_id: source.id, status: "ready" });
  mock.api.record.mockResolvedValue({ ...source, revision: 3, data: { ...source.data, status: "ready", summary: "Processed summary" } });
  await act(async () => { await baby.sync(); await settle(); });
  expect(mock.api.save).toHaveBeenCalledOnce();
  expect(mock.api.save.mock.calls[0][0]).toMatchObject({ revision: 3, body: "My later edit", data: { status: "ready", summary: "Processed summary" } });
  expect(baby.state.outbox).toEqual([]);
});
it("restores phone-only files and errors without submitting them from a cold provider", async () => {
  const file = { id: "photo", uri: "file:///photo.jpg", name: "photo.jpg", mime_type: "image/jpeg" };
  mock.saved = { ...emptyState(), bootstrap, outbox: [
    { id: "kept", type: "save", generation: 1, record: { ...row("photo"), kind: "journal" }, files: [file], localOnly: true, error: "Upload failed" },
  ] };
  await mount();
  expect(baby.state.outbox[0]).toMatchObject({ localOnly: true, error: "Upload failed", files: [file] });
  expect(mock.api.save).not.toHaveBeenCalled();
});

describe("verified import completion (M1)", () => {
  const changes = [
    { title: "Other device title" }, { body: "Other device note" }, { child_id: "other-child" },
    { data: { topics: ["Other topic"] } }, { data: { source_text: "Other original" } },
    { data: { attachment_ids: ["other-photo"] } },
  ];
  it.each(changes)("conflicts instead of adopting a remote edit after import: %j", async (change) => {
    const source = { ...row("source", false, 1), kind: "source" as const };
    mock.saved = { ...emptyState(), bootstrap, records: [source], imports: [
      { id: "job", record_id: source.id, status: "processing", baseline: source },
    ], outbox: [{ id: "edit", type: "save", generation: 1, record: { ...source, body: "My local note" }, files: [] }] };
    mock.api.job = vi.fn(async () => ({ id: "job", record_id: source.id, status: "ready" }));
    mock.api.record = vi.fn(async () => ({ ...source, ...change, revision: 5 }));
    await mount();
    expect(mock.api.save).not.toHaveBeenCalled();
    expect(baby.state.outbox[0]).toMatchObject({ conflict: true, record: { revision: 1, body: "My local note" } });
  });
  it.each(changes)("conflicts on edits made during processing: %j", async (change) => {
    const source = { ...row("source", false, 1), kind: "source" as const };
    mock.saved = { ...emptyState(), bootstrap, records: [source], imports: [
      { id: "job", record_id: source.id, status: "processing", baseline: source },
    ], outbox: [{ id: "edit", type: "save", generation: 1, record: { ...source, body: "My local note" }, files: [] }] };
    mock.api.job = vi.fn(async () => ({ id: "job", record_id: source.id, status: "incomplete", error: "Edited while processing" }));
    mock.api.record = vi.fn(async () => ({ ...source, ...change, revision: 3 }));
    await mount();
    expect(mock.api.save).not.toHaveBeenCalled();
    expect(baby.state.outbox[0]).toMatchObject({ conflict: true, record: { revision: 1 } });
  });
  it("reconciles a completed admission replay after cold restore before releasing a later edit (S1)", async () => {
    const source = { ...row("source", false, 1), kind: "source" as const };
    mock.saved = { ...emptyState(), bootstrap, records: [source], outbox: [
      { id: "job", type: "import", generation: 1, record_id: source.id, files: [] },
      { id: "edit", type: "save", generation: 1, record: { ...source, body: "My note" }, files: [] },
    ] };
    mock.api.import = vi.fn(async () => {
      expect(mock.state?.outbox[0]).toMatchObject({ baseline: source });
      throw new ApiError("Offline before the admission receipt arrived", 0);
    });
    await mount();
    expect(baby.state.outbox[0]).toMatchObject({ baseline: source });
    mock.saved = mock.state;
    await act(async () => { renderer!.unmount(); });
    mock.api.import.mockResolvedValue({ id: "job", record_id: source.id, status: "ready" });
    mock.api.record = vi.fn(async () => ({ ...source, revision: 3, data: { ...source.data, status: "ready", source_text: "Acquired original" } }));
    await mount(); await act(settle);
    expect(mock.api.record).toHaveBeenCalledWith(source.id);
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(mock.api.save.mock.calls[0][0]).toMatchObject({ revision: 3, body: "My note", data: { source_text: "Acquired original" } });
    expect(baby.state.outbox).toEqual([]);
  });
});

it("checks Ask draft write leases inside the serialized commit (M3)", async () => {
  await mount();
  let valid = true;
  const draft = { ...row("draft"), kind: "journal" as const, body: "Stale question", files: [] };
  await act(async () => {
    const preceding = baby.commit(s => { valid = false; return s; });
    const saving = baby.saveDraft("chat:v2:guarded", draft, () => valid);
    await Promise.all([preceding, saving]);
  });
  expect(baby.state.drafts["chat:v2:guarded"]).toBeUndefined();
});

describe("fetching the other phone's changes", () => {
  const live = { ...bootstrap, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }] };
  const diaper = { ...optimisticRecord({ id: "theirs", kind: "diaper", title: "Diaper", body: "", child_id: null, occurred_at: "2026-11-05T00:00:00.000Z", data: { type: "wet" } }), revision: 1, space_id: "p" };
  const quiet = { spaces: [{ id: "p", generation: 1, access_version: 1, cursor: 3, has_more: false, reset: false, items: [] }], cursor: { p: 3 }, has_more: false, removed_space_ids: [] };
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  const setup = (answer: any, extra: object = {}) => {
    mock.api = { bootstrap: vi.fn(async () => answer), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined, changes: vi.fn(async () => quiet), ...extra };
    mock.saved = { ...emptyState(), bootstrap: answer } as unknown as DeviceState;
  };
  it("doesn't call /changes while the API doesn't list spaces, which is the flag off", async () => {
    setup(bootstrap);
    await mount(); await flush();
    expect(mock.api.changes).not.toHaveBeenCalled();
    expect(baby.error).toBe("");
  });
  it("carries on from its saved cursor, keeps what arrived, and tells screens to read again", async () => {
    setup(live);
    mock.saved!.changes = { cursor: { p: 2 }, access: { p: 1 } };
    mock.api.changes.mockResolvedValueOnce({ ...quiet, spaces: [{ ...quiet.spaces[0], items: [{ ...diaper, seq: 3, entity: "record" }] }] });
    await mount(); await flush();
    // A full pass's, so with no light pull's signal.
    expect(mock.api.changes.mock.calls[0]).toEqual([{ p: 2 }, { p: 1 }, undefined]);
    expect(baby.state.records.map((row) => row.id)).toContain("theirs");
    expect(baby.state.changes?.cursor.p).toBe(3);
    expect(baby.changeTick).toBe(1);
  });
  it("reads every page of a first snapshot in one go, up to a limit, and comes back for the rest", async () => {
    setup(live);
    let at = 0;
    mock.api.changes.mockImplementation(async () => { at++; const more = at < 25; return { ...quiet, has_more: more, cursor: { p: at }, spaces: [{ ...quiet.spaces[0], has_more: more, cursor: at }] }; });
    await mount(); await flush(); await flush();
    expect(at).toBe(25);
    expect(baby.state.changes?.cursor.p).toBe(25);
  });
  it("drops a read from before her access changed, so it can't put a family's rows back", async () => {
    const family = { id: "family-space", kind: "family", role: "parent", generation: 1, access_version: 1 };
    setup({ ...live, spaces: [...live.spaces, family] });
    await mount(); await flush();
    let answer: (value: RecordPage) => void = () => undefined;
    const usual = mock.api.records.getMockImplementation();
    mock.api.records.mockImplementation((filters: { kind?: string }) => filters.kind ? usual!(filters) : new Promise<RecordPage>((resolve) => { answer = resolve; }));
    let done: Promise<void> | undefined;
    await act(async () => { done = baby.refresh(); await flush(); });
    mock.api.records.mockImplementation(usual!);
    await act(async () => { await baby.commit((s) => ({ ...s, bootstrap: { ...s.bootstrap!, spaces: live.spaces } }) as DeviceState); });
    await act(async () => { answer(page([{ ...row("hers-no-more"), kind: "journal", space_id: "family-space" }])); await done; });
    expect(baby.state.records.some((r: BabyRecord) => r.id === "hers-no-more")).toBe(false);
  });
  it("still takes a read when her access hasn't changed", async () => {
    setup(live);
    await mount(); await flush();
    const usual = mock.api.records.getMockImplementation();
    mock.api.records.mockImplementation(async (filters: { kind?: string }) => filters.kind ? usual!(filters) : page([{ ...row("fresh"), kind: "journal" }]));
    await act(async () => { await baby.refresh(); });
    mock.api.records.mockImplementation(usual!);
    expect(baby.state.records.some((r: BabyRecord) => r.id === "fresh")).toBe(true);
  });
  it("still fetches the other phone's changes when a release keeps failing", async () => {
    setup(live, { releaseAttachment: vi.fn(async () => { throw new ApiError("Unavailable", 503); }) });
    mock.saved = { ...mock.saved, fileReleases: ["stuck"], fileUploads: { f: "stuck" } } as unknown as DeviceState;
    await mount(); await flush();
    expect(mock.api.changes).toHaveBeenCalled();
    expect(baby.state.fileReleases).toEqual(["stuck"]);
  });
  it("stops paging once the app goes to the background during a first snapshot", async () => {
    setup(live);
    const { AppState } = await import("react-native");
    let at = 0;
    mock.api.changes.mockImplementation(async () => {
      at++;
      if (at === 1) (AppState as { currentState: string }).currentState = "background";
      return { ...quiet, has_more: true, cursor: { p: at }, spaces: [{ ...quiet.spaces[0], has_more: true, cursor: at }] };
    });
    try {
      await mount(); await flush(); await flush();
      expect(at).toBe(1);
      expect(baby.state.changes?.cursor.p).toBe(1);
    } finally { (AppState as { currentState: string }).currentState = "active"; }
  });
  it("stops paging when the account has changed", async () => {
    setup(live);
    let at = 0;
    mock.api.changes.mockImplementation(async () => {
      at++;
      if (at === 1) await act(async () => { renderer?.unmount(); });
      return { ...quiet, has_more: true, cursor: { p: at }, spaces: [{ ...quiet.spaces[0], has_more: true, cursor: at }] };
    });
    await mount(); await flush();
    expect(at).toBe(1);
    renderer = undefined;
  });
  it("stops rather than spinning if an answer says there's more without moving on", async () => {
    setup(live);
    mock.api.changes.mockImplementation(async () => ({ ...quiet, has_more: true, spaces: [{ ...quiet.spaces[0], has_more: true }] }));
    await mount(); await flush(); await flush();
    expect(mock.api.changes.mock.calls.length).toBeLessThanOrEqual(3);
  });
  it("keeps quiet if the fetch fails: everything stays on this phone and the next pass asks again", async () => {
    setup(live, { changes: vi.fn(async () => { throw new ApiError("Offline", 0); }) });
    await mount(); await flush();
    expect(baby.error).toBe("");
    expect(baby.state.bootstrap).toMatchObject({ generation: 1 });
  });
});

describe("a family's protocol, through the sync loop", () => {
  const personal = "p", family = "f";
  const spaces = [{ id: personal, kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: family, kind: "family", role: "parent", generation: 1, access_version: 1 }];
  const live = { ...bootstrap, personal_space_id: personal, spaces, children: [{ id: "baby", name: "Baby", revision: 2, space_id: family, generation: 1 }] };
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  const none = { spaces: [], cursor: {}, has_more: false, removed_space_ids: [] };
  const feed = (revision = 3, space_id = personal) => ({ ...optimisticRecord({ id: "feed", kind: "feeding", title: "Feed", body: "", child_id: null, occurred_at: "2026-11-05T00:00:00.000Z", data: { method: "breast", state: "running", actions: [{ id: "s", action: "start", at: "2026-11-05T00:00:00.000Z", side: "left" }] } }), revision, space_id, generation: 1 });
  const tap = { id: "tap", generation: 1, space_id: personal, type: "feed_action" as const, record_id: "feed", action: { id: "tap", action: "finish" as const, at: "2026-11-05T00:10:00.000Z" } };
  const setup = (answer: any, saved: Partial<DeviceState>, extra: object = {}) => {
    mock.api = { bootstrap: vi.fn(async () => answer), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined, changes: vi.fn(async () => none), ...extra };
    mock.saved = { ...emptyState(), bootstrap: answer, version: 2, ...saved } as unknown as DeviceState;
  };
  const movedError = () => new MovedError({ space_id: family, generation: 1, revision: 4, record: feed(4, family) });
  it.each([false, true])("finishes a feed during lock before more uploads or maintenance (moved %s)", async (moved) => {
    const album = { ...feed(), id: "album", kind: "journal" as const, data: {} };
    const files = ["p1", "p2", "p3", "p4"].map(id => ({ id, uri: "file:///" + id, name: id + ".jpg", mime_type: "image/jpeg" }));
    const photos = { id: "photos", type: "save" as const, generation: 1, space_id: personal, record: album, files };
    const finish = { ...tap, hold_until: new Date(Date.now() + 8500).toISOString() };
    const applied = { ...feed(5, moved ? family : personal), data: { ...feed().data, actions: [...feed().data.actions!, { ...tap.action, revision: 5 }] } };
    const feedAction = vi.fn().mockResolvedValue(applied);
    if (moved) feedAction.mockRejectedValueOnce(movedError());
    const uploads: (() => void)[] = [];
    vi.mocked(uploadFile).mockReset().mockImplementation((_, f) => new Promise(done => uploads.push(() => done({ id: "saved-" + f.id } as never))));
    setup(live, { records: [feed(), album], outbox: [photos, finish] }, { feedAction });
    await mount(); await flush();
    expect(uploads).toHaveLength(2);
    mock.api.records.mockImplementation(() => new Promise(() => {}));
    (AppState as { currentState: string }).currentState = "background";
    try {
      await act(async () => { mock.foreground!("background"); await settle(); });
      await act(async () => { uploads[0](); uploads[1](); await settle(); });
      await flush();
      expect(feedAction).toHaveBeenCalledTimes(moved ? 2 : 1);
      expect(feedAction).toHaveBeenLastCalledWith("feed", tap.action, { generation: 1, space_id: moved ? family : personal });
      expect(baby.state.outbox.some(m => m.id === tap.id)).toBe(false);
    } finally { (AppState as { currentState: string }).currentState = "active"; }
  });
  it.each([true, false])("sends other released finishes before retrying a moved feed on lock (upload %s)", async uploading => {
    const hold_until = new Date(Date.now() + 8500).toISOString();
    const other = { ...tap, id: "second", record_id: "other", action: { ...tap.action, id: "second" }, hold_until };
    const feedAction = vi.fn().mockRejectedValueOnce(movedError()).mockImplementation(() => new Promise(() => {}));
    const uploads: (() => void)[] = [];
    const album = { ...feed(), id: "album", kind: "journal" as const, data: {} };
    const files = ["a", "b"].map(id => ({ id, uri: "file:///" + id, name: id + ".jpg", mime_type: "image/jpeg" }));
    const photos = { id: "photos", type: "save" as const, generation: 1, space_id: personal, record: album, files };
    vi.mocked(uploadFile).mockReset().mockImplementation((_, f) => new Promise(done => uploads.push(() => done({ id: "saved-" + f.id } as never))));
    setup(live, { records: [feed(), { ...feed(), id: "other" }, album], outbox: [...(uploading ? [photos] : []), { ...tap, hold_until }, other] }, { feedAction });
    await mount(); await flush();
    expect(uploads).toHaveLength(uploading ? 2 : 0);
    (AppState as { currentState: string }).currentState = "background";
    try {
      await act(async () => { mock.foreground!("background"); await settle(); });
      await act(async () => { uploads.forEach(land => land()); await settle(); });
      await flush();
      expect(feedAction.mock.calls.map(([id]) => id)).toEqual(["feed", "other"]);
    } finally { (AppState as { currentState: string }).currentState = "active"; }
  });
  it("retargets a tap whose feed moved, and sends the same action id to the new space", async () => {
    const applied = { ...feed(5, family), data: { ...feed().data, actions: [...feed().data.actions!, { ...tap.action, revision: 5 }] } };
    const feedAction = vi.fn().mockRejectedValueOnce(movedError()).mockResolvedValue(applied);
    setup(live, { records: [feed()], outbox: [tap] }, { feedAction });
    await mount(); await flush(); await flush();
    expect(feedAction).toHaveBeenCalledTimes(2);
    expect(feedAction.mock.calls[0]).toEqual(["feed", tap.action, { generation: 1, space_id: personal }]);
    expect(feedAction.mock.calls[1]).toEqual(["feed", tap.action, { generation: 1, space_id: family }]);
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records[0]).toMatchObject({ space_id: family, revision: 5 });
  });
  it("keeps a tap that got 404 when the row is still known here: same action id, later, and never drops the feed", async () => {
    const feedAction = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404)), record = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404));
    setup(live, { records: [feed()], outbox: [tap] }, { feedAction, record });
    await mount(); await flush();
    expect(baby.state.outbox).toHaveLength(1);
    expect(baby.state.outbox[0]).toMatchObject({ id: "tap" });
    expect(baby.state.records.map((row) => row.id)).toContain("feed");
    expect(baby.state.feedNotices ?? []).toEqual([]);
    expect(mock.api.changes).toHaveBeenCalled();
  });
  it("keeps the tap if the row was never cached here and nothing says it was removed", async () => {
    const feedAction = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404)), record = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404));
    setup(live, { records: [], outbox: [tap] }, { feedAction, record });
    await mount(); await flush();
    expect(baby.state.outbox).toMatchObject([{ id: "tap", action: { id: "tap" } }]);
    expect(baby.state.feedNotices ?? []).toEqual([]);
  });
  it("keeps the tap through an access reset, which empties the cache but says nothing about this row", async () => {
    const feedAction = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404)), record = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404));
    const changes = vi.fn(async () => ({ ...none, spaces: [{ id: personal, generation: 1, access_version: 2, cursor: 0, has_more: false, reset: true, items: [] }] }));
    setup(live, { records: [feed()], outbox: [tap] }, { feedAction, record, changes });
    await mount(); await flush();
    expect(baby.state.outbox).toMatchObject([{ id: "tap" }]);
    expect(baby.state.feedNotices ?? []).toEqual([]);
  });
  it("believes a removal /changes reported on an earlier pass", async () => {
    const feedAction = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404)), record = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404));
    setup(live, { records: [], outbox: [tap], removed: [`${personal}:feed`] }, { feedAction, record });
    await mount(); await flush();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.feedNotices).toEqual(["This feed was removed."]);
  });
  it("only believes a feed is gone once /changes says it was removed", async () => {
    const feedAction = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404)), record = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404));
    const changes = vi.fn(async () => ({ ...none, spaces: [{ id: personal, generation: 1, access_version: 1, cursor: 9, has_more: false, reset: false, items: [{ id: "feed", removed: true, seq: 9 }] }] }));
    setup(live, { records: [feed()], outbox: [tap] }, { feedAction, record, changes });
    await mount(); await flush();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.feedNotices).toEqual(["This feed was removed."]);
  });
  it("with the flag off, a tap's 404 still means the feed was removed, as before", async () => {
    const feedAction = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404)), record = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404));
    const { space_id: _, ...plain } = tap;
    setup(bootstrap, { records: [optimisticRecord({ id: "feed", kind: "feeding", title: "", body: "", child_id: null, occurred_at: "2026-11-05T00:00:00.000Z", data: { state: "running" } })], outbox: [plain] }, { feedAction, record });
    await mount(); await flush();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.feedNotices).toEqual(["This feed was removed."]);
  });
  it("sends items an older build gave up on after a 404, once, on updating", async () => {
    const save = { id: "old", generation: 1, type: "save" as const, files: [], error: unavailableMessage, record: { id: "e", kind: "diaper" as const, title: "", body: "", child_id: null, occurred_at: "2026-11-05T00:00:00.000Z", data: {}, revision: 2 } };
    const saved = { ...optimisticRecord(save.record), revision: 3 }, saveCall = vi.fn(async () => saved);
    setup(bootstrap, { outbox: [save], version: undefined }, { save: saveCall });
    await mount(); await flush();
    expect(saveCall).toHaveBeenCalledTimes(1);
    expect(baby.state.outbox).toEqual([]);
  });
  it("stops a new diaper before uploading photos when the parent is now a caregiver", async () => {
    const save = vi.fn(), queued = { id: "q", generation: 1, space_id: family, type: "save", files: [{ id: "pic", uri: "file:///photo.jpg", mime_type: "image/jpeg" }],
      record: { id: "d", kind: "diaper", title: "Poo", body: "note", child_id: "baby", occurred_at: "2026-11-05T00:00:00.000Z", data: { type: "dirty" } } };
    vi.mocked(uploadFile).mockClear();
    setup({ ...live, spaces: [spaces[0], { ...spaces[1], role: "caregiver", access_version: 2 }] }, { bootstrap: live, outbox: [queued] } as never, { save });
    await mount(); await flush();
    expect(uploadFile).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(baby.state.outbox[0]).toMatchObject({ id: "q", files: queued.files, error: expect.stringContaining("without photos") });
  });
  it("on removal purges the family's rows and queue, and leaves the rest working", async () => {
    const shared = feed(3, family), save = vi.fn(async (value: any) => ({ ...optimisticRecord(value), revision: 1 })), mine = { id: "mine", generation: 1, space_id: personal, type: "save" as const, files: [], record: { id: "mine", kind: "diaper" as const, title: "", body: "", child_id: null, occurred_at: "2026-11-05T00:00:00.000Z", data: {} } };
    const queued = { ...tap, space_id: family };
    setup({ ...live, spaces: [spaces[0]], children: [] }, { bootstrap: live, records: [shared], outbox: [queued, mine] } as never, { save, feedAction: vi.fn() });
    await mount(); await flush();
    expect(baby.state.records.map((row) => row.id)).toEqual(["mine"]);
    expect(mock.api.feedAction).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    expect(baby.state.outbox).toEqual([]);
  });
  it("finishes a removal it learned of after the flag was off, when it had no list to compare", async () => {
    const shared = feed(3, family);
    setup({ ...live, spaces: [spaces[0]], children: [] }, { bootstrap: bootstrap, records: [shared], outbox: [{ ...tap, space_id: family }] } as never, { feedAction: vi.fn() });
    await mount(); await flush();
    expect(baby.state.records.map((row) => row.id)).toEqual([]);
    expect(mock.api.feedAction).not.toHaveBeenCalled();
    expect(baby.state.outbox).toEqual([]);
  });
  describe("on joining a family", () => {
    const own = { id: "mine", name: "Mia", revision: 1, space_id: personal, generation: 1 }, theirs = { id: "fam", name: "Mia", revision: 1, space_id: family, generation: 1 };
    const before = { ...live, spaces: [spaces[0]], children: [own] }, after = { ...live, children: [own, theirs] };
    it("picks the family's baby for what she logs next, and leaves queued work and drafts where they were going", async () => {
      const save = vi.fn(async (value: any, _fence?: unknown) => ({ ...optimisticRecord(value), revision: 1 }));
      const queued = { id: "q", generation: 1, space_id: personal, type: "save" as const, files: [], record: { id: "q", kind: "diaper" as const, title: "", body: "", child_id: "mine", occurred_at: "2026-11-05T00:00:00.000Z", data: {} } };
      const draft = { id: "d", kind: "diaper" as const, title: "", body: "half typed", child_id: "mine", occurred_at: "2026-11-05T00:00:00.000Z", data: {}, files: [] };
      setup(after, { bootstrap: before, selectedChild: "mine", outbox: [queued], drafts: { "new:diaper": draft } } as never, { save });
      await mount(); await flush();
      expect(baby.state.selectedChild).toBe("fam");
      expect(save.mock.calls[0][0]).toMatchObject({ id: "q", child_id: "mine" });
      expect(save.mock.calls[0][1]).toEqual({ generation: 1, space_id: personal });
      expect(baby.state.drafts["new:diaper"]).toMatchObject({ child_id: "mine", space_id: personal, body: "half typed" });
    });
    it("doesn't change her choice on an ordinary refresh", async () => {
      setup(after, { bootstrap: after, selectedChild: "mine" } as never);
      await mount(); await flush();
      expect(baby.state.selectedChild).toBe("mine");
    });
  });
  it("forgets a held invite code when the account signs out", async () => {
    const family_ = await import("./family");
    family_.holdInvite({ id: "i", code: "hfbi_v1.x", role: "parent", expires_at: "2026-11-12T00:00:00Z", space_id: family }, "owner");
    setup(live, {});
    await mount(); await flush();
    await act(async () => { await baby.signOut(); });
    expect(family_.heldInvite("owner", family)).toBeNull();
  });
  it("purges nothing when the flag goes off, since the API has stopped saying", async () => {
    const shared = feed(3, family);
    setup(bootstrap, { bootstrap: live, records: [shared] } as never);
    await mount(); await flush();
    expect(baby.state.records.map((row) => row.id)).toEqual(["feed"]);
  });
  it("still sends a stamped change if the flag goes off, and doesn't refuse every save over a family's generation", async () => {
    const save = vi.fn(async (value: any) => ({ ...optimisticRecord(value), revision: 1 })), row = { id: "m", generation: 1, space_id: personal, type: "save" as const, base: { after: [] }, files: [], record: { id: "m", kind: "diaper" as const, title: "", body: "", child_id: null, occurred_at: "2026-11-05T00:00:00.000Z", data: {} } };
    const shared = { ...row, id: "s", generation: 9, space_id: family, record: { ...row.record, id: "s" } };
    setup({ ...bootstrap }, { bootstrap: { ...bootstrap }, outbox: [row, shared] } as never, { save });
    await mount(); await flush();
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => { await baby.commit((s) => ({ ...s, askNoticeSeen: true })); });
    expect(baby.state.askNoticeSeen).toBe(true);
  });
  describe("when the personal space is erased from another phone", () => {
    const cleared = { ...live, generation: 2, spaces: [{ ...spaces[0], generation: 2 }, spaces[1]] };
    const familyDraft = { id: "fd", kind: "journal", title: "", body: "family words", child_id: null, occurred_at: "2026-11-05T00:00:00.000Z", data: {}, files: [{ id: "f", uri: "file:///family.jpg", name: "family.jpg", mime_type: "image/jpeg" }], space_id: family };
    const queued = { ...tap, space_id: family, id: "fam", action: { ...tap.action, id: "fam" } };
    it("keeps the family's drafts and queue, its files, and pending captures", async () => {
      const { clearFiles } = await import("./files");
      vi.mocked(clearFiles).mockClear();
      mock.clearShares.mockClear();
      setup(cleared, { bootstrap: live, records: [feed(3, family)], outbox: [queued], drafts: { "record:fd": familyDraft, "new:journal": { ...familyDraft, id: "p", space_id: personal } } } as never, { feedAction: vi.fn(async () => feed(4, family)) });
      await mount(); await flush();
      expect(Object.keys(baby.state.drafts)).toEqual(["record:fd"]);
      expect(mock.clearShares).not.toHaveBeenCalled();
      expect((vi.mocked(clearFiles).mock.calls.at(-1)![1] as () => ReadonlySet<string>)()).toEqual(new Set(["file:///family.jpg"]));
    });
    it("doesn't refuse every save while the personal space waits to be started again", async () => {
      setup({ ...cleared, active: false, spaces: [spaces[1]] }, { bootstrap: live, records: [feed(3, family)], outbox: [queued] } as never, { feedAction: vi.fn() });
      await mount(); await flush();
      expect(baby.state.outbox.map((m) => m.id)).toEqual(["fam"]);
      expect(baby.state.bootstrap?.active).toBe(false);
      expect(baby.error).toBe("");
    });
    it("still clears everything with no family", async () => {
      mock.clearShares.mockClear();
      setup({ ...bootstrap, generation: 2 }, { bootstrap, outbox: [] } as never);
      await mount(); await flush();
      expect(mock.clearShares).toHaveBeenCalledWith(true, baby.owner);
    });
  });
  it("treats a release of an upload that's already gone as done, so it can't hold up the pass", async () => {
    const releaseAttachment = vi.fn().mockRejectedValue(new ApiError("Unavailable", 404));
    setup(live, { fileReleases: ["retired"], fileUploads: { f: "retired" } }, { releaseAttachment });
    await mount(); await flush();
    expect(baby.state.fileReleases).toEqual([]);
    expect(mock.api.changes).toHaveBeenCalled();
    expect(baby.error).toBe("");
  });
  it("lets go of a family's upload in that family, and of her own in her own space", async () => {
    const releaseAttachment = vi.fn(async () => undefined);
    setup(live, { fileReleases: ["fam-up", "own-up"], fileReleaseFences: { "fam-up": { generation: 1, space_id: family } } }, { releaseAttachment });
    await mount(); await flush();
    expect(releaseAttachment.mock.calls).toEqual([["fam-up", { generation: 1, space_id: family }], ["own-up", live.generation]]);
    expect(baby.state.fileReleases).toEqual([]);
    expect(baby.state.fileReleaseFences ?? {}).toEqual({});
  });
  it.each([
    ["a family she's left", { "gone-up": { generation: 1, space_id: "left" } }, undefined],
    ["a family begun again", { "gone-up": { generation: 0, space_id: family } }, undefined],
    ["a family that refuses it", { "gone-up": { generation: 1, space_id: family } }, 403],
    ["a family whose data changed", { "gone-up": { generation: 1, space_id: family } }, 409],
  ])("never lets a release for %s stop the sync, and lets it go", async (_, fences, refusal) => {
    const releaseAttachment = vi.fn(async () => { if (refusal) throw new ApiError("Refused", refusal); });
    setup(live, { fileReleases: ["gone-up"], fileReleaseFences: fences }, { releaseAttachment });
    await mount(); await flush();
    expect(releaseAttachment).toHaveBeenCalledTimes(refusal ? 1 : 0);
    expect(baby.state.fileReleases).toEqual([]);
    expect(baby.state.fileReleaseFences ?? {}).toEqual({});
    expect(baby.error).toBe("");
  });
});
describe("the recheck: drafts, removal proof and files", () => {
  const p = "p", f = "f", own = { id: p, kind: "personal", role: "parent", generation: 1, access_version: 1 }, fam = { id: f, kind: "family", role: "parent", generation: 1, access_version: 1 };
  const quiet = { spaces: [], cursor: {}, has_more: false, removed_space_ids: [] };
  const settled = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  const account = (over: object) => { mock.api = { bootstrap: vi.fn(async () => over), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined, changes: vi.fn(async () => quiet) }; };
  const source = (over: object = {}) => ({ id: "draft", kind: "source", title: "T", body: "Keep these words", child_id: null, occurred_at: "2026-11-05T00:00:00Z", data: { topics: [], status: "saved" }, files: [], ...over }) as never;
  it("a new Shared draft is stamped when it's saved, so erasing the personal space leaves it", async () => {
    const before = { ...bootstrap, personal_space_id: p, spaces: [own, fam] }, after = { ...before, generation: 2, spaces: [{ ...own, generation: 2 }, fam] };
    account(before);
    mock.saved = { ...emptyState(), version: 2, bootstrap: before } as never;
    await mount(); await settled();
    await act(async () => { await baby.saveDraft("new:source", source({ shared: true })); await settle(); });
    expect(baby.state.drafts["new:source"]).toMatchObject({ space_id: f, generation: 1, shared: true });
    mock.api.bootstrap = vi.fn(async () => after);
    await act(async () => { await baby.refresh(); await settle(); });
    expect(baby.state.drafts["new:source"]).toMatchObject({ body: "Keep these words", space_id: f });
  });
  it("a new draft she made Just me is stamped personal, and erasure takes it", async () => {
    const before = { ...bootstrap, personal_space_id: p, spaces: [own, fam] }, after = { ...before, generation: 2, spaces: [{ ...own, generation: 2 }, fam] };
    account(before);
    mock.saved = { ...emptyState(), version: 2, bootstrap: before } as never;
    await mount(); await settled();
    await act(async () => { await baby.saveDraft("new:source", source({ shared: false })); await settle(); });
    expect(baby.state.drafts["new:source"]).toMatchObject({ space_id: p });
    mock.api.bootstrap = vi.fn(async () => after);
    await act(async () => { await baby.refresh(); await settle(); });
    expect(baby.state.drafts["new:source"]).toBeUndefined();
  });
  it("changing her mind moves the stamp with the choice", async () => {
    const before = { ...bootstrap, personal_space_id: p, spaces: [own, fam] };
    account(before);
    mock.saved = { ...emptyState(), version: 2, bootstrap: before } as never;
    await mount(); await settled();
    await act(async () => { await baby.saveDraft("new:source", source({ shared: true })); await settle(); });
    await act(async () => { await baby.saveDraft("new:source", source({ ...baby.state.drafts["new:source"], shared: false })); await settle(); });
    expect(baby.state.drafts["new:source"]).toMatchObject({ space_id: p, shared: false });
    await act(async () => { await baby.saveDraft("new:source", source({ ...baby.state.drafts["new:source"], shared: true })); await settle(); });
    expect(baby.state.drafts["new:source"]).toMatchObject({ space_id: f, shared: true });
  });
  it("a late save from an editor opened before joining can't overwrite the destination joining gave it", async () => {
    const before = { ...bootstrap, personal_space_id: p, spaces: [own] };
    account(before);
    mock.saved = { ...emptyState(), version: 2, bootstrap: before, drafts: { "new:source": source() } } as never;
    await mount(); await settled();
    const lateSave = baby.saveDraft;
    mock.api.bootstrap = vi.fn(async () => ({ ...before, spaces: [own, fam] }));
    await act(async () => { await baby.refresh(); await settle(); });
    expect(baby.state.drafts["new:source"].space_id).toBe(p);
    await act(async () => { await lateSave("new:source", source({ body: "Last private words" })); await settle(); });
    const { choiceFor } = await import("./spaces");
    expect(baby.state.drafts["new:source"]).toMatchObject({ body: "Last private words", space_id: p });
    expect(choiceFor(baby.state.bootstrap, baby.state.drafts["new:source"])?.space_id).toBe(p);
  });
  it("with no family yet, a new draft is stamped personal, and joining leaves it there", async () => {
    const before = { ...bootstrap, personal_space_id: p, spaces: [own] };
    account(before);
    mock.saved = { ...emptyState(), version: 2, bootstrap: before } as never;
    await mount(); await settled();
    await act(async () => { await baby.saveDraft("new:source", source()); await settle(); });
    expect(baby.state.drafts["new:source"]).toMatchObject({ space_id: p, generation: 1 });
  });
  it("an edit of a saved entry keeps its own space", async () => {
    const before = { ...bootstrap, personal_space_id: p, spaces: [own, fam] };
    account(before);
    mock.saved = { ...emptyState(), version: 2, bootstrap: before } as never;
    await mount(); await settled();
    await act(async () => { await baby.saveDraft("edit:x", source({ existing: true, space_id: f, generation: 1 })); await settle(); });
    expect(baby.state.drafts["edit:x"]).toMatchObject({ space_id: f });
    expect(baby.state.drafts["edit:x"].shared).toBeUndefined();
  });
  it("with the flag off, a draft is left unstamped", async () => {
    account(bootstrap);
    mock.saved = { ...emptyState(), version: 2, bootstrap } as never;
    await mount(); await settled();
    await act(async () => { await baby.saveDraft("new:source", source()); await settle(); });
    expect(baby.state.drafts["new:source"].space_id).toBeUndefined();
  });
  describe("a removal only counts in its own space", () => {
    const live = { ...bootstrap, active: true, personal_space_id: p, spaces: [own, fam], children: [] };
    const feed = { ...optimisticRecord({ id: "feed", kind: "feeding", title: "Feed", body: "", child_id: null, occurred_at: "2026-11-05T00:00:00Z", data: { method: "breast", state: "running", actions: [{ id: "start", action: "start", side: "left", at: "2026-11-05T00:00:00Z" }] } as never }), revision: 2, space_id: f, generation: 1 };
    const tap = { id: "tap", type: "feed_action", record_id: "feed", space_id: f, generation: 1, action: { id: "tap", action: "finish", at: "2026-11-05T00:10:00Z" } };
    const refused = () => ({ feedAction: vi.fn(async () => { throw new ApiError("Unavailable", 404); }), record: vi.fn(async () => { throw new ApiError("Unavailable", 404); }) });
    const answer = (items: object[], removed: string[] = [], space = p) => ({ spaces: [{ id: space, generation: 1, access_version: 1, cursor: 10, has_more: false, reset: false, items }], cursor: { [space]: 10 }, has_more: false, removed_space_ids: removed });
    it("an old personal move tombstone can't discard a family tap when removal happens after bootstrap", async () => {
      const changes = vi.fn(async () => answer([{ id: "feed", seq: 10, removed: true }], [f]));
      mock.api = { bootstrap: vi.fn(async () => live), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined, changes, ...refused() };
      mock.saved = { ...emptyState(), version: 2, bootstrap: live, records: [feed], outbox: [tap] } as never;
      await mount(); await settled();
      expect(changes).toHaveBeenCalled();
      expect(baby.state.outbox).toEqual([]);
      expect(baby.state.feedNotices ?? []).not.toContain("This feed was removed.");
    });
    it("a tombstone from the personal space alone doesn't discard a family tap, even with the family still here", async () => {
      const changes = vi.fn(async () => answer([{ id: "feed", seq: 10, removed: true }]));
      mock.api = { bootstrap: vi.fn(async () => live), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined, changes, ...refused() };
      mock.saved = { ...emptyState(), version: 2, bootstrap: live, records: [feed], outbox: [tap] } as never;
      await mount(); await settled();
      expect(baby.state.outbox).toMatchObject([{ id: "tap" }]);
      expect(baby.state.outbox[0]).not.toHaveProperty("left_space");
      expect(baby.state.feedNotices ?? []).toEqual([]);
    });
    it("a removal from the family's own space still settles the tap", async () => {
      const changes = vi.fn(async () => answer([{ id: "feed", seq: 10, removed: true }], [], f));
      mock.api = { bootstrap: vi.fn(async () => live), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined, changes, ...refused() };
      mock.saved = { ...emptyState(), version: 2, bootstrap: live, records: [feed], outbox: [tap] } as never;
      await mount(); await settled();
      expect(baby.state.outbox).toEqual([]);
      expect(baby.state.feedNotices).toContain("This feed was removed.");
    });
  });
  it("erasure racing a new family draft keeps that draft's file", async () => {
    const { clearFiles } = await import("./files");
    const live = { ...bootstrap, personal_space_id: p, spaces: [own, fam] };
    account(live);
    mock.saved = { ...emptyState(), version: 2, bootstrap: live } as never;
    await mount(); await settled();
    let release = () => undefined as void;
    mock.clear.mockImplementationOnce(() => new Promise<void>((yes) => { release = yes; }));
    mock.api.bootstrap = vi.fn(async () => ({ ...live, generation: 2, spaces: [{ ...own, generation: 2 }, fam] }));
    let refreshing: Promise<void> | undefined;
    await act(async () => { refreshing = baby.refresh(); await settle(); });
    const file = { id: "new-file", uri: "file:///new-family.jpg", name: "photo.jpg", mime_type: "image/jpeg" };
    const draft = source({ id: "new-draft", space_id: f, generation: 1, shared: true, files: [file] });
    await act(async () => { await baby.saveDraft("new:source", draft); await settle(); });
    vi.mocked(clearFiles).mockClear();
    await act(async () => { release(); await refreshing; await settle(); });
    expect(baby.state.drafts["new:source"]).toMatchObject({ id: "new-draft", files: [file] });
    const keep = vi.mocked(clearFiles).mock.calls.at(-1)?.[1] as () => ReadonlySet<string>;
    expect(keep().has(file.uri)).toBe(true);
  });
});
describe("this phone and the push flag", () => {
  it("with the flag off it never registers, and only forgets what it holds at sign-out", async () => {
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.pushEnsure).not.toHaveBeenCalled();
    await act(async () => { await baby.registerPush(); });
    expect(mock.pushEnsure).not.toHaveBeenCalled();
  });
  it("with the flag on it registers under the personal generation", async () => {
    mock.api.bootstrap = vi.fn(async () => ({ ...bootstrap, generation: 4, reminders: { push: true } }));
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.pushEnsure).toHaveBeenCalledWith(4);
  });
  it("sign-out ends the registration before the session goes", async () => {
    await mount();
    await act(async () => { await baby.signOut(); });
    expect(mock.pushEnd).toHaveBeenCalledOnce();
    expect(mock.pushEnd.mock.invocationCallOrder[0]).toBeLessThan(mock.signOut.mock.invocationCallOrder[0]);
  });
  it("a sign-out that was interrupted ends it when it picks up again", async () => {
    mock.cleanupOwner = "owner";
    await mount();
    expect(mock.pushEnd).toHaveBeenCalledOnce();
    expect(mock.pushEnd.mock.invocationCallOrder[0]).toBeLessThan(mock.signOut.mock.invocationCallOrder[0]);
  });
});
describe("reminder settings saved with no signal", () => {
  const change = { id: "prefs", generation: 1, type: "reminder_prefs" as const, patch: { kinds: { event: { enabled: true } } } },
    saved = { quiet_hours: null, kinds: { event: { enabled: true, break_through: false, hours: null, feed_hours: null, sleep_hours: null } } };
  const holding = (extra = {}) => {
    mock.api.bootstrap = vi.fn(async () => ({ ...bootstrap, reminders: { push: true } }));
    mock.api.pushPrefs = vi.fn(async () => saved);
    mock.saved = { ...emptyState(), bootstrap, outbox: [{ ...change, ...extra }] } as unknown as DeviceState;
  };
  it("goes when it can, and keeps what the API answered", async () => {
    holding();
    mock.api.savePushPrefs = vi.fn(async () => saved);
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.savePushPrefs).toHaveBeenCalledWith(change.patch, 1);
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.reminderPrefs).toEqual(saved);
  });
  it("offline it stays queued and shows no problem", async () => {
    holding();
    mock.api.savePushPrefs = vi.fn(async () => { throw new ApiError("Could not connect", 0); });
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.outbox).toHaveLength(1);
    expect(baby.state.outbox[0].error).toBeUndefined();
  });
  it("a server problem retries later rather than asking her", async () => {
    holding();
    mock.api.savePushPrefs = vi.fn(async () => { throw new ApiError("Down", 503); });
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.outbox[0]).toMatchObject({ attempts: 1 });
    expect(baby.state.outbox[0].error).toBeUndefined();
    expect((baby.state.outbox[0] as { hold_until?: string }).hold_until).toBeTruthy();
  });
  it("reads the settings once with the flag on, and never with it off", async () => {
    mock.api.pushPrefs = vi.fn(async () => saved);
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.pushPrefs).not.toHaveBeenCalled();
    mock.api.bootstrap = vi.fn(async () => ({ ...bootstrap, reminders: { push: true } }));
    await act(async () => { await baby.sync(); await settle(); });
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.pushPrefs).toHaveBeenCalledOnce();
    expect(baby.state.reminderPrefs).toEqual(saved);
  });
  it("a failed read stays quiet", async () => {
    mock.api.bootstrap = vi.fn(async () => ({ ...bootstrap, reminders: { push: true } }));
    mock.api.pushPrefs = vi.fn(async () => { throw new ApiError("Not found", 404); });
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.error).toBe("");
  });
});
describe("reminder settings while the flag is off", () => {
  const change = { id: "prefs", generation: 1, type: "reminder_prefs" as const, patch: { kinds: { event: { enabled: true } } } };
  it("a queued change isn't sent, and isn't lost", async () => {
    mock.saved = { ...emptyState(), bootstrap, outbox: [change] } as unknown as DeviceState;
    mock.api.savePushPrefs = vi.fn();
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.savePushPrefs).not.toHaveBeenCalled();
    expect(baby.state.outbox.map((m) => m.id)).toEqual(["prefs"]);
    expect(baby.state.outbox[0].error).toBeUndefined();
    expect(baby.error).toBe("");
  });
  it("it goes when the flag comes back", async () => {
    mock.saved = { ...emptyState(), bootstrap, outbox: [change] } as unknown as DeviceState;
    mock.api.savePushPrefs = vi.fn(async () => ({ quiet_hours: null, kinds: {} }));
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    mock.api.bootstrap = vi.fn(async () => ({ ...bootstrap, reminders: { push: true } }));
    mock.api.pushPrefs = vi.fn(async () => ({ quiet_hours: null, kinds: {} }));
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.savePushPrefs).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
  });
  it("the flag going off between the bootstrap and the request keeps it too", async () => {
    mock.saved = { ...emptyState(), bootstrap: { ...bootstrap, reminders: { push: true } }, outbox: [change] } as unknown as DeviceState;
    mock.api.bootstrap = vi.fn(async () => ({ ...bootstrap, reminders: { push: true } }));
    mock.api.pushPrefs = vi.fn(async () => ({ quiet_hours: null, kinds: {} }));
    mock.api.savePushPrefs = vi.fn(async () => { throw new ApiError("Not found", 404); });
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.outbox.map((m) => m.id)).toEqual(["prefs"]);
    expect(baby.state.outbox[0].error).toBeUndefined();
    expect(baby.error).toBe("");
  });
  it("reading the settings is refused here too, so no caller can ask with the flag off", async () => {
    mock.api.pushPrefs = vi.fn();
    await mount();
    await act(async () => { await baby.refreshPrefs(); });
    expect(mock.api.pushPrefs).not.toHaveBeenCalled();
  });
});
describe("what Today shows from the API", () => {
  const item = { id: "r", kind: "event", text: "Visit at 3", due_at: "2026-11-06T00:00:00Z", delivery: "accepted", identity: "i", data: {} };
  it("with the flag off it asks nothing", async () => {
    mock.api.dueReminders = vi.fn();
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.dueReminders).not.toHaveBeenCalled();
  });
  it("with the flag on it reads what's due and sends what she dismissed", async () => {
    mock.api.bootstrap = vi.fn(async () => ({ ...bootstrap, reminders: { push: true } }));
    mock.api.pushPrefs = vi.fn(async () => ({ quiet_hours: null, kinds: {} }));
    mock.api.dueReminders = vi.fn(async () => ({ items: [item] }));
    mock.api.dismissReminder = vi.fn(async () => undefined);
    mock.saved = { ...emptyState(), bootstrap, dismissing: ["old"] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.dismissReminder).toHaveBeenCalledWith("old");
    expect(baby.state.dueReminders).toEqual([item]);
    expect(baby.state.dismissing).toEqual([]);
  });
  it("a failure reading them can't touch the sync", async () => {
    mock.api.bootstrap = vi.fn(async () => ({ ...bootstrap, reminders: { push: true } }));
    mock.api.pushPrefs = vi.fn(async () => ({ quiet_hours: null, kinds: {} }));
    mock.api.dueReminders = vi.fn(async () => { throw new ApiError("Not found", 404); });
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.error).toBe("");
  });
});
describe("the offline copy and the push flag", () => {
  const listed = { id: "u", kind: "event", identity: "i", fire_at: "2030-01-01T00:00:00Z", text: "x", time_sensitive: false, data: {} };
  it("with the flag off, this phone never looks, asks or arms anything", async () => {
    mock.api.upcomingReminders = vi.fn();
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.copies).not.toHaveBeenCalled();
    expect(mock.api.upcomingReminders).not.toHaveBeenCalled();
  });
  it("the flag going off takes what it held with it", async () => {
    mock.saved = { ...emptyState(), bootstrap: { ...bootstrap, reminders: { push: true } }, upcomingReminders: [listed] } as unknown as DeviceState;
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.upcomingReminders).toBeUndefined();
    expect(mock.copies).toHaveBeenLastCalledWith("owner", []);
  });
  it("online it holds no copies, though it knows what's waiting", async () => {
    mock.api.bootstrap = vi.fn(async () => ({ ...bootstrap, reminders: { push: true } }));
    mock.api.pushPrefs = vi.fn(async () => ({ quiet_hours: null, kinds: {} }));
    mock.api.dueReminders = vi.fn(async () => ({ items: [] }));
    mock.api.upcomingReminders = vi.fn(async () => ({ items: [listed] }));
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.upcomingReminders).toEqual([listed]);
    expect(mock.copies).toHaveBeenLastCalledWith("owner", []);
  });
});
describe("telling the API what this phone holds", () => {
  const on = { ...bootstrap, reminders: { push: true, routines: true } }, kept = row("kept", true, 3);
  const local = () => ({ identifier: "n", content: { data: reminderNotificationData("owner", 1, kept) } });
  const flagOn = (answer: typeof bootstrap = on) => {
    mock.api.bootstrap = vi.fn(async () => answer);
    mock.api.pushPrefs = vi.fn(async () => ({ quiet_hours: null, kinds: {} }));
    mock.api.dueReminders = vi.fn(async () => ({ items: [] }));
    mock.api.upcomingReminders = vi.fn(async () => ({ items: [] }));
    mock.api.reportRoutines = vi.fn(async () => ({ held: 1 }));
    mock.api.records = vi.fn(async (filters: { kind?: string }) => page(filters.kind === "routine" ? [kept] : []));
    mock.scheduled = [local()];
  };
  const syncs = async (times = 1) => { for (let i = 0; i < times; i++) await act(async () => { await baby.sync(); await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }); };
  it("with the flag off, or before the migration, it says nothing", async () => {
    flagOn({ ...bootstrap, reminders: { push: true } } as typeof bootstrap);
    await mount();
    await syncs();
    expect(mock.api.reportRoutines).not.toHaveBeenCalled();
    flagOn(bootstrap);
    await syncs();
    expect(mock.api.reportRoutines).not.toHaveBeenCalled();
  });
  it("reports what's really scheduled, and only when that changes", async () => {
    flagOn();
    await mount();
    await syncs(2);
    expect(mock.api.reportRoutines).toHaveBeenCalledOnce();
    expect(mock.api.reportRoutines).toHaveBeenCalledWith("install-1", { kept: routineSchedule(kept.data) });
    mock.scheduled = [];
    await syncs();
    expect(mock.api.reportRoutines).toHaveBeenCalledTimes(2);
    expect(mock.api.reportRoutines).toHaveBeenLastCalledWith("install-1", {});
  });
  it("doesn't report for a phone the API refused to register", async () => {
    flagOn();
    mock.pushEnsure.mockResolvedValue(false);
    await mount();
    await syncs();
    expect(mock.api.reportRoutines).not.toHaveBeenCalled();
  });
  it("reporting changes nothing on the phone: every schedule stays in charge", async () => {
    flagOn();
    await mount();
    await syncs();
    expect(mock.clear).not.toHaveBeenCalled();
  });
  it("a phone the API has lost registers again, quietly", async () => {
    flagOn();
    mock.api.reportRoutines = vi.fn(async () => { throw new ApiError("Not found", 404); });
    await mount();
    await syncs();
    expect(mock.pushForget).toHaveBeenCalled();
    expect(baby.error).toBe("");
  });
  it("offline it tries again later, and says nothing", async () => {
    flagOn();
    mock.api.reportRoutines = vi.fn(async () => { throw new ApiError("Could not connect", 0); });
    await mount();
    await syncs();
    expect(mock.pushForget).not.toHaveBeenCalled();
    expect(baby.error).toBe("");
    mock.api.reportRoutines = vi.fn(async () => ({ held: 1 }));
    await syncs();
    expect(mock.api.reportRoutines).toHaveBeenCalledOnce();
  });
});

describe("visit privacy at actual sync admission", () => {
  const live = { ...bootstrap, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, { id: "f", kind: "family", role: "parent", generation: 1, access_version: 1 }] },
    event = { ...optimisticRecord({ id: "v", kind: "event", title: "Visit", body: "", child_id: null, occurred_at: "2026-11-06T00:00:00Z", data: { timezone: "UTC", category: "appointment" } }), space_id: "f" },
    note = { id: "m", generation: 1, space_id: "p", type: "save", files: [], record: { id: "n", kind: "journal", title: "Private", body: "my words", child_id: null, occurred_at: "2026-11-06T00:00:00Z", data: { event_id: "v" } } };
  function setupVisit(cached: boolean, failure?: ApiError) {
    mock.saved = { ...emptyState(), bootstrap: live, records: cached ? [event] : [], outbox: [note] } as DeviceState;
    mock.api.bootstrap = vi.fn(async () => live);
    mock.api.records = vi.fn(async (filters: any) => page(cached && !filters.kind ? [event] : []));
    mock.api.changes = vi.fn(async () => ({ spaces: [], cursor: {}, has_more: false, removed_space_ids: [] }));
    mock.api.save = vi.fn(async () => { throw failure ?? Error("A cross-space note must not reach save"); });
  }
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  it("holds a known cross-space note before any save request", async () => {
    setupVisit(true); await mount(); await flush();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.error).toBe("");
    expect(mock.api.save).not.toHaveBeenCalled();
    expect(baby.state.outbox[0].error).toMatch(/can’t be attached across/);
    expect((baby.state.outbox[0] as any).record.body).toBe("my words");
  });
  it("resumes a stopped visit write after changes move the event into its target space", async () => {
    setupVisit(true);
    const returned = { ...event, space_id: "p", revision: 2 };
    mock.api.changes.mockResolvedValueOnce({ spaces: [{ id: "p", generation: 1, access_version: 1, cursor: 1, has_more: false, reset: false, items: [{ ...returned, entity: "record", seq: 1 }] }], cursor: { p: 1 }, has_more: false, removed_space_ids: [] });
    mock.api.save = vi.fn(async (record: any) => ({ ...record, space_id: "p", revision: 1 }));
    await mount(); await flush(); await act(async () => { await baby.sync(); await settle(); }); await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
  });
  it("does not retry an unrelated relation refusal when no link mismatch was repaired", async () => {
    setupVisit(true, new ApiError("Related rows must stay together", 422, false, "related_space"));
    mock.saved!.records = [{ ...event, space_id: "p" }];
    mock.api.records = vi.fn(async () => page([{ ...event, space_id: "p" }]));
    await mount(); await flush(); await act(async () => { await baby.sync(); await settle(); }); await flush();
    expect(mock.api.save).toHaveBeenCalledOnce(); expect(baby.state.outbox[0].error).toMatch(/can’t be attached across/);
  });
  it.each([true, false])("maps only the exact API relation reason to cross-space recovery (%s)", async (relation) => {
    setupVisit(false, new ApiError("Other invalid details", 422, false, relation ? "related_space" : undefined));
    await mount(); await flush();
    expect(mock.api.save).toHaveBeenCalledTimes(1);
    expect(baby.state.outbox[0].error).toBe(relation ? "This note can’t be attached across personal and family spaces. Save it privately in Journal, without the visit link, or discard it." : "Other invalid details");
  });
});

it("drops a late editor cleanup after family removal", async () => {
  const live = { ...bootstrap, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }] };
  mock.api.bootstrap = vi.fn(async () => live); mock.saved = { ...emptyState(), bootstrap: live } as DeviceState;
  await mount();
  const draft = { id: "shared", kind: "journal", title: "Shared", body: "unsaved words", child_id: null, occurred_at: "2026-11-06T00:00:00Z", space_id: "former-family", existing: true, files: [{ id: "photo", name: "private.jpg", mime_type: "image/jpeg", uri: "file:///private.jpg" }], data: {} } as const;
  await act(async () => { await baby.saveDraft("record:shared", { ...draft, files: [...draft.files] }); });
  expect(baby.state.outbox).toEqual([]); expect(baby.state.drafts).toEqual({});
  expect(baby.state.heldDrafts ?? []).toEqual([]);
  await act(async () => { await baby.saveDraft("record:shared", { ...draft, files: [...draft.files] }); });
  expect(baby.state.heldDrafts ?? []).toEqual([]);
});

it("removes former-family recovery files through the provider's personal-generation cleanup", async () => {
  const own = { ...bootstrap, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }] },
    file = { id: "held-photo", uri: "file:///held-photo", name: "held.jpg", mime_type: "image/jpeg" },
    held = { id: "held", draft: { id: "entry", kind: "journal", title: "Held", body: "unsaved words", child_id: null, occurred_at: "2026-11-06T00:00:00Z", data: {}, space_id: "former-family", files: [file] } };
  mock.saved = { ...emptyState(), bootstrap: own, heldDrafts: [held], fileUploads: { [file.id]: "upload" } } as DeviceState;
  mock.api.bootstrap = vi.fn(async () => ({ ...own, generation: 2, spaces: [{ ...own.spaces[0], generation: 2 }] }));
  await mount();
  expect(baby.state.heldDrafts).toEqual([]); expect(baby.state.fileUploads).toEqual({});
  const cleanup = vi.mocked(clearFiles).mock.calls.at(-1)!;
  expect(cleanup).toBeDefined(); expect((cleanup[1] as () => Set<string>)().has(file.uri)).toBe(false);
});

it.each([false, true])("Discard removes only the unreferenced held photo (also referenced: %s)", async (shared) => {
  const own = { ...bootstrap, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }] },
    file = { id: "photo", uri: "file:///private-photo", name: "photo.jpg", mime_type: "image/jpeg" },
    draft = { id: "entry", kind: "journal", title: "Draft", body: "words", child_id: null, occurred_at: "2026-11-06T00:00:00Z", data: {}, space_id: "p", files: [file] } as const;
  mock.saved = { ...emptyState(), bootstrap: own, heldDrafts: [{ id: "held", draft: { ...draft, files: [file] } }], drafts: shared ? { other: { ...draft, files: [file] } } : {} } as DeviceState;
  mock.api.bootstrap = vi.fn(async () => own); await mount(); vi.mocked(removeLocal).mockClear();
  await act(async () => { await baby.discardHeld("held"); });
  expect(baby.state.heldDrafts).toEqual([]);
  if (shared) expect(removeLocal).not.toHaveBeenCalled();
  else expect(removeLocal).toHaveBeenCalledWith(expect.any(String), file.uri);
});

it("rechecks old Retry evidence before sending when a flag-off bootstrap regains spaces", async () => {
  const next = { ...bootstrap, generation: 2, personal_space_id: "personal-space", spaces: [{ id: "personal-space", kind: "personal", role: "parent", generation: 2, access_version: 1 }, { id: "family-space", kind: "family", role: "parent", generation: 1, access_version: 1 }] };
  mock.saved = { ...emptyState(), bootstrap: { ...next, personal_space_id: undefined, spaces: undefined }, outbox: legacy.rejoined } as unknown as DeviceState;
  mock.api.bootstrap = vi.fn(async () => next); await mount();
  await act(async () => { await baby.sync(); });
  expect(mock.api.save).not.toHaveBeenCalled(); expect(baby.state.outbox).toEqual([]);
  expect(baby.state.heldDrafts!.some((held) => held.draft.body === "half typed")).toBe(true);
});

it("keeps cached family records, drafts, contacts, and files untouched on offline cold start or flag-off rollback", async () => {
  const file = { id: "fam-photo", uri: "file:///fam-photo.jpg", name: "fam.jpg", mime_type: "image/jpeg" };
  const live = { ...bootstrap, active: true, personal_space_id: "p",
    spaces: [{ id: "p", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 },
      { id: "f", kind: "family" as const, role: "parent" as const, generation: 2, access_version: 1 }],
    care_contacts: { space_id: "f", space_generation: 2, revision: 1, shared: true } };
  const famRow = { ...row("fam-row"), kind: "journal" as const, space_id: "f", generation: 2 };
  const famDraft = { id: "fam-draft", kind: "journal" as const, title: "Draft", body: "words", child_id: null, occurred_at: "2026-11-04T00:00:00Z", data: {}, space_id: "f", generation: 2, files: [file] };
  const peopleDraft = { generation: 1, to: { kind: "family" as const, space_id: "f", space_generation: 2, epoch: "e1", revision: 1 }, base: { entries: [], call_sheet: [] }, people: { entries: [{ id: "p1", name: "OB", phone: "555-0100", note: null, call: true }], call_sheet: ["p1"] } };
  const contactDraft = { generation: 1, to: { kind: "family" as const, space_id: "f", space_generation: 2, epoch: "e1", revision: 1 }, edits: { doctor: { phone: "555-0101" } } };
  mock.saved = { ...emptyState(), bootstrap: live, records: [famRow], drafts: { d: famDraft }, peopleDraft, contactDraft } as DeviceState;
  mock.api.bootstrap = vi.fn(async () => { throw new ApiError("Offline", 0); });
  vi.mocked(removeLocal).mockClear();
  await mount();
  expect(baby.state.records).toContainEqual(famRow);
  expect(baby.state.drafts.d).toEqual(famDraft);
  expect(baby.state.bootstrap?.care_contacts).toEqual(live.care_contacts);
  expect(baby.state.peopleDraft).toEqual(peopleDraft);
  expect(baby.state.contactDraft).toEqual(contactDraft);
  expect(removeLocal).not.toHaveBeenCalled();

  // Flag-off / API rollback (spaces undefined) through mergeBootstrap keeps records, drafts, contacts, contact drafts, and files.
  mock.api.bootstrap = vi.fn(async () => ({ ...live, spaces: undefined }));
  await act(async () => { await baby.refresh(); });
  expect(baby.state.records).toContainEqual(famRow);
  expect(baby.state.drafts.d).toEqual(famDraft);
  expect(baby.state.bootstrap?.care_contacts).toEqual(live.care_contacts);
  expect(baby.state.peopleDraft).toEqual(peopleDraft);
  expect(baby.state.contactDraft).toEqual(contactDraft);
  expect(removeLocal).not.toHaveBeenCalled();
});

it("retries failed displaced-file deletes on subsequent commits and on launch", async () => {
  const file = { id: "fam-photo", uri: "file:///displaced.jpg", name: "fam.jpg", mime_type: "image/jpeg" };
  const own = { id: "p", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 };
  const fam = { id: "f", kind: "family" as const, role: "parent" as const, generation: 2, access_version: 1 };
  const live = { ...bootstrap, active: true, personal_space_id: "p", spaces: [own, fam] };
  const famDraft = { id: "fam-draft", kind: "journal" as const, title: "Draft", body: "words", child_id: null, occurred_at: "2026-11-04T00:00:00Z", data: {}, space_id: "f", generation: 2, files: [file] };
  mock.saved = { ...emptyState(), bootstrap: live, drafts: { d: famDraft } } as DeviceState;
  mock.api.bootstrap = vi.fn(async () => live);
  await mount();
  vi.mocked(removeLocal).mockReset();
  vi.mocked(removeLocal).mockRejectedValueOnce(new Error("busy"));
  await act(async () => { await baby.commit((s) => withoutFamily(s, "f", () => "left")); });
  expect(vi.mocked(removeLocal)).toHaveBeenCalledWith(expect.any(String), file.uri);
  expect(baby.state.pendingFileDeletes).toEqual([file.uri]);

  // Retry succeeds on a later commit and clears pendingFileDeletes.
  vi.mocked(removeLocal).mockResolvedValueOnce(undefined);
  await act(async () => { await baby.commit((s) => s); });
  expect(vi.mocked(removeLocal)).toHaveBeenCalledTimes(2);
  expect(baby.state.pendingFileDeletes).toBeUndefined();

  // Launch retries persisted pendingFileDeletes even offline.
  await act(async () => renderer!.unmount()); renderer = undefined;
  vi.mocked(removeLocal).mockReset();
  vi.mocked(removeLocal).mockResolvedValueOnce(undefined);
  mock.saved = { ...emptyState(), bootstrap: { ...live, spaces: [own] }, pendingFileDeletes: ["file:///retry-on-launch.jpg"] } as DeviceState;
  mock.api.bootstrap = vi.fn(async () => { throw new ApiError("Offline", 0); });
  await mount();
  expect(vi.mocked(removeLocal)).toHaveBeenCalledWith(expect.any(String), "file:///retry-on-launch.jpg");
  expect(baby.state.pendingFileDeletes).toBeUndefined();
});

it("fences a legacy diaper 409 reread even when bootstrap.spaces is undefined", async () => {
  const diaperRow = { ...optimisticRecord({ id: "diaper-1", kind: "diaper", title: "Diaper", body: "Their note", child_id: null, occurred_at: "2026-11-04T09:00:00Z", data: { type: "dirty" as const, color: "yellow" as const } }), revision: 1 };
  const colorEdit: Mutation = { id: "color-1", generation: 1, type: "save", files: [], record: { ...diaperRow, data: { type: "dirty", color: "green" } } };
  const verified = { ...diaperRow, revision: 2, data: { type: "dirty" as const, color: "green" as const } };
  let answer!: (r: BabyRecord) => void;
  const legacyBoot = { ...bootstrap, spaces: undefined };
  mock.api.bootstrap = vi.fn(async () => legacyBoot);
  mock.api.save = vi.fn(async () => { throw new ApiError("Changed", 409); });
  mock.api.record = vi.fn(() => new Promise<BabyRecord>((resolve) => { answer = resolve; }));
  mock.saved = { ...emptyState(), bootstrap: legacyBoot, records: [diaperRow], outbox: [colorEdit] } as unknown as DeviceState;
  await mount();
  await act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  // Retire the edit before the reread resolves.
  await act(async () => { await baby.commit((s) => ({ ...s, outbox: [] })); });
  await act(async () => { answer(verified); await settle(); });
  expect(baby.state.records.find((r) => r.id === "diaper-1")?.revision).toBe(1);

  // When the legacy edit is still queued, the verified reread installs normally.
  await act(async () => renderer!.unmount()); renderer = undefined;
  mock.api.record = vi.fn(async () => verified);
  mock.saved = { ...emptyState(), bootstrap: legacyBoot, records: [diaperRow], outbox: [colorEdit] } as unknown as DeviceState;
  await mount();
  await act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  expect(baby.state.records.find((r) => r.id === "diaper-1")?.revision).toBe(2);
  expect(baby.state.outbox).toEqual([]);
});

it("drops a 404 feed-action reread when family access_version changed instead of counting a stuck tap attempt", async () => {
  const own = { id: "p", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 };
  const fam = { id: "f", kind: "family" as const, role: "parent" as const, generation: 2, access_version: 1 };
  const live = { ...bootstrap, active: true, personal_space_id: "p", spaces: [own, fam] };
  const tap: Mutation = {
    id: "tap-404",
    generation: 2,
    space_id: "f",
    type: "feed_action",
    record_id: "feed-f",
    attempts: 4,
    action: { id: "act-1", action: "finish", at: "2026-11-04T09:00:00Z" },
  };
  let rejectRead!: (e: Error) => void;
  mock.api.bootstrap = vi.fn(async () => live);
  mock.api.feedAction = vi.fn(async () => { throw new ApiError("Not found", 404); });
  mock.api.record = vi.fn(() => new Promise<BabyRecord>((_resolve, reject) => { rejectRead = reject; }));
  mock.api.changes = vi.fn(async () => ({ spaces: [], cursor: {}, has_more: false, removed_space_ids: [] }));
  mock.saved = { ...emptyState(), bootstrap: live, outbox: [tap] } as unknown as DeviceState;
  await mount();
  await act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  // Family access_version bumps while the 404 reread is in flight.
  await act(async () => {
    await baby.commit((s) => ({
      ...s,
      bootstrap: { ...s.bootstrap!, spaces: [own, { ...fam, access_version: 2 }] },
    }));
  });
  await act(async () => { rejectRead(new ApiError("Not found", 404)); await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  const remaining = baby.state.outbox.find((m) => m.id === "tap-404");
  expect(remaining).toMatchObject({ attempts: 4 });
  expect(remaining?.error).toBeUndefined();
});

it("passes before.records into sanitizeFamilyAccess so an unscoped import for a purged family record is dropped", async () => {
  const live = { ...bootstrap, active: true, personal_space_id: "p",
    spaces: [{ id: "p", kind: "personal" as const, role: "parent" as const, generation: 1, access_version: 1 },
      { id: "f", kind: "family" as const, role: "parent" as const, generation: 2, access_version: 1 }] };
  const famSource = { ...row("fam-src"), kind: "source" as const, space_id: "f", generation: 2 };
  mock.saved = { ...emptyState(), bootstrap: live, records: [famSource], imports: [{ id: "receipt-job", status: "queued", record_id: "fam-src" }] } as DeviceState;
  mock.api.bootstrap = vi.fn(async () => live);
  await mount();
  expect(baby.state.imports).toEqual([{ id: "receipt-job", status: "queued", record_id: "fam-src" }]);
  // Leaving the family drops famSource from records; before.records still identifies receipt-job as family-scoped.
  await act(async () => { await baby.commit((s) => withoutFamily(s, "f", () => "left")); });
  expect(baby.state.imports).toEqual([]);
});

it("rejects a late paste commit after an account switch even when its API lease is unchanged", async () => {
  await mount();
  const previous = baby, lease = mock.lease, hashing = held();
  const apply = vi.fn((state: DeviceState) => ({ ...state, outbox: [...state.outbox, { id: "late-paste", generation: 1, type: "save" as const, record: row("late-paste"), files: [] }] }));
  let rejection: unknown;
  const pending = (async () => {
    await hashing.promise;
    try { await previous.commit(apply); } catch (error) { rejection = error; }
  })();
  await act(async () => {
    mock.user = "another-account";
    renderer!.update(React.createElement(BabyProvider, null, React.createElement(Probe)));
    await settle();
  });
  expect(mock.lease).toBe(lease);
  await act(async () => { hashing.resolve(page([])); await pending; });
  expect(rejection).toEqual(Error("Your account changed."));
  expect(apply).not.toHaveBeenCalled();
  expect(baby.state.outbox).toEqual([]);
});

it.each(["journal", "event"] as const)("retries an attributed %s after an API rollback and cold relaunch without losing its words", async (kind) => {
  const text = "Private first test 💛";
  const record = { id: "attributed", kind, title: "Original words", body: text, child_id: null, occurred_at: "2026-11-04T00:00:00Z", data: { paste_origin: { text, start: 0, end: text.length, original: kind === "journal" }, ...(kind === "event" ? { category: "appointment" as const, timezone: "UTC" } : {}) } };
  let available = false;
  mock.api = { bootstrap: vi.fn(async () => ({ ...bootstrap, visit_import_available: available })), identity: vi.fn(async () => ({ id: "owner" })), records: vi.fn(async () => page([])), lease: () => mock.lease, assertLease: () => undefined,
    save: vi.fn(async (given: any) => { if (!available) throw new ApiError("Import support is temporarily unavailable", 503); return { ...optimisticRecord(given), revision: 1 }; }) };
  mock.saved = { ...emptyState(), bootstrap: { ...bootstrap, visit_import_available: true }, outbox: [{ id: "write-attributed", generation: 1, type: "save", record, files: [] }] } as unknown as DeviceState;
  await mount();await act(async () => { await baby.sync();await settle(); });
  expect(baby.state.outbox).toHaveLength(1);expect(baby.state.outbox[0].error).toBeUndefined();
  expect(baby.state.outbox[0]).toMatchObject({ record, attempts: 1 });
  mock.saved = baby.state;
  await act(async () => renderer!.unmount());renderer = undefined;
  available = true;await mount();
  await act(async () => { await vi.advanceTimersByTimeAsync(6000);await settle();await baby.sync();await settle(); });
  expect(baby.state.outbox).toEqual([]);
  expect(mock.api.save).toHaveBeenLastCalledWith(record, 1);
  expect(baby.state.records.filter((row) => row.id === record.id)).toHaveLength(1);
  expect(baby.state.records.find((row) => row.id === record.id)?.data.paste_origin?.text).toBe(text);
});


it.each(["journal", "event"] as const)("automatically delivers an attributed %s after a real API-client racing 422 and cold restart", async (kind) => {
  const { createBabyApi } = await vi.importActual<typeof import("./api")>("./api");
  const text = "Private racing rollback words 💛", record = { id: "race-attributed", kind, title: "Original", body: text, child_id: null, occurred_at: "2026-11-04T00:00:00Z", data: { paste_origin: { text, start: 0, end: text.length, original: kind === "journal" }, ...(kind === "event" ? { timezone: "UTC", category: "appointment" as const } : {}) } };
  let available = true, race = true;
  const transport = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/identity")) return Response.json({ id: "owner" });
    if (path.endsWith("/bootstrap")) return Response.json({ ...bootstrap, ...(available ? { visit_import_available: true } : {}) });
    if (path.endsWith("/records") && init?.method === "POST") {
      if (race) { race = false;available = false;return Response.json({ detail: "Enter valid details for this entry" }, { status: 422 }); }
      return Response.json({ ...optimisticRecord(JSON.parse(String(init.body))), revision: 1 });
    }
    return Response.json(page([]));
  });
  const real = () => createBabyApi("https://service.example", async () => "token", () => true, transport, () => mock.state?.bootstrap ?? mock.saved?.bootstrap);
  mock.api = real();
  mock.saved = { ...emptyState(), bootstrap: { ...bootstrap, visit_import_available: true }, outbox: [{ id: "write-race", generation: 1, type: "save", record, files: [] }] } as unknown as DeviceState;
  await mount();await act(async () => { await baby.sync();await settle(); });
  expect(baby.state.outbox).toHaveLength(1);
  expect(baby.state.outbox[0]).toMatchObject({ record, attempts: 1 });
  expect(baby.state.outbox[0].error).toBeUndefined();
  mock.saved = baby.state;await act(async () => renderer!.unmount());renderer = undefined;
  available = true;mock.api = real();await mount();
  await act(async () => { await vi.advanceTimersByTimeAsync(6000);await settle();await baby.sync();await settle(); });
  expect(baby.state.outbox).toEqual([]);
  expect(baby.state.records.filter((row) => row.id === record.id)).toHaveLength(1);
  expect(baby.state.records.find((row) => row.id === record.id)?.body).toBe(text);
  const writes = transport.mock.calls.filter(([url, init]) => String(url).endsWith("/records") && init?.method === "POST");
  expect(writes).toHaveLength(2);expect(writes[0][1]?.body).toBe(writes[1][1]?.body);
});
describe("the care widgets' hooks", () => {
  beforeEach(() => {
    care.order = [];
    care.publish.mockReset().mockImplementation(async (state: DeviceState) => { care.order.push(`publish ${state.bootstrap ? "merged" : "empty"}`); });
    care.flush.mockReset().mockImplementation(async (online?: boolean) => { care.order.push(online === false ? "flush offline" : "flush"); return null; });
    care.clear.mockReset().mockImplementation(async () => { care.order.push("clear"); });
    const read = mock.api.bootstrap;
    mock.api.bootstrap = vi.fn(async () => { care.order.push("bootstrap"); return read(); });
    mock.signOut.mockImplementation(async () => { care.order.push("clerk sign-out"); });
  });
  it("sends what the extension queued before the first sync, and publishes what that sync merged", async () => {
    await mount();
    expect(care.order.indexOf("flush")).toBeGreaterThan(-1);
    expect(care.order.slice(care.order.indexOf("flush"))).toEqual(["flush", "bootstrap", "publish merged"]);
    expect(care.publish.mock.calls[0][2]).toBe("owner");
    // The widget's state is checked for another account's as soon as the account is known, and flushes are hers only.
    expect(care.adopt).toHaveBeenCalledWith("owner");
    expect(care.flush).toHaveBeenCalledWith(true, "owner");
    // The feed Live Activities follow the rows, as this account.
    expect(care.activities).toHaveBeenCalled();
    expect(care.activities.mock.calls.at(-1)![2]).toBe("owner");
    expect(care.publish.mock.calls[0][4]).toBeInstanceOf(Date);
  });
  it("sends no feed cards while signing out, or while an erase is under way", async () => {
    await mount();
    // The erase empties the state while it runs: a card sent for that would end or start activities mid-erase.
    const emptied: unknown[] = [];
    care.activities.mockReset().mockImplementation(async (state: DeviceState) => {
      if (!state.bootstrap) emptied.push(state);
      return true;
    });
    mock.api.bootstrap.mockResolvedValue({ ...bootstrap, generation: 2, active: false });
    await act(async () => { await baby.erase(); });
    expect(care.erase).toHaveBeenCalled();
    expect(emptied).toEqual([]);
    care.activities.mockClear();
    await act(async () => { await baby.signOut(); await settle(); });
    expect(care.activities).not.toHaveBeenCalled();
  });
  it.each(["refresh", "refreshProfiles"] as const)("tells the widgets when %s detects erasure on another phone", async (method) => {
    await mount();
    care.publish.mockClear();
    const read = mock.api.bootstrap;
    mock.api.bootstrap = vi.fn(async () => ({ ...(await read()), active: false, spaces: [] }));
    await act(async () => {
      const merged = await baby[method]();
      if (method === "refreshProfiles") expect(merged).toBe(true);
      await settle();
    });
    expect(care.publish).toHaveBeenCalled();
    expect(care.publish.mock.calls.at(-1)![0].bootstrap).toMatchObject({ active: false });
  });
  it("publishes erasure even if reminder cleanup fails after merging a new generation", async () => {
    await mount();
    care.publish.mockClear();
    const read = mock.api.bootstrap;
    mock.api.bootstrap = vi.fn(async () => ({ ...(await read()), generation: 2, active: false, spaces: [] }));
    mock.clear.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Reminder cleanup failed"));
    await act(async () => {
      await expect(baby.refreshProfiles()).rejects.toThrow("Reminder cleanup failed");
      await settle();
    });
    expect(baby.state.bootstrap).toMatchObject({ active: false, generation: 2 });
    expect(care.publish).toHaveBeenCalled();
    expect(care.publish.mock.calls.at(-1)![0].bootstrap).toMatchObject({ active: false, generation: 2 });
  });
  it("publishes nothing from the cache when the sync's bootstrap fails", async () => {
    await mount();
    care.publish.mockClear();
    mock.api.bootstrap = vi.fn(async () => { throw new ApiError("offline", 0); });
    await act(async () => { mock.foreground!("active"); await settle(); });
    expect(care.publish).not.toHaveBeenCalled();
  });
  it("sends widget taps before syncing when the app comes back to the foreground", async () => {
    await mount();
    care.order = [];
    await act(async () => { mock.foreground!("active"); await settle(); });
    expect(care.order.slice(0, 2)).toEqual(["flush", "bootstrap"]);
  });
  it("doesn't wait on the widget flush while offline, and flushes before syncing once back online", async () => {
    await mount();
    await act(async () => { network.listener!({ isConnected: false, isInternetReachable: false }); await settle(); });
    care.order = [];
    await act(async () => { mock.foreground!("active"); await settle(); });
    // Offline, the sync doesn't run, so nothing waits on the widget flush.
    expect(care.order).toEqual([]);
    await act(async () => { network.listener!({ isConnected: true, isInternetReachable: true }); await settle(); });
    expect(care.order.slice(0, 2)).toEqual(["flush", "bootstrap"]);
  });
  it("retries widget taps on every online sync, Sync now and the timer included, not only on foreground", async () => {
    await mount();
    care.order = [];
    await act(async () => { await baby.sync(); await settle(); });
    expect(care.order.slice(0, 2)).toEqual(["flush", "bootstrap"]);
    care.order = [];
    await act(async () => { await baby.sync(); await settle(); });
    expect(care.order.slice(0, 2)).toEqual(["flush", "bootstrap"]);
  });
  it("clears the widgets at sign-out, before Clerk signs out", async () => {
    await mount();
    care.order = [];
    await act(async () => { await baby.signOut(); });
    expect(care.order).toEqual(["clear", "clerk sign-out"]);
  });
});

describe("a family made while a pass is in flight never wipes a dismissed alert (#979 round 16)", () => {
  const child = { id: "baby", name: "Mia", revision: 1, due_date: "2026-11-20", space_id: "p" },
    personal = { id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, family = { id: "f", kind: "family", role: "parent", generation: 2, access_version: 1 },
    only = { ...bootstrap, active: true, personal_space_id: "p", spaces: [personal], children: [child] },
    both = { ...bootstrap, active: true, personal_space_id: "p", spaces: [personal, family], children: [{ ...child, space_id: "f", revision: 2 }] },
    contraction = (k: number, space: string, revision: number): BabyRecord => ({ ...optimisticRecord({ id: `c${k}`, kind: "contraction", title: "Contraction", body: "", child_id: "baby",
      occurred_at: new Date(Date.parse("2026-11-04T12:00:00.000Z") - k * 300_000).toISOString(), data: { end_at: new Date(Date.parse("2026-11-04T12:00:00.000Z") - k * 300_000 + 60_000).toISOString() } }), revision, space_id: space }),
    alert = { at: "2026-11-04T12:00:00.000Z", anchorId: "c0", rule: { apart_min: 5, long_min: 1, hours: 1 }, dismissed: true, notice: "2026-11-04T12:00:00.000Z", author: "" },
    leaf = (id: string, cursor: number, items: any[], generation = 1) => ({ id, generation, access_version: 1, cursor, has_more: false, reset: false, items }),
    moved = (fresh: BabyRecord[] = []) => ({ cursor: { p: 20, f: 14 }, has_more: false, removed_space_ids: [], spaces: [
      leaf("p", 20, [{ id: "baby", seq: 6, removed: true }, ...Array.from({ length: 13 }, (_, k) => ({ id: `c${k}`, seq: 7 + k, removed: true })), ...fresh.map((r, k) => ({ ...r, seq: 30 + k, entity: "record" }))]),
      leaf("f", 14, [{ ...both.children[0], seq: 1, entity: "child" }, ...Array.from({ length: 13 }, (_, k) => ({ ...contraction(k, "f", 2), seq: 2 + k, entity: "record" }))], 2)] });
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.saved = { ...emptyState(), bootstrap: only, records: Array.from({ length: 13 }, (_, k) => contraction(k, "p", 1)), laborAlerts: { baby: alert }, changes: { cursor: { p: 5 }, access: { p: 1 } } } as unknown as DeviceState;
  });
  it("reads the bootstrap again when an answer names a family it doesn't list, so the move is taken in whole and the alert is kept", async () => {
    let made = false;
    mock.api = { ...mock.api, bootstrap: vi.fn(async () => (made ? both : only)), changes: vi.fn(async () => { const first = !made; made = true; const answer = moved(); return first ? answer : { ...answer, spaces: [leaf("p", 20, []), answer.spaces[1]] }; }) };
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.laborAlerts?.baby).toEqual(alert);
    expect(baby.state.bootstrap?.children.map((c) => c.space_id)).toEqual(["f"]);
    expect(baby.state.records.filter((r) => r.kind === "contraction").map((r) => r.space_id)).toEqual(Array(13).fill("f"));
    expect(baby.state.changes?.cursor).toMatchObject({ p: 20, f: 14 });
  });
  it("holds in ONE pass too: two queued taps the API says were removed each pull changes, and a third pull follows, with no bootstrap listing the family in between", async () => {
    const tap = (id: string, record_id: string) => ({ id, generation: 1, type: "session_action" as const, record_id, action: { id, action: "tap" as const, at: "2026-11-04T12:10:00.000Z" } });
    mock.saved = { ...mock.saved!, outbox: [tap("t1", "c3"), tap("t2", "c4")] } as DeviceState;
    mock.api = { ...mock.api, bootstrap: vi.fn(async () => only), changes: vi.fn(async () => moved()),
      sessionAction: vi.fn(async () => { throw new ApiError("Not found", 404); }), record: vi.fn(async () => { throw new ApiError("Not found", 404); }) };
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(mock.api.changes.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(baby.state.laborAlerts?.baby).toEqual(alert);
    expect(baby.state.bootstrap?.children.map((c) => c.space_id)).toEqual(["p"]);
  });
  it("takes a move whose family pages run to a second page in whole, in order, once the bootstrap lists the family, and the dismissal is kept", async () => {
    let made = false;
    const first = moved(), firstPage = { ...first, has_more: true, cursor: { p: 20, f: 7 }, spaces: [first.spaces[0], { ...first.spaces[1], cursor: 7, has_more: true, items: first.spaces[1].items.slice(0, 7) }] },
      secondPage = { cursor: { p: 20, f: 14 }, has_more: false, removed_space_ids: [], spaces: [leaf("p", 20, []), leaf("f", 14, first.spaces[1].items.slice(7), 2)] };
    const answers = [firstPage, firstPage, secondPage];
    mock.api = { ...mock.api, bootstrap: vi.fn(async () => (made ? both : only)), changes: vi.fn(async () => { made = true; return answers.shift() ?? secondPage; }) };
    await mount();
    await act(async () => { await baby.sync(); await settle(); });
    expect(baby.state.laborAlerts?.baby).toEqual(alert);
    expect(baby.state.records.filter((r) => r.kind === "contraction").map((r) => r.space_id)).toEqual(Array(13).fill("f"));
    expect(baby.state.changes?.more).toBeUndefined();
    expect(baby.state.changes?.moreSpaces).toBeUndefined();
    expect(baby.state.changes?.cursor).toMatchObject({ p: 20, f: 14 });
  });
  it("holds a whole answer that names a family the bootstrap never lists, pass after pass: nothing is committed, the known family waits too, and the third pass in a row shows the sync error", async () => {
    const fresh = { ...optimisticRecord({ id: "diaper", kind: "diaper", title: "Diaper", body: "", child_id: null, occurred_at: "2026-11-04T12:05:00.000Z", data: { type: "wet" } }), revision: 1, space_id: "p" };
    mock.api = { ...mock.api, bootstrap: vi.fn(async () => only), changes: vi.fn(async () => moved([fresh])) };
    await mount();
    const errors: string[] = [];
    for (let n = 0; n < 5; n++) { await act(async () => { await baby.sync(); await settle(); }); errors.push(baby.error); }
    expect(baby.state.laborAlerts?.baby).toEqual(alert);
    expect(baby.state.bootstrap?.children.map((c) => c.space_id)).toEqual(["p"]);
    expect(baby.state.records.filter((r) => r.kind === "contraction").map((r) => r.space_id)).toEqual(Array(13).fill("p"));
    // Not even the known family's row: half an answer is never a real state.
    expect(baby.state.records.map((r) => r.id)).not.toContain("diaper");
    expect(baby.state.changes?.cursor).toEqual({ p: 5 });
    expect(baby.state.changes?.access).toEqual({ p: 1 });
    expect(baby.state.changes?.more).toBeUndefined();
    // Quiet for the first two passes in a row (the one that mounted it, and the first sync), the ordinary sync error from the third, and it keeps holding.
    expect(errors[0]).toBe("");
    expect(errors.slice(1)).toEqual(Array(4).fill("Couldn’t sync — retrying"));
    // It asked the bootstrap again each time it was held (once per pull), never spinning.
    expect(mock.api.bootstrap.mock.calls.length).toBeLessThan(40);
  });
});

describe("a photo taken off in the album, held while its Undo shows (Neon, #1038)", () => {
  const walk = { ...optimisticRecord({ id: "walk", kind: "journal", title: "Walk", body: "", child_id: null, occurred_at: "2026-11-04T12:00:00.000Z",
    data: { moment: true, attachment_ids: ["p1", "p2"] } }), revision: 2, space_id: undefined };
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.saved = { ...emptyState(), bootstrap, records: [walk] } as DeviceState;
    rememberAttachmentType("p1", "image/jpeg");
  });
  it("is marked sent before its request, so a late Undo says it's too late rather than Undone", async () => {
    let finish!: () => void;
    const save = mock.api.save;
    mock.api.save = vi.fn((r: BabyRecord) => new Promise((done) => { finish = () => done(save(r)); }));
    await mount(); await flush();
    let ids: string[] | null = null;
    await act(async () => { ids = await removePhotos(baby, [{ id: "p1", record: walk, source: "moment" }], 6500, undefined); await settle(); });
    expect(ids).toHaveLength(1);
    expect(mock.api.save).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(6600); await settle(); });
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(baby.state.outbox[0]).toMatchObject({ type: "save", photo_removal: ["p1"], sent: true });
    expect(await undoRemoval(baby, ids!)).toBe(false);
    await act(async () => { finish(); await settle(); });
    await flush();
    expect(baby.state.outbox).toEqual([]);
  });
});

describe("the light pull between passes (lib/change-pull.ts)", () => {
  const family = { id: "f", kind: "family", role: "parent", generation: 1, access_version: 1 },
    live = { ...bootstrap, active: true, personal_space_id: "p", spaces: [{ id: "p", kind: "personal", role: "parent", generation: 1, access_version: 1 }, family] },
    space = (id: string, cursor = 3, items: object[] = [], extra: object = {}) => ({ id, generation: 1, access_version: 1, cursor, has_more: false, reset: false, items, ...extra }),
    quiet = { spaces: [space("p"), space("f")], cursor: { p: 3, f: 3 }, has_more: false, removed_space_ids: [] as string[] },
    diaper = (id: string, space_id = "p") => ({ ...optimisticRecord({ id, kind: "diaper", title: "Diaper", body: "", child_id: null, occurred_at: "2026-11-04T12:00:00.000Z", data: { type: "wet" } }), revision: 1, space_id }),
    // One more after the pass at opening: the 15-second passes come at 15, 30, ... and the light pull every 3 seconds between.
    wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); await settle(); }),
    passes = () => mock.api.bootstrap.mock.calls.length,
    pulls = () => mock.api.changes.mock.calls.length;
  /** The next `/changes` stays out until the returned function answers it. */
  const holdNextPull = (answer: object = quiet) => {
    let answerIt!: () => void;
    mock.api.changes.mockImplementationOnce(() => new Promise((done) => { answerIt = () => done(answer); }));
    return () => act(async () => { answerIt(); await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); });
  };
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    mock.api = { ...mock.api, bootstrap: vi.fn(async () => live), changes: vi.fn(async () => quiet), familyMembers: vi.fn(async () => ({ items: [] })) };
    mock.saved = { ...emptyState(), bootstrap: live, records: [diaper("mine"), diaper("theirs", "f")] } as unknown as DeviceState;
  });
  afterEach(() => { (AppState as { currentState: string }).currentState = "active"; });
  /** Open, let the opening pass finish, then hold the first light pull out. */
  async function pullOut(answer?: object) {
    await mount(); await wait(0);
    const answerIt = holdNextPull(answer), before = pulls();
    await wait(3_000);
    expect(pulls()).toBe(before + 1);
    return answerIt;
  }
  it("pulls only `/changes` every few seconds between passes", async () => {
    await mount(); await wait(0);
    const opened = passes(), asked = pulls();
    await wait(9_000);
    expect(pulls()).toBe(asked + 3);
    expect(passes()).toBe(opened);
  });
  it("holds a pass asked for while it's out, and runs it once the pull answers", async () => {
    const answerIt = await pullOut(), before = passes();
    await act(async () => { void baby.sync(); await settle(); });
    expect(passes()).toBe(before);
    await answerIt();
    expect(passes()).toBe(before + 1);
  });
  it("holds the 15-second pass the same way", async () => {
    await mount(); await wait(0);
    // The light pull at 12 seconds is still out when the pass at 15 comes due.
    await wait(11_000);
    const answerIt = holdNextPull();
    await wait(1_000);
    const before = passes();
    await wait(3_000);
    expect(passes()).toBe(before);
    await answerIt();
    expect(passes()).toBe(before + 1);
  });
  it("sends what was held for Undo when she leaves mid-pull straight away, letting go of the pull, in case iOS suspends the app before it answers", async () => {
    mock.api.remove = vi.fn(async () => undefined);
    await mount(); await wait(0);
    await act(async () => { await removeCare(baby, diaper("mine"), 30_000); await settle(); });
    await wait(0);
    const answerIt = holdNextPull({ ...quiet, cursor: { p: 4, f: 3 }, spaces: [space("p", 4, [{ ...diaper("late"), seq: 4, entity: "record" }]), space("f")] });
    await wait(3_000);
    expect(mock.api.remove).not.toHaveBeenCalled();
    (AppState as { currentState: string }).currentState = "background";
    await act(async () => { mock.foreground!("background"); await settle(); });
    await wait(0);
    expect(mock.api.remove).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
    const cursor = baby.state.changes?.cursor;
    // What the pull it let go of answers afterwards is dropped: the next pull asks again from the same cursor.
    await answerIt();
    expect(baby.state.records.map((row) => row.id)).not.toContain("late");
    expect(baby.state.changes?.cursor).toEqual(cursor);
    expect(baby.state.changes?.cursor?.p).not.toBe(4);
    // It was sent the signal it let go of, so the API client stopped the request itself.
    expect(mock.api.changes.mock.calls.some((call: unknown[]) => (call[2] as AbortSignal | undefined)?.aborted)).toBe(true);
    expect(mock.api.remove).toHaveBeenCalledOnce();
  });
  it("asks for no more pages once the app leaves the front mid-pull, even only inactive", async () => {
    const answerIt = await pullOut({ ...quiet, has_more: true, cursor: { p: 4, f: 3 }, spaces: [space("p", 4, [], { has_more: true }), space("f")] });
    const before = pulls();
    (AppState as { currentState: string }).currentState = "inactive";
    await act(async () => { mock.foreground!("inactive"); await settle(); });
    await answerIt();
    await wait(0);
    expect(pulls()).toBe(before);
  });
  it("tells the widgets when a light pull's bootstrap finds Baby data erased on another phone", async () => {
    // An answer naming a family this phone doesn't list sends the pull to the bootstrap, which says the account is closed.
    const answerIt = await pullOut({ ...quiet, cursor: { ...quiet.cursor, g: 3 }, spaces: [...quiet.spaces, space("g")] });
    mock.api.bootstrap.mockResolvedValueOnce({ ...live, active: false });
    care.publish.mockClear();
    await answerIt();
    expect(mock.api.bootstrap).toHaveBeenCalled();
    expect(baby.state.bootstrap).toMatchObject({ active: false });
    expect(care.publish).toHaveBeenCalled();
    expect(care.publish.mock.calls.at(-1)![0].bootstrap).toMatchObject({ active: false });
    expect(care.publish.mock.calls.at(-1)![4]).toBeInstanceOf(Date);
  });
  it.each([
    ["the pull takes in a newer copy between Discard's read and its write", 1],
    ["Discard's read comes after the pull took the newer copy in", 2],
  ])("keeps the newer entry when %s", async (_, readRevision) => {
    const queued = { id: "q", generation: 1, space_id: "p", type: "save", files: [], sent: true, record: { ...diaper("mine"), title: "Mine, edited" } };
    mock.saved = { ...mock.saved!, outbox: [queued] } as unknown as DeviceState;
    mock.api.save = vi.fn(async () => { throw new ApiError("Unavailable", 503); });
    const newer = { ...diaper("mine"), revision: 2, title: "From the other phone" },
      answerIt = await pullOut({ ...quiet, cursor: { p: 4, f: 3 }, spaces: [space("p", 4, [{ ...newer, seq: 4, entity: "record" }]), space("f")] });
    // What Discard read from the API, before or after the pull took the newer copy in.
    const read = readRevision === 1 ? diaper("mine") : newer;
    await answerIt();
    expect(baby.state.records.find((row) => row.id === "mine")).toMatchObject({ revision: 2 });
    await act(async () => { await baby.discardQueued("q", read as never); await settle(); });
    expect(baby.state.outbox).toEqual([]);
    expect(baby.state.records.find((row) => row.id === "mine")).toMatchObject({ revision: 2, title: "From the other phone" });
  });
  it("lets her discard a queued change while it's out", async () => {
    const queued = { id: "q", generation: 1, space_id: "p", type: "save", files: [], record: diaper("new") };
    mock.saved = { ...mock.saved!, outbox: [queued] } as unknown as DeviceState;
    // Not sent yet: it's waiting to try again.
    mock.api.save = vi.fn(async () => { throw new ApiError("Unavailable", 503); });
    const answerIt = await pullOut();
    expect(baby.state.outbox).toHaveLength(1);
    await act(async () => { await baby.discardQueued("q"); await settle(); });
    expect(baby.state.outbox).toEqual([]);
    await answerIt();
  });
  it("lets her discard a held draft while it's out", async () => {
    const draft = { id: "entry", kind: "journal", title: "Draft", body: "words", child_id: null, occurred_at: "2026-11-04T12:00:00Z", data: {}, space_id: "p", files: [] };
    mock.saved = { ...mock.saved!, heldDrafts: [{ id: "held", draft }] } as unknown as DeviceState;
    const answerIt = await pullOut();
    expect(baby.state.heldDrafts).toHaveLength(1);
    await act(async () => { await baby.discardHeld("held"); await settle(); });
    expect(baby.state.heldDrafts).toEqual([]);
    await answerIt();
  });
  it("tells screens to read again when another phone's change arrives, and looks again briskly", async () => {
    // Two quiet minutes: the pace has slowed to every 10 seconds.
    await mount(); await wait(0);
    await wait(120_000);
    const tick = baby.changeTick, before = pulls();
    // The next light pull, at 130 seconds (the pass at 120 asked just now), brings the other phone's diaper.
    mock.api.changes.mockResolvedValueOnce({ ...quiet, cursor: { p: 4, f: 3 }, spaces: [space("p", 4, [{ ...diaper("other"), seq: 4, entity: "record" }]), space("f")] });
    await wait(10_000);
    expect(pulls()).toBe(before + 1);
    expect(baby.changeTick).toBe(tick + 1);
    expect(baby.state.records.map((row) => row.id)).toContain("other");
    // Brisk again: the next look is 3 seconds on, before the pass at 135.
    await wait(3_000);
    expect(pulls()).toBe(before + 2);
  });
  it("doesn't, when the pull brings nothing", async () => {
    await mount(); await wait(0);
    await wait(120_000);
    const tick = baby.changeTick, before = pulls();
    await wait(10_000);
    expect(pulls()).toBe(before + 1);
    await wait(3_000);
    expect(pulls()).toBe(before + 1);
    expect(baby.changeTick).toBe(tick);
  });
  it.each([
    ["she's no longer in the family", { ...quiet, spaces: [space("p")], cursor: { p: 3 }, removed_space_ids: ["f"] }],
    ["her access to it was reset", { ...quiet, spaces: [space("p"), space("f", 0, [], { access_version: 2, reset: true })] }],
  ])("takes away a family's rows when %s, from a light pull", async (_, answer) => {
    const answerIt = await pullOut(answer);
    expect(baby.state.records.map((row) => row.id)).toContain("theirs");
    await answerIt();
    expect(baby.state.records.map((row) => row.id)).not.toContain("theirs");
    expect(baby.state.records.map((row) => row.id)).toContain("mine");
  });
  it("stops while the app isn't in front, even only inactive, and starts again on coming back", async () => {
    await mount(); await wait(0);
    const before = pulls();
    (AppState as { currentState: string }).currentState = "inactive";
    await act(async () => { mock.foreground!("inactive"); await settle(); });
    await wait(14_000);
    expect(pulls()).toBe(before);
    (AppState as { currentState: string }).currentState = "active";
    await act(async () => { mock.foreground!("active"); await settle(); });
    const back = pulls();
    await wait(3_000);
    expect(pulls()).toBe(back + 1);
  });
  it("waits longer after each pull that fails, so an outage isn't asked every 3 seconds", async () => {
    await mount(); await wait(0);
    mock.api.changes.mockImplementation(async () => { throw new ApiError("Unavailable", 503); });
    const before = pulls();
    // Without backing off: at 3, 6, 9 and 12 seconds. With it: 3, then 6 seconds on, then 12 (past the pass at 15).
    await wait(14_000);
    expect(pulls()).toBe(before + 2);
    expect(baby.error).toBe("");
    // Something queued here starts it over at the brisk pace.
    await act(async () => { await baby.queue({ id: "q", generation: 1, space_id: "p", type: "save", files: [], record: diaper("new") } as never); await settle(); });
    const queued = pulls();
    await wait(3_000);
    expect(pulls()).toBeGreaterThan(queued);
  });
  it("stops on signing out", async () => {
    await mount(); await wait(0);
    mock.signOut.mockImplementation(() => new Promise(() => undefined));
    await act(async () => { void baby.signOut(); await settle(); });
    const before = pulls();
    await wait(30_000);
    expect(pulls()).toBe(before);
  });
  it("stops when the account closes here", async () => {
    await mount(); await wait(0);
    const before = pulls();
    await act(async () => renderer!.unmount());
    renderer = undefined;
    await wait(30_000);
    expect(pulls()).toBe(before);
  });
});
describe("while the phone is away from the app, locked or not (build 97)", () => {
  const flush = () => act(async () => { await settle(); await vi.advanceTimersByTimeAsync(0); await settle(); }),
    diaper = () => ({ ...careWrite("diaper", null, { type: "wet" }, new Date("2026-11-04T12:09:00.000Z")), id: "diaper" }),
    queued = (hold?: number) => ({ id: "queued", type: "save" as const, generation: 1, files: [], record: diaper(),
      ...(hold ? { hold_until: new Date(Date.now() + hold).toISOString() } : {}) }),
    passes = () => mock.api.bootstrap.mock.calls.length,
    state = (status: string) => { (AppState as { currentState: string }).currentState = status; },
    // What expo-file-system says when iOS keeps a protected file shut (NSCocoaErrorDomain 513 under it).
    lockedFile = "Calling the 'writeAsStringAsync' function has failed\n→ Caused by: File '/var/mobile/Containers/Data/Application/A/Documents/baby/state.json' is not writable\n→ Caused by: The file “state.json” couldn’t be saved because you don’t have permission.";
  let server: Map<string, BabyRecord>;
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-04T12:10:00.000Z"));
    server = new Map();
    mock.api.save = vi.fn(async (r: BabyRecord) => { const row = { ...r, revision: (r.revision ?? 0) + 1, created_at: r.occurred_at, updated_at: r.occurred_at }; server.set(row.id, row); return row; });
  });
  afterEach(() => state("active"));

  it("runs no 15-second pass while away, inactive included, and starts them again on coming back", async () => {
    await mount(); await flush();
    const before = passes();
    await act(async () => { mock.foreground!("inactive"); await settle(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(passes()).toBe(before);
    await act(async () => { mock.foreground!("active"); await settle(); });
    await flush();
    expect(passes()).toBe(before + 1);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    await flush();
    expect(passes()).toBe(before + 2);
  });
  it("doesn't come back for a change whose Undo ran out while away; coming back sends it", async () => {
    mock.saved = { ...emptyState(), bootstrap, outbox: [queued(8500)] } as unknown as DeviceState;
    await mount(); await flush();
    expect(mock.api.save).not.toHaveBeenCalled();
    // Control Center keeps the hold (`release(true)`), and nothing wakes to send it once it's over.
    await act(async () => { mock.foreground!("inactive"); await settle(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(mock.api.save).not.toHaveBeenCalled();
    await act(async () => { mock.foreground!("active"); await settle(); });
    await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(baby.state.outbox).toEqual([]);
  });
  it("only notes the network while away: nothing is drawn or synced until she's back", async () => {
    await mount(); await flush();
    const before = passes();
    state("inactive");
    await act(async () => { mock.foreground!("inactive"); await settle(); });
    await act(async () => { network.listener!({ isConnected: false, isInternetReachable: false }); await settle(); });
    expect(baby.online).toBe(true);
    await act(async () => { network.listener!({ isConnected: true, isInternetReachable: true }); await settle(); });
    await act(async () => { network.listener!({ isConnected: false, isInternetReachable: false }); await settle(); });
    await flush();
    expect(passes()).toBe(before);
    expect(baby.online).toBe(true);
    state("active");
    await act(async () => { mock.foreground!("active"); await settle(); });
    expect(baby.online).toBe(false);
    await act(async () => { network.listener!({ isConnected: true, isInternetReachable: true }); await settle(); });
    await flush();
    expect(baby.online).toBe(true);
    expect(passes()).toBeGreaterThan(before);
  });
  it("stops a leaving pass at a protected file: no failure to Retry, nothing more against it, sent on coming back", async () => {
    mock.saved = { ...emptyState(), bootstrap, outbox: [queued(8500)] } as unknown as DeviceState;
    await mount(); await flush();
    // The phone locks: the change lands, and saving its answer meets the protected file.
    mock.api.save.mockImplementationOnce(async (r: BabyRecord) => {
      const row = { ...r, revision: 1, created_at: r.occurred_at, updated_at: r.occurred_at };
      server.set(row.id, row);
      mock.lockedVault = Error(lockedFile);
      return row;
    });
    state("background");
    await act(async () => { mock.foreground!("background"); await settle(); });
    await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    // One refused write: no failure written onto it, no routine restore and no queued pass chained against the locked file.
    expect(mock.lockedWrites).toBe(1);
    expect(baby.error).toBe("");
    expect(baby.state.outbox).toEqual([expect.objectContaining({ id: "queued" })]);
    expect(baby.state.outbox[0].error).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(mock.lockedWrites).toBe(1);
    mock.lockedVault = null; // She unlocks and opens Håfa Baby.
    state("active");
    await act(async () => { mock.foreground!("active"); await settle(); });
    await flush();
    expect(mock.api.save.mock.calls.map(([r]: any[]) => r.id)).toEqual(["diaper", "diaper"]);
    expect(server.size).toBe(1);
    expect(baby.state.outbox).toEqual([]);
    expect(baby.error).toBe("");
  });
  it("says nothing when a pass away from the app can't write the locked vault at all, and tries again on coming back", async () => {
    mock.saved = { ...emptyState(), bootstrap, outbox: [queued(8500)] } as unknown as DeviceState;
    await mount(); await flush();
    mock.api.bootstrap.mockImplementationOnce(async () => { mock.lockedVault = Error("EPERM: Operation not permitted"); return { ...bootstrap, generation: 1, profile: { ...bootstrap.profile, display_name: "Juniper's" } }; });
    state("background");
    await act(async () => { mock.foreground!("background"); await settle(); });
    await flush();
    expect(baby.error).toBe("");
    const refused = mock.lockedWrites;
    expect(refused).toBeGreaterThan(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(mock.lockedWrites).toBe(refused);
    mock.lockedVault = null;
    state("active");
    await act(async () => { mock.foreground!("active"); await settle(); });
    await flush();
    expect(baby.state.outbox).toEqual([]);
    expect(baby.error).toBe("");
  });
  it("says nothing when restoring routines meets the locked vault at the end of a pass away from the app", async () => {
    mock.saved = { ...emptyState(), bootstrap, outbox: [queued(8500)] } as unknown as DeviceState;
    await mount(); await flush();
    let lockOnRoutines = true;
    mock.api.records = vi.fn(async (filters: { kind?: string }) => {
      if (filters.kind === "routine" && lockOnRoutines) mock.lockedVault = Error("Calling the 'setValueWithKeyAsync' function has failed.\n→ Caused by: KeyChainException: User interaction is not allowed.");
      return page([]);
    });
    state("background");
    await act(async () => { mock.foreground!("background"); await settle(); });
    await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
    expect(mock.lockedWrites).toBeGreaterThan(0);
    expect(baby.error).toBe("");
    lockOnRoutines = false;
    mock.lockedVault = null;
    state("active");
    await act(async () => { mock.foreground!("active"); await settle(); });
    await flush();
    expect(baby.error).toBe("");
    expect(baby.state.outbox).toEqual([]);
  });
  it("doesn't arm the Undo-window pass when a pass ends after the app went inactive", async () => {
    mock.saved = { ...emptyState(), bootstrap, outbox: [queued(8500)] } as unknown as DeviceState;
    await mount(); await flush();
    let answer!: (value: typeof bootstrap) => void;
    mock.api.bootstrap.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await act(async () => { void baby.sync(); await settle(); });
    expect(answer).toBeTypeOf("function");
    // Control Center comes down while that pass is out, and it finishes there.
    state("inactive");
    await act(async () => { mock.foreground!("inactive"); await settle(); });
    await act(async () => { answer(bootstrap); await settle(); });
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(mock.api.save).not.toHaveBeenCalled();
    state("active");
    await act(async () => { mock.foreground!("active"); await settle(); });
    await flush();
    expect(mock.api.save).toHaveBeenCalledOnce();
  });
  it("still reports a missing file in front: only away is it taken for the lock", async () => {
    mock.saved = { ...emptyState(), bootstrap, outbox: [queued()] } as unknown as DeviceState;
    mock.api.save.mockRejectedValueOnce(Error("Calling the 'readAsStringAsync' function has failed\n→ Caused by: File '/var/mobile/Containers/Data/Application/A/Documents/baby/photo.jpg' does not exist"));
    await mount(); await flush();
    expect(baby.state.outbox[0].error).toContain("does not exist");
  });
  it("keeps the usual failure for the same file error in front, where the phone is unlocked", async () => {
    mock.saved = { ...emptyState(), bootstrap, outbox: [queued()] } as unknown as DeviceState;
    mock.api.save.mockRejectedValueOnce(Error(lockedFile));
    await mount(); await flush();
    expect(baby.state.outbox[0].error).toBeTruthy();
  });
  it("knows iOS's words for a protected file, and the Keychain's, without taking every failure for one", () => {
    expect(lockedStorage(Error(lockedFile))).toBe(true);
    expect(lockedStorage(Error("EPERM: operation not permitted, open '/var/mobile/state.json'"))).toBe(true);
    expect(lockedStorage(Error("Error Domain=NSCocoaErrorDomain Code=257 \"The file couldn’t be opened.\""))).toBe(true);
    expect(lockedStorage(Object.assign(Error("Calling the 'readAsStringAsync' function has failed"), { code: "ERR_FILE_NOT_READABLE" }))).toBe(true);
    expect(lockedStorage(Error("Calling the 'getValueWithKeyAsync' function has failed.\n→ Caused by: KeyChainException: User interaction is not allowed. (ExpoSecureStore)"))).toBe(true);
    // Writes and deletes too: the vault's manifest is kept with setItemAsync. And the bare exception (#1321's own fixture).
    const keptShut = ["setValueWithKeyAsync", "deleteValueWithKeyAsync"].map((call) => Error(`Calling the '${call}' function has failed.\n→ Caused by: User interaction is not allowed. (at ExpoSecureStore/SecureStoreModule.swift:90)`));
    for (const error of keptShut) expect(lockedStorage(error)).toBe(true);
    expect(lockedStorage(Error("KeyChainException: User interaction is not allowed."))).toBe(true);
    // Never shown to her as the raw native words.
    for (const error of [...keptShut, Error("KeyChainException: User interaction is not allowed.")]) expect(messageFor(error)).toBe(unlockDeviceMessage);
    expect(lockedStorage(Error("KeyChainException: The item already exists."))).toBe(false);
    expect(lockedStorage(Object.assign(Error("Håfa Baby couldn’t open what’s saved on this phone."), { cause: Error("EPERM: Operation not permitted") }))).toBe(true);
    expect(lockedStorage(Error("Choose a file smaller than 25 MB."))).toBe(false);
    expect(lockedStorage(Error("Could not connect. You’re offline."))).toBe(false);
    expect(lockedStorage("EPERM")).toBe(false);
  });
});
