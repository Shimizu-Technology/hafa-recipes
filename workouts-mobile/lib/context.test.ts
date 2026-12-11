const watch = vi.hoisted(() => ({ clear: vi.fn(async () => undefined), resume: vi.fn() }));
const share = vi.hoisted(() => ({ suspend: vi.fn(), clear: vi.fn(async () => undefined), resume: vi.fn() }));
vi.mock("@/lib/watch-native", () => ({ clearWatchPlans: watch.clear, resumeWatchSync: watch.resume, subscribeWatchResync: () => () => {}, watchResyncToken: () => 0, watchSyncSuspended: () => false, nativeWatchBridge: async () => null, watchPlansEpoch: () => 0 }));
vi.mock("./native-share-session", () => ({ suspendNativeSharing: (options?: { unbind?: boolean }) => { share.suspend(options); return { clear: share.clear(), resume: share.resume }; } }));
import { createElement, useEffect, StrictMode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { draftKey } from "./drafts";
import type { Enrollment, Workout } from "./models";
import { trainingKey } from "./training";

const fixture = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  authRenders: 0,
  unstableTokenGetter: true,
  token: "initial-token",
  subject: "subject-A" as string | null,
  sessionId: "session-A" as string | null,
  identityStatus: 200,
  enrollmentStatus: 200,
  signOut: vi.fn<(options: { sessionId: string }) => Promise<void>>(),
  foreground: new Set<(state: string) => void>(),
  erase: vi.fn(),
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
vi.mock("./config", () => ({ configuration: {
  apiBase: "https://synthetic.invalid", clerkEnvironment: "development", clerkKey: "synthetic-key",
} }));
vi.mock("@clerk/expo", () => {
  const stable = async () => fixture.token;
  return { useAuth: () => {
    // Fail deterministically instead of letting an effect loop hang the test worker.
    if (++fixture.authRenders > 50) throw Error("Provider did not settle: token-getter render loop");
    const tokenForThisRender = fixture.token;
    return { userId: fixture.subject, sessionId: fixture.sessionId, getToken: fixture.unstableTokenGetter ? async () => tokenForThisRender : stable };
  }, useClerk: () => ({ signOut: fixture.signOut }) };
});
vi.mock("./private-device", async () => {
  const { createPrivateStorageRegistry } = await import("./private-storage");
  const registry = createPrivateStorageRegistry(rawStorage);
  return { privateRegistry: registry, erasePrivateDeviceData: async (owner: string, binding: string) => {
    fixture.erase(owner, binding);
    await registry.erase(owner);
    await rawStorage.removeItem(draftKey(binding, "verified-identity"));
  } };
});
import { TrainingProvider, useOfflineTraining, useTraining } from "./context";

type Training = ReturnType<typeof useTraining>;
type Offline = ReturnType<typeof useOfflineTraining>;
let observed: { training: Training; offline: Offline } | null = null;
let mounts = 0, unmounts = 0;
let renderer: ReactTestRenderer | undefined;
let cache: QueryClient;
const member: Enrollment = { enrolled: true, generation: 1, adult_confirmed: true,
  shared_account_deletion_acknowledged: true, disclosure_version: 1, enrolled_at: null };
let serverMember = member;
const transport = vi.fn<typeof fetch>();
function Consumer() {
  observed = { training: useTraining(), offline: useOfflineTraining() };
  useEffect(() => { mounts++; return () => { unmounts++; }; }, []);
  return createElement("Training", { units: observed.training.units, ready: observed.offline.ready });
}
const tree = () => createElement(QueryClientProvider, { client: cache },
  createElement(StrictMode, null, createElement(TrainingProvider, null, createElement(Consumer))));
async function settle() {
  // QueryClient notification scheduling is asynchronous; flush actual React effects each turn.
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  fixture.disk.clear(); fixture.foreground.clear(); fixture.erase.mockClear();
  fixture.authRenders = 0; fixture.unstableTokenGetter = true; fixture.token = "initial-token"; fixture.subject = "subject-A";
  fixture.sessionId = "session-A"; fixture.identityStatus = 200; fixture.enrollmentStatus = 200;
  fixture.signOut.mockReset(); fixture.signOut.mockResolvedValue(undefined);
  share.suspend.mockReset(); share.clear.mockReset(); share.clear.mockResolvedValue(undefined); share.resume.mockReset();
  observed = null; mounts = 0; unmounts = 0; serverMember = member;
  cache = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0, gcTime: Infinity } } });
  fixture.disk.set(draftKey("A", "enrollment"), JSON.stringify(member));
  fixture.disk.set(draftKey("A", "units"), '"imperial"');
  transport.mockReset();
  transport.mockImplementation(async (url) => {
    if (String(url).endsWith("/api/users/me/identity")) return new Response(JSON.stringify({ id: fixture.subject === "subject-A" ? "A" : "B" }), { status: fixture.identityStatus });
    if (String(url).endsWith("/enrollment")) return new Response(JSON.stringify(serverMember), { status: fixture.enrollmentStatus });
    throw Error("Unexpected synthetic request");
  });
  vi.stubGlobal("fetch", transport);
});
afterEach(async () => {
  if (renderer) await act(async () => renderer!.unmount());
  renderer = undefined; cache.clear(); vi.unstubAllGlobals();
});

