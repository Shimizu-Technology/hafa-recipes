import { defaultDisplayUnits } from "./units";
import React from "react";
import { randomUUID } from "node:crypto";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BabySpace, Bootstrap, Mutation } from "./models";
import { storageKey, type SecretStorage } from "./vault";

const mobile = vi.hoisted(() => ({
  user: "first" as string | null,
  online: true,
  networkChanged: (_network: { isConnected: boolean }) => {},
  secrets: new Map<string, string>(),
  stored: vi.fn(async (key: string, value: string) => { mobile.secrets.set(key, value); }),
  removed: vi.fn(async (key: string) => { mobile.secrets.delete(key); }),
  getToken: vi.fn<(_options?: object) => Promise<string | null>>(),
  clerkSignOut: vi.fn(),
  clearFiles: vi.fn(),
  clearReminders: vi.fn(),
  clearPendingShares: vi.fn(),
  revokeShareSession: vi.fn(),
  push: vi.fn(),
  clearPhotos: vi.fn(),
  revokePhotos: vi.fn(),
}));
vi.mock("@clerk/expo", () => ({
  useAuth: () => ({ userId: mobile.user, sessionId: `session-${mobile.user}`, getToken: mobile.getToken }),
  useClerk: () => ({
    signOut: mobile.clerkSignOut,
    get session() { return mobile.user ? { id: `session-${mobile.user}`, user: { id: mobile.user } } : null; },
  }),
}));
vi.mock("./config", () => ({
  configuration: { apiBase: "https://baby.test", clerkEnvironment: "development", clerkKey: "pk_test_instance" },
}));
// The account clears its photo caches when it closes (lib/photo-cache.ts).
vi.mock("expo-image", () => ({ Image: {} }));
vi.mock("./photo-cache", () => ({ clearPhotoCaches: mobile.clearPhotos, revokePhotoAccess: mobile.revokePhotos }));
vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: 1 }),
  Platform: { OS: "ios" }, AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  Alert: {}, ScrollView: "ScrollView", View: "View",
}));
vi.mock("@react-native-community/netinfo", () => ({
  default: { addEventListener: (changed: typeof mobile.networkChanged) => {
    mobile.networkChanged = changed;
    changed({ isConnected: mobile.online });
    return () => {};
  } },
}));
vi.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key: string) => mobile.secrets.get(key) ?? null,
  setItemAsync: mobile.stored,
  deleteItemAsync: mobile.removed,
}));
vi.mock("expo-crypto", async () => ({ randomUUID: (await import("node:crypto")).randomUUID }));
// Keep durable, namespace-checked reads and writes while substituting the native
// partition backend. The encrypted native round trip is covered in device-vault-roundtrip.
vi.mock("./device-vault", async () => ({ createDeviceVault: (await import("./vault")).createVault }));
vi.mock("./files", () => ({ wipeDictation: vi.fn(async () => undefined), clearFiles: mobile.clearFiles }));
vi.mock("./reminders", () => ({
  clearReminders: mobile.clearReminders, reconcileReminders: async () => {}, reconcileCopies: async () => {},
}));
vi.mock("./family", () => ({ forgetInvite: vi.fn() }));
vi.mock("./push-native", () => ({ nativePushDevice: () => ({ end: vi.fn() }) }));
vi.mock("./share-session-state", () => ({ revokeShareSession: mobile.revokeShareSession }));
vi.mock("../modules/hafa-baby-share/src", () => ({ clearPendingShares: mobile.clearPendingShares }));
vi.mock("@/lib/api", () => import("./api"));
vi.mock("@/lib/context", () => import("./context"));
vi.mock("@/lib/models", () => import("./models"));
vi.mock("@/lib/outbox", () => import("./outbox"));
vi.mock("@/lib/care-format", () => import("./care-format"));
vi.mock("@/lib/tracker", () => import("./tracker"));
vi.mock("@/lib/child-setup", () => import("./child-setup"));
vi.mock("@/lib/account-deletion", () => import("./account-deletion"));
vi.mock("@/lib/share-session-state", () => import("./share-session-state"));
vi.mock("@/lib/files", () => ({ exportFile: vi.fn() }));
vi.mock("@/lib/waiting-shares", () => ({
  useWaitingShareCount: () => 0, waitingShareCount: async () => 0, removedWarning: vi.fn(), confirmSignOut: vi.fn(),
}));
vi.mock("@/components/waiting-shares", () => ({ WaitingShares: "WaitingShares" }));
vi.mock("@/components/widget-taps", () => ({ WidgetTaps: "WidgetTaps" }));
vi.mock("@/lib/care-widget", () => ({ careTapCount: () => 0 }));
vi.mock("../modules/hafa-baby-care/src", () => ({ nativeCareAvailable: false, pendingCareTaps: () => [] }));
vi.mock("@/components/private-attachment", () => ({ PrivateAttachment: "PrivateAttachment" }));
vi.mock("@/components/settings-group", () => ({ SettingsGroup: "SettingsGroup" }));
vi.mock("@/components/notifications-row", () => ({ NotificationsRow: "NotificationsRow" }));
vi.mock("@/components/tab-stack", () => ({ CareActions: "CareActions", headerActions: () => ({}), initials: () => "" }));
vi.mock("expo-constants", () => ({ default: { expoConfig: {} } }));
vi.mock("@/lib/app-update", () => ({ runningUpdateLabel: () => "Built-in" }));
vi.mock("expo-router", () => ({ Stack: { Screen: () => null }, router: { push: mobile.push }, useLocalSearchParams: () => ({}) }));
vi.mock("@/components/ui", () => import("../components/ui"));
vi.mock("../components/ui", () => ({
  Button: "Button", Card: "Card", Choice: "Choice", Chips: "Chips", Copy: "Copy", Empty: "Empty", Grouped: "Grouped", Loading: "Loading",
  Notice: "Notice", PressTarget: "PressTarget", Row: "Row", Screen: "Screen", Section: "Section", sectionHeadingLimit: 2.2,
  useColors: () => ({}), useToast: () => vi.fn(),
}));

