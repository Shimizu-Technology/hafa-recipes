import React from "react";
import { randomUUID } from "node:crypto";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bootstrap, Mutation } from "./models";
import { storageKey, type SecretStorage } from "./vault";

// Sign-in (Clerk) can't be reached: a phone signed in before still opens what it saved, for that account only (Dec 10).
const mobile = vi.hoisted(() => ({
  loaded: true,
  user: "first" as string | null,
  online: true,
  secrets: new Map<string, string>(),
  getToken: vi.fn<(_options?: object) => Promise<string | null>>(),
  clerkSignOut: vi.fn(),
  clearFiles: vi.fn(),
  clearReminders: vi.fn(),
}));
vi.mock("@clerk/expo", () => ({
  useAuth: () => mobile.loaded
    ? { isLoaded: true, isSignedIn: !!mobile.user, userId: mobile.user, sessionId: mobile.user && `session-${mobile.user}`, getToken: mobile.getToken }
    : { isLoaded: false, isSignedIn: undefined, userId: undefined, sessionId: undefined, getToken: mobile.getToken },
  useClerk: () => ({
    signOut: mobile.clerkSignOut,
    get session() { return mobile.loaded && mobile.user ? { id: `session-${mobile.user}`, user: { id: mobile.user } } : undefined; },
  }),
}));
vi.mock("./config", () => ({
  configuration: { apiBase: "https://baby.test", clerkEnvironment: "development", clerkKey: "pk_test_instance" },
}));
vi.mock("expo-image", () => ({ Image: {} }));
vi.mock("./photo-cache", () => ({ clearPhotoCaches: vi.fn() }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" }, AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
}));
vi.mock("@react-native-community/netinfo", () => ({
  default: { addEventListener: (changed: (network: { isConnected: boolean }) => void) => {
    changed({ isConnected: mobile.online });
    return () => {};
  } },
}));
vi.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key: string) => mobile.secrets.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { mobile.secrets.set(key, value); },
  deleteItemAsync: async (key: string) => { mobile.secrets.delete(key); },
}));
vi.mock("expo-crypto", async () => ({ randomUUID: (await import("node:crypto")).randomUUID }));
vi.mock("./device-vault", async () => ({ createDeviceVault: (await import("./vault")).createVault }));
vi.mock("./files", () => ({ clearFiles: mobile.clearFiles }));
vi.mock("./reminders", () => ({
  clearReminders: mobile.clearReminders, reconcileReminders: async () => {}, reconcileCopies: async () => {},
}));
vi.mock("./family", () => ({ forgetInvite: vi.fn() }));
vi.mock("./push-native", () => ({ nativePushDevice: () => ({ end: vi.fn() }) }));
vi.mock("./share-session-state", () => ({ revokeShareSession: vi.fn() }));
vi.mock("../modules/hafa-baby-share/src", () => ({ clearPendingShares: vi.fn() }));
vi.mock("../modules/hafa-baby-care/src", () => ({ nativeCareAvailable: false, pendingCareTaps: () => [] }));

import { BabyProvider, useBaby } from "./context";
import { OfflineAccount, createSignedInRecord, offlineWaitMs, openableOffline, useSignInState, type SavedAccount, type SignInState } from "./offline-account";
import { createVault } from "./vault";