it("mounted provider settles with unstable Clerk getToken and keeps training mounted on unchanged foreground verification", async () => {
  await act(async () => { renderer = create(tree()); });
  await settle();
  expect(observed?.offline.ready).toBe(true);
  expect(observed?.training.enrollment).toEqual(member);
  expect(fixture.authRenders).toBeLessThan(25);
  const store = observed!.offline.store;
  const workout: Workout = { id: "workout", revision: 1, generation: 1, title: "Saved strength",
    kind: "session", provenance: "user", blocks: [{ id: "main", label: "Strength", grouping: "sequential",
      exercises: [{ name: "Row", sets: 1, reps_min: 8, reps_max: 8 }] }] };
  await act(async () => { await store!.start(workout, { workout_id: "workout", workout_revision: 1 }, "unfinished-session"); });
  const savedActual = fixture.disk.get(trainingKey("A", 1));
  const priorMounts = mounts, priorUnmounts = unmounts;
  fixture.token = "refreshed-token";
  await act(async () => { renderer!.update(tree()); });
  await act(async () => { fixture.foreground.forEach((listener) => listener("active")); });
  await settle();
  expect(observed!.offline.store).toBe(store);
  expect(observed!.offline.ready).toBe(true);
  expect(observed!.offline.state.active?.id).toBe("unfinished-session");
  expect(fixture.disk.get(trainingKey("A", 1))).toBe(savedActual);
  expect([mounts, unmounts]).toEqual([priorMounts, priorUnmounts]);
  expect(fixture.erase).not.toHaveBeenCalled();
  const calls = transport.mock.calls.filter(([url]) => String(url).endsWith("/enrollment"));
  expect(calls.length).toBeGreaterThan(1);
  expect(new Headers(calls.at(-1)![1]?.headers).get("Authorization")).toBe("Bearer refreshed-token");
});

it("mounted metric selection survives same-generation foreground verification and stays saved on disk", async () => {
  fixture.unstableTokenGetter = false;
  await act(async () => { renderer = create(tree()); }); await settle();
  const store = observed!.offline.store;
  await act(async () => { await observed!.training.setUnits("metric"); });
  expect(observed!.training.units).toBe("metric");
  // A fresh same-generation DTO also exercises the coordinator's server fast path.
  serverMember = { ...member, enrolled_at: "2026-10-10T00:00:00Z" };
  await act(async () => { fixture.foreground.forEach((listener) => listener("active")); }); await settle();
  expect(observed!.training.units).toBe("metric");
  expect(fixture.disk.get(draftKey("A", "units"))).toBe('"metric"');
  expect(observed!.offline.store).toBe(store);
  expect(fixture.erase).not.toHaveBeenCalled();
});

it("a stable token wrapper still fences an earlier owner's API when the signed-in binding changes", async () => {
  await act(async () => { renderer = create(tree()); }); await settle();
  const oldApi = observed!.training.api;
  fixture.subject = "subject-B";
  await act(async () => { renderer!.update(tree()); }); await settle();
  expect(observed!.training.owner).toBe("B");
  const calls = transport.mock.calls.length;
  await expect(oldApi.enrollment()).rejects.toMatchObject({ status: 409 });
  expect(transport.mock.calls.length).toBe(calls);
  expect(fixture.erase).not.toHaveBeenCalled();
});