import Settings from "../app/settings";
import Sync from "../app/sync";
import { AccountGate } from "../components/account-gate";
import { SyncStatus } from "../components/sync-status";
import { BabyProvider, useBaby } from "./context";
import { createVault } from "./vault";

let view: ReactTestRenderer | undefined;
let account: ReturnType<typeof useBaby>;
let screen: "today" | "sync" | "settings";
let refused: { path: string; method: string; remaining?: number } | undefined;
let afterLeavingFamily: boolean;
const writes = vi.fn();
const identityPath = "/api/users/me/identity";
const recordsPath = "/api/v1/baby/records";
const family: BabySpace = { id: "family", kind: "family", role: "parent", generation: 1, access_version: 1 };
const secrets: SecretStorage = {
  getItemAsync: async (key) => mobile.secrets.get(key) ?? null,
  setItemAsync: mobile.stored,
  deleteItemAsync: mobile.removed,
};

function bootstrap(user: string): Bootstrap {
  const personal = `personal-${user}`;
  return {
    generation: 1, ai_available: false, children: [], personal_space_id: personal,
    profile: { display_name: "", timezone: "UTC", ai_consent: false },
    spaces: [
      { id: personal, kind: "personal", role: "parent", generation: 1, access_version: 1 },
      ...(user === "first" && !afterLeavingFamily ? [family] : []),
    ],
  };
}
function AccountProbe() {
  account = useBaby();
  return null;
}
function VisibleAccount() {
  if (screen === "settings") return <Settings />;
  if (screen === "sync") return <Sync />;
  return <SyncStatus />;
}
function routes() {
  return mobile.user
    ? <BabyProvider key={mobile.user}><AccountProbe /><AccountGate><VisibleAccount /></AccountGate></BabyProvider>
    : <>Sign in</>;
}
async function render() {
  await act(async () => {
    if (view) view.update(routes());
    else view = create(routes());
  });
}
const control = (kind: string, title: string) =>
  view!.root.findAll((node) => String(node.type) === kind && node.props.title === title)[0];