const instance = "development:pk_test_instance";
const secrets: SecretStorage = {
  getItemAsync: async (key) => mobile.secrets.get(key) ?? null,
  setItemAsync: async (key, value) => { mobile.secrets.set(key, value); },
  deleteItemAsync: async (key) => { mobile.secrets.delete(key); },
};
const saved = (user: string): SavedAccount => ({ instance, userId: user, sessionId: `session-${user}` });
const identityVault = (user: string) => createVault(secrets, `identity:${instance}:${user}`, randomUUID);
const dataVault = (user: string) => createVault(secrets, `data:app-${user}:${instance}:${user}`, randomUUID);
let view: ReactTestRenderer | undefined;
const writes = vi.fn(), requests = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mobile.loaded = true;
  mobile.user = "first";
  mobile.online = true;
  mobile.secrets.clear();
  mobile.getToken.mockImplementation(async () => mobile.user);
  vi.stubGlobal("fetch", async (url: string, request: RequestInit) => {
    const path = new URL(url).pathname, user = new Headers(request.headers).get("Authorization")!.slice("Bearer ".length);
    requests(request.method, path);
    if (path === "/api/users/me/identity") return Response.json({ id: `app-${user}` });
    if (path.endsWith("/bootstrap")) return Response.json(bootstrap(user));
    if (path.endsWith("/changes")) return Response.json({ cursor: {}, spaces: [], removed_space_ids: [], has_more: false });
    if (path === "/api/v1/baby/records" && request.method === "GET") return Response.json({ items: [], total: 0, has_more: false });
    if (path === "/api/v1/baby/records" && request.method === "POST") {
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function bootstrap(user: string): Bootstrap {
  return {
    generation: 1, ai_available: false, children: [], personal_space_id: `personal-${user}`,
    profile: { display_name: "", timezone: "UTC", ai_consent: false },
    spaces: [{ id: `personal-${user}`, kind: "personal", role: "parent", generation: 1, access_version: 1 }],
  };
}

describe("the saved account", () => {
  it("is read back only for this Clerk instance", async () => {
    await createSignedInRecord(secrets, instance).save("first", "session-first");
    expect(await createSignedInRecord(secrets, instance).read()).toEqual(saved("first"));
    expect(await createSignedInRecord(secrets, "production:pk_live_other").read()).toBeNull();
    await createSignedInRecord(secrets, instance).clear();
    expect(await createSignedInRecord(secrets, instance).read()).toBeNull();
  });
  it("opens offline only with that account's identity in its own vault, and no sign-out half done", async () => {
    expect(await openableOffline(secrets, null)).toBe(false);
    expect(await openableOffline(secrets, saved("first"))).toBe(false);
    await identityVault("first").write({ id: "app-first" });
    expect(await openableOffline(secrets, saved("first"))).toBe(true);
    // Another account's identity on this phone opens nothing for the saved one.
    expect(await openableOffline(secrets, saved("second"))).toBe(false);
    await secrets.setItemAsync(storageKey(`${instance}:first`) + ".cleanup", "app-first");
    expect(await openableOffline(secrets, saved("first"))).toBe(false);
  });
});

describe("waiting for sign-in", () => {
  let seen: SignInState;
  function Probe() {
    const auth = mobile.loaded
      ? { isLoaded: true, isSignedIn: !!mobile.user, userId: mobile.user, sessionId: mobile.user && `session-${mobile.user}` }
      : { isLoaded: false };
    seen = useSignInState(auth, secrets, instance).state;
    return null;
  }
  async function open() {
    vi.useFakeTimers();
    await act(async () => { view = create(<Probe />); });
  }
  async function wait(ms: number) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  }

  it("keeps the spinner until the wait is over, then opens offline for the saved, signed-in account", async () => {
    await createSignedInRecord(secrets, instance).save("first", "session-first");
    await identityVault("first").write({ id: "app-first" });
    mobile.loaded = false;
    await open();
    expect(seen).toEqual({ kind: "waiting" });
    await wait(offlineWaitMs - 100);
    expect(seen).toEqual({ kind: "waiting" });
    await wait(100);
    expect(seen).toEqual({ kind: "offline", account: saved("first") });
  });
  it("shows the plain screen when nobody was signed in on this phone", async () => {
    mobile.loaded = false;
    await open();
    await wait(offlineWaitMs);
    expect(seen).toEqual({ kind: "unreachable" });
  });
  it("shows the plain screen when the saved account's identity is gone", async () => {
    await createSignedInRecord(secrets, instance).save("first", "session-first");
    mobile.loaded = false;
    await open();
    await wait(offlineWaitMs);
    expect(seen).toEqual({ kind: "unreachable" });
  });
  it("follows Clerk once it loads, and saves or clears the account for next time", async () => {
    mobile.loaded = false;
    await open();
    mobile.loaded = true;
    await act(async () => view!.update(<Probe />));
    expect(seen).toEqual({ kind: "clerk" });
    expect(await createSignedInRecord(secrets, instance).read()).toEqual(saved("first"));
    mobile.user = null;
    await act(async () => view!.update(<Probe />));
    expect(await createSignedInRecord(secrets, instance).read()).toBeNull();
  });
});

describe("offline mode", () => {
  let account: ReturnType<typeof useBaby>;
  let offline: SavedAccount | null = null;
  const end = vi.fn(() => { offline = null; });
  function Probe() {
    account = useBaby();
    return null;
  }
  // As app/_layout.tsx draws it: the saved account until Clerk loads, then Clerk's.
  const tree = () => {
    const user = offline ? offline.userId : mobile.user;
    return <OfflineAccount.Provider value={offline ? { account: offline, end } : null}>
      {user ? <BabyProvider key={user}><Probe /></BabyProvider> : <>Sign in</>}
    </OfflineAccount.Provider>;
  };
  async function render() {
    await act(async () => { if (view) view.update(tree()); else view = create(tree()); });
  }
  async function signedInBefore() {
    await render();
    expect(account.ready).toBe(true);
    await act(async () => view!.unmount());
    view = undefined;
    vi.clearAllMocks();
  }
  async function openOffline(user = "first") {
    mobile.loaded = false;
    offline = saved(user);
    await render();
  }
  async function queue(id: string, user = "first") {
    const change: Mutation = {
      type: "save", id, space_id: `personal-${user}`, generation: 1, files: [],
      record: { id, kind: "feeding", title: id, body: "", child_id: null, occurred_at: new Date(0).toISOString(), data: {} },
    };
    await act(async () => account.queue(change));
  }

  it("opens what this phone saved for the account, and queues a log without sending anything", async () => {
    await signedInBefore();
    await openOffline();
    expect(account.ready).toBe(true);
    expect(account.owner).toBe("app-first");
    expect(account.state.bootstrap?.personal_space_id).toBe("personal-first");
    await queue("offline-feed");
    await act(async () => account.sync());
    expect(requests).not.toHaveBeenCalled();
    expect(mobile.getToken).not.toHaveBeenCalled();
    expect(account.state.outbox).toMatchObject([{ id: "offline-feed" }]);
    expect(account.state.outbox[0].error).toBeUndefined();
    // Kept on the phone, under the same keys as online.
    expect(await dataVault("first").read()).toMatchObject({ outbox: [{ id: "offline-feed" }] });
  });

  it("sends what waited, once, when sign-in comes back for the same account", async () => {
    await signedInBefore();
    await openOffline();
    await queue("offline-feed");
    mobile.loaded = true;
    offline = null;
    await render();
    await act(async () => { await vi.waitFor(() => expect(writes).toHaveBeenCalled()); });
    expect(writes.mock.calls).toEqual([["first", "offline-feed"]]);
    expect(account.state.outbox).toEqual([]);
  });

  it("keeps the saved account's work to itself when sign-in comes back as someone else", async () => {
    await signedInBefore();
    await openOffline();
    await queue("first-only-feed");
    mobile.loaded = true;
    mobile.user = "second";
    offline = null;
    await render();
    await act(async () => { await vi.waitFor(() => expect(account.owner).toBe("app-second")); });
    await act(async () => account.sync());
    expect(account.state.outbox).toEqual([]);
    expect(writes).not.toHaveBeenCalled();
    // Still on this phone for the first account, for when it signs in again.
    expect(await dataVault("first").read()).toMatchObject({ outbox: [{ id: "first-only-feed" }] });
  });

  it("clears this phone on sign-out offline, and leaves Clerk's sign-out for when it's back", async () => {
    await signedInBefore();
    await openOffline();
    await act(async () => account.signOut());
    expect(mobile.clerkSignOut).not.toHaveBeenCalled();
    expect(end).toHaveBeenCalledOnce();
    expect(await identityVault("first").read()).toBeNull();
    expect(await dataVault("first").read()).toBeNull();
    expect(mobile.secrets.get(storageKey(`${instance}:first`) + ".cleanup")).toBe("app-first");
    expect(await openableOffline(secrets, saved("first"))).toBe(false);
  });
});