it("stable provider lifetime still retires private state on authoritative foreground deletion", async () => {
  await act(async () => { renderer = create(tree()); }); await settle();
  const originalStorage = observed!.training.storage;
  await originalStorage.setItem(draftKey("A", "profile:1"), "old private profile");
  fixture.disk.set(draftKey("B", "profile:1"), "another owner's profile");
  serverMember = { ...member, generation: 2, enrolled: false };
  await act(async () => { fixture.foreground.forEach((listener) => listener("active")); }); await settle();
  expect(observed!.training.enrollment).toEqual(serverMember);
  expect(observed!.offline.store).toBeNull();
  expect(fixture.erase).toHaveBeenCalledOnce();
  expect(fixture.disk.has(draftKey("A", "profile:1"))).toBe(false);
  expect(fixture.disk.get(draftKey("B", "profile:1"))).toBe("another owner's profile");
  await expect(originalStorage.setItem(draftKey("A", "profile:1"), "stale write")).rejects.toThrow("retired");
});

function button(title: string) {
  return renderer!.root.findAllByType("Button" as never).find((node) => node.props.title === title)!;
}
function visibleText() { return JSON.stringify(renderer!.toJSON()); }

it("denied beta access blocks private consumers, explains access and retries identity plus enrollment without erasing drafts", async () => {
  fixture.enrollmentStatus = 403;
  fixture.disk.set(draftKey("A", "profile:1"), "saved private draft");
  await act(async () => { renderer = create(tree()); }); await settle();
  expect(mounts).toBe(0);
  expect(visibleText()).toContain("can’t open Håfa Workouts right now");
  expect(button("Sign out and choose account")).toBeDefined();
  const identities = transport.mock.calls.filter(([url]) => String(url).endsWith("/identity")).length;
  const enrollments = transport.mock.calls.filter(([url]) => String(url).endsWith("/enrollment")).length;
  fixture.enrollmentStatus = 200;
  await act(async () => { button("Try checking again").props.onPress(); }); await settle();
  expect(transport.mock.calls.filter(([url]) => String(url).endsWith("/identity")).length).toBeGreaterThan(identities);
  expect(transport.mock.calls.filter(([url]) => String(url).endsWith("/enrollment")).length).toBeGreaterThan(enrollments);
  expect(observed?.training.owner).toBe("A");
  expect(fixture.disk.get(draftKey("A", "profile:1"))).toBe("saved private draft");
  expect(fixture.erase).not.toHaveBeenCalled();
});

it("identity failure explains an expired session and offers captured-session recovery before private consumers mount", async () => {
  fixture.identityStatus = 401;
  await act(async () => { renderer = create(tree()); }); await settle();
  expect(mounts).toBe(0);
  expect(visibleText()).toContain("Your sign-in session expired");
  expect(button("Sign out and choose account")).toBeDefined();
  expect(transport.mock.calls.some(([url]) => String(url).endsWith("/enrollment"))).toBe(false);
  fixture.identityStatus = 200;
  await act(async () => { button("Try verifying again").props.onPress(); }); await settle();
  expect(observed?.training.owner).toBe("A");
  expect(fixture.erase).not.toHaveBeenCalled();
});

it.each([401, 403])("identity refetch denial%s blocks earlier authorized private content despite retained query data", async (status) => {
  fixture.disk.set(draftKey("A", "profile:1"), "saved private draft");
  await act(async () => { renderer = create(tree()); }); await settle();
  expect(renderer!.root.findAllByType("Training" as never)).toHaveLength(1);
  const identityKey = ["identity", "development:synthetic-key:subject-A"];
  expect(cache.getQueryData(identityKey)).toEqual({ id: "A" });
  fixture.identityStatus = status;
  await act(async () => { await cache.refetchQueries({ queryKey: identityKey }); }); await settle();
  // TanStack retains the prior successful response after the refetch fails.
  expect(cache.getQueryData(identityKey)).toEqual({ id: "A" });
  expect(renderer!.root.findAllByType("Training" as never)).toHaveLength(0);
  expect(visibleText()).toContain(status === 401 ? "Your sign-in session expired" : "can’t open Håfa Workouts right now");
  expect(button("Sign out and choose account")).toBeDefined();
  expect(fixture.disk.get(draftKey("A", "profile:1"))).toBe("saved private draft");
  expect(fixture.erase).not.toHaveBeenCalled();
  fixture.identityStatus = 200;
  await act(async () => { button("Try verifying again").props.onPress(); }); await settle();
  expect(renderer!.root.findAllByType("Training" as never)).toHaveLength(1);
  expect(observed?.training.owner).toBe("A");
  expect(fixture.erase).not.toHaveBeenCalled();
});