async function pressSignInAgain() {
  const button = control("Button", "Sign in again");
  expect(button).toBeDefined();
  await act(async () => button.props.onPress());
}
async function needSignIn() {
  refused = { path: recordsPath, method: "POST" };
  await setNetwork(true);
  expect(account.needsSignIn).toBe(true);
}
async function setNetwork(online: boolean) {
  await act(async () => {
    mobile.online = online;
    mobile.networkChanged({ isConnected: online });
  });
}
async function queue(id: string, space = "personal-first") {
  expect(account.error).toBe("");
  expect(account.ready).toBe(true);
  const change: Mutation = {
    type: "save", id, space_id: space, generation: 1, files: [],
    record: { id, kind: "diaper", title: id, body: "", child_id: null, occurred_at: new Date(0).toISOString(), data: { type: "wet" } },
  };
  await act(async () => account.queue(change));
  expect(account.state.outbox.map((item) => item.id)).toContain(id);
}
function expectVaultKept() {
  expect(mobile.stored.mock.calls.some(([key]) => key.endsWith(".cleanup"))).toBe(false);
  expect(mobile.removed.mock.calls.some(([key]) => key.endsWith(".cleanup"))).toBe(false);
  expect(mobile.clearFiles).not.toHaveBeenCalled();
  expect(mobile.clearReminders).not.toHaveBeenCalled();
  expect(mobile.clearPendingShares).not.toHaveBeenCalled();
  expect(mobile.revokeShareSession).not.toHaveBeenCalled();
}
async function returnAndSyncOnce(id: string) {
  mobile.user = "first";
  mobile.online = true;
  refused = undefined;
  await render();
  expect(account.state.outbox.map((item) => item.id)).not.toContain(id);
  await act(async () => account.sync());
  expect(writes.mock.calls).toEqual([["first", id]]);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mobile.user = "first";
  mobile.online = false;
  mobile.secrets.clear();
  mobile.getToken.mockImplementation(async () => mobile.user);
  mobile.clerkSignOut.mockImplementation(async () => { mobile.user = null; view!.update(routes()); });
  screen = "today";
  refused = undefined;
  afterLeavingFamily = false;
  vi.stubGlobal("fetch", async (url: string, request: RequestInit) => {
    const path = new URL(url).pathname, user = new Headers(request.headers).get("Authorization")!.slice("Bearer ".length);
    if (user === "first" && refused?.path === path && refused.method === request.method && refused.remaining !== 0) {
      if (refused.remaining !== undefined) refused.remaining--;
      return new Response(null, { status: 401 });
    }
    if (path === identityPath) return Response.json({ id: `app-${user}` });
    if (path.endsWith("/bootstrap")) return Response.json(bootstrap(user));
    if (path.endsWith("/changes")) return Response.json({ cursor: {}, spaces: [], removed_space_ids: [], has_more: false });
    if (path === recordsPath && request.method === "GET") return Response.json({ items: [], total: 0, has_more: false });
    if (path === recordsPath && request.method === "POST") {
      const record = JSON.parse(String(request.body));
      writes(user, record.id);
      return Response.json({ ...record, revision: 1 });
    }
    throw Error(`Unexpected request: ${request.method} ${path}`);
  });
});
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

it("recovers an in-session 401 from Sync status and sends the queued log once", async () => {
  await render();
  await queue("in-session-log");
  refused = { path: recordsPath, method: "POST" };
  await setNetwork(true);
  expect(mobile.user).toBe("first");
  expect(mobile.revokePhotos).toHaveBeenCalledWith(account.api);
  expect(mobile.getToken).toHaveBeenCalledWith({ skipCache: true });
  expect(account.state.outbox).toMatchObject([{ id: "in-session-log" }]);
  expect(account.state.outbox[0].error).toBeUndefined();
  await act(async () => control("Row", "Sign-in needed to sync").props.onPress());
  expect(mobile.push).toHaveBeenCalledWith("/sync");
  screen = "sync";
  await render();
  await pressSignInAgain();
  expect(mobile.clerkSignOut).toHaveBeenCalledOnce();
  expectVaultKept();
  await returnAndSyncOnce("in-session-log");
});

