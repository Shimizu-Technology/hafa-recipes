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
  appState: (_status: string) => {},
  identityStatus: 200,
  clearFiles: vi.fn(),
  clearReminders: vi.fn(),
  /** How the API answers `DELETE /dictation/session`: ended, an older API's 404, a network failure, or never. */
  dictationEnd: "ok" as "ok" | "404" | "error" | "hang",
  /** AI permission, as the API's bootstrap says; and how the bootstrap answers. */
  consent: false,
  generation: 1,
  /** `active` in the bootstrap (erased on another phone when false), and a wait the next bootstrap answer is held on. */
  active: true,
  bootstrapHold: null as Promise<void> | null,
  bootstrapStatus: 200,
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
vi.mock("./photo-cache", () => ({ clearPhotoCaches: vi.fn(), revokePhotoAccess: vi.fn() }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" }, AppState: { currentState: "active", addEventListener: (_event: string, changed: (status: string) => void) => {
    mobile.appState = changed;
    return { remove() {} };
  } },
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
vi.mock("./files", () => ({
  wipeDictation: vi.fn(async () => undefined), forgetDictationFor: vi.fn(async () => undefined), forgetDictationWords: vi.fn(), clearFiles: mobile.clearFiles,
}));
vi.mock("./reminders", () => ({
  clearReminders: mobile.clearReminders, reconcileReminders: async () => {}, reconcileCopies: async () => {},
}));
vi.mock("./family", () => ({ forgetInvite: vi.fn() }));
vi.mock("./push-native", () => ({ nativePushDevice: () => ({ end: vi.fn() }) }));
vi.mock("./share-session-state", () => ({ revokeShareSession: vi.fn() }));
vi.mock("../modules/hafa-baby-share/src", () => ({ clearPendingShares: vi.fn() }));
vi.mock("../modules/hafa-baby-care/src", () => ({ nativeCareAvailable: false, pendingCareTaps: () => [] }));

