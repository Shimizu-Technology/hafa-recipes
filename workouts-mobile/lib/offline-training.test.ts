const watch = vi.hoisted(() => ({ clear: vi.fn(async () => undefined), resume: vi.fn() }));
vi.mock("@/lib/watch-native", () => ({ clearWatchPlans: watch.clear, resumeWatchSync: watch.resume, subscribeWatchResync: () => () => {}, watchResyncToken: () => 0, watchSyncSuspended: () => false, nativeWatchBridge: async () => null, watchPlansEpoch: () => 0 }));
vi.mock("./native-share-session", () => ({ suspendNativeSharing: () => ({ clear: Promise.resolve(), resume: () => {} }) }));
import { createElement, useEffect } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { draftKey } from "./drafts";
import type { Enrollment, Workout } from "./models";
import { trainingKey } from "./training";

// Open offline for the saved account (sign-in unreachable, Dec 10): results wait in the queue, unmarked, and go out
// once Clerk is back for that account, never for another.
const fixture = vi.hoisted(() => ({
  disk: new Map<string, string>(), loaded: false, subject: "subject-A", token: vi.fn(async () => "fresh-token"),
  foreground: new Set<(state: string) => void>(),
}));
const rawStorage = vi.hoisted(() => ({
  getItem: async (key: string) => fixture.disk.get(key) ?? null,
  setItem: async (key: string, value: string) => { fixture.disk.set(key, value); },
  removeItem: async (key: string) => { fixture.disk.delete(key); },
  getAllKeys: async () => [...fixture.disk.keys()],
}));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: rawStorage }));
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator", Platform: { OS: "web" },
  AppState: { currentState: "active", addEventListener: (_: string, listener: (state: string) => void) => {
    fixture.foreground.add(listener);
    return { remove: () => fixture.foreground.delete(listener) };
  } },
}));
vi.mock("@/components/ui", () => ({ Screen: "Screen", Notice: "Notice", Button: "Button", Copy: "Copy" }));
vi.mock("./signed-in-store", () => ({ forgetSignedIn: async () => undefined }));
vi.mock("./config", () => ({ configuration: { apiBase: "https://synthetic.invalid", clerkEnvironment: "development", clerkKey: "synthetic-key" } }));
vi.mock("@clerk/expo", () => ({
  useAuth: () => fixture.loaded
    ? { isLoaded: true, isSignedIn: true, userId: fixture.subject, sessionId: `session-${fixture.subject}`, getToken: fixture.token }
    : { isLoaded: false, getToken: fixture.token },
  useClerk: () => ({ signOut: vi.fn() }),
}));
vi.mock("./private-device", async () => {
  const { createPrivateStorageRegistry } = await import("./private-storage");
  return { privateRegistry: createPrivateStorageRegistry(rawStorage), erasePrivateDeviceData: async () => {} };
});
import { TrainingProvider, useOfflineTraining, useTraining } from "./context";
import { OfflineAccount, beforeReload, type OfflineSession } from "./offline-account";

let observed: { training: ReturnType<typeof useTraining>; offline: ReturnType<typeof useOfflineTraining> } | null = null;
let mounts = 0;
let renderer: ReactTestRenderer | undefined;
let cache: QueryClient;
let offline: OfflineSession | null = null;
const settlers = new Set<() => Promise<unknown>>();
const member: Enrollment = { enrolled: true, generation: 1, adult_confirmed: true,
  shared_account_deletion_acknowledged: true, disclosure_version: 1, enrolled_at: null };
const posts: Array<{ body: Record<string, unknown>; account: string | null }> = [];
const requests = vi.fn<(path: string) => void>();
function Consumer() {
  observed = { training: useTraining(), offline: useOfflineTraining() };
  useEffect(() => { mounts++; }, []);
  return createElement("Training", { ready: observed.offline.ready });
}
// As app/_layout.tsx draws it: the saved account until Clerk loads, then Clerk's, keyed by the account either way.
const tree = () => createElement(QueryClientProvider, { client: cache },
  createElement(OfflineAccount.Provider, { value: offline },
    createElement(TrainingProvider, { key: offline ? offline.account.userId : fixture.subject }, createElement(Consumer))));