it("offers safe recovery at the account gate when cold-start identity returns 401", async () => {
  await render();
  await queue("cold-start-log");
  await act(async () => view!.unmount());
  view = undefined;
  mobile.online = true;
  refused = { path: identityPath, method: "GET" };
  await render();
  expect(mobile.user).toBe("first");
  expect(control("Button", "Sign out")).toBeUndefined();
  expect(writes).not.toHaveBeenCalled();
  await pressSignInAgain();
  expect(mobile.clerkSignOut).toHaveBeenCalledOnce();
  expectVaultKept();
  await returnAndSyncOnce("cold-start-log");
});

it("keeps a separate queued log through passive expiry", async () => {
  await render();
  await queue("passive-expiry-log");
  mobile.user = null;
  await render();
  expect(view!.toJSON()).toBe("Sign in");
  expect(mobile.clerkSignOut).not.toHaveBeenCalled();
  expectVaultKept();
  await returnAndSyncOnce("passive-expiry-log");
});

it("keeps a queued log and unfinished draft through sign-in from Settings once sign-in is needed", async () => {
  screen = "settings";
  await render();
  await queue("planned-sign-in-log");
  const draft = { id: "draft", kind: "journal" as const, title: "", body: "Unfinished note", child_id: null,
    occurred_at: new Date(0).toISOString(), data: {}, files: [] };
  await act(async () => account.saveDraft("journal", draft));
  expect(control("Button", "Sign in again")).toBeUndefined();
  await needSignIn();
  await pressSignInAgain();
  expect(mobile.clerkSignOut).toHaveBeenCalledOnce();
  expectVaultKept();
  await returnAndSyncOnce("planned-sign-in-log");
  expect(account.state.drafts.journal).toMatchObject(draft);
});

it("keeps the first user's queue private and purges work for the family they left", async () => {
  screen = "settings";
  await render();
  await queue("private-log");
  await queue("former-family-log", family.id);
  await needSignIn();
  // Check that recovery reuses the existing on-device namespace, including the
  // issuer and Clerk user, with the stable application ID on the data vault.
  const vault = createVault(secrets, "data:app-first:development:pk_test_instance:first", randomUUID);
  expect(await vault.read()).toMatchObject({ outbox: [{ id: "private-log" }, { id: "former-family-log" }] });
  await pressSignInAgain();
  expectVaultKept();

  mobile.user = "second";
  mobile.online = true;
  await render();
  await act(async () => account.sync());
  expect(account.owner).toBe("app-second");
  expect(account.state.outbox).toEqual([]);
  expect(account.records).toEqual([]);
  expect(writes).not.toHaveBeenCalled();

  afterLeavingFamily = true;
  await returnAndSyncOnce("private-log");
  expect(account.state.outbox).toEqual([]);
});

it("forgets every photo, file type and token it kept in memory when the account switches or signs out (Leon, Dec 10)", async () => {
  await render();
  expect(mobile.clearPhotos).not.toHaveBeenCalled();
  mobile.user = "second";
  await render();
  expect(mobile.clearPhotos).toHaveBeenCalledTimes(1);
  mobile.online = true;
  await render();
  await act(async () => account.signOut());
  expect(mobile.clearFiles).toHaveBeenCalled();
  // As it starts cleaning up, once more when it's done, and as the account closes.
  expect(mobile.clearPhotos).toHaveBeenCalledTimes(4);
});

it("forgets them before any cleanup step that can fail, and when an unfinished sign-out is picked up again (Neon, #1050)", async () => {
  mobile.online = true;
  await render();
  mobile.clearFiles.mockRejectedValueOnce(Error("disk busy"));
  await act(async () => { await account.signOut().catch(() => undefined); });
  // Before the step that failed, and again after it.
  expect(mobile.clearPhotos).toHaveBeenCalledTimes(2);
  await act(async () => view?.unmount());
  view = undefined;
  // The app closed mid sign-out: the next launch finishes it, and forgets first even if a later step fails again.
  mobile.clearPhotos.mockClear();
  mobile.secrets.set(storageKey("development:pk_test_instance:first") + ".cleanup", "app-first");
  mobile.clearFiles.mockRejectedValueOnce(Error("disk busy"));
  await render();
  expect(mobile.clearFiles).toHaveBeenCalledWith("app-first");
  expect(mobile.clearPhotos).toHaveBeenCalled();
});