import { BabyProvider, unknownOwner, useBaby } from "./context";
import { OfflineAccount, createSignedInRecord, offlineWaitMs, beforeReload, createReconnectPace, openableOffline, useSaveBeforeReload, signInReachable, useSignInState, type SavedAccount, type SignInState } from "./offline-account";
import { createVault } from "./vault";
import { END_SESSION_MS } from "./dictation";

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
  mobile.identityStatus = 200;
  mobile.dictationEnd = "ok";
  mobile.consent = false;
  mobile.generation = 1;
  mobile.active = true;
  mobile.bootstrapHold = null;
  mobile.bootstrapStatus = 200;
  mobile.getToken.mockImplementation(async () => mobile.user);
  vi.stubGlobal("fetch", async (url: string, request: RequestInit) => {
    const path = new URL(url).pathname, user = new Headers(request.headers).get("Authorization")!.slice("Bearer ".length);
    requests(request.method, path, new URL(url).search);
    if (path === "/api/users/me/identity")
      return mobile.identityStatus === 200 ? Response.json({ id: `app-${user}` }) : new Response(null, { status: mobile.identityStatus });
    if (path.endsWith("/bootstrap")) {
      // Answered as things were when it was sent, however late it lands.
      const answer = bootstrap(user), hold = mobile.bootstrapHold;
      mobile.bootstrapHold = null;
      if (hold) await hold;
      return mobile.bootstrapStatus === 200 ? Response.json(answer) : new Response(null, { status: mobile.bootstrapStatus });
    }
    if (path === "/api/v1/baby/dictation/session" && request.method === "DELETE") {
      if (mobile.dictationEnd === "hang") return new Promise<Response>((_, reject) => {
        request.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
      if (mobile.dictationEnd === "error") throw new TypeError("Network request failed");
      return new Response(null, { status: mobile.dictationEnd === "404" ? 404 : 204 });
    }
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
    generation: mobile.generation, ...(mobile.active ? {} : { active: false }), ai_available: false, children: [], personal_space_id: `personal-${user}`,
    profile: { display_name: "", timezone: "UTC", ai_consent: mobile.consent },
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
  function Probe({ wait = offlineWaitMs }: { wait?: number }) {
    const auth = mobile.loaded
      ? { isLoaded: true, isSignedIn: !!mobile.user, userId: mobile.user, sessionId: mobile.user && `session-${mobile.user}` }
      : { isLoaded: false };
    seen = useSignInState(auth, secrets, instance, wait).state;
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

describe("ending offline", () => {
  it("has forgotten the saved account by the time end() resolves", async () => {
    await createSignedInRecord(secrets, instance).save("first", "session-first");
    const slow: SecretStorage = { ...secrets, deleteItemAsync: async (key) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await secrets.deleteItemAsync(key);
    } };
    let end: () => Promise<void> = async () => {};
    function Probe() {
      end = useSignInState({ isLoaded: false }, slow, instance).end;
      return null;
    }
    await act(async () => { view = create(<Probe />); });
    await act(async () => { await end(); });
    expect(await createSignedInRecord(secrets, instance).read()).toBeNull();
  });
});

describe("waiting for sign-in, resumed", () => {
  let seen: SignInState;
  function Probe({ wait }: { wait: number }) {
    seen = useSignInState({ isLoaded: false }, secrets, instance, wait).state;
    return null;
  }
  it("restarts the wait when it changes: a reload that resumes offline doesn't sit out the full wait again", async () => {
    await createSignedInRecord(secrets, instance).save("first", "session-first");
    await identityVault("first").write({ id: "app-first" });
    vi.useFakeTimers();
    await act(async () => { view = create(<Probe wait={offlineWaitMs} />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(seen).toEqual({ kind: "waiting" });
    await act(async () => { view!.update(<Probe wait={0} />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(seen).toEqual({ kind: "offline", account: saved("first") });
  });
});

describe("before a reload", () => {
  it("lets every editor try, waits for the saves under way, and says false when any couldn't save", async () => {
    const order: string[] = [];
    const ok = await beforeReload(
      [async () => { order.push("editor"); }, async () => { throw Error("disk full"); }],
      [async () => { order.push("settled"); }],
    );
    expect(ok).toBe(false);
    expect(order).toEqual(["editor", "settled"]);
    expect(await beforeReload([async () => {}], [])).toBe(true);
  });
});

describe("whether sign-in answers", () => {
  // pk_test_ + base64("clerk.example.test$")
  const key = `pk_test_${btoa("clerk.example.test$")}`;
  it("asks the publishable key's own host, and counts only a healthy JSON answer", async () => {
    const transport = vi.fn(async () => Response.json({ object: "environment" }));
    expect(await signInReachable(key, transport as unknown as typeof fetch)).toBe(true);
    expect((transport.mock.calls[0] as unknown[])[0]).toBe("https://clerk.example.test/v1/environment?_is_native=1");
  });
  it("isn't reachable on a server error or a captive portal's page", async () => {
    expect(await signInReachable(key, (async () => new Response("Bad gateway", { status: 502 })) as typeof fetch)).toBe(false);
    expect(await signInReachable(key, (async () => new Response("<html>Sign in to Wi-Fi</html>", { status: 200, headers: { "Content-Type": "text/html" } })) as typeof fetch)).toBe(false);
  });
  it("paces the reloads it may start by itself, doubling to ten minutes, and starts afresh once Clerk loads", () => {
    let now = 0;
    const pace = createReconnectPace(() => now);
    expect(pace.allows()).toBe(true);
    pace.reloaded();
    expect(pace.allows()).toBe(false);
    now = 30_000;
    expect(pace.allows()).toBe(true);
    for (let i = 0; i < 8; i++) pace.reloaded();
    now += 10 * 60_000 - 1;
    expect(pace.allows()).toBe(false);
    now += 1;
    expect(pace.allows()).toBe(true);
    pace.reloaded();
    pace.loaded();
    expect(pace.allows()).toBe(true);
  });
  it("is unreachable when the host can't be resolved or the key is unreadable", async () => {
    expect(await signInReachable(key, (async () => { throw TypeError("Network request failed"); }) as typeof fetch)).toBe(false);
    expect(await signInReachable("pk_test_%%%", vi.fn() as unknown as typeof fetch)).toBe(false);
  });
});

describe("offline mode", () => {
  let account: ReturnType<typeof useBaby>;
  let offline: SavedAccount | null = null;
  const end = vi.fn(async () => { offline = null; });
  // As app/_layout.tsx keeps them: what to save and settle before Clerk is reloaded.
  const flushers = new Set<() => Promise<unknown>>(), settlers = new Set<() => Promise<unknown>>();
  const settles = vi.fn((pending: () => Promise<unknown>) => { settlers.add(pending); return () => { settlers.delete(pending); }; });
  const flushes = (save: () => Promise<unknown>) => { flushers.add(save); return () => { flushers.delete(save); }; };
  let editing = false, typeInEditor: (text: string) => void = () => {};
  // An editor like app/edit.tsx: words saved 400 ms after the last change, and once more as it closes.
  function Editor() {
    const b = useBaby(), [text, setText] = React.useState(""), latest = React.useRef(text);
    latest.current = text;
    typeInEditor = setText;
    const draft = (body: string) => ({ id: "note", kind: "journal" as const, title: "", body, child_id: null,
      occurred_at: new Date(0).toISOString(), data: {}, files: [] });
    React.useEffect(() => {
      if (!text) return;
      const timer = setTimeout(() => void b.saveDraft("journal", draft(text)).catch(() => undefined), 400);
      return () => clearTimeout(timer);
    }, [text]);
    React.useEffect(() => () => { void b.saveDraft("journal", draft(latest.current)).catch(() => undefined); }, []);
    useSaveBeforeReload(() => b.saveDraft("journal", draft(latest.current)));
    return null;
  }
  function Probe() {
    account = useBaby();
    return null;
  }
  // As app/_layout.tsx draws it: the saved account until Clerk loads, then Clerk's.
  const tree = () => {
    const user = offline ? offline.userId : mobile.user;
    return <OfflineAccount.Provider value={offline ? { account: offline, end, settles, flushes } : null}>
      {user && (offline || mobile.loaded) ? <BabyProvider key={user}><Probe />{editing && <Editor />}</BabyProvider> : <>Sign in</>}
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
  it.each(["ok", "404", "error", "hang"] as const)(
    "ends this sign-in's dictation on the API before Clerk's sign-out, with no push at all, and signs out whatever it answers (%s)",
    async (answer) => {
      mobile.dictationEnd = answer;
      await render();
      expect(account.ready).toBe(true);
      expect(account.state.bootstrap?.reminders?.push).toBeFalsy();
      mobile.clerkSignOut.mockImplementation(async () => { requests("SIGN-OUT", "clerk", ""); });
      const started = Date.now();
      await act(async () => account.signOut());
      const order = requests.mock.calls.map(([method, path]) => `${method} ${path}`);
      expect(order.filter((call) => call === "DELETE /api/v1/baby/dictation/session")).toHaveLength(1);
      expect(order.indexOf("DELETE /api/v1/baby/dictation/session")).toBeLessThan(order.indexOf("SIGN-OUT clerk"));
      expect(mobile.clerkSignOut).toHaveBeenCalledOnce();
      expect(mobile.secrets.has(storageKey(`${instance}:first`) + ".cleanup")).toBe(false);
      // An API that never answers holds sign-out up for a moment at most.
      expect(Date.now() - started).toBeLessThan(answer === "hang" ? END_SESSION_MS + 1500 : 1500);
      const { wipeDictation } = await import("./files");
      expect(wipeDictation).toHaveBeenCalled();
    }, 10_000);
  it("marks the sign-out while the recordings are still going, so iOS ending the app then can't leave her signed in", async () => {
    await signedInBefore();
    await openOffline();
    const { wipeDictation } = await import("./files"), mark = storageKey(`${instance}:first`) + ".cleanup";
    let wiped!: () => void;
    vi.mocked(wipeDictation).mockImplementationOnce(() => new Promise<undefined>((resolve) => { wiped = () => resolve(undefined); }));
    mobile.clearFiles.mockClear();
    let leaving!: Promise<void>;
    await act(async () => { leaving = account.signOut(); await vi.waitFor(() => expect(mobile.secrets.get(mark)).toBe("app-first")); });
    // Nothing else is cleared, and she isn't signed out, until the recordings are gone.
    expect(mobile.clearFiles).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
    expect(await openableOffline(secrets, saved("first"))).toBe(false);
    await act(async () => { wiped(); await leaving; });
    expect(mobile.clearFiles).toHaveBeenCalled();
    expect(end).toHaveBeenCalledOnce();
  });
  it("signing out offline doesn't wait on the API to end dictation; the audio still goes", async () => {
    await signedInBefore();
    await openOffline();
    await act(async () => account.signOut());
    expect(requests.mock.calls.some(([, path]) => path === "/api/v1/baby/dictation/session")).toBe(false);
    const { wipeDictation } = await import("./files");
    expect(wipeDictation).toHaveBeenCalled();
  });
  it("MEDIUM-6: erased and started again on another phone (a new enrollment, still active): every voice recording here goes", async () => {
    const { wipeDictation } = await import("./files");
    // The same enrollment again: nothing goes.
    await signedInBefore();
    await render();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(wipeDictation).not.toHaveBeenCalled();
    await act(async () => view!.unmount());
    view = undefined;
    // What this phone kept says enrollment 1; the server now says 2.
    mobile.generation = 2;
    await render();
    await act(async () => { await vi.waitFor(() => expect(wipeDictation).toHaveBeenCalled()); });
  });
  it("F3: an older enrollment's answer (this phone already has a newer one) wipes nothing", async () => {
    const { wipeDictation } = await import("./files");
    mobile.generation = 2;
    await signedInBefore();
    mobile.generation = 1;
    await render();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(wipeDictation).not.toHaveBeenCalled();
  });
  // lib/api.ts stops such an answer before it's merged; this holds whichever layer stops it.
  it("F3: an answer sent before one already merged wipes nothing, even one saying erased", async () => {
    const { wipeDictation } = await import("./files");
    await render();
    await act(async () => { await vi.waitFor(() => expect(account.ready).toBe(true)); await new Promise((resolve) => setTimeout(resolve, 50)); });
    vi.mocked(wipeDictation).mockClear();
    // Sent while erased on another phone, and slow to land; she started again there, and the next answer lands first.
    let land = () => {};
    mobile.bootstrapHold = new Promise<void>((resolve) => { land = resolve; });
    mobile.active = false;
    let late: Promise<unknown> = Promise.resolve();
    await act(async () => { late = account.refresh(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    mobile.active = true;
    await act(async () => { await account.refresh(); });
    await act(async () => { land(); await late; await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(wipeDictation).not.toHaveBeenCalled();
  });
  it("F3: erased on another phone, as the newest answer says: every recording goes first, before the slower cleanup", async () => {
    const { wipeDictation } = await import("./files");
    await signedInBefore();
    mobile.active = false;
    await render();
    await act(async () => { await vi.waitFor(() => expect(wipeDictation).toHaveBeenCalled()); await vi.waitFor(() => expect(mobile.clearFiles).toHaveBeenCalled()); });
    expect(vi.mocked(wipeDictation).mock.invocationCallOrder[0]).toBeLessThan(mobile.clearReminders.mock.invocationCallOrder.at(-1)!);
    expect(vi.mocked(wipeDictation).mock.invocationCallOrder[0]).toBeLessThan(mobile.clearFiles.mock.invocationCallOrder.at(-1)!);
  });
  it("AI permission off, as the server's answer says (set on another phone while this one was closed): her kept voice recordings go", async () => {
    await render();
    const { forgetDictationFor } = await import("./files");
    await act(async () => { await vi.waitFor(() => expect(forgetDictationFor).toHaveBeenCalledWith("app-first")); });
  });
  it("nothing of hers goes on permission that's on, a cached answer opened offline, or a bootstrap that failed", async () => {
    const { forgetDictationFor } = await import("./files");
    mobile.consent = true;
    await render();
    expect(account.ready).toBe(true);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(forgetDictationFor).not.toHaveBeenCalled();
    await act(async () => view!.unmount());
    view = undefined;
    // What this phone saved said "off": opening it offline still wipes nothing.
    mobile.consent = false;
    await openOffline();
    expect(account.ready).toBe(true);
    expect(forgetDictationFor).not.toHaveBeenCalled();
    await act(async () => view!.unmount());
    view = undefined;
    offline = null;
    mobile.loaded = true;
    mobile.bootstrapStatus = 500;
    await render();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(forgetDictationFor).not.toHaveBeenCalled();
  });
  it("forgets the words of a voice recording, kept only in memory, when the account's screen goes", async () => {
    await render();
    const { forgetDictationWords } = await import("./files");
    expect(forgetDictationWords).not.toHaveBeenCalled();
    await act(async () => view!.unmount());
    view = undefined;
    expect(forgetDictationWords).toHaveBeenCalled();
  });
  it("recovers with one sync pass, not a separate read racing it", async () => {
    await signedInBefore();
    await openOffline();
    await queue("offline-feed");
    mobile.loaded = true;
    offline = null;
    await render();
    await act(async () => { await vi.waitFor(() => expect(writes).toHaveBeenCalled()); });
    expect(requests.mock.calls.filter(([, path]) => path.endsWith("/bootstrap"))).toHaveLength(1);
    // The opening's page of rows (refresh), read beside the pass rather than inside it.
    expect(requests.mock.calls.filter(([method, path, search]) => method === "GET" && path === "/api/v1/baby/records" && search.includes("limit=100") && !search.includes("kind="))).toEqual([]);
  });

  it("keeps Undo holds while offline when she leaves the app", async () => {
    await signedInBefore();
    await openOffline();
    const until = new Date(Date.now() + 60_000).toISOString();
    await act(async () => account.commit((s) => ({ ...s, outbox: [{
      type: "save", id: "held-feed", space_id: "personal-first", generation: 1, files: [], hold_until: until,
      record: { id: "held-feed", kind: "feeding", title: "", body: "", child_id: null, occurred_at: new Date(0).toISOString(), data: {} },
    } as Mutation] })));
    await act(async () => mobile.appState("background"));
    expect((account.state.outbox[0] as { hold_until?: string }).hold_until).toBe(until);
    expect(requests).not.toHaveBeenCalled();
  });

  it("finishes Clerk's sign-out when it's back, after signing out offline", async () => {
    await signedInBefore();
    await openOffline();
    await act(async () => account.signOut());
    expect(mobile.clerkSignOut).not.toHaveBeenCalled();
    await render();
    expect(view!.toJSON()).toBe("Sign in");
    mobile.loaded = true;
    await render();
    await act(async () => { await vi.waitFor(() => expect(mobile.clerkSignOut).toHaveBeenCalledOnce()); });
    await act(async () => { await vi.waitFor(() => expect(mobile.secrets.has(storageKey(`${instance}:first`) + ".cleanup")).toBe(false)); });
    // Finished once sign-in is back: the API's dictation for that sign-in is ended first, while its token works.
    expect(requests.mock.calls.some(([method, path]) => method === "DELETE" && path === "/api/v1/baby/dictation/session")).toBe(true);
  });

  it("marks a sign-out before the account was known, so it's finished and never reopens offline", async () => {
    mobile.identityStatus = 403;
    await render();
    expect(account.owner).toBe("");
    mobile.clerkSignOut.mockRejectedValueOnce(Error("Sign-in can’t be reached."));
    await act(async () => { await account.signOut().catch(() => undefined); });
    const mark = storageKey(`${instance}:first`) + ".cleanup";
    expect(mobile.secrets.get(mark)).toBe(unknownOwner);
    expect(await openableOffline(secrets, saved("first"))).toBe(false);
    await act(async () => view!.unmount());
    view = undefined;
    mobile.identityStatus = 200;
    await render();
    await act(async () => { await vi.waitFor(() => expect(mobile.clerkSignOut).toHaveBeenCalledTimes(2)); });
    await act(async () => { await vi.waitFor(() => expect(mobile.secrets.has(mark)).toBe(false)); });
  });

  it("finishes a sign-out whose mark was left empty by an earlier build", async () => {
    await signedInBefore();
    await secrets.setItemAsync(storageKey(`${instance}:first`) + ".cleanup", "");
    expect(await openableOffline(secrets, saved("first"))).toBe(false);
    await render();
    await act(async () => { await vi.waitFor(() => expect(mobile.clerkSignOut).toHaveBeenCalledOnce()); });
  });

  it("reports sign-in as what's holding changes, and registers its saves to settle before Clerk reloads", async () => {
    await signedInBefore();
    await openOffline();
    expect(account.signInUnreachable).toBe(true);
    expect(account.unreachable).toBe(true);
    expect(settles).toHaveBeenCalled();
  });
  it("keeps words typed inside an editor's autosave pause through a reload of Clerk", async () => {
    await signedInBefore();
    await openOffline();
    editing = true;
    await render();
    await act(async () => typeInEditor("Typed just now"));
    // The reload, as app/_layout.tsx makes it: save and settle, then a new provider reopens the account.
    await act(async () => { expect(await beforeReload(flushers, settlers)).toBe(true); });
    await act(async () => view!.unmount());
    view = undefined;
    editing = false;
    expect(await dataVault("first").read()).toMatchObject({ drafts: { journal: { body: "Typed just now" } } });
  });
});