it("repeated recovery taps sign out one captured session, clear only its cache and preserve owner drafts when choosing another account", async () => {
  fixture.enrollmentStatus = 403;
  fixture.disk.set(draftKey("A", "profile:1"), "account A draft");
  cache.setQueryData(["B", "private-record"], "account B cache");
  cache.setQueryData(["identity", "other-binding"], { id: "B" });
  let complete!: () => void;
  watch.clear.mockRejectedValueOnce(Error("watchAppNotInstalled"));
  fixture.signOut.mockImplementation(() => new Promise<void>((done) => { complete = done; }));
  await act(async () => { renderer = create(tree()); }); await settle();
  const press = button("Sign out and choose account").props.onPress;
  await act(async () => { press(); press(); }); await settle();
  expect(share.suspend).toHaveBeenCalledWith({ unbind: true });
  expect(share.clear.mock.invocationCallOrder[0]).toBeLessThan(fixture.signOut.mock.invocationCallOrder[0]);
  expect(fixture.signOut).toHaveBeenCalledExactlyOnceWith({ sessionId: "session-A" });
  expect(button("Sign out and choose account").props.busy).toBe(true);
  expect(mounts).toBe(0);
  await act(async () => { complete(); }); await settle();
  expect(cache.getQueryData(["A", "enrollment"])).toBeUndefined();
  expect(cache.getQueryData(["identity", "development:synthetic-key:subject-A"])).toBeUndefined();
  expect(cache.getQueryData(["B", "private-record"])).toBe("account B cache");
  expect(cache.getQueryData(["identity", "other-binding"])).toEqual({ id: "B" });
  fixture.subject = null; fixture.sessionId = null;
  await act(async () => { renderer!.update(tree()); });
  expect(renderer!.toJSON()).toBeNull();
  fixture.subject = "subject-B"; fixture.sessionId = "session-B"; fixture.enrollmentStatus = 200;
  await act(async () => { renderer!.update(tree()); }); await settle();
  expect(observed?.training.owner).toBe("B");
  expect(fixture.disk.get(draftKey("A", "profile:1"))).toBe("account A draft");
  expect(fixture.erase).not.toHaveBeenCalled();
});

it("failed sign-out keeps denied training closed and drafts intact, then permits an explicit retry", async () => {
  fixture.enrollmentStatus = 403;
  fixture.disk.set(draftKey("A", "profile:1"), "account A draft");
  fixture.signOut.mockRejectedValueOnce(Error("Synthetic sign-out failure"));
  await act(async () => { renderer = create(tree()); }); await settle();
  await act(async () => { button("Sign out and choose account").props.onPress(); }); await settle();
  expect(share.resume).toHaveBeenCalledTimes(1);
  expect(visibleText()).toContain("Could not sign out");
  expect(visibleText()).toContain("can’t open Håfa Workouts right now");
  expect(mounts).toBe(0);
  expect(fixture.disk.get(draftKey("A", "profile:1"))).toBe("account A draft");
  await act(async () => { button("Sign out and choose account").props.onPress(); }); await settle();
  expect(fixture.signOut).toHaveBeenCalledTimes(2);
  expect(fixture.signOut.mock.calls).toEqual([[{ sessionId: "session-A" }], [{ sessionId: "session-A" }]]);
  expect(visibleText()).not.toContain("Could not sign out");
  expect(fixture.erase).not.toHaveBeenCalled();
});