it("forgets them as soon as Delete Baby data has erased her data, before the phone's own cleanup (Neon, #1050)", async () => {
  mobile.online = true;
  const answer = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, request: RequestInit) =>
    new URL(url).pathname === "/api/v1/baby/data" && request.method === "DELETE" ? new Response(null, { status: 204 }) : answer(url, request));
  await render();
  expect(account.ready).toBe(true);
  mobile.clearReminders.mockRejectedValueOnce(Error("notifications busy"));
  await act(async () => { await account.erase().catch(() => undefined); });
  // Before the step that failed, and again after it.
  expect(mobile.clearPhotos).toHaveBeenCalledTimes(2);
});

it("gives no token for files while she signs out, even to one asked for just before, and forgets again when sign-out fails (Neon, #1050)", async () => {
  mobile.online = true;
  await render();
  let issue!: (value: string) => void, fail!: (error: Error) => void;
  mobile.getToken.mockImplementationOnce(() => new Promise((done) => { issue = done; }));
  const asked = account.getToken();
  mobile.clearFiles.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  let leaving!: Promise<void>;
  await act(async () => { leaving = account.signOut().catch(() => undefined); });
  expect(account.keeps()).toBe(false);
  issue("first");
  expect(await asked).toBeNull();
  expect(await account.getToken()).toBeNull();
  // Cleanup fails: the provider stays, signed in but closed, and nothing put back meanwhile is kept.
  await act(async () => { fail(Error("disk busy")); await leaving; });
  expect(mobile.clearPhotos).toHaveBeenCalledTimes(2);
  expect(account.keeps()).toBe(false);
  expect(await account.getToken()).toBeNull();
});

it("gives no token for files while Delete Baby data runs, and forgets again once it's done (Neon, #1050)", async () => {
  mobile.online = true;
  const answer = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, request: RequestInit) =>
    new URL(url).pathname === "/api/v1/baby/data" && request.method === "DELETE" ? new Response(null, { status: 204 }) : answer(url, request));
  await render();
  let done!: () => void;
  mobile.clearReminders.mockImplementationOnce(() => new Promise<void>((resolve) => { done = resolve; }));
  let erasing!: Promise<void>;
  await act(async () => { erasing = account.erase(); });
  expect(account.keeps()).toBe(false);
  expect(await account.getToken()).toBeNull();
  await act(async () => { done(); await erasing; });
  // Once when the API had erased it, and once more at the end.
  expect(mobile.clearPhotos).toHaveBeenCalledTimes(2);
  expect(account.keeps()).toBe(true);
});

it("stops an old provider's request if Clerk switches accounts during token lookup", async () => {
  await render();
  await queue("account-switch-log");
  const token = Promise.withResolvers<string | null>();
  mobile.getToken.mockReturnValueOnce(token.promise);
  const request = account.api.identity();
  mobile.user = "second";
  token.resolve(mobile.user);
  await expect(request).rejects.toThrow("Your account changed.");
  expect(account.state.outbox).toMatchObject([{ id: "account-switch-log" }]);
  expect(writes).not.toHaveBeenCalled();
});

const tokenFailures = [
  new Error("Network error"),
  new TypeError("Network request failed"),
  Object.assign(new Error("Clerk offline"), { code: "clerk_offline" }),
];

it.each(tokenFailures)("reopens the cold vault after a token fetch fails with %s", async (failure) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await render();
    await queue("offline-log");
    await act(async () => view!.unmount());
    view = undefined;
    mobile.getToken.mockRejectedValue(failure);
    await render();
    await act(async () => { await vi.advanceTimersByTimeAsync(2400); });
    expect(account.needsSignIn).toBe(false);
    expect(account.ready).toBe(true);
    expect(account.state.outbox).toMatchObject([{ id: "offline-log" }]);
    expect(control("Row", "Sign-in needed to sync")).toBeUndefined();
    mobile.getToken.mockImplementation(async () => mobile.user);
    await setNetwork(true);
    expect(account.state.outbox).toEqual([]);
    expect(writes.mock.calls).toEqual([["first", "offline-log"]]);
  } finally {
    vi.useRealTimers();
  }
});