async function settle() {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
}
async function finishSession(store: NonNullable<ReturnType<typeof useOfflineTraining>["store"]>, id: string) {
  const workout: Workout = { id: "workout", revision: 1, generation: 1, title: "Strength", kind: "session", provenance: "user",
    blocks: [{ id: "main", label: "Strength", grouping: "sequential", exercises: [{ name: "Row", sets: 1, reps_min: 8 }] }] };
  await store.start(workout, { workout_id: "workout", workout_revision: 1 }, id);
  await store.log({ block_id: "main", exercise_index: 0, round_index: 1, set_index: 1, side: null, completed: true, reps: 8 });
  await store.activityType("strength_training");
  await store.finish("completed");
}
/** As a session online leaves the phone: the account's identity on this phone, its enrollment and units. */
function signedInBefore(subject: string, owner: string) {
  const binding = `development:synthetic-key:${subject}`;
  fixture.disk.set(draftKey(binding, "verified-identity"), JSON.stringify({ id: owner, binding }));
  fixture.disk.set(draftKey(owner, "enrollment"), JSON.stringify(member));
  fixture.disk.set(draftKey(owner, "units"), '"imperial"');
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fixture.disk.clear(); fixture.foreground.clear(); fixture.loaded = false; fixture.subject = "subject-A";
  fixture.token.mockClear(); posts.length = 0; requests.mockClear(); settlers.clear();
  observed = null; mounts = 0;
  cache = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0, gcTime: Infinity } } });
  offline = { account: { instance: "development:synthetic-key", userId: "subject-A", sessionId: "session-subject-A" },
    settles: (pending) => { settlers.add(pending); return () => { settlers.delete(pending); }; } };
  signedInBefore("subject-A", "A");
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, options) => {
    const path = new URL(String(url)).pathname, headers = new Headers(options?.headers);
    requests(path);
    if (path === "/api/users/me/identity") return Response.json({ id: fixture.subject === "subject-A" ? "A" : "B" });
    if (path.endsWith("/enrollment")) return Response.json(member);
    if (path.endsWith("/sessions") && options?.method === "POST") {
      const body = JSON.parse(String(options.body));
      posts.push({ body, account: headers.get("X-Hafa-Account-ID") });
      return Response.json({ id: `server-${body.client_session_id}`, generation: 1, client_session_id: body.client_session_id,
        content: { ...body, prescription_snapshot: { title: "Strength", blocks: [] } } });
    }
    return Response.json([]);
  }));
});
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined; cache.clear(); vi.unstubAllGlobals();
});

it("opens the saved account's training offline and keeps a finished workout queued, sending nothing", async () => {
  await act(async () => { renderer = create(tree()); }); await settle();
  expect(observed!.training.owner).toBe("A");
  expect(observed!.offline.ready).toBe(true);
  await act(async () => { await finishSession(observed!.offline.store!, "offline-run"); }); await settle();
  await act(async () => { fixture.foreground.forEach((listener) => listener("active")); }); await settle();
  expect(posts).toEqual([]);
  expect(fixture.token).not.toHaveBeenCalled();
  const [result] = observed!.offline.state.history;
  // Waiting, not failed: no problem shown for it.
  expect(result.state).toBe("queued");
  expect(result.problem).toBeUndefined();
  // Kept on the phone, under the same keys as online.
  expect(JSON.parse(fixture.disk.get(trainingKey("A", 1))!).history[0].request.client_session_id).toBe("offline-run");
});

it("settles the store's writes before a reload, and says so when one failed", async () => {
  await act(async () => { renderer = create(tree()); }); await settle();
  expect(settlers.size).toBe(1);
  expect(await beforeReload(settlers)).toBe(true);
  const store = observed!.offline.store!;
  const setItem = rawStorage.setItem;
  rawStorage.setItem = async () => { throw Error("disk full"); };
  await act(async () => { await finishSession(store, "unsaved").catch(() => undefined); });
  rawStorage.setItem = setItem;
  expect(await beforeReload(settlers)).toBe(false);
});

it("sends what waited, once, with a fresh token when sign-in comes back for the same account", async () => {
  await act(async () => { renderer = create(tree()); }); await settle();
  await act(async () => { await finishSession(observed!.offline.store!, "offline-run"); }); await settle();
  const mounted = mounts;
  fixture.loaded = true;
  offline = null;
  await act(async () => { renderer!.update(tree()); }); await settle();
  expect(posts.map((post) => [post.body.client_session_id, post.account])).toEqual([["offline-run", "A"]]);
  expect(fixture.token).toHaveBeenCalled();
  expect(observed!.offline.state.history[0].state).toBe("synced");
  // The same training stayed open throughout.
  expect(mounts).toBe(mounted);
});

it("keeps the saved account's results to itself when sign-in comes back as someone else", async () => {
  signedInBefore("subject-B", "B");
  await act(async () => { renderer = create(tree()); }); await settle();
  await act(async () => { await finishSession(observed!.offline.store!, "first-only-run"); }); await settle();
  fixture.loaded = true;
  fixture.subject = "subject-B";
  offline = null;
  await act(async () => { renderer!.update(tree()); }); await settle();
  expect(observed!.training.owner).toBe("B");
  expect(observed!.offline.state.history).toEqual([]);
  expect(posts).toEqual([]);
  // Still on this phone for the first account, for when it signs in again.
  expect(JSON.parse(fixture.disk.get(trainingKey("A", 1))!).history[0]).toMatchObject({ state: "queued", request: { client_session_id: "first-only-run" } });
});