it("a retained recovery callback cannot sign out a newly selected session", async () => {
  fixture.enrollmentStatus = 403;
  await act(async () => { renderer = create(tree()); }); await settle();
  const oldPress = button("Sign out and choose account").props.onPress;
  fixture.subject = "subject-B"; fixture.sessionId = "session-B";
  await act(async () => { renderer!.update(tree()); }); await settle();
  await act(async () => { oldPress(); }); await settle();
  expect(fixture.signOut).not.toHaveBeenCalled();
  await act(async () => { button("Sign out and choose account").props.onPress(); }); await settle();
  expect(fixture.signOut).toHaveBeenCalledExactlyOnceWith({ sessionId: "session-B" });
  expect(mounts).toBe(0);
  expect(fixture.erase).not.toHaveBeenCalled();
});


async function finishLocalSession(store: NonNullable<Offline["store"]>) {
  const workout: Workout = { id: "workout", revision: 1, generation: 1, title: "Offline strength", kind: "session", provenance: "user",
    blocks: [{ id: "main", label: "Strength", grouping: "sequential", exercises: [{ name: "Row", sets: 1, reps_min: 8 }] }] };
  await store.start(workout, { workout_id: "workout", workout_revision: 1 }, "offline-client");
  await store.log({ block_id: "main", exercise_index: 0, round_index: 1, set_index: 1, side: null, completed: true, reps: 8 });
  await store.activityType("strength_training"); await store.finish("completed");
  return workout;
}
it("mounted provider automatically drains a device result on returning to the foreground with its original account and generation", async () => {
  const baseline = transport.getMockImplementation()!, posts: Array<{ body: Record<string, unknown>; headers: Headers }> = [];
  let available = false;
  transport.mockImplementation(async (url, options) => {
    if (String(url).endsWith("/sessions") && options?.method === "POST") {
      const body = JSON.parse(String(options.body)); posts.push({ body, headers: new Headers(options.headers) });
      if (!available) throw Error("offline fixture");
      return new Response(JSON.stringify({ id: "server-result", generation: 1, client_session_id: body.client_session_id,
        content: { ...body, prescription_snapshot: { title: "Offline strength", blocks: [] } } }));
    }
    return baseline(url, options);
  });
  await act(async () => { renderer = create(tree()); }); await settle();
  await act(async () => { await finishLocalSession(observed!.offline.store!); }); await settle();
  expect(posts).toHaveLength(1); expect(observed!.offline.state.history[0].state).toBe("queued");
  const original = JSON.stringify(posts[0].body);
  await act(async () => { fixture.foreground.forEach((listener) => listener("background")); });
  available = true;
  await act(async () => { fixture.foreground.forEach((listener) => listener("active")); }); await settle();
  expect(posts).toHaveLength(2); expect(JSON.stringify(posts[1].body)).toBe(original);
  expect(posts[1].headers.get("X-Hafa-Account-ID")).toBe("A");
  expect(posts[1].headers.get("X-Workouts-Generation")).toBe("1");
  expect(observed!.offline.state.history[0].state).toBe("synced");
});
it("a provider's held save cannot publish into another account after switching owners", async () => {
  const baseline = transport.getMockImplementation()!;
  let release!: (response: Response) => void, body: Record<string, unknown>;
  transport.mockImplementation(async (url, options) => {
    if (String(url).endsWith("/sessions") && options?.method === "POST") {
      body = JSON.parse(String(options.body)); return new Promise<Response>((resolve) => { release = resolve; });
    }
    return baseline(url, options);
  });
  await act(async () => { renderer = create(tree()); }); await settle();
  const originalStore = observed!.offline.store!;
  await act(async () => { await finishLocalSession(originalStore); }); await settle();
  fixture.subject = "subject-B"; fixture.sessionId = "session-B";
  await act(async () => { renderer!.update(tree()); }); await settle();
  expect(observed!.training.owner).toBe("B");
  cache.setQueryData(["B", "sessions", 1], []);
  await act(async () => { release(new Response(JSON.stringify({ id: "old-owner-result", generation: 1, client_session_id: body!.client_session_id,
    content: { ...body!, prescription_snapshot: { title: "Offline strength", blocks: [] } } }))); }); await settle();
  expect(observed!.offline.state.history).toEqual([]);
  expect(originalStore.snapshot().history[0].state).toBe("queued");
  expect(originalStore.snapshot().history[0].request.client_session_id).toBe("offline-client");
  expect(cache.getQueryState(["B", "sessions", 1])?.isInvalidated).toBe(false);
});