it.each(tokenFailures)("retries in-session sync after a token fetch fails with %s", async (failure) => {
  await render();
  await queue("interrupted-log");
  mobile.getToken.mockRejectedValueOnce(failure);
  await setNetwork(true);
  expect(account.needsSignIn).toBe(false);
  expect(account.unreachable).toBe(true);
  expect(account.state.outbox).toMatchObject([{ id: "interrupted-log" }]);
  expect(writes).not.toHaveBeenCalled();
  await setNetwork(true);
  expect(account.state.outbox).toEqual([]);
  expect(writes.mock.calls).toEqual([["first", "interrupted-log"]]);
});

it("offers sign-in and keeps the log if Clerk is signed in but has no token", async () => {
  await render();
  await queue("missing-token-log");
  mobile.getToken.mockResolvedValueOnce(null);
  await setNetwork(true);
  expect(mobile.user).toBe("first");
  expect(control("Row", "Sign-in needed to sync")).toBeDefined();
  expect(account.state.outbox).toMatchObject([{ id: "missing-token-log" }]);
  expect(writes).not.toHaveBeenCalled();
});

it("retries a single API 401 with a fresh token before offering sign-in", async () => {
  await render();
  await queue("single-401-log");
  refused = { path: recordsPath, method: "POST", remaining: 1 };
  await setNetwork(true);
  expect(mobile.getToken.mock.calls.filter(([options]) => options && "skipCache" in options)).toEqual([[{ skipCache: true }]]);
  expect(account.needsSignIn).toBe(false);
  expect(account.state.outbox).toEqual([]);
  expect(writes.mock.calls).toEqual([["first", "single-401-log"]]);
});

it("clears the sign-in prompt and sends the queued log on a later sync trigger", async () => {
  await render();
  await queue("later-sync-log");
  refused = { path: recordsPath, method: "POST" };
  await setNetwork(true);
  expect(control("Row", "Sign-in needed to sync")).toBeDefined();
  expect(account.state.outbox).toMatchObject([{ id: "later-sync-log" }]);
  expect(writes).not.toHaveBeenCalled();
  refused = undefined;
  await setNetwork(true);
  expect(control("Row", "Sign-in needed to sync")).toBeUndefined();
  expect(account.state.outbox).toEqual([]);
  expect(writes.mock.calls).toEqual([["first", "later-sync-log"]]);
  expect(mobile.clerkSignOut).not.toHaveBeenCalled();
});

it("retries opening the vault on reconnect after identity continued returning 401", async () => {
  await render();
  await queue("cold-retry-log");
  await act(async () => view!.unmount());
  view = undefined;
  refused = { path: identityPath, method: "GET" };
  await render();
  expect(control("Button", "Sign in again")).toBeDefined();
  expect(writes).not.toHaveBeenCalled();
  refused = undefined;
  await setNetwork(true);
  expect(control("Button", "Sign in again")).toBeUndefined();
  expect(account.state.outbox).toEqual([]);
  expect(writes.mock.calls).toEqual([["first", "cold-retry-log"]]);
  expect(mobile.clerkSignOut).not.toHaveBeenCalled();
});

it("restores each account’s display units before its Settings screen opens", async () => {
  screen = "settings";
  const defaultUnits = defaultDisplayUnits(), chosen = defaultUnits === "us" ? "metric" : "us";
  const unitsControl = () => view!.root.find((node) => String(node.type) === "Chips" && node.props.label === "Display units");
  await render();
  expect(unitsControl().props.value).toBe(defaultUnits);
  await act(async () => unitsControl().props.onChange(chosen));
  expect(unitsControl().props.value).toBe(chosen);

  await act(async () => account.signOut());
  mobile.user = "second";
  await render();
  expect(unitsControl().props.value).toBe(defaultUnits);
  await act(async () => account.signOut());
  mobile.user = "first";
  await render();
  expect(unitsControl().props.value).toBe(chosen);
});
